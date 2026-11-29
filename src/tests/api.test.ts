import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { AUTH_REQUIRED_EVENT } from '../auth-events';

afterEach(() => vi.unstubAllGlobals());

describe('API response boundaries', () => {
  it('creates daily sessions with the expected JSON route and body', async () => {
    const response = { session: { id: 'daily-session', projectId: null, scope: 'daily' } };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(response, { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.createDailySession()).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith('/api/daily/sessions', { method: 'POST', body: '{}', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Arvin-Request': '1' } });
  });

  it('requests authentication when a private API rejects the browser session', async () => {
    const events = new EventTarget();
    const listener = vi.fn();
    events.addEventListener(AUTH_REQUIRED_EVENT, listener);
    vi.stubGlobal('window', events);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'AUTH_REQUIRED', error: '请先登录' }, { status: 401 })));
    await expect(api.projects()).rejects.toThrow('请先登录');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps a rejected login on the login screen without emitting another authentication request', async () => {
    const events = new EventTarget();
    const listener = vi.fn();
    events.addEventListener(AUTH_REQUIRED_EVENT, listener);
    vi.stubGlobal('window', events);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'AUTH_INVALID_TOKEN', error: '访问 Token 不正确' }, { status: 401 })));
    await expect(api.login('incorrect-token')).rejects.toThrow('访问 Token 不正确');
    expect(listener).not.toHaveBeenCalled();
  });

  it('explains an old backend HTML 404 without retrying the mutation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('<html>Cannot POST /api/daily/sessions</html>', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.createDailySession()).rejects.toThrow('停止并重新启动后端');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not treat the SPA HTML fallback as successful connection data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html><div id="root"></div></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
    await expect(api.profiles()).rejects.toThrow('当前后端未提供 /api/profiles 接口');
  });

  it('explains a JSON route-not-found response from a newer server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'API_ROUTE_NOT_FOUND', error: '接口不存在' }, { status: 404 })));
    await expect(api.createDailySession()).rejects.toThrow('模型配置读取 Arvin 的 config.json');
  });

  it('preserves a missing session error without blaming backend versions', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: '会话不存在或所在项目已移除' }, { status: 404 })));
    await expect(api.runStatus('deleted-session')).rejects.toThrow('会话不存在或所在项目已移除');
  });

  it.each(['{broken', 'null', '[]'])('rejects malformed response data: %s', body => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } })));
    return expect(api.projects()).rejects.toThrow(/无效/);
  });

  it('does not call an upstream service failure a missing API route', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })));
    await expect(api.projects()).rejects.toThrow('服务未返回有效的 API 响应（502）');
  });
});
