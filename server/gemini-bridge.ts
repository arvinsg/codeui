import { createServer, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { fromOpenAI, limitAntigravityTools, OpenAIStream, toOpenAI, UnsupportedGeminiToolError } from './gemini-protocol.js';
import type { AcpObject } from './acp-client.js';

export async function startGeminiBridge(upstream: string, apiKey: string, model: string, signal: AbortSignal, onFailure?: () => void) {
  const credential = randomBytes(32).toString('base64url');
  const url = upstream.replace(/\/$/, '');
  const endpoint = url.endsWith('/chat/completions') ? url : url.endsWith('/v1') ? `${url}/chat/completions` : `${url}/v1/chat/completions`;
  const requests = new Set<AbortController>();
  let lastError = '';
  const server = createServer(async (request, response) => {
    const fail = (status: number, message: string, record = false) => {
      if (record && !lastError) lastError = message;
      if (!response.headersSent) { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify({ error: { code: status, message, status: 'INVALID_ARGUMENT' } })); }
      else response.destroy();
      if (record) onFailure?.();
    };
    if (request.headers.authorization !== `Bearer ${credential}` || request.headers.origin) { fail(403, '内部网关凭据无效'); return; }
    const pathname = (request.url || '').split('?')[0];
    if (request.method === 'GET' && (pathname === '/v1beta/models' || pathname === `/v1beta/models/${model}`)) {
      const metadata = { name: `models/${model}`, displayName: model, supportedGenerationMethods: ['generateContent'] };
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(pathname === '/v1beta/models' ? { models: [metadata] } : metadata));
      return;
    }
    if (request.method !== 'POST') { fail(405, '仅支持模型 POST 请求'); return; }
    if (/^\/v1beta:[a-zA-Z]+$/.test(pathname)) { request.resume(); response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}'); return; }
    const match = /^\/v1beta\/models\/([^/]+):(streamGenerateContent|generateContent)$/.exec(pathname);
    if (!match || match[1] !== model) { request.resume(); fail(400, '模型 ID 与当前任务配置不匹配，未自动替换'); return; }
    const controller = new AbortController();
    requests.add(controller);
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    response.on('close', abort);
    try {
      if (signal.aborted) throw new Error('任务已停止');
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of request) { length += chunk.length; if (length > 8 * 1024 * 1024) throw new Error('模型请求超过 8MB 限制'); chunks.push(chunk); }
      const stream = match[2] === 'streamGenerateContent';
      const payload = limitAntigravityTools(toOpenAI(JSON.parse(Buffer.concat(chunks).toString('utf8')), model, stream));
      const result = await fetch(endpoint, { method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600_000)]) });
      if (!result.ok) {
        await result.body?.cancel();
        throw new Error(`上游网关返回 HTTP ${result.status}，请检查 API Key、模型 ID 和 Gemini 工具签名兼容性`);
      }
      if (stream) {
        if (!result.headers.get('content-type')?.includes('text/event-stream') || !result.body) { await result.body?.cancel(); throw new Error('上游未返回 SSE 流式协议'); }
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        const converter = new OpenAIStream();
        await readSse(result.body, async data => {
          if (data === '[DONE]') return;
          for (const event of converter.push(JSON.parse(data))) await sendEvent(response, event);
        });
        await sendEvent(response, converter.finish());
        response.end();
      } else {
        const text = await boundedText(result.body);
        const converted = fromOpenAI(JSON.parse(text));
        response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(converted));
      }
    } catch (error) {
      if (error instanceof UnsupportedGeminiToolError) fail(400, error.message);
      else fail(502, error instanceof SyntaxError ? '网关返回了无效 JSON 或工具参数' : error instanceof Error && !/fetch failed|aborted|timed out/i.test(error.message) ? error.message : '模型网关连接失败、超时或任务已停止，未自动重试', true);
    } finally { signal.removeEventListener('abort', abort); requests.delete(controller); }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`, credential, error: () => lastError,
    close: async () => { for (const controller of requests) controller.abort(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

async function sendEvent(response: ServerResponse, event: AcpObject): Promise<void> {
  if (response.destroyed) throw new Error('Agent 已断开内部网关');
  if (!response.write(`data: ${JSON.stringify(event)}\n\n`)) await new Promise<void>((resolve, reject) => {
    const clear = () => { response.off('drain', drained); response.off('close', closed); response.off('error', closed); };
    const drained = () => { clear(); resolve(); };
    const closed = () => { clear(); reject(new Error('Agent 已断开内部网关')); };
    response.once('drain', drained); response.once('close', closed); response.once('error', closed);
  });
}

async function boundedText(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) throw new Error('上游返回空响应');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try { while (true) { const part = await reader.read(); if (part.done) break; text += decoder.decode(part.value, { stream: true }); if (text.length > 16 * 1024 * 1024) throw new Error('上游响应过大'); } return text + decoder.decode(); }
  finally { await reader.cancel(); }
}

export async function readSse(body: ReadableStream<Uint8Array>, onData: (value: string) => Promise<void>): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  const line = async (value: string) => {
    if (!value) { if (data.length) await onData(data.join('\n')); data = []; }
    else if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
    if (data.reduce((size, value) => size + value.length, 0) > 4 * 1024 * 1024) throw new Error('上游 SSE 事件过大');
  };
  try {
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      if (buffer.length > 4 * 1024 * 1024) throw new Error('上游 SSE 行过大');
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) { await line(buffer.slice(0, end).replace(/\r$/, '')); buffer = buffer.slice(end + 1); }
      if (chunk.done) { if (buffer) await line(buffer.replace(/\r$/, '')); await line(''); break; }
    }
  } finally { await reader.cancel(); }
}
