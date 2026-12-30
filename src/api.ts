import type { AgentCheck, ProfileInput, ModelProfile, DisplayMessage, ImageAttachmentRef, Project, ProjectPreferences, PromptHistoryItem, RunSnapshot, SessionSummary, SessionPreferencesInput, SettingsInput, SettingsView } from '../shared/types';
import { notifyAuthenticationRequired } from './auth-events';
import type { InstanceIdentity } from '../shared/types';

export type AuthStatus = { enabled: boolean; authenticated: boolean; expiresAt: number | null; instance?: InstanceIdentity };

const backendMismatch = (url: string) => new Error(`当前后端未提供 ${url.split('?')[0]} 接口，可能仍在运行旧版本。请停止并重新启动后端，再刷新页面；模型配置读取 Arvin 的 config.json，仅重新构建前端不会更新运行中的后端。`);

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Arvin-Request': '1', ...options?.headers },
  });
  if (response.status === 401 && !url.startsWith('/api/auth/')) notifyAuthenticationRequired();
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json' && !contentType?.endsWith('+json')) {
    if (response.status === 404 || (response.ok && contentType === 'text/html')) throw backendMismatch(url);
    throw new Error(`服务未返回有效的 API 响应（${response.status}），请检查后端服务和代理配置。`);
  }
  const body: unknown = await response.json().catch(() => { throw new Error('后端返回了无效的 JSON 响应，请检查后端服务后重试。'); });
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('后端返回的数据格式无效，请确认前后端版本一致。');
  if (!response.ok) {
    if ('code' in body && body.code === 'API_ROUTE_NOT_FOUND') throw backendMismatch(url);
    throw new Error('error' in body && typeof body.error === 'string' ? body.error : `请求失败（${response.status}）`);
  }
  return body as T;
}

export const api = {
  uploadAttachment: async (sessionId: string, file: File): Promise<ImageAttachmentRef> => {
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments`, {
      method: 'POST',
      body: file,
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type, 'X-Arvin-Request': '1' },
    });
    if (response.status === 401) notifyAuthenticationRequired();
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || !body || typeof body !== 'object' || !('attachment' in body)) {
      const message = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : `图片上传失败（${response.status}）`;
      throw new Error(message);
    }
    const attachment = body.attachment as ImageAttachmentRef;
    return { id: attachment.id, mimeType: attachment.mimeType };
  },
  attachmentUrl: (sessionId: string, attachmentId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
  projectFiles: (projectId: string, query: string, signal: AbortSignal) => request<import('../shared/types').ProjectSearch>(`/api/projects/${encodeURIComponent(projectId)}/files?q=${encodeURIComponent(query)}`, { signal }),
  projectCommands: (projectId: string, profile: string, signal: AbortSignal) => request<import('../shared/types').CommandCatalog>(`/api/projects/${encodeURIComponent(projectId)}/commands?profile=${encodeURIComponent(profile)}`, { signal }),
  authStatus: () => request<AuthStatus>('/api/auth/status', { signal: AbortSignal.timeout(8000) }),
  login: (token: string) => request<AuthStatus>('/api/auth/login', { method: 'POST', body: JSON.stringify({ token }), signal: AbortSignal.timeout(15000) }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST', body: '{}', signal: AbortSignal.timeout(8000) }),
  storage: () => request<{ configurationPath: string; statePath: string; transcriptDirectory: string; agentDirectory: string; dailyDirectory: string }>('/api/storage'),
  profiles: () => request<{ profiles: ModelProfile[]; defaultProfile: string }>('/api/profiles'),
  saveProfile: (input: ProfileInput) => request<{ profile: ModelProfile }>('/api/profiles', { method: 'POST', body: JSON.stringify(input) }),
  checkProfile: (name: string) => request<AgentCheck>(`/api/profiles/${encodeURIComponent(name)}/check`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(55000) }),
  deleteProfile: (name: string, replacement?: string) => request<{ ok: true }>(`/api/profiles/${encodeURIComponent(name)}`, { method: 'DELETE', body: JSON.stringify({ replacement }) }),
  settings: (target: string) => request<{ settings: SettingsView }>(`/api/settings/${target}`),
  saveSettings: (target: string, input: SettingsInput) => request<{ settings: SettingsView }>(`/api/settings/${target}`, { method: 'PATCH', body: JSON.stringify(input) }),
  createDailySession: () => request<{ session: SessionSummary }>('/api/daily/sessions', { method: 'POST', body: '{}' }),
  projects: () => request<{ projects: Project[] }>('/api/projects'),
  runs: () => request<{ runs: Array<RunSnapshot & { sessionId: string }> }>('/api/runs'),
  runStatus: (sessionId: string) => request<{ session: SessionSummary; run: RunSnapshot | null }>(`/api/sessions/${sessionId}/run`, { signal: AbortSignal.timeout(8000) }),
  importProject: (path: string) => request<{ project: Project }>('/api/projects', {
    method: 'POST', body: JSON.stringify({ path }),
  }),
  updateProject: (projectId: string, input: ProjectPreferences) => request<{ project: Project; projects: Project[] }>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(input) }),
  removeProject: (projectId: string) => request<{ ok: true }>(`/api/projects/${projectId}`, { method: 'DELETE' }),
  refreshProjects: () => request<{ projects: Project[] }>('/api/projects/refresh', { method: 'POST' }),
  sessions: (projectId: string) => request<{ sessions: SessionSummary[] }>(`/api/projects/${projectId}/sessions`),
  allSessions: () => request<{ sessions: SessionSummary[] }>('/api/sessions'),
  promptHistory: () => request<{ history: PromptHistoryItem[] }>('/api/prompt-history'),
  createSession: (projectId: string) =>
    request<{ session: SessionSummary }>(`/api/projects/${projectId}/sessions`, {
      method: 'POST', body: '{}',
    }),
  messages: (sessionId: string, offset = 0, before?: string) => request<{ messages: DisplayMessage[]; total: number; hasMore: boolean; offset: number; run: RunSnapshot | null }>(`/api/sessions/${sessionId}/messages?offset=${offset}&limit=100${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  updateSession: (sessionId: string, input: SessionPreferencesInput) =>
    request<{ session: SessionSummary }>(`/api/sessions/${sessionId}`, {
      method: 'PATCH', body: JSON.stringify(input),
    }),
  forkSession: (sessionId: string) => request<{ session: SessionSummary }>(`/api/sessions/${sessionId}/fork`, { method: 'POST' }),
  deleteSession: (sessionId: string) => request<{ ok: true }>(`/api/sessions/${sessionId}`, { method: 'DELETE' }),
};
