import { createServer, type Server, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startGeminiBridge } from '../gemini-bridge.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function upstream(handler: RequestListener) {
  const server: Server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe('task-local Gemini bridge', () => {
  it('returns a nonretryable tool error without forwarding an ungrounded search or killing the agent', async () => {
    const calls: any[] = [];
    let failures = 0;
    const origin = await upstream(async (request, response) => {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      calls.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ choices: [{ message: { content: 'continued' }, finish_reason: 'stop' }] }));
    });
    const bridge = await startGeminiBridge(origin, 'key', 'model', new AbortController().signal, () => { failures++; }); cleanup.push(bridge.close);
    const headers = { Authorization: `Bearer ${bridge.credential}`, 'Content-Type': 'application/json' };
    for (const method of ['generateContent', 'streamGenerateContent']) {
      const unsupported = await fetch(`${bridge.url}/v1beta/models/model:${method}`, { method: 'POST', headers, body: JSON.stringify({ contents: [], tools: [{ googleSearch: {} }] }) });
      expect(unsupported.status).toBe(400);
      expect(await unsupported.json()).toMatchObject({ error: { status: 'INVALID_ARGUMENT', message: expect.stringContaining('本次工具未执行') } });
      expect(bridge.error()).toBe('');
    }
    expect(failures).toBe(0); expect(calls).toHaveLength(0);
    const next = await fetch(`${bridge.url}/v1beta/models/model:generateContent`, { method: 'POST', headers, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Continue the supported work' }] }], tools: [{ functionDeclarations: [{ name: 'search_web' }, { name: 'read_file' }] }] }) });
    expect(next.status).toBe(200);
    expect(await next.text()).toContain('continued');
    expect(calls[0].tools.map((tool: any) => tool.function.name)).toEqual(['read_file']);
    expect(calls[0].messages[0].content).toContain('search_web is unavailable');
    expect(bridge.error()).toBe(''); expect(failures).toBe(0);
  });

  it('preserves a fatal model error when another tool or successful request finishes later', async () => {
    let calls = 0;
    let failures = 0;
    const origin = await upstream((_request, response) => {
      calls++;
      response.writeHead(calls === 1 ? 401 : 200, { 'Content-Type': 'application/json' });
      response.end(calls === 1 ? '{}' : JSON.stringify({ choices: [{ message: { content: 'another request' }, finish_reason: 'stop' }] }));
    });
    const bridge = await startGeminiBridge(origin, 'key', 'model', new AbortController().signal, () => { failures++; }); cleanup.push(bridge.close);
    const options = { method: 'POST', headers: { Authorization: `Bearer ${bridge.credential}` }, body: JSON.stringify({ contents: [] }) };
    const url = `${bridge.url}/v1beta/models/model:generateContent`;
    expect((await fetch(url, options)).status).toBe(502);
    expect(bridge.error()).toContain('HTTP 401');
    expect((await fetch(url, { ...options, body: JSON.stringify({ contents: [], tools: [{ googleSearch: {} }] }) })).status).toBe(400);
    expect((await fetch(url, options)).status).toBe(200);
    expect(bridge.error()).toContain('HTTP 401'); expect(failures).toBe(1);
  });

  it('requires a task credential, constrains routes/models and forwards only server-configured credentials', async () => {
    const calls: Array<{ url?: string; authorization?: string; model: string }> = [];
    const origin = await upstream(async (request, response) => {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      calls.push({ url: request.url, authorization: request.headers.authorization, model: JSON.parse(Buffer.concat(chunks).toString()).model });
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ choices: [{ message: { content: 'reply' }, finish_reason: 'stop' }] }));
    });
    const bridge = await startGeminiBridge(origin + '/api/gateway', 'upstream-secret', 'ep-model', new AbortController().signal);
    cleanup.push(bridge.close);
    const options = { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.credential}` }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }) };
    expect((await fetch(bridge.url + '/v1beta/models')).status).toBe(403);
    expect(await fetch(bridge.url + '/v1beta/models', { headers: options.headers }).then(response => response.json())).toEqual({ models: [{ name: 'models/ep-model', displayName: 'ep-model', supportedGenerationMethods: ['generateContent'] }] });
    expect(await fetch(bridge.url + '/v1beta/models/ep-model', { headers: options.headers }).then(response => response.json())).toMatchObject({ name: 'models/ep-model' });
    expect((await fetch(bridge.url + '/v1beta/models/other', { headers: options.headers })).status).toBe(405);
    expect((await fetch(bridge.url + '/v1beta/models/ep-model:generateContent', { ...options, headers: {} })).status).toBe(403);
    expect((await fetch(bridge.url + '/v1beta/models/wrong:generateContent', options)).status).toBe(400);
    expect(bridge.error()).toBe('');
    expect((await fetch(bridge.url + '/v1beta/models/ep-model:generateContent', { ...options, headers: { ...options.headers, Origin: 'https://evil.example' } })).status).toBe(403);
    expect(calls).toEqual([]);
    const response = await fetch(bridge.url + '/v1beta/models/ep-model:generateContent', options);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('reply');
    expect(calls).toEqual([{ url: '/api/gateway/v1/chat/completions', authorization: 'Bearer upstream-secret', model: 'ep-model' }]);
    expect((await fetch(bridge.url + '/v1beta/models/title-model:generateContent', options)).status).toBe(400);
    expect(bridge.error()).toBe('');
  });

  it('streams text and signed tool calls from arbitrary chunk boundaries', async () => {
    const origin = await upstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunks = [{ choices: [{ delta: { content: 'Hello' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: 'read', arguments: '{"file":"a"}' }, extra_content: { google: { thought_signature: 'real-signature' } } }] }, finish_reason: 'tool_calls' }] }];
      const data = chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
      response.write(data.slice(0, 39)); response.end(data.slice(39));
    });
    const bridge = await startGeminiBridge(origin + '/v1', 'key', 'model', new AbortController().signal); cleanup.push(bridge.close);
    const response = await fetch(bridge.url + '/v1beta/models/model:streamGenerateContent?alt=sse', { method: 'POST', headers: { Authorization: `Bearer ${bridge.credential}` }, body: JSON.stringify({ contents: [] }) });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const text = await response.text();
    expect(text).toContain('Hello'); expect(text).toContain('real-signature'); expect(text).toContain('"name":"read"');
  });

  it('does not expose an upstream error body', async () => {
    let requests = 0;
    const origin = await upstream((_request, response) => { requests += 1; response.writeHead(401); response.end('secret-request-body-and-key'); });
    const bridge = await startGeminiBridge(origin, 'key', 'model', new AbortController().signal); cleanup.push(bridge.close);
    const response = await fetch(bridge.url + '/v1beta/models/model:generateContent', { method: 'POST', headers: { Authorization: `Bearer ${bridge.credential}` }, body: JSON.stringify({ contents: [] }) });
    const text = await response.text(); expect(text).toContain('HTTP 401'); expect(text).not.toContain('secret-request-body'); expect(requests).toBe(1);
  });

  it('never follows an upstream redirect carrying credentials', async () => {
    let redirected = 0;
    const destination = await upstream((_request, response) => { redirected += 1; response.end('{}'); });
    const origin = await upstream((_request, response) => { response.writeHead(307, { Location: destination }); response.end(); });
    const bridge = await startGeminiBridge(origin, 'private-upstream-key', 'model', new AbortController().signal); cleanup.push(bridge.close);
    const response = await fetch(bridge.url + '/v1beta/models/model:generateContent', { method: 'POST', headers: { Authorization: `Bearer ${bridge.credential}` }, body: JSON.stringify({ contents: [] }) });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('private-upstream-key');
    expect(redirected).toBe(0);
  });
});
