import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DisplayMessage } from '../../shared/types.js';
import type { AppStore } from '../store.js';
import { RunRegistry } from '../run-registry.js';
import { MAX_EXPORT_SOURCE_BYTES } from '../../shared/session-export.js';

let directory: string;
let origin: string;
let server: Server;
let store: AppStore;
let agent: typeof import('../agent-history.js').AgentHistory;
let exporting: typeof import('../session-export.js');
const runs = new RunRegistry();
const controller = () => new AbortController();
const message = (id: string, text: string, role: 'user' | 'assistant' = 'assistant'): DisplayMessage => ({ id, sessionId: 'agent', role, createdAt: '', blocks: [{ id: `${id}:text`, kind: 'text', text }] });
const endpoint = (id: string) => `${origin}/api/sessions/${id}/export`;

async function claude(id: string, records: unknown[]) {
  const project = store.importProject(directory, '示例项目');
  const session = store.createSession(project.id, { title: '设计方案 / 讨论' }, id);
  const file = path.join(directory, 'claude', 'projects', 'example', `${id}.jsonl`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + '\n');
  store.setTranscriptPath(id, file);
  return { session: store.getSession(session.id)!, file };
}

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(tmpdir(), 'arvin-export-'));
  vi.stubEnv('ARVINUI_HOME', directory);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(directory, 'claude'));
  vi.stubEnv('ARVINUI_INSTANCE_NAME', 'test-instance');
  vi.resetModules();
  store = new (await import('../store.js')).AppStore();
  agent = (await import('../agent-history.js')).AgentHistory;
  exporting = await import('../session-export.js');
  const app = express();
  exporting.installSessionExport(app, store, runs);
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await fs.rm(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Markdown export', () => {
  it('exports all saved turns beyond the UI window in order without changing transcript or state', async () => {
    const records = Array.from({ length: 360 }, (_, index) => [
      { type: 'user', uuid: `user-${index}`, message: { role: 'user', content: `问题 ${index} 中文🦊` } },
      { type: 'assistant', uuid: `reply-${index}`, message: { id: `answer-${index}`, role: 'assistant', content: [{ type: 'thinking', thinking: 'private-thinking' }, { type: 'text', text: `答案 ${index}\n\n代码示例` }, { type: 'tool_use', id: `tool-${index}`, name: 'Read', input: { secret: 'private-tool-input' } }] } },
    ]).flat();
    const { file } = await claude('long', [
      { type: 'user', uuid: 'hidden', isMeta: true, message: { role: 'user', content: 'private-system-instruction' } },
      { type: 'user', uuid: 'task-notice', message: { role: 'user', content: '<task-notification><task-id>__orphan_summary__:shell</task-id><status>stopped</status><summary>private-task-notice</summary></task-notification>' } },
      { type: 'user', uuid: 'task-origin', origin: { kind: 'task-notification' }, message: { role: 'user', content: 'private-task-origin' } },
      ...records,
      { type: 'assistant', uuid: 'nested', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'private-subagent' }] } },
    ]);
    const before = await fs.readFile(file);
    const state = await fs.readFile(path.join(directory, 'state.json'));
    const response = await fetch(endpoint('long'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''");
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    expect(text.match(/^## \d+\./gm)).toHaveLength(720);
    expect(text).toContain('示例项目');
    expect(text).toContain('test-instance');
    expect(text.indexOf('问题 0 ')).toBeLessThan(text.indexOf('答案 0'));
    expect(text.indexOf('答案 0')).toBeLessThan(text.indexOf('问题 359 '));
    expect(text).toContain('答案 359');
    expect(text).not.toMatch(/private-thinking|private-tool-input|private-system-instruction|private-subagent|private-task|__orphan_summary/);
    expect(await fs.readFile(file)).toEqual(before);
    expect(await fs.readFile(path.join(directory, 'state.json'))).toEqual(state);
    expect(runs.isBusy('long')).toBe(false);
  });

  it('merges Claude assistant fragments, preserves Markdown and skips tools-only records', async () => {
    const text = '## 正文\n\n| 名称 | 值 |\n| --- | --- |\n| 中文 | 1 |\n\n```ts\nconst text = "~~~";\n```\n\n[链接](https://example.com)';
    await claude('fragments', [
      { type: 'assistant', uuid: 'part-1', message: { id: 'answer', role: 'assistant', content: [{ type: 'text', text }] } },
      { type: 'assistant', uuid: 'tools', message: { id: 'tools', role: 'assistant', content: [{ type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'secret-command' } }] } },
      { type: 'user', uuid: 'result', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'secret-result' }] } },
      { type: 'assistant', uuid: 'part-2', message: { id: 'answer', role: 'assistant', content: [{ type: 'text', text: '结论' }] } },
    ]);
    const output = await fetch(endpoint('fragments')).then(response => response.text());
    expect(output.match(/^## \d+\./gm)).toHaveLength(1);
    expect(output).toContain(text);
    expect(output).toContain('结论');
    expect(output).not.toContain('secret-');
  });

  it('exports daily Antigravity history with latest message replacements and no model lookup', async () => {
    store.createSession(null, { title: '日常提问', lastProfile: 'deleted-model' }, 'agent');
    store.bindEngine('agent', 'antigravity', 'cli-agent');
    const history = new agent('agent');
    history.append([message('user', '一个问题', 'user'), message('answer', 'partial')]);
    history.append([message('answer', '最终回答'), { ...message('thinking', ''), blocks: [{ id: 'thought', kind: 'thinking', text: 'private-thought' }] }]);
    const response = await fetch(endpoint('agent'));
    expect(response.status).toBe(200);
    const output = await response.text();
    expect(output).toContain('日常会话');
    expect(output.match(/^## \d+\./gm)).toHaveLength(2);
    expect(output).toContain('最终回答');
    expect(output).not.toMatch(/partial|private-thought|deleted-model/);
  });

  it('rejects unknown, cleaned, empty and actively running sessions rather than returning empty downloads', async () => {
    expect((await fetch(endpoint('unknown'))).status).toBe(404);
    const { file } = await claude('cleaned', []);
    await fs.unlink(file);
    expect((await fetch(endpoint('cleaned'))).status).toBe(404);
    await claude('empty', [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'only-thinking' }] } }]);
    expect((await fetch(endpoint('empty'))).status).toBe(422);
    const run = runs.start('empty');
    expect((await fetch(endpoint('empty'))).status).toBe(409);
    run.isRunning = false;
    runs.forget('empty');
    expect(runs.isBusy('cleaned')).toBe(false);
    expect(runs.isBusy('empty')).toBe(false);
  });

  it('rejects malformed rows, partial tails, oversized files and symlinks', async () => {
    const { file, session } = await claude('invalid', []);
    await fs.writeFile(file, '{partial');
    expect((await fetch(endpoint(session.id))).status).toBe(400);
    await fs.writeFile(file, '{malformed}\n');
    expect((await fetch(endpoint(session.id))).status).toBe(400);
    await fs.truncate(file, MAX_EXPORT_SOURCE_BYTES + 1);
    const large = await fetch(endpoint(session.id));
    expect(large.status).toBe(400);
    expect(await large.text()).toContain('128 MiB');
    await fs.unlink(file);
    const outside = path.join(directory, 'outside.jsonl');
    await fs.writeFile(outside, '{}\n');
    await fs.symlink(outside, file);
    const linked = await fetch(endpoint(session.id));
    expect(linked.status).toBe(400);
    expect(await linked.text()).toContain('不安全');
    expect(runs.isBusy(session.id)).toBe(false);
  });

  it('limits concurrent exports, locks only exporting sessions and releases them after cancellation', async () => {
    for (const id of ['slow-1', 'slow-2', 'slow-3']) { store.createSession(null, {}, id); store.bindEngine(id, 'antigravity', id); }
    vi.spyOn(agent.prototype, 'textMessages').mockImplementation(async function* (signal) {
      yield message('first', 'begin');
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const first = controller();
    const second = controller();
    await fetch(endpoint('slow-1'), { signal: first.signal });
    await fetch(endpoint('slow-2'), { signal: second.signal });
    expect(runs.isBusy('slow-1')).toBe(true);
    expect(() => runs.start('slow-1')).toThrow('导出');
    expect((await fetch(endpoint('slow-1'))).status).toBe(409);
    expect((await fetch(endpoint('slow-3'))).status).toBe(429);
    first.abort();
    second.abort();
    await vi.waitFor(() => { expect(runs.isBusy('slow-1')).toBe(false); expect(runs.isBusy('slow-2')).toBe(false); });
  });

  it('handles unavailable state as a JSON error without an unhandled async rejection', async () => {
    vi.spyOn(store, 'getSession').mockImplementationOnce(() => { throw new Error('测试状态不可用'); });
    const response = await fetch(endpoint('agent'));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '测试状态不可用' });
  });

  it('escapes metadata, limits UTF-8 filename length and closes unfinished code fences', () => {
    const filename = exporting.exportFilename('../标题\r\n"/\\<>:*?|' + '标题'.repeat(100), '实例'.repeat(100), new Date('2026-11-29T00:00:00Z'));
    expect(Buffer.byteLength(filename)).toBeLessThan(255);
    expect(filename).not.toMatch(/[\r\n"/\\<>:*?|]/);
    expect(filename).toMatch(/2026-11-29\.md$/);
    const output = exporting.markdownMessage({ ...message('answer', '```python\nprint(1)'), createdAt: 'invalid' }, 2);
    expect(output).toContain('print(1)\n```\n\n---');
    expect(output).not.toContain('Invalid Date');
    expect(exporting.markdownMessage(message('answer', '````md\n```js\n```\n````'), 1)).toContain('````md\n```js\n```\n````\n\n---');
  });
});
