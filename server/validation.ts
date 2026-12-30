import type { ClientCommand, ImageAttachmentRef, PermissionMode, ProjectPreferences, SessionPreferencesInput } from '../shared/types.js';

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求必须是一个对象');
  return value as Record<string, unknown>;
};

const string = (value: unknown, label: string, limit = 200): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`${label}无效`);
  return value;
};

export function projectPreferences(value: unknown): ProjectPreferences {
  const input = object(value);
  if (Object.keys(input).some(key => !['name', 'pinned'].includes(key))) throw new Error('只能修改项目名称和置顶状态');
  const result: ProjectPreferences = {};
  if (input.name !== undefined) {
    const name = string(input.name, '项目名称', 100);
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(name)) throw new Error('项目名称不能包含换行或控制字符');
    result.name = name.trim();
  }
  if (input.pinned !== undefined) {
    if (typeof input.pinned !== 'boolean') throw new Error('置顶状态必须为布尔值');
    result.pinned = input.pinned;
  }
  if (!Object.keys(result).length) throw new Error('请提供项目名称或置顶状态');
  return result;
}

export function sessionPreferences(value: unknown): SessionPreferencesInput {
  const input = object(value);
  if (Object.keys(input).some(key => !['title', 'pinned', 'lastProfile', 'lastPermissionMode', 'confirmFullAccess'].includes(key))) throw new Error('会话只保存标题、置顶和上次选择的模型与权限；推理强度不写入会话配置');
  const result: ReturnType<typeof sessionPreferences> = {};
  if (input.pinned !== undefined) result.pinned = projectPreferences({ pinned: input.pinned }).pinned;
  if (input.title !== undefined) result.title = string(input.title, '标题', 200).trim();
  if (input.lastProfile !== undefined) result.lastProfile = string(input.lastProfile, '模型名称', 80).trim();
  if (input.lastPermissionMode !== undefined) {
    if (input.lastPermissionMode !== null && (typeof input.lastPermissionMode !== 'string' || !['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(input.lastPermissionMode))) throw new Error('权限模式无效');
    result.lastPermissionMode = input.lastPermissionMode as PermissionMode | null;
  }
  if (input.confirmFullAccess !== undefined) {
    if (typeof input.confirmFullAccess !== 'boolean') throw new Error('完全访问确认必须为布尔值');
    result.confirmFullAccess = input.confirmFullAccess;
  }
  return result;
}

export function parseCommand(value: unknown): ClientCommand {
  const command = object(value);
  const sessionId = string(command.sessionId, '会话 ID');
  if (command.type === 'chat.send') {
    if (Object.keys(command).some(key => !['type', 'sessionId', 'requestId', 'text', 'attachments', 'title', 'profile', 'effort', 'permissionMode', 'confirmFullAccess'].includes(key))) throw new Error('发送参数包含不支持的字段');
    if (typeof command.text !== 'string' || command.text.length > 100_000) throw new Error('消息无效');
    const attachments = command.attachments === undefined ? undefined : (() => {
      if (!Array.isArray(command.attachments) || command.attachments.length > 4) throw new Error('图片附件数量无效');
      const refs = command.attachments.map(value => {
        const ref = object(value);
        if (typeof ref.id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(ref.id) || typeof ref.mimeType !== 'string' || !/^image\/(?:png|jpeg|webp|gif)$/u.test(ref.mimeType)) throw new Error('图片附件参数无效');
        return { id: ref.id, mimeType: ref.mimeType } satisfies ImageAttachmentRef;
      });
      if (new Set(refs.map(ref => ref.id)).size !== refs.length) throw new Error('图片附件不能重复');
      return refs;
    })();
    if (!command.text.trim() && !attachments?.length) throw new Error('消息不能为空');
    if (command.effort !== undefined && (typeof command.effort !== 'string' || !['default', 'low', 'medium', 'high', 'xhigh', 'max'].includes(command.effort))) throw new Error('推理强度无效');
    if (command.permissionMode !== undefined && command.permissionMode !== null && (typeof command.permissionMode !== 'string' || !['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(command.permissionMode))) throw new Error('权限模式无效');
    if (command.confirmFullAccess !== undefined && typeof command.confirmFullAccess !== 'boolean') throw new Error('完全访问确认必须为布尔值');
    return { type: 'chat.send', sessionId, requestId: string(command.requestId, '请求 ID'), text: command.text, attachments, title: command.title === undefined ? undefined : string(command.title, '标题').trim(), profile: command.profile === undefined ? undefined : string(command.profile, '模型名称', 80).trim(), effort: command.effort as string | undefined, permissionMode: command.permissionMode as PermissionMode | null | undefined, confirmFullAccess: command.confirmFullAccess as boolean | undefined };
  }
  if (command.type === 'chat.abort') return { type: 'chat.abort', sessionId };
  if (command.type === 'chat.subscribe') {
    if (!Number.isSafeInteger(command.lastSeq) || Number(command.lastSeq) < 0) throw new Error('事件序号无效');
    return { type: 'chat.subscribe', sessionId, lastSeq: Number(command.lastSeq) };
  }
  if (command.type === 'permission.respond') {
    if (typeof command.allow !== 'boolean') throw new Error('权限决定无效');
    return { type: 'permission.respond', sessionId, requestId: string(command.requestId, '请求 ID'), allow: command.allow, updatedInput: command.updatedInput === undefined ? undefined : object(command.updatedInput), message: command.message === undefined ? undefined : string(command.message, '说明', 2000) };
  }
  throw new Error('未知命令');
}
