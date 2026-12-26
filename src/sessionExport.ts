import { MAX_EXPORT_BYTES } from '../shared/session-export';
import { notifyAuthenticationRequired } from './auth-events';

export async function fetchSessionExport(sessionId: string, signal: AbortSignal): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/export`, {
    credentials: 'same-origin', headers: { 'X-Arvin-Request': '1' }, signal,
  });
  if (response.status === 401) notifyAuthenticationRequired();
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown; code?: unknown } | null;
    if (body?.code === 'API_ROUTE_NOT_FOUND') throw new Error('当前后端尚未支持导出，请更新并重启后端');
    throw new Error(typeof body?.error === 'string' ? body.error : `导出失败（${response.status}），请检查登录状态和后端版本`);
  }
  if (response.headers.get('content-type')?.split(';')[0].trim() !== 'text/markdown' || !response.body) throw new Error('后端未返回有效的 Markdown，请更新并重启后端');
  const disposition = response.headers.get('content-disposition') || '';
  let filename = 'conversation.md';
  try {
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    if (encoded) filename = decodeURIComponent(encoded);
  } catch {}
  filename = filename.replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '-');
  if (!filename.endsWith('.md')) filename = 'conversation.md';
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_EXPORT_BYTES) throw new Error('导出正文超过 32 MiB，未下载部分内容');
      chunks.push(new Uint8Array(value).buffer);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (signal.aborted) throw signal.reason;
    if (bytes > MAX_EXPORT_BYTES) throw error;
    throw new Error('导出中断，未下载部分内容。请确认会话记录未变化、网络正常且正文不超过 32 MiB 后重试');
  } finally { reader.releaseLock(); }
  signal.throwIfAborted();
  if (!bytes) throw new Error('会话没有可导出的正文');
  return { blob: new Blob(chunks, { type: 'text/markdown;charset=utf-8' }), filename };
}

export function saveSessionExport(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.append(anchor);
  try { anchor.click(); }
  finally { anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 30_000); }
}
