import { describe, expect, it } from 'vitest';
import { fromOpenAI, limitAntigravityTools, OpenAIStream, toOpenAI, UnsupportedGeminiToolError } from '../gemini-protocol.js';
import { readSse } from '../gemini-bridge.js';

describe('Gemini and OpenAI compatibility', () => {
  it('excludes only the unavailable native search declaration and keeps history and other tools intact', () => {
    const converted = toOpenAI({
      systemInstruction: { parts: [{ text: 'original instructions' }] },
      contents: [{ role: 'model', parts: [{ functionCall: { id: 'search-call', name: 'search_web', args: { query: 'history' } } }] }, { role: 'user', parts: [{ functionResponse: { id: 'search-call', name: 'search_web', response: { error: 'search unavailable' } } }] }],
      tools: [{ functionDeclarations: [{ name: 'search_web' }, { name: 'read_file' }, { name: 'run_command' }, { name: 'mcp_search' }] }],
    }, 'model', true);
    const original = structuredClone(converted);
    const result = limitAntigravityTools(converted);
    expect(result.tools.map((tool: any) => tool.function.name)).toEqual(['read_file', 'run_command', 'mcp_search']);
    expect(result.messages[0].content).toContain('original instructions');
    expect(result.messages[0].content).toContain('Do not call search_web or claim to have searched');
    expect(result.messages.slice(1)).toEqual(converted.messages.slice(1));
    expect(converted).toEqual(original);
  });

  it('does not leave an impossible tool choice or an empty tool list after capability filtering', () => {
    const search = { type: 'function', function: { name: 'search_web' } };
    for (const toolChoice of ['auto', 'required', search]) {
      const result = limitAntigravityTools({ messages: [], tools: [search], tool_choice: toolChoice });
      expect(result).not.toHaveProperty('tools');
      expect(result).not.toHaveProperty('tool_choice');
      expect(result.messages[0]).toMatchObject({ role: 'system' });
    }
    expect(limitAntigravityTools({ messages: [], tools: [search, { type: 'function', function: { name: 'read_file' } }], tool_choice: search }).tool_choice).toBe('auto');
    const noSearch = { messages: [], tools: [{ type: 'function', function: { name: 'read_file' } }] };
    expect(limitAntigravityTools(noSearch)).toBe(noSearch);
  });

  it('identifies built-in tools before generation conversion and never silently strips mixed declarations', () => {
    for (const tool of [{ googleSearch: {} }, { google_search: {} }, { urlContext: {} }, { codeExecution: {} }, { functionDeclarations: [{ name: 'read_file' }], googleSearch: {} }]) {
      expect(() => toOpenAI({ contents: [], tools: [tool], generationConfig: { topK: 40 } }, 'model', false)).toThrow(UnsupportedGeminiToolError);
    }
  });

  it('preserves signed parallel tools across a complete multi-turn round trip', () => {
    const response = fromOpenAI({ choices: [{ message: { content: 'Checking', tool_calls: [
      { id: 'first', function: { name: 'read_file', arguments: '{"path":"a"}' }, extra_content: { google: { thought_signature: 'signed-original' } } },
      { id: 'second', function: { name: 'read_file', arguments: '{"path":"b"}' } },
    ] }, finish_reason: 'tool_calls' }] });
    expect(response.candidates[0].content.parts[1].thoughtSignature).toBe('signed-original');
    expect(response.candidates[0].content.parts[2]).not.toHaveProperty('thoughtSignature');
    const converted = toOpenAI({ contents: [
      { role: 'user', parts: [{ text: 'read both' }] }, response.candidates[0].content,
      { role: 'user', parts: [{ functionResponse: { id: 'second', name: 'read_file', response: { text: 'b' } } }, { functionResponse: { id: 'first', name: 'read_file', response: { text: 'a' } } }] },
    ] }, 'ep-model-two', true);
    expect(converted.model).toBe('ep-model-two');
    expect(converted.messages[1].tool_calls[0].extra_content.google.thought_signature).toBe('signed-original');
    expect(converted.messages[2]).toMatchObject({ role: 'tool', tool_call_id: 'second' });
    expect(converted.messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'first' });
  });

  it('matches function results by name when the Gemini client omits IDs', () => {
    const body = { contents: [{ role: 'model', parts: [{ functionCall: { name: 'read', args: { path: 'a' } }, thoughtSignature: 'signature-a' }, { functionCall: { name: 'read', args: { path: 'b' } } }] }, { role: 'user', parts: [{ functionResponse: { name: 'read', response: { text: 'a' } } }, { functionResponse: { name: 'read', response: { text: 'b' } } }] }] };
    const result = toOpenAI(body, 'model', false);
    expect(result.messages[0].tool_calls[0].id).not.toBe(result.messages[0].tool_calls[1].id);
    expect(result.messages[1].tool_call_id).toBe(result.messages[0].tool_calls[0].id);
    expect(result.messages[2].tool_call_id).toBe(result.messages[0].tool_calls[1].id);
    expect(toOpenAI(body, 'model', false)).toEqual(result);
  });

  it('retains signed thinking text rather than silently discarding reasoning context', () => {
    const converted = toOpenAI({ contents: [{ role: 'model', parts: [{ text: 'thinking fragment', thought: true, thoughtSignature: 'real-thought-signature' }, { text: 'answer' }] }] }, 'model', false);
    expect(converted.messages[0]).toMatchObject({ content: 'answer', reasoning_content: 'thinking fragment', extra_content: { google: { thought_signature: 'real-thought-signature' } } });
  });

  it('buffers fragmented tool arguments and signatures until the stream is complete', () => {
    const stream = new OpenAIStream();
    expect(stream.push({ choices: [{ delta: { content: 'Hello' } }] })[0].candidates[0].content.parts).toEqual([{ text: 'Hello' }]);
    expect(stream.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tool', function: { name: 'read', arguments: '{"path":' } }] } }] })).toEqual([]);
    stream.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"file"}' }, extra_content: { google: { thought_signature: 'late-signature' } } }] } }] });
    stream.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 7, total_tokens: 10 } });
    expect(stream.finish()).toMatchObject({ candidates: [{ finishReason: 'STOP', content: { parts: [{ functionCall: { id: 'tool', name: 'read', args: { path: 'file' } }, thoughtSignature: 'late-signature' }] } }], usageMetadata: { totalTokenCount: 10 } });
  });

  it('maps tools and generation settings without inventing model names', () => {
    const result = toOpenAI({ systemInstruction: { parts: [{ text: 'system' }] }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }], tools: [{ functionDeclarations: [{ name: 'read', parameters: { type: 'OBJECT', properties: { path: { type: 'STRING' } }, required: ['path'] } }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 500 }, toolConfig: { functionCallingConfig: { mode: 'ANY' } } }, 'ep-any-model', false);
    expect(result).toMatchObject({ model: 'ep-any-model', temperature: 0.2, max_tokens: 500, tool_choice: 'required', tools: [{ function: { parameters: { type: 'object', properties: { path: { type: 'string' } } } } }] });
  });

  it('rejects unsupported content and unmatched tools instead of silently losing context', () => {
    expect(() => toOpenAI({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: 'data' } }] }] }, 'model', false)).toThrow('仅支持文本');
    expect(() => toOpenAI({ contents: [{ role: 'user', parts: [{ functionResponse: { name: 'missing' } }] }] }, 'model', false)).toThrow('无法匹配');
    expect(() => toOpenAI({ contents: [], safetySettings: [{ category: 'safety' }] }, 'model', false)).toThrow('安全策略');
    expect(() => new OpenAIStream().finish()).toThrow('中断');
  });

  it('uses provider-default reasoning for CLI default budgets without disabling Gemini thinking', () => {
    for (const thinkingBudget of [0, -1]) {
      const converted = toOpenAI({ contents: [], generationConfig: { thinkingConfig: { thinkingBudget, includeThoughts: false } } }, 'opaque-model-id', true);
      expect(converted).toEqual({ model: 'opaque-model-id', stream: true, messages: [] });
    }
    expect(() => toOpenAI({ contents: [], generationConfig: { thinkingConfig: { thinkingBudget: 8192 } } }, 'model', false)).toThrow('自定义 thinkingBudget');
  });

  it('parses split UTF-8, CRLF, comments, multiline data and final unterminated SSE', async () => {
    const bytes = new TextEncoder().encode(': ping\r\ndata: {"text":\r\ndata: "你好"}\r\n\r\ndata: [DONE]');
    const stream = new ReadableStream<Uint8Array>({ start(controller) { for (let index = 0; index < bytes.length; index += 2) controller.enqueue(bytes.slice(index, index + 2)); controller.close(); } });
    const received: string[] = [];
    await readSse(stream, async data => { received.push(data); });
    expect(JSON.parse(received[0])).toEqual({ text: '你好' });
    expect(received[1]).toBe('[DONE]');
  });
});
