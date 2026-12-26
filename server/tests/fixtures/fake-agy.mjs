#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const directory = process.argv[process.argv.indexOf('--gemini-dir') + 1];
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'launch.json'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), gateway: { url: process.env.AGY_LLM_GATEWAY_URL, protocol: process.env.AGY_LLM_GATEWAY_WIRE_PROTOCOL } }));
const log = path.join(directory, 'requests.jsonl');
const nativeId = 'fake-native-session';
const model = process.env.AGY_LLM_GATEWAY_MODELS;
const availableModel = model === 'ep-unlisted' ? 'catalogue-only-name' : model;
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const response = { models: { currentModelId: availableModel, availableModels: [{ modelId: availableModel, name: availableModel }] }, modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] } };
let pendingPrompt;
createInterface({ input: process.stdin }).on('line', async line => {
  const message = JSON.parse(line);
  fs.appendFileSync(log, JSON.stringify({ method: message.method, params: message.params, result: message.result }) + '\n');
  if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, agentInfo: { version: 'test-fixture' }, agentCapabilities: { loadSession: true } } });
  else if (message.method === 'session/new') {
    send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '检查代码', input: { hint: '<path>' } }, { name: 'login' }] } } });
    send({ id: message.id, result: { sessionId: nativeId, ...response } });
  }
  else if (message.method === 'session/load') {
    send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '检查代码', input: { hint: '<path>' } }] } } });
    send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed text should not duplicate' } } } });
    send({ id: message.id, result: response });
  } else if (message.method === 'session/set_model' || message.method === 'session/set_mode') send({ id: message.id, result: {} });
  else if (message.method === 'session/prompt') {
    const text = message.params.prompt[0].text;
    if (text.startsWith('/review')) {
      send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '命令执行完成' } } } });
      send({ id: message.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (text === 'wait') return;
    if (text === 'progress-wait') {
      setInterval(() => send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' } } }), 50);
      return;
    }
    if (text === 'openai-direct') {
      try {
        if (process.env.AGY_LLM_GATEWAY_WIRE_PROTOCOL !== 'openai') throw new Error('Expected direct OpenAI protocol');
        const upstream = await fetch(`${process.env.AGY_LLM_GATEWAY_URL}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.AGY_LLM_GATEWAY_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: text }] }) });
        if (!upstream.ok) throw new Error('Upstream rejected direct request');
        const body = await upstream.json();
        send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.choices[0].message.content } } } });
        send({ id: message.id, result: { stopReason: 'end_turn' } });
      } catch { send({ id: message.id, error: { code: -32000, message: 'Direct request failed' } }); }
      return;
    }
    if (process.argv.includes('--agent') && text !== 'daily-tool') {
      pendingPrompt = message.id;
      if (text === 'daily-permission') {
        send({ id: 'daily-permission', method: 'session/request_permission', params: { sessionId: nativeId, toolCall: { toolCallId: 'daily-read', title: 'Read' }, options: [{ optionId: 'yes', kind: 'allow_once' }] } });
      } else {
        send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Daily reply without tools' } } } });
        send({ id: message.id, result: { stopReason: 'end_turn' } });
      }
      return;
    }
    if (text === 'bridge-error') {
      try {
        await fetch(`${process.env.AGY_LLM_GATEWAY_URL}/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.AGY_LLM_GATEWAY_API_KEY}` }, body: JSON.stringify({ contents: [], generationConfig: { thinkingConfig: { thinkingBudget: 8192 } } }) });
      } catch {}
      return;
    }
    if (text === 'bridge-search') {
      try {
        const endpoint = `${process.env.AGY_LLM_GATEWAY_URL}/v1beta/models/${model}:generateContent`;
        const headers = { Authorization: `Bearer ${process.env.AGY_LLM_GATEWAY_API_KEY}`, 'Content-Type': 'application/json' };
        send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'tool_call', toolCallId: 'search-1', title: 'Search Web', status: 'pending' } } });
        const unavailable = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ contents: [], tools: [{ googleSearch: {} }] }) });
        const rejected = await unavailable.json();
        if (unavailable.status !== 400) throw new Error('Search must fail explicitly without terminating the agent');
        send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'search-1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: rejected.error.message } }] } } });
        const continued = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Continue without web search' }] }] }) });
        if (!continued.ok) throw new Error('Following model request failed');
        const body = await continued.json();
        send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: body.candidates[0].content.parts[0].text } } } });
        send({ id: message.id, result: { stopReason: 'end_turn' } });
      } catch { send({ id: message.id, error: { code: -32000, message: 'Search recovery failed' } }); }
      return;
    }
    if (text === 'bridge') {
      const contents = [{ role: 'user', parts: [{ text: 'call echo' }] }];
      const request = async () => {
        const result = await fetch(`${process.env.AGY_LLM_GATEWAY_URL}/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.AGY_LLM_GATEWAY_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ contents, generationConfig: { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } } }) });
        if (!result.ok) throw new Error('bridge rejected');
        return result.json();
      };
      try {
        const first = await request(); const content = first.candidates[0].content; contents.push(content);
        const call = content.parts.find(part => part.functionCall).functionCall;
        contents.push({ role: 'user', parts: [{ functionResponse: { id: call.id, name: call.name, response: { result: 'echo-result' } } }] });
        const second = await request();
        await fetch(`${process.env.AGY_LLM_GATEWAY_URL}/v1beta/models/title-model:generateContent`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.AGY_LLM_GATEWAY_API_KEY}` }, body: JSON.stringify({ contents: [] }) });
        send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: second.candidates[0].content.parts[0].text } } } });
        send({ id: message.id, result: { stopReason: 'end_turn' } });
      } catch { send({ id: message.id, error: { code: -32000, message: 'bridge failed' } }); }
      return;
    }
    pendingPrompt = message.id;
    send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Agent reply' } } } });
    send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read', rawInput: { file_path: '/tmp/example' }, status: 'pending' } } });
    send({ id: 'permission-one', method: 'session/request_permission', params: { sessionId: nativeId, toolCall: { toolCallId: 'read-1', title: 'Read', rawInput: { file_path: '/tmp/example' } }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  } else if (message.id === 'daily-permission') {
    send({ id: pendingPrompt, result: { stopReason: 'end_turn' } });
  } else if (message.id === 'permission-one') {
    const allowed = message.result?.outcome?.optionId === 'yes';
    send({ method: 'session/update', params: { sessionId: nativeId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: allowed ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: allowed ? 'file contents' : 'denied' } }] } } });
    send({ id: pendingPrompt, result: { stopReason: 'end_turn' } });
  } else if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'unsupported' } });
});
