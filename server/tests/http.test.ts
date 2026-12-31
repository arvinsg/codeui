import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { get } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModelProfile, Project, ProjectSearch, PromptHistoryItem, ServerFrame, SessionSummary, SettingsView } from '../../shared/types.js';

let directory = '';
let child: ChildProcess | undefined;
let origin = '';

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'arvin-http-tests-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const port = address.port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, HOME: directory, ARVINUI_HOST: '127.0.0.1', ARVINUI_PORT: String(port), ARVINUI_WEB_PORT: String(port), ARVINUI_HOME: directory, CLAUDE_CONFIG_DIR: path.join(directory, 'claude'), CLAUDE_CLI_PATH: path.join(directory, 'nonexistent-claude'), CODEX_CLI_PATH: path.resolve('server/tests/fixtures/fake-codex.mjs'), CODEX_HOME: path.join(directory, 'codex') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Test server startup timed out')), 10_000);
    child!.once('error', error => { clearTimeout(timer); reject(error); });
    child!.once('exit', code => { clearTimeout(timer); reject(new Error(`Test server exited: ${code}`)); });
    child!.stdout?.on('data', data => { if (String(data).includes('Arvin UI server:')) { clearTimeout(timer); resolve(); } });
  });
}, 15_000);

afterAll(async () => {
  if (child && child.exitCode === null) { const exit = once(child, 'exit'); child.kill('SIGTERM'); await exit; }
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('HTTP and WebSocket boundaries', () => {
  it('serves Codex history and export, preserves disconnected runs, and releases deleted sessions', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const projectDirectory = path.join(directory, 'codex-http-project');
    await mkdir(projectDirectory);
    const saved = await fetch(`${origin}/api/profiles`, { method: 'POST', headers, body: JSON.stringify({ name: 'HTTP Codex', engine: 'codex', env: {} }) });
    expect(saved.status).toBe(200);
    const checked = await fetch(`${origin}/api/profiles/HTTP%20Codex/check`, { method: 'POST', headers, body: '{}' });
    expect(await checked.json()).toMatchObject({ loadSession: true, message: expect.stringContaining('未发送模型请求') });
    const imported = await fetch(`${origin}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ path: projectDirectory }) }).then(response => response.json()) as { project: Project };
    const created = await fetch(`${origin}/api/projects/${imported.project.id}/sessions`, { method: 'POST', headers, body: '{}' }).then(response => response.json()) as { session: SessionSummary };
    let socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
    const frames: ServerFrame[] = [];
    socket.on('message', data => frames.push(JSON.parse(String(data)) as ServerFrame));
    await once(socket, 'open');
    try {
      socket.send(JSON.stringify({ type: 'chat.send', requestId: 'codex-http-wait', sessionId: created.session.id, text: 'wait', profile: 'HTTP Codex' }));
      await expect.poll(() => frames.some(frame => frame.type === 'event' && frame.event.type === 'message.start')).toBe(true);
      const closed = once(socket, 'close'); socket.close(); await closed;
      const status = await fetch(`${origin}/api/sessions/${created.session.id}/run`).then(response => response.json()) as { run: { isRunning: boolean } };
      expect(status.run.isRunning).toBe(true);
      socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
      socket.on('message', data => frames.push(JSON.parse(String(data)) as ServerFrame));
      await once(socket, 'open');
      socket.send(JSON.stringify({ type: 'chat.subscribe', sessionId: created.session.id, lastSeq: 0 }));
      await expect.poll(() => frames.some(frame => frame.type === 'subscription.current' && frame.run?.isRunning)).toBe(true);
      socket.send(JSON.stringify({ type: 'chat.abort', sessionId: created.session.id }));
      await expect.poll(() => frames.some(frame => frame.type === 'event' && frame.event.type === 'run.finished' && frame.event.payload.stopped)).toBe(true);
      socket.send(JSON.stringify({ type: 'chat.send', requestId: 'codex-http-follow-up', sessionId: created.session.id, text: 'tools', profile: 'HTTP Codex' }));
      await expect.poll(() => frames.some(frame => frame.type === 'event' && frame.event.type === 'run.finished' && frame.event.payload.success)).toBe(true);
      const history = await fetch(`${origin}/api/sessions/${created.session.id}/messages`).then(response => response.json()) as { messages: Array<{ role: string }> };
      expect(history.messages.filter((message: { role: string }) => message.role === 'user')).toHaveLength(2);
      expect(JSON.stringify(history)).toContain('Codex: tools');
      const exported = await fetch(`${origin}/api/sessions/${created.session.id}/export`);
      expect(exported.status).toBe(200);
      expect(await exported.text()).toContain('Codex: tools');
      const forkedResponse = await fetch(`${origin}/api/sessions/${created.session.id}/fork`, { method: 'POST', headers, body: '{}' });
      expect(forkedResponse.status).toBe(201);
      const forked = await forkedResponse.json() as { session: SessionSummary };
      expect(forked.session).toMatchObject({ engine: 'codex', title: 'wait · 分支', hasTranscript: true });
      const forkedHistory = await fetch(`${origin}/api/sessions/${forked.session.id}/messages`).then(response => response.json()) as { messages: Array<{ role: string }> };
      expect(forkedHistory.messages.filter(message => message.role === 'user').length).toBeGreaterThan(0);
      expect((await fetch(`${origin}/api/sessions/${created.session.id}`, { method: 'DELETE', headers })).status).toBe(200);
      expect((await fetch(`${origin}/api/sessions/${forked.session.id}`, { method: 'DELETE', headers })).status).toBe(200);
      await expect(readFile(path.join(directory, 'agents', created.session.id, 'messages.jsonl'))).rejects.toThrow();
    } finally {
      socket.close();
      await fetch(`${origin}/api/profiles/HTTP%20Codex`, { method: 'DELETE', headers, body: '{}' });
      await fetch(`${origin}/api/projects/${imported.project.id}`, { method: 'DELETE', headers });
    }
  });

  it('omits CLI task notices from served history and discovered titles without modifying the transcript', async () => {
    const id = randomUUID();
    const projectPath = path.join(directory, 'notification-project');
    const transcripts = path.join(directory, 'claude', 'projects', 'notification-project');
    const file = path.join(transcripts, `${id}.jsonl`);
    await mkdir(projectPath);
    await mkdir(transcripts, { recursive: true });
    const original = [
      { type: 'user', uuid: 'notice', sessionId: id, cwd: projectPath, message: { role: 'user', content: '<task-notification><task-id>__orphan_summary__:shell</task-id><status>stopped</status><summary>Background tasks stopped</summary></task-notification>' } },
      { type: 'user', uuid: 'human', sessionId: id, message: { role: 'user', content: '检查当前实现' } },
      { type: 'user', uuid: 'sourced-notice', sessionId: id, origin: { kind: 'task-notification' }, message: { role: 'user', content: 'Background tasks stopped' } },
      { type: 'assistant', uuid: 'answer', sessionId: id, message: { id: 'answer', role: 'assistant', content: [{ type: 'text', text: '已完成检查' }] } },
    ].map(record => JSON.stringify(record)).join('\n') + '\n';
    await writeFile(file, original);
    const refreshed = await fetch(origin + '/api/projects/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(refreshed.status).toBe(200);
    const listed = await fetch(origin + '/api/sessions').then(response => response.json()) as { sessions: SessionSummary[] };
    expect(listed.sessions.find(session => session.id === id)?.title).toBe('检查当前实现');
    const response = await fetch(origin + `/api/sessions/${id}/messages`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ total: 2, hasMore: false, offset: 2, messages: [{ id: 'human', role: 'user' }, { id: 'answer', role: 'assistant' }] });
    expect(await readFile(file, 'utf8')).toBe(original);
  });

  it.each(['GET', 'POST'])('unknown %s API routes return JSON rather than the SPA fallback', async method => {
    const response = await fetch(`${origin}/api/missing-route`, { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toMatchObject({ code: 'API_ROUTE_NOT_FOUND' });
  });

  it('reconciles externally removed transcripts without leaving growing state tombstones', async () => {
    const id = randomUUID();
    const projectPath = path.join(directory, 'expired-project');
    const transcripts = path.join(directory, 'claude', 'projects', 'expired-project');
    const file = path.join(transcripts, `${id}.jsonl`);
    await mkdir(projectPath);
    await mkdir(transcripts, { recursive: true });
    await writeFile(file, JSON.stringify({ type: 'user', sessionId: id, cwd: projectPath, message: { role: 'user', content: '过去的会话' } }) + '\n');
    const headers = { 'Content-Type': 'application/json' };
    await fetch(origin + '/api/projects/refresh', { method: 'POST', headers, body: '{}' });
    expect(await readFile(path.join(directory, 'state.json'), 'utf8')).toContain(id);
    await rm(file);
    await fetch(origin + '/api/projects/refresh', { method: 'POST', headers, body: '{}' });
    expect(await readFile(path.join(directory, 'state.json'), 'utf8')).not.toContain(id);
    const listed = await fetch(origin + '/api/sessions').then(response => response.json()) as { sessions: SessionSummary[] };
    expect(listed.sessions.some(session => session.id === id)).toBe(false);
    expect((await fetch(origin + `/api/sessions/${id}/run`)).status).toBe(404);
  });

  it('searches only registered project files and serves command discovery without creating sessions', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const projectPath = path.join(directory, 'input-project');
    await mkdir(path.join(projectPath, 'src'), { recursive: true });
    await writeFile(path.join(projectPath, 'src/main.ts'), 'export const value = 1;');
    await writeFile(path.join(projectPath, '.env'), 'private');
    const { project } = await fetch(origin + '/api/projects', { method: 'POST', headers, body: JSON.stringify({ path: projectPath }) }).then(response => response.json()) as { project: Project };
    const files = await fetch(origin + `/api/projects/${project.id}/files?q=src`).then(response => response.json()) as ProjectSearch;
    expect(files.entries).toEqual([{ path: 'src/', kind: 'directory' }, { path: 'src/main.ts', kind: 'file' }]);
    expect((await fetch(origin + `/api/projects/${project.id}/files?q=../`)).status).toBe(400);
    expect((await fetch(origin + '/api/projects/missing/files')).status).toBe(404);
    await fetch(origin + '/api/profiles', { method: 'POST', headers, body: JSON.stringify({ name: 'composer-profile', env: { ANTHROPIC_BASE_URL: 'https://unused.example' } }) });
    const before = await readFile(path.join(directory, 'state.json'), 'utf8');
    const executable = path.join(directory, 'nonexistent-claude');
    await writeFile(executable, await readFile('server/tests/fixtures/fake-claude-commands.mjs'), { mode: 0o700 });
    try {
      const response = await fetch(origin + `/api/projects/${project.id}/commands?profile=composer-profile`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ commands: [{ name: 'docx', description: 'Word documents', argumentHint: '<file>' }, { name: 'plugin:review', description: 'Plugin skill', argumentHint: '' }], discovered: true });
      const log = await readFile(path.join(directory, 'command-discovery.jsonl'), 'utf8');
      expect(log).toContain('--no-session-persistence');
      expect(log).not.toContain('"type":"user"');
      await fetch(origin + `/api/projects/${project.id}/commands?profile=composer-profile`);
      expect(await readFile(path.join(directory, 'command-discovery.jsonl'), 'utf8')).toBe(log);
      expect(await readFile(path.join(directory, 'state.json'), 'utf8')).toBe(before);
    } finally {
      await rm(executable);
      await fetch(origin + '/api/profiles/composer-profile', { method: 'DELETE', headers, body: '{}' });
    }
  });

  it('remembers model names, permits deletion and rejects persisted environment or permission overrides', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const projectPath = path.join(directory, 'configuration-project');
    await mkdir(projectPath);
    const { project } = await fetch(origin + '/api/projects', { method: 'POST', headers, body: JSON.stringify({ path: projectPath }) }).then(response => response.json()) as { project: Project };
    const payload = { name: 'HTTP 网关', env: { ANTHROPIC_BASE_URL: 'https://private-gateway.example', ANTHROPIC_API_KEY: 'http-private-key' } };
    const saveProfile = (input: unknown) => fetch(origin + '/api/profiles', { method: 'POST', headers, body: JSON.stringify(input) });
    expect((await saveProfile(payload)).status).toBe(200);
    const listed = await fetch(origin + '/api/profiles').then(response => response.text());
    expect(listed).toContain('ANTHROPIC_API_KEY');
    expect(listed).not.toMatch(/http-private-key|private-gateway\.example/);
    const defaults = { profile: payload.name, effort: 'high', permissionMode: 'bypassPermissions' };
    const saveDefaults = (input: unknown) => fetch(origin + '/api/settings/' + project.id, { method: 'PATCH', headers, body: JSON.stringify(input) });
    expect((await saveDefaults(defaults)).status).toBe(400);
    expect((await saveDefaults({ ...defaults, confirmFullAccess: true })).status).toBe(200);
    const { session } = await fetch(origin + '/api/projects/' + project.id + '/sessions', { method: 'POST', headers, body: '{}' }).then(response => response.json()) as { session: SessionSummary };
    expect(session).toMatchObject(defaults);
    expect(session).not.toHaveProperty('settingsMode');
    const patch = (input: unknown) => fetch(origin + '/api/sessions/' + session.id, { method: 'PATCH', headers, body: JSON.stringify(input) });
    expect((await saveProfile({ ...payload, name: '记忆模型' })).status).toBe(200);
    const remembered = await patch({ lastProfile: '记忆模型' }).then(response => response.json()) as { session: SessionSummary };
    expect(remembered.session).toMatchObject({ lastProfile: '记忆模型', profile: '记忆模型', updatedAt: session.updatedAt });
    expect((await patch({ lastProfile: '不存在' })).status).toBe(400);
    expect((await saveProfile({ previousName: '记忆模型', name: '记忆模型改名', env: {} })).status).toBe(200);
    const renamedMemory = await fetch(origin + '/api/sessions/' + session.id + '/run').then(response => response.json()) as { session: SessionSummary };
    expect(renamedMemory.session).toMatchObject({ lastProfile: '记忆模型改名', profile: '记忆模型改名', updatedAt: session.updatedAt });
    await fetch(origin + '/api/profiles/' + encodeURIComponent('记忆模型改名'), { method: 'DELETE', headers, body: '{}' });
    const fallback = await fetch(origin + '/api/sessions/' + session.id + '/run').then(response => response.json()) as { session: SessionSummary };
    expect(fallback.session.profile).toBe(payload.name);
    for (const input of [{ profile: payload.name }, { effort: 'low' }, { permissionMode: 'bypassPermissions', confirmFullAccess: true }, { settingsMode: 'inherit' }]) expect((await patch(input)).status).toBe(400);
    expect((await patch({ title: '保留标题', pinned: true })).status).toBe(200);
    const state = await readFile(path.join(directory, 'state.json'), 'utf8');
    expect(state).not.toMatch(/"profile"|"effort"|"permissionMode"|"settingsMode"/);
    expect((await saveProfile({ ...payload, previousName: payload.name, env: {} })).status).toBe(200);
    expect(await readFile(path.join(directory, 'config.json'), 'utf8')).toContain('http-private-key');
    const malformed = await fetch(origin + '/api/profiles', { method: 'POST', headers, body: '{"ANTHROPIC_API_KEY":"private-malformed-secret",broken}' });
    expect(await malformed.text()).not.toContain('private-malformed-secret');
    const transcriptDirectory = path.join(directory, 'claude', 'projects', 'configuration-project');
    await mkdir(transcriptDirectory, { recursive: true });
    const transcript = path.join(transcriptDirectory, session.id + '.jsonl');
    await writeFile(transcript, JSON.stringify({ type: 'user', sessionId: session.id, cwd: projectPath, message: { role: 'user', content: 'Existing context' } }) + '\n');
    await fetch(origin + '/api/projects/refresh', { method: 'POST', headers, body: '{}' });
    expect((await saveProfile({ ...payload, name: '替代 / 模型' })).status).toBe(200);
    const remove = (name: string, replacement?: string) => fetch(origin + '/api/profiles/' + encodeURIComponent(name), { method: 'DELETE', headers, body: JSON.stringify({ replacement }) });
    expect((await remove(payload.name)).status).toBe(400);
    expect((await remove(payload.name, '替代 / 模型')).status).toBe(200);
    const sessions = await fetch(origin + '/api/sessions').then(response => response.json()) as { sessions: SessionSummary[] };
    expect(sessions.sessions.find(item => item.id === session.id)).toMatchObject({ profile: '替代 / 模型', title: '保留标题', pinned: true, effort: 'high', permissionMode: 'bypassPermissions', hasTranscript: true });
    expect(await readFile(transcript, 'utf8')).toContain('Existing context');
    const renamed = await saveProfile({ previousName: '替代 / 模型', name: '新名字 / 工作', env: {} });
    expect(renamed.status).toBe(200);
    expect(await fetch(origin + '/api/settings/' + project.id).then(response => response.json())).toMatchObject({ settings: { profile: '新名字 / 工作' } });
    expect(await fetch(origin + '/api/storage').then(response => response.json())).toMatchObject({ configurationPath: path.join(directory, 'config.json'), statePath: path.join(directory, 'state.json'), agentDirectory: path.join(directory, 'agents') });
  });

  it('remembers confirmed session permissions, isolates other sessions and clears the override on request', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const projectPath = path.join(directory, 'permission-memory-project');
    await mkdir(projectPath);
    const { project } = await fetch(origin + '/api/projects', { method: 'POST', headers, body: JSON.stringify({ path: projectPath }) }).then(response => response.json()) as { project: Project };
    const { settings } = await fetch(origin + '/api/settings/' + project.id).then(response => response.json()) as { settings: SettingsView };
    expect((await fetch(origin + '/api/settings/' + project.id, { method: 'PATCH', headers, body: JSON.stringify({ ...settings, permissionMode: 'default' }) })).status).toBe(200);
    const create = () => fetch(origin + `/api/projects/${project.id}/sessions`, { method: 'POST', headers, body: '{}' }).then(response => response.json()) as Promise<{ session: SessionSummary }>;
    const { session } = await create();
    const { session: other } = await create();
    const patch = (input: unknown) => fetch(origin + `/api/sessions/${session.id}`, { method: 'PATCH', headers, body: JSON.stringify(input) });
    const configBefore = await readFile(path.join(directory, 'config.json'), 'utf8');
    expect((await patch({ lastPermissionMode: 'bypassPermissions' })).status).toBe(400);
    const remembered = await patch({ lastPermissionMode: 'bypassPermissions', confirmFullAccess: true }).then(response => response.json()) as { session: SessionSummary };
    expect(remembered.session).toMatchObject({ lastPermissionMode: 'bypassPermissions', permissionMode: 'bypassPermissions', defaultPermissionMode: 'default', updatedAt: session.updatedAt });
    expect((await patch({ lastPermissionMode: 'bypassPermissions' })).status).toBe(200);
    const listed = await fetch(origin + '/api/sessions').then(response => response.json()) as { sessions: SessionSummary[] };
    expect(listed.sessions.find(item => item.id === session.id)?.permissionMode).toBe('bypassPermissions');
    expect(listed.sessions.find(item => item.id === other.id)?.permissionMode).toBe('default');
    expect(await readFile(path.join(directory, 'config.json'), 'utf8')).toBe(configBefore);
    expect(await readFile(path.join(directory, 'state.json'), 'utf8')).not.toContain('confirmFullAccess');
    const inherited = await patch({ lastPermissionMode: null }).then(response => response.json()) as { session: SessionSummary };
    expect(inherited.session).toMatchObject({ permissionMode: 'default', updatedAt: session.updatedAt });
    expect(inherited.session).not.toHaveProperty('lastPermissionMode');
    expect((await patch({ lastPermissionMode: 'bypassPermissions' })).status).toBe(400);
  });

  it('creates daily sessions without fake projects and rejects permission escalation over HTTP and WebSocket', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const before = await fetch(`${origin}/api/projects`).then(response => response.json());
    const created = await fetch(`${origin}/api/daily/sessions`, { method: 'POST', headers, body: '{}' });
    expect(created.status).toBe(201);
    expect(created.headers.get('content-type')).toContain('application/json');
    const { session } = await created.json() as { session: SessionSummary };
    expect(session).toMatchObject({ projectId: null, scope: 'daily', permissionMode: 'default' });
    expect(session.projectPath).toBeUndefined();
    expect(await fetch(`${origin}/api/projects`).then(response => response.json())).toEqual(before);
    expect((await fetch(`${origin}/api/sessions/${session.id}`, { method: 'PATCH', headers, body: '{"permissionMode":"bypassPermissions","confirmFullAccess":true}' })).status).toBe(400);
    expect((await fetch(`${origin}/api/sessions/${session.id}`, { method: 'PATCH', headers, body: '{"lastPermissionMode":"bypassPermissions","confirmFullAccess":true}' })).status).toBe(400);
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
    const frames: ServerFrame[] = [];
    socket.on('message', data => frames.push(JSON.parse(String(data)) as ServerFrame));
    await once(socket, 'open');
    try {
      socket.send(JSON.stringify({ type: 'chat.send', requestId: 'daily-escalation', sessionId: session.id, text: 'Never launch CLI', effort: 'default', permissionMode: 'bypassPermissions', confirmFullAccess: true }));
      await expect.poll(() => frames.some(frame => frame.type === 'error' && frame.requestId === 'daily-escalation')).toBe(true);
      expect(frames.some(frame => frame.type === 'chat.accepted')).toBe(false);
    } finally { socket.close(); }
    expect((await fetch(`${origin}/api/sessions/${session.id}`, { method: 'PATCH', headers, body: '{"title":"日常疑问","pinned":true}' })).status).toBe(200);
    expect((await fetch(`${origin}/api/sessions/${session.id}`, { method: 'DELETE', headers })).status).toBe(200);
    expect((await fetch(`${origin}/api/sessions/${session.id}/run`)).status).toBe(404);
  });
  it('rejects remote origins, rebinding hosts, non-JSON mutations and invalid permission modes', async () => {
    expect((await fetch(`${origin}/api/projects`, { headers: { Origin: 'https://attacker.example' } })).status).toBe(403);
    const rebindingStatus = await new Promise<number | undefined>((resolve, reject) => {
      get(`${origin}/api/projects`, { headers: { Host: 'attacker.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
    });
    expect(rebindingStatus).toBe(403);
    expect((await fetch(`${origin}/api/projects`, { method: 'POST', body: 'path=/tmp' })).status).toBe(415);
    const imported = await fetch(`${origin}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: directory }) });
    expect(imported.status).toBe(201);
    const { project } = await imported.json() as { project: { id: string } };
    const invalid = await fetch(`${origin}/api/projects/${project.id}/sessions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ permissionMode: 'bypassPermissions' }) });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: '会话只保存标题、置顶和上次选择的模型与权限；推理强度不写入会话配置' });
  });

  it('rejects WebSocket handshakes from unrelated websites', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin: 'https://attacker.example' });
      socket.on('error', reject);
      socket.on('unexpected-response', (_request, response) => { response.resume(); resolve(response.statusCode); socket.terminate(); });
    });
    expect(status).toBe(403);
  });

  it('acknowledges accepted sends and reports unavailable CLI without leaving a running lock', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const imported = await fetch(`${origin}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ path: directory }) }).then(response => response.json()) as { project: { id: string } };
    const created = await fetch(`${origin}/api/projects/${imported.project.id}/sessions`, { method: 'POST', headers, body: '{}' }).then(response => response.json()) as { session: { id: string } };
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
    const frames: ServerFrame[] = [];
    socket.on('message', data => frames.push(JSON.parse(String(data)) as ServerFrame));
    await once(socket, 'open');
    try {
      socket.send(JSON.stringify({ type: 'chat.send', requestId: 'accepted-request', sessionId: created.session.id, text: 'Test a missing CLI without invoking any model' }));
      await expect.poll(() => frames.some(frame => frame.type === 'chat.accepted' && frame.requestId === 'accepted-request')).toBe(true);
      const status = await fetch(`${origin}/api/sessions/${created.session.id}/run`).then(response => response.json()) as { run: { requestId: string } };
      expect(status.run.requestId).toBe('accepted-request');
      expect(frames.some(frame => frame.type === 'event' && frame.event.type === 'run.started' && frame.event.payload.requestId === 'accepted-request')).toBe(true);
      await expect.poll(() => frames.some(frame => frame.type === 'event' && frame.event.type === 'run.finished' && !frame.event.payload.success)).toBe(true);
      expect(await fetch(`${origin}/api/runs`).then(response => response.json())).toEqual({ runs: [] });
      socket.send(JSON.stringify({ type: 'permission.respond', sessionId: created.session.id, requestId: 'bad-request', allow: 'false' }));
      await expect.poll(() => frames.some(frame => frame.type === 'error' && frame.requestId === 'bad-request')).toBe(true);
    } finally { socket.close(); }
  });

  it('archives entire projects without deleting files and restores pins only on explicit import', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const projectDirectory = path.join(directory, 'archivable');
    await mkdir(projectDirectory);
    const sourcePath = path.join(projectDirectory, 'source.txt');
    await writeFile(sourcePath, 'keep project code');
    const importProject = () => fetch(`${origin}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ path: projectDirectory }) }).then(response => response.json()) as Promise<{ project: Project }>;
    const { project } = await importProject();
    const sessionId = randomUUID();
    const transcriptDirectory = path.join(directory, 'claude', 'projects', 'archivable');
    await mkdir(transcriptDirectory, { recursive: true });
    const transcriptPath = path.join(transcriptDirectory, `${sessionId}.jsonl`);
    const transcript = JSON.stringify({ type: 'user', sessionId, cwd: project.path, uuid: 'prompt-id', timestamp: '2026-11-28T00:00:00Z', message: { role: 'user', content: 'Retain the conversation' } }) + '\n';
    await writeFile(transcriptPath, transcript);
    await writeFile(path.join(directory, 'claude', 'history.jsonl'), [
      { sessionId, project: project.path, display: 'Restorable prompt' },
      { sessionId: 'prompt-only', display: 'Missing project before known location' },
      { sessionId: 'prompt-only', project: `${project.path}/`, display: 'Archived prompt without a transcript' },
      { sessionId: 'prompt-only', display: 'Do not reappear without a path' },
      { sessionId: 'unrelated-prompt', project: '/unrelated', display: 'Visible prompt' },
    ].map(item => JSON.stringify(item)).join('\n'));
    const refresh = () => fetch(`${origin}/api/projects/refresh`, { method: 'POST', headers, body: '{}' });
    await refresh();
    expect((await fetch(`${origin}/api/projects/${project.id}`, { method: 'PATCH', headers, body: '{"pinned":"true"}' })).status).toBe(400);
    const pinProject = await fetch(`${origin}/api/projects/${project.id}`, { method: 'PATCH', headers, body: '{"pinned":true}' }).then(response => response.json()) as { project: Project; projects: Project[] };
    expect(pinProject.project.pinned).toBe(true);
    expect(pinProject.projects[0].id).toBe(project.id);
    const patchProject = (input: unknown, projectId = project.id) => fetch(`${origin}/api/projects/${projectId}`, { method: 'PATCH', headers, body: JSON.stringify(input) });
    const beforeRename = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
    const configuration = await readFile(path.join(directory, 'config.json'), 'utf8');
    const renamed = await patchProject({ name: '  自定义项目名称  ' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ project: { ...project, name: '自定义项目名称', pinned: true } });
    expect(JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'))).toEqual({ ...beforeRename, projects: beforeRename.projects.map((item: Project) => item.id === project.id ? { ...item, name: '自定义项目名称' } : item) });
    const afterRename = await readFile(path.join(directory, 'state.json'), 'utf8');
    for (const input of [{ name: '' }, { name: '   ' }, { name: null }, { name: '项'.repeat(101) }, { name: '多\n行' }, { name: '尝试改目录', path: '/other' }, {}]) expect((await patchProject(input)).status).toBe(400);
    expect((await patchProject({ name: '不存在' }, 'missing')).status).toBe(404);
    expect(await readFile(path.join(directory, 'state.json'), 'utf8')).toBe(afterRename);
    expect(await readFile(path.join(directory, 'config.json'), 'utf8')).toBe(configuration);
    await refresh();
    const renamedSessions = await fetch(`${origin}/api/sessions`).then(response => response.json()) as { sessions: SessionSummary[] };
    expect(renamedSessions.sessions.find(item => item.id === sessionId)?.projectName).toBe('自定义项目名称');
    const pinned = await fetch(`${origin}/api/sessions/${sessionId}`, { method: 'PATCH', headers, body: '{"pinned":true,"title":"Retain local title"}' }).then(response => response.json()) as { session: SessionSummary };
    expect(pinned.session.pinned).toBe(true);
    expect((await fetch(`${origin}/api/projects/${project.id}`, { method: 'DELETE', headers })).status).toBe(200);
    expect((await patchProject({ name: '已移除' })).status).toBe(404);
    await refresh();
    const allProjects = await fetch(`${origin}/api/projects`).then(response => response.json()) as { projects: Project[] };
    const allSessions = await fetch(`${origin}/api/sessions`).then(response => response.json()) as { sessions: SessionSummary[] };
    const prompts = await fetch(`${origin}/api/prompt-history`).then(response => response.json()) as { history: PromptHistoryItem[] };
    expect(allProjects.projects.some(item => item.id === project.id)).toBe(false);
    expect(allSessions.sessions.some(item => item.projectId === project.id)).toBe(false);
    expect(prompts.history.map(item => item.sessionId)).toEqual(['unrelated-prompt']);
    expect((await fetch(`${origin}/api/projects/${project.id}/sessions`)).status).toBe(404);
    expect((await fetch(`${origin}/api/projects/${project.id}/sessions`, { method: 'POST', headers, body: '{}' })).status).toBe(404);
    expect((await fetch(`${origin}/api/sessions/${sessionId}/messages`)).status).toBe(404);
    expect((await fetch(`${origin}/api/sessions/${sessionId}/run`)).status).toBe(404);
    expect((await fetch(`${origin}/api/sessions/${sessionId}`, { method: 'PATCH', headers, body: '{"pinned":false}' })).status).toBe(404);
    expect((await fetch(`${origin}/api/sessions/${sessionId}/fork`, { method: 'POST', headers, body: '{}' })).status).toBe(404);
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
    const frames: ServerFrame[] = [];
    socket.on('message', data => frames.push(JSON.parse(String(data)) as ServerFrame));
    await once(socket, 'open');
    try {
      socket.send(JSON.stringify({ type: 'chat.subscribe', sessionId, lastSeq: 0 }));
      await expect.poll(() => frames.some(frame => frame.type === 'error' && frame.message.includes('已移除'))).toBe(true);
    } finally { socket.close(); }
    expect(await readFile(sourcePath, 'utf8')).toBe('keep project code');
    expect(await readFile(transcriptPath, 'utf8')).toBe(transcript);
    expect((await importProject()).project).toMatchObject({ id: project.id, pinned: true, name: '自定义项目名称' });
    const restored = await fetch(`${origin}/api/projects/${project.id}/sessions`).then(response => response.json()) as { sessions: SessionSummary[] };
    expect(restored.sessions).toHaveLength(1);
    expect(restored.sessions[0]).toMatchObject({ id: sessionId, pinned: true, title: 'Retain local title', hasTranscript: true });
    const restoredPrompts = await fetch(`${origin}/api/prompt-history`).then(response => response.json()) as { history: PromptHistoryItem[] };
    expect(restoredPrompts.history.map(item => item.sessionId)).toContain('prompt-only');
  });

  it('rejects project removal while its CLI process is active', async () => {
    const executable = path.join(directory, 'nonexistent-claude');
    await writeFile(executable, '#!/bin/sh\nexec sleep 60\n', { mode: 0o700 });
    const headers = { 'Content-Type': 'application/json' };
    const imported = await fetch(`${origin}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ path: directory }) }).then(response => response.json()) as { project: Project };
    const created = await fetch(`${origin}/api/projects/${imported.project.id}/sessions`, { method: 'POST', headers, body: '{}' }).then(response => response.json()) as { session: SessionSummary };
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws', { origin });
    const frames: ServerFrame[] = [];
    socket.on('message', data => frames.push(JSON.parse(String(data)) as ServerFrame));
    await once(socket, 'open');
    try {
      socket.send(JSON.stringify({ type: 'chat.send', requestId: 'idle-fixture', sessionId: created.session.id, text: 'Use the idle local process fixture' }));
      await expect.poll(() => frames.some(frame => frame.type === 'chat.accepted')).toBe(true);
      const renamed = await fetch(`${origin}/api/projects/${imported.project.id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: '运行中的项目' }) });
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toMatchObject({ project: { ...imported.project, name: '运行中的项目' } });
      const active = await fetch(`${origin}/api/sessions/${created.session.id}/run`).then(response => response.json()) as { run: { isRunning: boolean } };
      expect(active.run.isRunning).toBe(true);
      const blocked = await fetch(`${origin}/api/projects/${imported.project.id}`, { method: 'DELETE', headers });
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toEqual({ error: '项目中仍有任务运行或会话处理中，请先停止任务再移除项目' });
      socket.send(JSON.stringify({ type: 'chat.abort', sessionId: created.session.id }));
      await expect.poll(async () => fetch(`${origin}/api/runs`).then(response => response.json())).toEqual({ runs: [] });
      expect((await fetch(`${origin}/api/projects/${imported.project.id}`, { method: 'DELETE', headers })).status).toBe(200);
    } finally { socket.close(); await rm(executable, { force: true }); }
  });
});
