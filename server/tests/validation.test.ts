import { describe, expect, it } from 'vitest';
import { isLoopbackOrigin } from '../config.js';
import { parseCommand, projectPreferences, sessionPreferences } from '../validation.js';

describe('local request validation', () => {
  it.each(['true', 'false', 0, 1, null, {}, []])('rejects invalid pin values: %j', pinned => {
    expect(() => projectPreferences({ pinned })).toThrow('置顶状态必须为布尔值');
    expect(() => sessionPreferences({ pinned })).toThrow('置顶状态必须为布尔值');
  });
  it('accepts pinning and unpinning without inventing preference changes', () => {
    expect(sessionPreferences({ pinned: true })).toEqual({ pinned: true });
    expect(projectPreferences({ pinned: false })).toEqual({ pinned: false });
    expect(sessionPreferences({ title: '新标题', pinned: true })).toEqual({ title: '新标题', pinned: true });
  });
  it('accepts a trimmed project name independently of pinning', () => {
    expect(projectPreferences({ name: '  我的工作台  ' })).toEqual({ name: '我的工作台' });
    expect(projectPreferences({ name: '研发项目', pinned: true })).toEqual({ name: '研发项目', pinned: true });
    expect(projectPreferences({ name: '项'.repeat(100) })).toEqual({ name: '项'.repeat(100) });
  });
  it.each(['', '  ', null, 123, {}, '项'.repeat(101), '项目\n名称', '项目\t名称', '项目\u0000名称', '项目\u007f名称', '项目\u2028名称'])('rejects invalid project names: %j', name => {
    expect(() => projectPreferences({ name })).toThrow('项目名称');
  });
  it.each([{}, null, [], { path: '/new/path' }, { name: '工作台', id: 'new-id' }, { name: '工作台', archived: true }])('rejects empty or unsupported project updates: %j', input => {
    expect(() => projectPreferences(input)).toThrow();
  });
  it('accepts temporary settings on sends only, with typed permission and confirmation fields', () => {
    expect(() => sessionPreferences({ profile: ' 工作模型 ' })).toThrow('会话只保存');
    const input = { type: 'chat.send', sessionId: 'session', requestId: 'request', text: 'hello' };
    expect(parseCommand(input)).toMatchObject(input);
    expect(parseCommand({ ...input, profile: ' 工作模型 ', effort: 'high' })).toMatchObject({ profile: '工作模型', effort: 'high' });
    expect(parseCommand({ ...input, permissionMode: 'bypassPermissions', confirmFullAccess: true })).toMatchObject({ permissionMode: 'bypassPermissions', confirmFullAccess: true });
    expect(parseCommand({ ...input, permissionMode: 'plan' })).toMatchObject({ permissionMode: 'plan' });
    expect(() => parseCommand({ ...input, model: 'old' })).toThrow('不支持');
    expect(() => parseCommand({ ...input, permissionMode: 'override' })).toThrow('权限模式');
    for (const confirmFullAccess of ['true', 'false', 1, null, {}]) expect(() => parseCommand({ ...input, confirmFullAccess })).toThrow('布尔值');
    expect(() => parseCommand({ ...input, effort: 'invalid' })).toThrow('推理强度');
    expect(() => sessionPreferences({ connectionId: 'old' })).toThrow('会话只保存');
  });
  it('accepts remembered permissions and explicit inheritance without trusting malformed confirmation', () => {
    expect(sessionPreferences({ lastPermissionMode: 'bypassPermissions', confirmFullAccess: true })).toEqual({ lastPermissionMode: 'bypassPermissions', confirmFullAccess: true });
    expect(sessionPreferences({ lastPermissionMode: null })).toEqual({ lastPermissionMode: null });
    expect(parseCommand({ type: 'chat.send', sessionId: 'session', requestId: 'request', text: 'hello', permissionMode: null })).toMatchObject({ permissionMode: null });
    for (const lastPermissionMode of ['invalid', true, 1, {}, []]) expect(() => sessionPreferences({ lastPermissionMode })).toThrow('权限模式');
    for (const confirmFullAccess of ['true', 1, null]) expect(() => sessionPreferences({ lastPermissionMode: 'bypassPermissions', confirmFullAccess })).toThrow('布尔值');
  });
  it.each([null, [], 'text', { type: 'chat.send', sessionId: 'test', text: 42 }, { type: 'chat.subscribe', sessionId: 'test', lastSeq: -1 }, { type: 'permission.respond', sessionId: 'test', requestId: 'id', allow: 'false' }])('rejects malformed commands: %j', value => {
    expect(() => parseCommand(value)).toThrow();
  });
  it.each(['dontAsk', 'acceptEverything'])('rejects unsupported permission mode %s', mode => {
    expect(() => sessionPreferences({ permissionMode: mode })).toThrow('会话只保存');
    expect(() => parseCommand({ type: 'chat.send', sessionId: 'session', requestId: 'request', text: 'hello', permissionMode: mode })).toThrow('权限模式');
  });
  it('allows only known local origins and rejects DNS-rebinding hosts', () => {
    expect(isLoopbackOrigin('http://127.0.0.1:4310', 4310, 5173)).toBe(true);
    expect(isLoopbackOrigin('http://localhost:5173', 4310, 5173)).toBe(true);
    for (const origin of ['http://attacker.example:4310', 'http://127.0.0.1:9000', 'null', 'http://user@localhost:4310', 'http://localhost:4310/path']) expect(isLoopbackOrigin(origin, 4310, 5173)).toBe(false);
  });
});
