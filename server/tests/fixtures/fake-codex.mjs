#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';

const root = process.env.CODEX_HOME;
fs.mkdirSync(root, { recursive: true });
const record = value => fs.appendFileSync(path.join(root, 'requests.jsonl'), JSON.stringify(value) + '\n');
record({ launch: process.pid, args: process.argv.slice(2), inheritedThread: Boolean(process.env.CODEX_THREAD_ID), gatewayKey: Boolean(process.env.ARVIN_CODEX_API_KEY) });
const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => write({ id, result });
let threadId;
let activeTurn;
let timer;
const pending = new Map();
const event = (method, params = {}) => write({ method, params: { threadId, turnId: activeTurn, ...params } });
const item = (method, value) => event(method, { item: value });
const end = (status = 'completed', error) => { clearInterval(timer); event('turn/completed', { turn: { id: activeTurn, status, ...(error ? { error: { message: error } } : {}) } }); };
const answer = text => {
  const id = randomUUID();
  item('item/started', { id, type: 'agentMessage', text: '' });
  event('item/agentMessage/delta', { itemId: id, delta: text.slice(0, 3) });
  event('item/agentMessage/delta', { itemId: id, delta: text.slice(3) });
  item('item/completed', { id, type: 'agentMessage', text });
};
const ask = (method, params, callback) => {
  const id = randomUUID();
  pending.set(id, callback);
  write({ id, method, params: { threadId, turnId: activeTurn, itemId: 'tool-1', ...params } });
};

readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  record(message);
  const { id, method, params = {} } = message;
  if (!method) { const callback = pending.get(id); pending.delete(id); callback?.(message); return; }
  if (method === 'initialize') { reply(id, { userAgent: 'codex-fixture/1' }); return; }
  if (method === 'initialized') return;
  if (method === 'account/read') { reply(id, { requiresOpenaiAuth: true, account: { type: 'apiKey' } }); return; }
  if (method === 'thread/start' || method === 'thread/resume') {
    if (params.threadId === 'missing-thread') { write({ id, error: { code: -32600, message: 'thread not found' } }); return; }
    threadId = params.threadId || randomUUID();
    reply(id, { thread: { id: threadId }, model: params.model === 'mismatch-model' ? 'another-model' : params.model || 'configured-model' });
    return;
  }
  if (method === 'thread/fork') {
    const sourceThreadId = params.threadId;
    threadId = randomUUID();
    reply(id, { thread: { id: threadId, sessionId: sourceThreadId, forkedFromId: sourceThreadId }, model: params.model || 'configured-model' });
    return;
  }
  if (method === 'turn/interrupt') { reply(id, {}); end('interrupted'); return; }
  if (method !== 'turn/start') { write({ id, error: { code: -32601, message: 'unknown method' } }); return; }
  activeTurn = randomUUID();
  const text = params.input[0].text;
  event('turn/started', { turn: { id: activeTurn, status: 'inProgress' } });
  if (text === 'early') { answer('Early result'); end(); reply(id, { turn: { id: activeTurn } }); return; }
  reply(id, { turn: { id: activeTurn, status: 'inProgress' } });
  if (text === 'exit') { process.exit(9); }
  if (text === 'failure') { end('failed', 'Fixture model failed'); return; }
  if (text === 'secret-error') { end('failed', `secret ${process.env.ARVIN_CODEX_API_KEY}`); return; }
  if (text === 'unknown-status') { end('unexpected'); return; }
  if (text === 'wait' || text === 'progress-wait') {
    item('item/started', { id: 'tool-1', type: 'commandExecution', command: 'sleep 100', status: 'inProgress' });
    if (text === 'progress-wait') timer = setInterval(() => event('thread/tokenUsage/updated', { tokenUsage: {} }), 40);
    return;
  }
  if (text === 'approval' || text === 'edit' || text === 'permissions') {
    ask(text === 'approval' ? 'item/commandExecution/requestApproval' : text === 'edit' ? 'item/fileChange/requestApproval' : 'item/permissions/requestApproval', { command: 'echo safe', reason: 'Fixture permission', permissions: { network: { enabled: true }, fileSystem: null } }, response => { answer(JSON.stringify(response.result)); end(); });
    return;
  }
  if (text === 'questions') {
    ask('item/tool/requestUserInput', { questions: [{ id: 'target', question: 'Which target?', header: 'Target', isSecret: false, options: [{ label: 'A', description: 'first' }] }] }, response => { answer(JSON.stringify(response.result)); end(); });
    return;
  }
  if (text === 'unknown-request') { ask('item/tool/unsupported', {}, response => { answer(JSON.stringify(response.error)); end(); }); return; }
  if (text === 'tools') {
    item('item/started', { id: 'reason', type: 'reasoning', summary: [] });
    event('item/reasoning/summaryTextDelta', { itemId: 'reason', delta: 'Checking the task' });
    item('item/completed', { id: 'reason', type: 'reasoning', summary: ['Checking the task'] });
    item('item/started', { id: 'tool-1', type: 'commandExecution', command: 'echo safe', status: 'inProgress' });
    event('item/commandExecution/outputDelta', { itemId: 'tool-1', delta: 'safe\n' });
    item('item/completed', { id: 'tool-1', type: 'commandExecution', command: 'echo safe', status: 'completed', aggregatedOutput: 'safe\n', exitCode: 0 });
    item('item/completed', { id: 'patch-1', type: 'fileChange', changes: [{ path: 'example.txt', diff: '+hello' }], status: 'completed' });
  }
  answer(`Codex: ${text}`);
  end();
});
