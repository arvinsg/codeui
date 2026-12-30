export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
export type WorkspaceScope = 'project' | 'daily';
export type InstanceIdentity = { name: string; kind: 'local' | 'server' };
export type AgentEngine = 'claude' | 'antigravity' | 'codex';
export type GatewayConnection = 'genai' | 'openai' | 'openai-direct';
export type AgentSettings = { profile: string; effort: string; permissionMode: PermissionMode };
export type EnvironmentField = { key: string; value?: string; secret: boolean; unset: boolean };
export type ModelProfile = { name: string; engine?: AgentEngine; connection?: GatewayConnection; environment: EnvironmentField[] };
export type ProfileInput = { previousName?: string; name: string; engine?: AgentEngine; connection?: GatewayConnection; env: Record<string, string | null>; removeKeys?: string[]; confirmProviderChange?: boolean };
export type AgentCheck = { version: string; loadSession: boolean; model: string; modes: string[]; message: string };
export type SettingsView = AgentSettings;
export type SettingsInput = AgentSettings & { confirmFullAccess?: boolean };
export type SessionPreferences = Partial<Pick<SessionMetadata, 'title' | 'pinned' | 'lastProfile'>> & { lastPermissionMode?: PermissionMode | null };
export type SessionPreferencesInput = SessionPreferences & { confirmFullAccess?: boolean };
export type RunSelection = { profile?: string; effort?: string; permissionMode?: PermissionMode | null; confirmFullAccess?: boolean };
export type AgentCommand = { name: string; description: string; argumentHint: string };
export type CommandCatalog = { commands: AgentCommand[]; discovered: boolean };
export type ProjectEntry = { path: string; kind: 'file' | 'directory' };
export type ProjectSearch = { entries: ProjectEntry[]; truncated: boolean };

export type Project = {
  id: string;
  path: string;
  name: string;
  pinned: boolean;
};

export type ProjectPreferences = Partial<Pick<Project, 'name' | 'pinned'>>;

export type SessionMetadata = {
  id: string;
  lastProfile?: string;
  lastPermissionMode?: PermissionMode;
  engine?: AgentEngine;
  projectId: string | null;
  scope?: WorkspaceScope;
  title: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  projectName?: string;
  projectPath?: string;
  hasTranscript?: boolean;
};

export type SessionSummary = SessionMetadata & AgentSettings & { defaultPermissionMode?: PermissionMode; configurationError?: string; isEmpty?: boolean };

export type PromptHistoryItem = {
  sessionId: string;
  projectPath: string;
  title: string;
  updatedAt: string;
  restorable: boolean;
};

export type TextBlock = {
  id: string;
  kind: 'text' | 'thinking';
  text: string;
};

export type ImageAttachmentRef = {
  id: string;
  mimeType: string;
};

export type ImageBlock = {
  id: string;
  kind: 'image';
  attachmentId: string;
  mimeType: string;
  alt?: string;
};

export type ToolBlock = {
  id: string;
  kind: 'tool';
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
  output?: string;
  isError?: boolean;
  status: 'running' | 'complete' | 'error' | 'stopped';
};

export type DisplayBlock = TextBlock | ImageBlock | ToolBlock;

export type DisplayMessage = {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  createdAt: string;
  blocks: DisplayBlock[];
};

export type PermissionRequest = {
  requestId: string;
  sessionId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, unknown>;
};

export type RunSnapshot = {
  runId: string;
  requestId?: string;
  isRunning: boolean;
  lastSeq: number;
  messages?: DisplayMessage[];
  permissions?: PermissionRequest[];
  error?: string;
  stopped?: boolean;
  success?: boolean;
  idleWarning?: boolean;
  endReason?: RunEndReason;
};

export type RunEndReason = 'completed' | 'user_stopped' | 'server_shutdown' | 'agent_exited' | 'failed';

export type RunEventPayload = {
  'run.started': { profile: string; effort: string; requestId?: string };
  'run.idle': { idle: boolean };
  'run.finished': { success: boolean; error?: string; stopped?: boolean; endReason?: RunEndReason };
  'session.bound': { cliSessionId: string; model?: string };
  'message.user': { message: DisplayMessage };
  'message.start': { message: DisplayMessage };
  'block.start': { messageId: string; block: DisplayBlock };
  'block.delta': { messageId: string; blockId: string; delta: string };
  'message.complete': { message: DisplayMessage };
  'tool.result': { toolUseId: string; output: string; isError: boolean };
  'permission.request': { request: PermissionRequest };
  'permission.resolved': { requestId: string; allow: boolean };
};

export type RunEventType = keyof RunEventPayload;

export type RunEvent<T extends RunEventType = RunEventType> = {
  [K in RunEventType]: {
    sessionId: string;
    runId: string;
    seq: number;
    type: K;
    payload: RunEventPayload[K];
  };
}[T];

export type ChatSendInput = RunSelection & {
  sessionId: string;
  text: string;
  attachments?: ImageAttachmentRef[];
  title?: string;
};

export type ClientCommand =
  | ({ type: 'chat.send'; requestId: string } & ChatSendInput)
  | { type: 'chat.abort'; sessionId: string }
  | { type: 'chat.subscribe'; sessionId: string; lastSeq: number }
  | {
      type: 'permission.respond';
      sessionId: string;
      requestId: string;
      allow: boolean;
      updatedInput?: Record<string, unknown>;
      message?: string;
    };

export type ServerFrame =
  | { type: 'event'; event: RunEvent; replay?: boolean }
  | { type: 'chat.accepted'; requestId: string; session: SessionSummary }
  | { type: 'subscription.reset'; sessionId: string; reason: string }
  | { type: 'subscription.current'; sessionId: string; run: RunSnapshot | null }
  | { type: 'error'; message: string; requestId?: string };
