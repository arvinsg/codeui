import { createHash } from 'node:crypto';
import type { AcpObject } from './acp-client.js';

const object = (value: unknown): AcpObject => value && typeof value === 'object' && !Array.isArray(value) ? value as AcpObject : {};
const array = (value: unknown): AcpObject[] => Array.isArray(value) ? value : [];
const signature = (value: AcpObject): string | undefined => typeof value.extra_content?.google?.thought_signature === 'string' ? value.extra_content.google.thought_signature : undefined;
const extra = (value: unknown) => typeof value === 'string' && value ? { extra_content: { google: { thought_signature: value } } } : {};
const schema = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(schema);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'propertyOrdering').map(([key, entry]) => [key, key === 'type' && typeof entry === 'string' ? entry.toLowerCase() : schema(entry)]));
};

export class UnsupportedGeminiToolError extends Error {
  constructor() {
    super('当前内置转换不支持 Gemini 原生内置工具（如 Google 搜索），本次工具未执行。请继续其他可用任务，不要声称工具已执行；需要此能力时请使用支持对应工具的 Gemini 原生网关');
    this.name = 'UnsupportedGeminiToolError';
  }
}

export function limitAntigravityTools(payload: AcpObject): AcpObject {
  if (!array(payload.tools).some(tool => tool.function?.name === 'search_web')) return payload;
  const tools = array(payload.tools).filter(tool => tool.function?.name !== 'search_web');
  const notice = 'Connection capability: search_web is unavailable because this OpenAI-compatible connection does not support Gemini Google Search grounding. Do not call search_web or claim to have searched the web. If current web sources are required, explain the limitation and ask for supplied sources or a gateway supporting native Gemini search. Continue other supported work when appropriate. Do not install or configure an alternative search service without user approval.';
  const messages = [...payload.messages];
  const systemIndex = messages.findIndex(message => message.role === 'system');
  if (systemIndex >= 0) messages[systemIndex] = { ...messages[systemIndex], content: `${messages[systemIndex].content || ''}\n\n${notice}` };
  else messages.unshift({ role: 'system', content: notice });
  const result: AcpObject = { ...payload, messages, tools };
  if (!tools.length) { delete result.tools; delete result.tool_choice; }
  else if (result.tool_choice?.function?.name === 'search_web') result.tool_choice = 'auto';
  return result;
}

export function toOpenAI(body: AcpObject, model: string, stream: boolean): AcpObject {
  if (array(body.tools).some(tool => !Array.isArray(tool.functionDeclarations) || Object.keys(tool).some(key => key !== 'functionDeclarations'))) throw new UnsupportedGeminiToolError();
  const messages: AcpObject[] = [];
  const pending: Array<{ id: string; name: string }> = [];
  const systemParts = array(body.systemInstruction?.parts);
  if (systemParts.some(part => typeof part.text !== 'string')) throw new Error('兼容模式仅支持文本系统指令');
  if (systemParts.length) messages.push({ role: 'system', content: systemParts.map(part => part.text).join('\n') });
  if (!Array.isArray(body.contents)) throw new Error('Gemini contents 无效');
  for (const [contentIndex, content] of body.contents.entries()) {
    const parts = array(content.parts);
    const assistant = content.role === 'model';
    const text: string[] = [];
    const reasoning: string[] = [];
    const calls: AcpObject[] = [];
    let textSignature: string | undefined;
    for (const [partIndex, part] of parts.entries()) {
      if (typeof part.text === 'string') {
        if (part.thought === true && assistant) reasoning.push(part.text);
        else text.push(part.text);
        if (part.thoughtSignature) {
          if (textSignature && textSignature !== part.thoughtSignature) throw new Error('兼容模式不支持多个文本签名，请使用 Gemini 原生网关');
          textSignature = part.thoughtSignature;
        }
      } else if (part.functionCall && assistant) {
        const call = object(part.functionCall);
        if (typeof call.name !== 'string' || !call.name) throw new Error('工具调用缺少名称');
        const id = typeof call.id === 'string' && call.id ? call.id : `call_${createHash('sha256').update(JSON.stringify([contentIndex, partIndex, call])).digest('hex').slice(0, 24)}`;
        pending.push({ id, name: call.name });
        calls.push({ id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) }, ...extra(part.thoughtSignature) });
      } else if (part.functionResponse && !assistant) {
        const result = object(part.functionResponse);
        const index = pending.findIndex(call => result.id ? call.id === result.id : call.name === result.name);
        if (index < 0) throw new Error('工具结果无法匹配原始调用，未伪造工具上下文');
        const [call] = pending.splice(index, 1);
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result.response ?? {}) });
      } else throw new Error('当前兼容模式仅支持文本与函数工具，请使用 Gemini 原生连接处理其他内容');
    }
    if (text.length || reasoning.length || calls.length) messages.push({ role: assistant ? 'assistant' : 'user', content: text.join('') || null, ...(reasoning.length ? { reasoning_content: reasoning.join('') } : {}), ...(calls.length ? { tool_calls: calls } : {}), ...extra(textSignature) });
  }
  const generation = object(body.generationConfig);
  if (generation.candidateCount && generation.candidateCount !== 1) throw new Error('兼容模式仅支持一个候选回复');
  if (generation.topK !== undefined) throw new Error('兼容模式不能转换 topK，请使用原生网关');
  if (array(body.safetySettings).length) throw new Error('兼容模式不能转换 Gemini 安全策略，请使用原生网关');
  if (generation.thinkingConfig?.thinkingBudget !== undefined && ![-1, 0].includes(generation.thinkingConfig.thinkingBudget)) throw new Error('兼容模式不能转换自定义 thinkingBudget，请使用默认推理强度或原生网关');
  const result: AcpObject = { model, stream, messages };
  for (const [source, target] of Object.entries({ temperature: 'temperature', topP: 'top_p', maxOutputTokens: 'max_tokens', stopSequences: 'stop' })) if (generation[source] !== undefined) result[target] = generation[source];
  if (generation.thinkingConfig?.thinkingLevel) result.reasoning_effort = String(generation.thinkingConfig.thinkingLevel).toLowerCase();
  if (generation.responseMimeType === 'application/json') result.response_format = generation.responseJsonSchema || generation.responseSchema
    ? { type: 'json_schema', json_schema: { name: 'response', schema: schema(generation.responseJsonSchema || generation.responseSchema) } } : { type: 'json_object' };
  const declarations: AcpObject[] = [];
  for (const tool of array(body.tools)) {
    for (const declaration of tool.functionDeclarations) declarations.push({ type: 'function', function: { name: declaration.name, ...(declaration.description ? { description: declaration.description } : {}), parameters: schema(declaration.parametersJsonSchema || declaration.parameters || { type: 'object', properties: {} }) } });
  }
  if (declarations.length) result.tools = declarations;
  const calling = object(body.toolConfig?.functionCallingConfig);
  if (calling.mode === 'NONE') result.tool_choice = 'none';
  else if (calling.mode === 'AUTO') result.tool_choice = 'auto';
  else if (calling.mode === 'ANY') {
    if (array(calling.allowedFunctionNames).length > 1) throw new Error('兼容模式不支持限制为多个指定函数');
    result.tool_choice = calling.allowedFunctionNames?.length === 1 ? { type: 'function', function: { name: calling.allowedFunctionNames[0] } } : 'required';
  }
  return result;
}

export function functionPart(call: AcpObject): AcpObject {
  const args = typeof call.function?.arguments === 'string' ? JSON.parse(call.function.arguments || '{}') : {};
  if (!args || typeof args !== 'object' || Array.isArray(args) || !call.function?.name) throw new Error('上游工具参数不是有效 JSON 对象');
  return { functionCall: { id: call.id, name: call.function.name, args }, ...(signature(call) ? { thoughtSignature: signature(call) } : {}) };
}

export function candidate(parts: AcpObject[], finishReason?: string, usage?: AcpObject): AcpObject {
  const mapped = finishReason === 'length' ? 'MAX_TOKENS' : finishReason === 'content_filter' ? 'SAFETY' : 'STOP';
  return { candidates: [{ index: 0, content: { role: 'model', parts }, ...(finishReason ? { finishReason: mapped } : {}) }], ...(usage ? { usageMetadata: { promptTokenCount: usage.prompt_tokens || 0, candidatesTokenCount: usage.completion_tokens || 0, totalTokenCount: usage.total_tokens || 0 } } : {}) };
}

export function fromOpenAI(body: AcpObject): AcpObject {
  const choice = body.choices?.[0];
  if (!choice || body.error) throw new Error('上游未返回有效 Chat Completions 回复');
  const message = object(choice.message);
  const parts: AcpObject[] = [];
  if (typeof message.reasoning_content === 'string') parts.push({ text: message.reasoning_content, thought: true });
  if (typeof message.content === 'string') parts.push({ text: message.content, ...(signature(message) ? { thoughtSignature: signature(message) } : {}) });
  for (const call of array(message.tool_calls)) parts.push(functionPart(call));
  return candidate(parts, choice.finish_reason || 'stop', body.usage);
}

export class OpenAIStream {
  private readonly calls = new Map<number, AcpObject>();
  private finishReason = '';
  private usage?: AcpObject;
  private sawChoice = false;
  private textSignature?: string;

  push(chunk: AcpObject): AcpObject[] {
    if (chunk.error) throw new Error('上游流式请求失败');
    if (chunk.usage) this.usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return [];
    this.sawChoice = true;
    if (choice.finish_reason) this.finishReason = choice.finish_reason;
    const delta = object(choice.delta);
    if (signature(delta)) this.textSignature = signature(delta);
    for (const call of array(delta.tool_calls)) {
      const index = call.index ?? 0;
      const previous = this.calls.get(index) || { id: '', function: { name: '', arguments: '' } };
      if (call.id) previous.id = call.id;
      if (call.function?.name) previous.function.name += call.function.name;
      if (call.function?.arguments) previous.function.arguments += call.function.arguments;
      if (previous.function.arguments.length > 4 * 1024 * 1024) throw new Error('上游工具参数过大');
      if (call.extra_content) previous.extra_content = call.extra_content;
      this.calls.set(index, previous);
    }
    const parts: AcpObject[] = [];
    if (typeof delta.reasoning_content === 'string') parts.push({ text: delta.reasoning_content, thought: true });
    if (typeof delta.content === 'string') parts.push({ text: delta.content });
    return parts.length ? [candidate(parts)] : [];
  }

  finish(): AcpObject {
    if (!this.sawChoice || !this.finishReason) throw new Error('上游流式回复中断，未自动重试');
    const parts = [...this.calls.values()].map(functionPart);
    if (this.textSignature) parts.push({ text: '', thoughtSignature: this.textSignature });
    return candidate(parts, this.finishReason, this.usage);
  }
}
