import express from 'express';
import { AuthError, type AuthService } from './auth.js';
import type { InstanceIdentity } from '../shared/types.js';

function failure(response: express.Response, error: unknown): void {
  const failure = error instanceof AuthError ? error : new AuthError('访问验证暂时不可用', 503, 'AUTH_UNAVAILABLE');
  if (failure.retryAfter) response.setHeader('Retry-After', failure.retryAfter);
  response.status(failure.status).json({ code: failure.code, error: failure.message });
}

function trustedWrite(request: express.Request, response: express.Response): boolean {
  if (request.get('X-Arvin-Request') === '1') return true;
  response.status(403).json({ code: 'AUTH_CSRF_REJECTED', error: '请求缺少工作台来源验证' });
  return false;
}

export function installAuthentication(app: express.Express, auth: AuthService, secure: boolean, closeUnauthorizedSockets: () => void, instance: InstanceIdentity): void {
  app.use('/api', (_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); next(); });
  const router = express.Router();
  router.use(express.json({ limit: '4kb' }));
  router.get('/status', (request, response) => {
    try { response.json({ ...auth.status(request.headers.cookie), instance }); } catch (error) { failure(response, error); }
  });
  router.post('/login', (request, response) => {
    if (!trustedWrite(request, response)) return;
    try {
      const session = auth.login(request.body?.token, request.socket.remoteAddress || 'unknown', request.headers.cookie);
      response.setHeader('Set-Cookie', auth.cookie(session.token, session.expiresAt, secure));
      response.json({ enabled: true, authenticated: true, expiresAt: session.expiresAt, instance });
      closeUnauthorizedSockets();
    } catch (error) { failure(response, error); }
  });
  router.post('/logout', (request, response) => {
    if (!trustedWrite(request, response)) return;
    try {
      auth.logout(request.headers.cookie);
      response.setHeader('Set-Cookie', auth.cookie('', 0, secure));
      response.json({ ok: true });
      closeUnauthorizedSockets();
    } catch (error) { failure(response, error); }
  });
  router.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(400).json({ error: error instanceof SyntaxError ? '请求 JSON 格式无效' : '登录请求无效或过大' });
  });
  app.use('/api/auth', router);
  app.use('/api', (request, response, next) => {
    try {
      const status = auth.status(request.headers.cookie);
      if (!status.authenticated) { response.status(401).json({ code: 'AUTH_REQUIRED', error: '请先登录工作台，已提交的后台任务不受影响' }); return; }
      if (status.enabled && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !trustedWrite(request, response)) return;
      next();
    } catch (error) { failure(response, error); }
  });
}
