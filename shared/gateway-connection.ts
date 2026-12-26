import type { GatewayConnection } from './types.js';

export const gatewayConnections: Record<GatewayConnection, { label: string; description: string }> = {
  'openai-direct': { label: 'OpenAI 兼容直连', description: 'Antigravity 直接使用 OpenAI 兼容协议连接网关，不启动本地转换。模型可以是 Gemini；CLI 可选模型 ID 须与网关实际调用 ID 一致。' },
  genai: { label: 'Gemini 原生直连', description: 'Antigravity 直接使用 Gemini 原生协议连接网关，不启动本地转换。网关须支持 generateContent / streamGenerateContent，模型可用性以 CLI 检查结果为准。' },
  openai: { label: '内置兼容转换（旧方式）', description: '保留旧连接方式：后台将 Antigravity 的 Gemini 请求转换为 OpenAI Chat Completions，转换服务随任务启动和回收。' },
};

export function gatewayWireProtocol(connection: GatewayConnection): 'openai' | 'genai' {
  return connection === 'openai-direct' ? 'openai' : 'genai';
}
