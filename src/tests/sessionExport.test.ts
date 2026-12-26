import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSessionExport, saveSessionExport } from '../sessionExport';
import { AUTH_REQUIRED_EVENT } from '../auth-events';

vi.mock('../../shared/session-export', () => ({ MAX_EXPORT_BYTES: 1024 }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const headers = { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': "attachment; filename*=UTF-8''%E4%BC%9A%E8%AF%9D-zero.md" };

describe('browser session export', () => {
  it('downloads authenticated Markdown bytes and decodes the server filename', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('# 会话\n\n正文🦊', { headers }));
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    const result = await fetchSessionExport('session/name', signal);
    expect(result.filename).toBe('会话-zero.md');
    expect(await result.blob.text()).toBe('# 会话\n\n正文🦊');
    expect(fetcher).toHaveBeenCalledWith('/api/sessions/session%2Fname/export', { credentials: 'same-origin', headers: { 'X-Arvin-Request': '1' }, signal });
  });

  it('reports authentication and missing-history errors instead of downloading JSON', async () => {
    const events = new EventTarget();
    const listener = vi.fn();
    events.addEventListener(AUTH_REQUIRED_EVENT, listener);
    vi.stubGlobal('window', events);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: '请先登录' }, { status: 401 })));
    await expect(fetchSessionExport('session', new AbortController().signal)).rejects.toThrow('请先登录');
    expect(listener).toHaveBeenCalledOnce();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: '历史已被清理' }, { status: 404 })));
    await expect(fetchSessionExport('session', new AbortController().signal)).rejects.toThrow('历史已被清理');
  });

  it('rejects stale-backend HTML, empty data and oversize exports without saving partial content', async () => {
    for (const [response, expected] of [
      [new Response('<html/>', { headers: { 'Content-Type': 'text/html' } }), '更新并重启'],
      [new Response('', { headers }), '没有可导出'],
      [new Response('x'.repeat(1025), { headers }), '超过 32 MiB'],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
      await expect(fetchSessionExport('session', new AbortController().signal)).rejects.toThrow(expected);
    }
  });

  it('discards an interrupted stream and honors cancellation', async () => {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('partial')); controller.error(new Error('disconnect')); } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, { headers })));
    await expect(fetchSessionExport('session', new AbortController().signal)).rejects.toThrow('未下载部分内容');
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('complete', { headers })));
    await expect(fetchSessionExport('session', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('cleans up the temporary browser URL after requesting a download', () => {
    const anchor = { href: '', download: '', hidden: false, click: vi.fn(), remove: vi.fn() };
    const revoke = vi.fn();
    const timer = vi.fn();
    vi.stubGlobal('document', { createElement: () => anchor, body: { append: vi.fn() } });
    vi.stubGlobal('window', { setTimeout: timer });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
    saveSessionExport(new Blob(['# chat']), 'chat.md');
    expect(anchor.download).toBe('chat.md');
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).toHaveBeenCalledOnce();
    timer.mock.calls[0][0]();
    expect(revoke).toHaveBeenCalledWith('blob:test');
  });
});
