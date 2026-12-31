import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { forkSession as forkClaudeSession } from '@anthropic-ai/claude-agent-sdk';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { config, isAllowedHost, isAllowedOrigin } from './config.js';
import { AuthService } from './auth.js';
import { installAuthentication } from './auth-http.js';
import { installSessionExport } from './session-export.js';
import { ConfigurationStore } from './configuration.js';
import { acquireDataLock } from './data-lock.js';
import { AgentRuntime } from './runtime.js';
import { checkAntigravity } from './antigravity.js';
import { checkCodex } from './codex.js';
import { agentDirectory, AgentHistory } from './agent-history.js';
import { RunRegistry } from './run-registry.js';
import { AppStore, type SessionRecord } from './store.js';
import { findSessionTranscript, readPromptHistory, readSessionMessagesPage } from './transcript.js';
import { synchronizeSessionStorage } from './session-maintenance.js';
import { ProjectFiles } from './project-files.js';
import { commandCatalog, commandCatalogKey } from './command-catalog.js';
import { discoverCommands } from './command-discovery.js';
import { AttachmentStore, attachmentLimits } from './attachments.js';
import type { ServerFrame } from '../shared/types.js';
import { parseCommand, projectPreferences, sessionPreferences } from './validation.js';

const execFileAsync = promisify(execFile);
const releaseDataLock = acquireDataLock(config.dataDirectory);
process.once('exit', releaseDataLock);
const store = new AppStore();
const configuration = new ConfigurationStore();
const auth = new AuthService(() => configuration.auth(), `${config.publicOrigin ? '__Host-' : ''}arvin_session_${config.port}`, Date.now, config.requireAuth);
const runs = new RunRegistry();
const attachments = new AttachmentStore();
const runtime = new AgentRuntime(store, runs, configuration, attachments);
const projectFiles = new ProjectFiles();
const app = express();
const server = createServer(app);
const sockets = new Set<WebSocket>();
const socketCookies = new WeakMap<WebSocket, string | undefined>();
const socketAuthorized = (socket: WebSocket): boolean => {
  try { if (auth.status(socketCookies.get(socket)).authenticated) return true; } catch {}
  socket.close(4401, '登录已失效，请重新登录');
  return false;
};
const closeUnauthorizedSockets = () => { for (const socket of sockets) socketAuthorized(socket); };
const authSweep = setInterval(closeUnauthorizedSockets, 1000);
authSweep.unref();

app.use((req, res, next) => {
  if (!isAllowedHost(req.headers.host)) {
    res.status(403).json({ error: '主机名不在允许列表中' });
    return;
  }
  const origin = req.headers.origin;
  if (origin && !isAllowedOrigin(origin)) {
    res.status(403).json({ error: '请求来源不在允许列表中' });
    return;
  }
  next();
});
app.use('/api', (req, res, next) => {
  const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  const imageUpload = req.method === 'POST' && req.path.match(/^\/sessions\/[a-zA-Z0-9_-]{1,200}\/attachments$/) && contentType?.startsWith('image/');
  if (['POST', 'PATCH', 'DELETE'].includes(req.method) && contentType !== 'application/json' && !imageUpload) {
    res.status(415).json({ error: '仅接受 application/json 请求' });
    return;
  }
  next();
});
installAuthentication(app, auth, Boolean(config.publicOrigin), closeUnauthorizedSockets, config.instance);
installSessionExport(app, store, runs);
app.post('/api/sessions/:sessionId/attachments', express.raw({ type: 'image/*', limit: `${Math.ceil(attachmentLimits.maxSize / 1024 / 1024)}mb` }), (req, res, next) => {
  try {
    const session = store.getSession(req.params.sessionId);
    if (!session) { res.status(404).json({ error: '会话不存在或所在项目已移除' }); return; }
    if (!Buffer.isBuffer(req.body)) throw new Error('图片内容无效');
    const mimeType = req.headers['content-type']?.split(';')[0].trim().toLowerCase() || '';
    const metadata = attachments.create(session.id, mimeType, req.body);
    res.status(201).json({ attachment: metadata });
  } catch (error) { next(error); }
});
app.get('/api/sessions/:sessionId/attachments/:attachmentId', (req, res, next) => {
  try {
    const session = store.getSession(req.params.sessionId);
    if (!session) { res.status(404).json({ error: '会话不存在或所在项目已移除' }); return; }
    const attachment = attachments.get(session.id, req.params.attachmentId);
    res.setHeader('Content-Type', attachment.mimeType);
    res.setHeader('Content-Length', String(attachment.data.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(attachment.data);
  } catch (error) { next(error); }
});
app.use(express.json({ limit: '1mb' }));

const toSessionSummary = (session: SessionRecord) => configuration.summary(session);

let synchronization: Promise<number> | undefined;
function synchronizeSessions(): Promise<number> {
  synchronization ??= synchronizeSessionStorage(store, runs).finally(() => { synchronization = undefined; });
  return synchronization;
}

app.get('/api/health', async (_req, res, next) => {
  try {
    const versions = await Promise.all([config.cliPath, config.agyPath, config.codexPath].map(command => execFileAsync(command, ['--version'], { timeout: 5000 }).then(result => result.stdout.trim(), () => null)));
    res.json({ ok: true, claudeVersion: versions[0], antigravityVersion: versions[1], codexVersion: versions[2], host: config.host });
  } catch (error) {
    next(error);
  }
});

app.get('/api/storage', (_req, res) => res.json({ configurationPath: config.settingsPath, statePath: config.statePath, transcriptDirectory: path.join(config.claudeConfigDir, 'projects'), agentDirectory: config.agentDirectory, dailyDirectory: config.dailyDirectory }));
app.get('/api/profiles', (_req, res) => res.json({ profiles: configuration.profiles(), defaultProfile: configuration.defaults('global').profile }));
app.post('/api/profiles', (req, res, next) => {
  try {
    const profile = configuration.saveProfile(req.body);
    if (req.body.previousName && req.body.previousName !== profile.name) store.renameProfile(req.body.previousName, profile.name);
    res.json({ profile });
  } catch (error) { next(error); }
});
let agentCheckRunning = false;
app.post('/api/profiles/:name/check', async (req, res, next) => {
  if (agentCheckRunning) { res.status(409).json({ error: '正在检查 Agent 连接，请稍候' }); return; }
  agentCheckRunning = true;
  try { const profile = configuration.prepare(req.params.name); res.json(await (profile.engine === 'codex' ? checkCodex(profile) : checkAntigravity(profile))); }
  catch (error) { next(error); }
  finally { agentCheckRunning = false; }
});
app.delete('/api/profiles/:name', (req, res, next) => {
  try {
    configuration.deleteProfile(req.params.name, req.body?.replacement);
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.get('/api/settings/:target', (req, res, next) => {
  try {
    if (!['global', 'daily'].includes(req.params.target) && !store.getProject(req.params.target)) throw new Error('项目不存在');
    res.json({ settings: configuration.defaults(['global', 'daily'].includes(req.params.target) ? req.params.target : `project:${req.params.target}`) });
  } catch (error) { next(error); }
});
app.patch('/api/settings/:target', (req, res, next) => {
  try {
    if (!['global', 'daily'].includes(req.params.target) && !store.getProject(req.params.target)) throw new Error('项目不存在');
    res.json({ settings: configuration.saveDefaults(['global', 'daily'].includes(req.params.target) ? req.params.target : `project:${req.params.target}`, req.body) });
  } catch (error) { next(error); }
});
app.post('/api/daily/sessions', (req, res, next) => {
  try { res.status(201).json({ session: toSessionSummary(store.createSession(null)) }); } catch (error) { next(error); }
});
app.get('/api/projects', (_req, res) => res.json({ projects: store.listProjects() }));
app.get('/api/runs', (_req, res) => res.json({ runs: runs.listRunning() }));

app.post('/api/projects', async (req, res, next) => {
  try {
    const requestedPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    if (!path.isAbsolute(requestedPath)) {
      res.status(400).json({ error: '请输入本地目录的绝对路径' });
      return;
    }
    const realPath = await fs.promises.realpath(requestedPath);
    const stat = await fs.promises.stat(realPath);
    if (!stat.isDirectory()) {
      res.status(400).json({ error: '所选路径不是目录' });
      return;
    }
    const name = req.body?.name === undefined ? undefined : projectPreferences({ name: req.body.name }).name;
    const project = store.importProject(realPath, name);
    await synchronizeSessions();
    res.status(201).json({ project });
  } catch (error) {
    next(error);
  }
});

app.post('/api/projects/refresh', async (_req, res, next) => {
  try {
    res.json({ count: await synchronizeSessions(), projects: store.listProjects() });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/projects/:projectId', (req, res, next) => {
  try {
    if (!store.getProject(req.params.projectId)) { res.status(404).json({ error: '项目不存在或已移除' }); return; }
    const preferences = projectPreferences(req.body);
    res.json({ project: store.updateProject(req.params.projectId, preferences), projects: store.listProjects() });
  } catch (error) { next(error); }
});

app.delete('/api/projects/:projectId', async (req, res, next) => {
  try {
    const project = store.getProject(req.params.projectId);
    if (!project) { res.status(404).json({ error: '项目不存在或已移除' }); return; }
    if (store.listSessions(project.id).some(session => runs.isBusy(session.id))) {
      res.status(409).json({ error: '项目中仍有任务运行或会话处理中，请先停止任务再移除项目' });
      return;
    }
    const sessions = store.listSessions(project.id);
    store.archiveProject(project.id);
    await Promise.all(sessions.map(session => runtime.releaseSession(session.id)));
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.get('/api/projects/:projectId/sessions', (req, res) => {
  if (!store.getProject(req.params.projectId)) { res.status(404).json({ error: '项目不存在或已移除' }); return; }
  res.json({ sessions: store.listSessions(req.params.projectId).map(toSessionSummary) });
});

app.get('/api/projects/:projectId/files', async (req, res, next) => {
  try {
    const project = store.getProject(req.params.projectId);
    if (!project) { res.status(404).json({ error: '项目不存在或已移除' }); return; }
    if (req.query.q !== undefined && typeof req.query.q !== 'string') throw new Error('文件搜索参数无效');
    res.json(await projectFiles.search(project.path, req.query.q as string || ''));
  } catch (error) { next(error); }
});

app.get('/api/projects/:projectId/commands', async (req, res, next) => {
  try {
    const project = store.getProject(req.params.projectId);
    if (!project) { res.status(404).json({ error: '项目不存在或已移除' }); return; }
    if (typeof req.query.profile !== 'string') throw new Error('请选择模型');
    const profile = configuration.prepare(req.query.profile);
    res.json(await commandCatalog.load(commandCatalogKey(project.id, req.query.profile, profile.engine, profile.env, profile.connection), signal => discoverCommands(project.path, profile, signal)));
  } catch (error) { next(error); }
});

app.post('/api/projects/:projectId/sessions', (req, res, next) => {
  try {
    if (!store.getProject(req.params.projectId)) { res.status(404).json({ error: '项目不存在或已移除' }); return; }
    const preferences = sessionPreferences(req.body);
    const session = store.createSession(req.params.projectId, { title: preferences.title });
    res.status(201).json({ session: toSessionSummary(session) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/sessions', (_req, res) => {
  const sessions = store.listAllSessions().map(session => ({ ...toSessionSummary(session), projectName: session.projectName }));
  res.json({ sessions });
});

app.get('/api/sessions/:sessionId/run', (req, res) => {
  const session = store.getSession(req.params.sessionId);
  if (!session) { res.status(404).json({ error: '会话不存在或所在项目已移除' }); return; }
  res.json({ session: toSessionSummary(session), run: runs.snapshot(session.id) });
});

app.get('/api/prompt-history', (_req, res, next) => {
  const restorable = new Set(store.listAllSessions().filter(session => session.jsonlPath).map(session => session.id));
  readPromptHistory(restorable, store.listHiddenSessionIds(), store.listArchivedProjectPaths()).then(history => res.json({ history })).catch(next);
});

app.get('/api/sessions/:sessionId/messages', async (req, res, next) => {
  try {
    const session = store.getSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
    const limit = Math.min(200, Math.max(20, Math.floor(Number(req.query.limit) || 100)));
    const before = typeof req.query.before === 'string' ? req.query.before : undefined;
    const page = session.engine === 'antigravity' || session.engine === 'codex' ? await new AgentHistory(session.id).page(limit, offset, before) : session.jsonlPath && fs.existsSync(session.jsonlPath)
      ? await readSessionMessagesPage(session.jsonlPath, session.id, limit, offset, before)
      : { messages: [], total: 0, hasMore: false, offset: 0 };
    res.json({ ...page, messages: attachments.decorateMessages(session.id, page.messages), run: runs.snapshot(session.id) });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/sessions/:sessionId', (req, res, next) => {
  try {
    const current = store.getSession(req.params.sessionId);
    if (!current) { res.status(404).json({ error: '会话不存在或所在项目已移除' }); return; }
    const { confirmFullAccess, ...preferences } = sessionPreferences(req.body);
    if (preferences.lastProfile !== undefined) {
      configuration.prepare(preferences.lastProfile);
      configuration.resolve(current, { profile: preferences.lastProfile });
    }
    if (preferences.lastPermissionMode !== undefined && preferences.lastPermissionMode !== null) {
      if (current.scope === 'daily') throw new Error('日常会话仅支持无工具问答');
      configuration.resolve(current, { permissionMode: preferences.lastPermissionMode, confirmFullAccess });
    }
    const session = store.updateSession(req.params.sessionId, preferences);
    res.json({ session: toSessionSummary(session) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/sessions/:sessionId/fork', async (req, res, next) => {
  let release: (() => void) | undefined;
  try {
    const source = store.getSession(req.params.sessionId);
    if (!source) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (source.engine === 'antigravity') { res.status(409).json({ error: 'Antigravity 暂不支持原生会话分支，请新建对话；不会伪造上下文' }); return; }
    if (runs.isBusy(source.id)) {
      res.status(409).json({ error: '当前会话正在运行或处理中，请稍后再 Fork' });
      return;
    }
    if (source.engine === 'codex') {
      release = runs.reserveIdleSession(source.id);
      const title = `${source.title} · 分支`;
      const session = await runtime.forkCodexSession(source, title);
      res.status(201).json({ session: toSessionSummary(session) });
      return;
    }
    if (!source.jsonlPath) {
      res.status(409).json({ error: '这个会话还没有可 Fork 的正文' });
      return;
    }
    release = runs.reserveIdleSession(source.id);
    const title = `${source.title} · 分支`;
    const forked = await forkClaudeSession(source.id, { dir: source.projectPath, title });
    const jsonlPath = await findSessionTranscript(forked.sessionId);
    if (!jsonlPath) throw new Error('Fork 已完成，但未找到新的会话文件');
    const now = new Date().toISOString();
    if (source.scope === 'daily') { store.createSession(null, { title }, forked.sessionId, source.projectPath); store.setTranscriptPath(forked.sessionId, jsonlPath); }
    else store.upsertDiscoveredSession({ id: forked.sessionId, projectPath: source.projectPath, title, jsonlPath, createdAt: now, updatedAt: now });
    const session = store.updateSession(forked.sessionId, {
      title,
      ...(source.lastProfile ? { lastProfile: source.lastProfile } : {}),
    });
    res.status(201).json({ session: toSessionSummary(session) });
  } catch (error) {
    next(error);
  } finally {
    release?.();
  }
});

app.delete('/api/sessions/:sessionId', async (req, res, next) => {
  let release: (() => void) | undefined;
  try {
    const sessionId = req.params.sessionId;
    if (runs.isBusy(sessionId)) {
      res.status(409).json({ error: '当前会话正在运行或处理中，请稍后再删除' });
      return;
    }
    release = runs.reserveIdleSession(sessionId);
    const session = store.getSession(sessionId);
    await runtime.releaseSession(sessionId);
    if (session?.engine === 'antigravity' || session?.engine === 'codex') await fs.promises.rm(agentDirectory(sessionId), { recursive: true, force: true });
    attachments.removeSession(sessionId);
    if (session?.jsonlPath) {
      const root = path.resolve(config.claudeConfigDir, 'projects');
      const transcriptPath = path.resolve(session.jsonlPath);
      if (path.basename(transcriptPath) !== `${sessionId}.jsonl` || !transcriptPath.startsWith(`${root}${path.sep}`)) {
        res.status(400).json({ error: '会话文件路径不安全，已取消删除' });
        return;
      }
      const stat = await fs.promises.lstat(transcriptPath).catch(() => null);
      if (stat?.isSymbolicLink()) {
        res.status(400).json({ error: '不会删除符号链接指向的会话文件' });
        return;
      }
      if (stat) {
        const [realRoot, realTranscript] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(transcriptPath)]);
        if (!realTranscript.startsWith(`${realRoot}${path.sep}`)) {
          res.status(400).json({ error: '会话文件位于 Claude 项目目录之外，已取消删除' });
          return;
        }
        await fs.promises.unlink(transcriptPath);
      }
    }
    store.deleteSession(sessionId);
    runs.forget(sessionId);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  } finally {
    release?.();
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({ code: 'API_ROUTE_NOT_FOUND', error: '接口不存在，请确认前后端版本一致并重启后端。' });
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof SyntaxError ? '请求 JSON 格式无效' : error instanceof Error ? error.message : String(error);
  res.status(400).json({ error: message });
});

const distDirectory = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDirectory)) {
  app.use(express.static(distDirectory));
  app.get('*', (_req, res) => res.sendFile(path.join(distDirectory, 'index.html')));
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on('upgrade', (request, socket, head) => {
  const pathname = (request.url || '/').split('?', 1)[0];
  if (pathname !== '/ws' || !isAllowedHost(request.headers.host) || !isAllowedOrigin(request.headers.origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  try {
    if (!auth.status(request.headers.cookie).authenticated) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
  } catch {
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws, request));
});

const sendFrame = (socket: WebSocket, frame: ServerFrame): void => {
  if (socket.readyState === WebSocket.OPEN && socketAuthorized(socket)) socket.send(JSON.stringify(frame));
};

runs.subscribe(event => {
  for (const socket of sockets) sendFrame(socket, { type: 'event', event });
});

wss.on('connection', (socket, request) => {
  socketCookies.set(socket, request.headers.cookie);
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  socket.on('message', async data => {
    if (!socketAuthorized(socket)) return;
    let requestId: string | undefined;
    try {
      const raw: unknown = JSON.parse(String(data));
      if (raw && typeof raw === 'object' && 'requestId' in raw && typeof raw.requestId === 'string') requestId = raw.requestId.slice(0, 200);
      const command = parseCommand(raw);
      if (command.type === 'chat.send') {
        runtime.execute(command);
        sendFrame(socket, { type: 'chat.accepted', requestId: command.requestId, session: toSessionSummary(store.getSession(command.sessionId)!) });
      } else if (command.type === 'chat.abort') {
        await runtime.abort(command.sessionId);
      } else if (command.type === 'permission.respond') {
        const responded = runtime.respondPermission(command.sessionId, command.requestId, {
          allow: command.allow,
          updatedInput: command.updatedInput,
          message: command.message,
        });
        if (!responded) throw new Error('确认请求已失效，请重新加载会话');
      } else if (command.type === 'chat.subscribe') {
        if (!store.getSession(command.sessionId)) throw new Error('会话不存在或所在项目已移除');
        const replay = runs.replay(command.sessionId, command.lastSeq);
        if (replay.needsReset) {
          sendFrame(socket, { type: 'subscription.reset', sessionId: command.sessionId, reason: '事件缓冲已溢出，请重新加载历史' });
        } else {
          sendFrame(socket, { type: 'subscription.current', sessionId: command.sessionId, run: runs.snapshot(command.sessionId) });
          for (const event of replay.events) sendFrame(socket, { type: 'event', event, replay: true });
        }
      }
    } catch (error) {
      sendFrame(socket, { type: 'error', message: error instanceof Error ? error.message : String(error), requestId });
    }
  });
});

await synchronizeSessions().catch(error => console.error('启动时历史不可用，保留已有状态：', error instanceof Error ? error.message : String(error)));
const storageSweep = setInterval(() => { void synchronizeSessions().catch(error => console.error('会话同步失败，未清理状态：', error instanceof Error ? error.message : String(error))); }, 60_000);
storageSweep.unref();
server.listen(config.port, config.host, () => {
  console.log(`Arvin UI server: ${config.listenOrigin}`);
  if (config.remoteAccess && !config.publicOrigin) console.warn('已启用非本机 HTTP 监听及强制 Token 登录；仅用于可信内网/VPN，公网请使用 HTTPS 反向代理。');
  if (process.connected) process.send?.({ type: 'arvinui:ready' }, () => {});
});

const shutdown = async (): Promise<void> => {
  clearInterval(authSweep);
  clearInterval(storageSweep);
  await commandCatalog.shutdown();
  await runtime.shutdown();
  for (const socket of sockets) socket.close(1001, 'Server shutting down');
  wss.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
