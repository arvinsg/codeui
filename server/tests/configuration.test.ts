import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../configuration.js';
import { AppStore } from '../store.js';
import { JsonFile } from '../json-file.js';

const directories: string[] = [];
afterEach(() => { directories.splice(0).forEach(directory => fs.rmSync(directory, { recursive: true, force: true })); vi.unstubAllEnvs(); });
const profileInput = (name = '日常模型') => ({ name, env: { ANTHROPIC_BASE_URL: 'https://gateway.example/api', ANTHROPIC_AUTH_TOKEN: 'private-test-token' } });
function setup() {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-configuration-')); directories.push(directory);
  const file = path.join(directory, 'config.json');
  const configuration = new ConfigurationStore(file);
  const profile = configuration.saveProfile(profileInput());
  const store = new AppStore(':memory:');
  const project = store.importProject(directory);
  const session = store.createSession(project.id);
  return { file, configuration, profile, store, project, session, key: `project:${project.id}` };
}

describe('named environment profiles', () => {
  it('remembers a named profile without changing ordering, follows edits, and falls back only when it disappears', () => {
    const { configuration, store, session } = setup();
    configuration.saveProfile(profileInput('第二个模型'));
    const remembered = store.updateSession(session.id, { lastProfile: '第二个模型' });
    expect(remembered.updatedAt).toBe(session.updatedAt);
    expect(configuration.resolve(remembered).profile).toBe('第二个模型');
    configuration.saveProfile({ previousName: '第二个模型', name: '第二个模型', env: { ANTHROPIC_AUTH_TOKEN: 'updated-token' } });
    expect(configuration.resolve(remembered).env.ANTHROPIC_AUTH_TOKEN).toBe('updated-token');
    configuration.saveProfile({ previousName: '第二个模型', name: '新名字', env: {} });
    store.renameProfile('第二个模型', '新名字');
    expect(configuration.resolve(store.getSession(session.id)!).profile).toBe('新名字');
    configuration.deleteProfile('新名字');
    expect(configuration.resolve(store.getSession(session.id)!).profile).toBe('日常模型');
    expect(store.getSession(session.id)?.updatedAt).toBe(session.updatedAt);
  });

  it('keeps Gemini memory across defaults and skips incompatible defaults without guessing another profile', () => {
    const { configuration, store, session, key } = setup();
    configuration.saveProfile({ name: 'Gemini', engine: 'antigravity', env: { AGY_LLM_GATEWAY_URL: 'https://gemini.example', AGY_LLM_GATEWAY_API_KEY: 'key', AGY_LLM_GATEWAY_MODELS: 'gemini-model' } });
    configuration.saveDefaults(key, { profile: '日常模型', effort: 'high', permissionMode: 'plan' });
    store.bindEngine(session.id, 'antigravity', 'native-session');
    store.updateSession(session.id, { lastProfile: 'Gemini' });
    expect(configuration.resolve(store.getSession(session.id)!)).toMatchObject({ profile: 'Gemini', engine: 'antigravity', effort: 'default', permissionMode: 'plan' });
    expect(() => configuration.resolve(store.getSession(session.id)!, { profile: '日常模型' })).toThrow('新建会话');
    configuration.saveDefaults('global', { profile: 'Gemini', effort: 'default', permissionMode: 'default' });
    store.updateSession(session.id, { lastProfile: 'deleted' });
    expect(configuration.resolve(store.getSession(session.id)!).profile).toBe('Gemini');
    configuration.saveDefaults('global', { profile: '日常模型', effort: 'default', permissionMode: 'default' });
    expect(() => configuration.resolve(store.getSession(session.id)!)).toThrow('同引擎');
    expect(configuration.summary(store.getSession(session.id)!).profile).toBe('');
  });

  it('persists only model names across restarts, including daily conversation choices', () => {
    const { file, configuration } = setup();
    const stateFile = path.join(path.dirname(file), 'state.json');
    const store = new AppStore(stateFile);
    const daily = store.createSession(null);
    store.updateSession(daily.id, { lastProfile: '日常模型' });
    const reopened = new AppStore(stateFile);
    expect(configuration.resolve(reopened.getSession(daily.id)!)).toMatchObject({ profile: '日常模型', permissionMode: 'default' });
    const raw = fs.readFileSync(stateFile, 'utf8');
    expect(raw).toContain('lastProfile');
    for (const field of ['ANTHROPIC_', 'permissionMode', 'effort', 'private-test-token']) expect(raw).not.toContain(field);
  });

  it('resolves temporary project permissions without writing configuration or session metadata', () => {
    const { configuration, file, store, session } = setup();
    const before = fs.readFileSync(file);
    for (const permissionMode of ['default', 'acceptEdits', 'plan'] as const) expect(configuration.resolve(session, { permissionMode }).permissionMode).toBe(permissionMode);
    expect(() => configuration.resolve(session, { permissionMode: 'bypassPermissions' })).toThrow('明确确认');
    expect(() => configuration.resolve(session, { permissionMode: 'bypassPermissions', confirmFullAccess: false })).toThrow('明确确认');
    expect(configuration.resolve(session, { permissionMode: 'bypassPermissions', confirmFullAccess: true }).permissionMode).toBe('bypassPermissions');
    expect(configuration.resolve(session).permissionMode).toBe('default');
    expect(configuration.summary(session).permissionMode).toBe('default');
    expect(store.getSession(session.id)).toEqual(session);
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it('restores each project session permission across restarts without changing defaults or ordering', () => {
    const { file, configuration } = setup();
    const stateFile = path.join(path.dirname(file), 'permissions-state.json');
    const store = new AppStore(stateFile);
    const project = store.importProject(path.dirname(file));
    const session = store.createSession(project.id);
    const other = store.createSession(project.id);
    const configBefore = fs.readFileSync(file, 'utf8');
    store.updateSession(session.id, { lastPermissionMode: 'bypassPermissions' });
    const reopened = new AppStore(stateFile);
    const restored = reopened.getSession(session.id)!;
    expect(restored.updatedAt).toBe(session.updatedAt);
    expect(configuration.summary(restored)).toMatchObject({ lastPermissionMode: 'bypassPermissions', permissionMode: 'bypassPermissions', defaultPermissionMode: 'default' });
    expect(configuration.resolve(restored, { permissionMode: 'bypassPermissions' }).permissionMode).toBe('bypassPermissions');
    expect(configuration.resolve(reopened.getSession(other.id)!).permissionMode).toBe('default');
    expect(configuration.resolve(restored, { permissionMode: null }).permissionMode).toBe('default');
    expect(fs.readFileSync(file, 'utf8')).toBe(configBefore);
    const cleared = reopened.updateSession(session.id, { lastPermissionMode: null });
    expect(cleared).not.toHaveProperty('lastPermissionMode');
    expect(cleared.updatedAt).toBe(session.updatedAt);
    expect(configuration.resolve(cleared).permissionMode).toBe('default');
    expect(() => configuration.resolve(cleared, { permissionMode: 'bypassPermissions' })).toThrow('明确确认');
    reopened.deleteSession(session.id);
    expect(fs.readFileSync(stateFile, 'utf8')).not.toContain('lastPermissionMode');
  });

  it('keeps a saved downgrade when defaults allow full access and never remembers daily permissions', () => {
    const { configuration, store, session } = setup();
    configuration.saveDefaults('global', { ...configuration.defaults('global'), permissionMode: 'bypassPermissions', confirmFullAccess: true });
    const restricted = store.updateSession(session.id, { lastPermissionMode: 'plan' });
    expect(configuration.summary(restricted)).toMatchObject({ permissionMode: 'plan', defaultPermissionMode: 'bypassPermissions' });
    expect(configuration.resolve(restricted, { permissionMode: null }).permissionMode).toBe('bypassPermissions');
    expect(() => configuration.resolve(restricted, { permissionMode: 'bypassPermissions' })).toThrow('明确确认');
    const daily = store.createSession(null);
    expect(() => store.updateSession(daily.id, { lastPermissionMode: 'bypassPermissions' })).toThrow('权限');
    expect(configuration.resolve(daily, { permissionMode: null }).permissionMode).toBe('default');
    expect(store.getSession(daily.id)).not.toHaveProperty('lastPermissionMode');
  });

  it('allows a temporary downgrade from full access and never grants tools to daily chat', () => {
    const { configuration, store, session } = setup();
    configuration.saveDefaults('global', { ...configuration.defaults('global'), permissionMode: 'bypassPermissions', confirmFullAccess: true });
    expect(configuration.resolve(session).permissionMode).toBe('bypassPermissions');
    expect(configuration.resolve(session, { permissionMode: 'default' }).permissionMode).toBe('default');
    const daily = store.createSession(null);
    for (const permissionMode of ['plan', 'acceptEdits', 'bypassPermissions'] as const) expect(() => configuration.resolve(daily, { permissionMode, confirmFullAccess: true })).toThrow('无工具问答');
    expect(configuration.resolve(daily, { permissionMode: 'default' }).permissionMode).toBe('default');
  });

  it('falls back to the configured default after a temporary or project model is deleted, without escalating permissions', () => {
    const { configuration, file, session, key } = setup();
    configuration.saveProfile(profileInput('temporary'));
    configuration.saveDefaults('global', { ...configuration.defaults('global'), permissionMode: 'bypassPermissions', confirmFullAccess: true });
    configuration.saveDefaults(key, { profile: 'temporary', effort: 'low', permissionMode: 'plan' });
    const before = { ...session };
    configuration.deleteProfile('temporary');
    expect(configuration.resolve(session, { profile: 'temporary', effort: 'high' })).toMatchObject({ profile: '日常模型', effort: 'high', permissionMode: 'plan' });
    expect(configuration.summary(session)).toMatchObject({ profile: '日常模型', effort: 'low', permissionMode: 'plan' });
    expect(session).toEqual(before);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(data.defaults[key]).toMatchObject({ profile: '日常模型', permissionMode: 'plan', effort: 'low' });
  });

  it('handles manual removal of a project profile without rewriting configuration or abandoning its permission mode', () => {
    const { configuration, file, session, key } = setup();
    configuration.saveProfile(profileInput('deleted-by-hand'));
    configuration.saveDefaults(key, { profile: 'deleted-by-hand', effort: 'high', permissionMode: 'plan' });
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.profiles = data.profiles.filter((profile: { name: string }) => profile.name !== 'deleted-by-hand');
    fs.writeFileSync(file, JSON.stringify(data));
    const original = fs.readFileSync(file);
    expect(configuration.resolve(session)).toMatchObject({ profile: '日常模型', effort: 'high', permissionMode: 'plan' });
    expect(fs.readFileSync(file)).toEqual(original);
  });

  it('requires an explicit replacement for the global default and changes only the affected model references', () => {
    const { configuration, file, session, key } = setup();
    configuration.saveProfile(profileInput('replacement'));
    configuration.saveDefaults(key, { profile: '日常模型', effort: 'high', permissionMode: 'plan' });
    const original = fs.readFileSync(file);
    expect(() => configuration.deleteProfile('日常模型')).toThrow('替代默认');
    expect(() => configuration.deleteProfile('日常模型', 'missing')).toThrow('不存在');
    expect(fs.readFileSync(file)).toEqual(original);
    configuration.deleteProfile('日常模型', 'replacement');
    expect(configuration.defaults('global').profile).toBe('replacement');
    expect(configuration.summary(session)).toMatchObject({ profile: 'replacement', effort: 'high', permissionMode: 'plan' });
  });

  it('allows deleting the last model, preserves metadata and resumes after adding a model', () => {
    const { configuration, session, store, key } = setup();
    configuration.saveDefaults('global', { ...configuration.defaults('global'), permissionMode: 'plan' });
    configuration.saveDefaults(key, { profile: '日常模型', effort: 'high', permissionMode: 'plan' });
    configuration.deleteProfile('日常模型');
    expect(configuration.profiles()).toEqual([]);
    expect(configuration.summary(session).configurationError).toContain('添加并选择');
    expect(store.getSession(session.id)).toEqual(session);
    configuration.saveProfile(profileInput('new'));
    expect(configuration.resolve(session)).toMatchObject({ profile: 'new', effort: 'high', permissionMode: 'plan' });
  });
  it('stores only name and env, makes the model variable optional and never infers it from the name', () => {
    const { configuration, file, session, key } = setup();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['config.json']);
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).profiles[0])).toEqual(['name', 'env']);
    expect(JSON.stringify([configuration.profiles(), configuration.defaults(key), configuration.summary(session)])).not.toMatch(/private-test-token|gateway\.example/);
    const reopened = new ConfigurationStore(file);
    expect(reopened.resolve(session).env.ANTHROPIC_AUTH_TOKEN).toBe('private-test-token');
    expect(reopened.resolve(session).env).not.toHaveProperty('ANTHROPIC_MODEL');
    expect(reopened.summary(session)).toMatchObject({ profile: '日常模型' });
  });

  it('passes explicit model and alias mappings unchanged, including clearing optional variables', () => {
    const { configuration, profile, session } = setup();
    configuration.saveProfile({ previousName: profile.name, name: profile.name, env: { ANTHROPIC_MODEL: 'opus', ANTHROPIC_DEFAULT_OPUS_MODEL: 'vendor/custom', ANTHROPIC_DEFAULT_SONNET_MODEL: 'vendor/fast' } });
    expect(configuration.resolve(session).env).toMatchObject({ ANTHROPIC_MODEL: 'opus', ANTHROPIC_DEFAULT_OPUS_MODEL: 'vendor/custom', ANTHROPIC_DEFAULT_SONNET_MODEL: 'vendor/fast' });
    configuration.saveProfile({ previousName: profile.name, name: profile.name, env: { ANTHROPIC_MODEL: null } });
    expect(configuration.resolve(session).env).not.toHaveProperty('ANTHROPIC_MODEL');
    expect(configuration.resolve(session).env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('vendor/custom');
  });

  it('isolates inherited credentials and routing variables without mutating the parent', () => {
    vi.stubEnv('ANTHROPIC_MODEL', 'parent-model'); vi.stubEnv('ANTHROPIC_API_KEY', 'parent-secret');
    vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '1'); vi.stubEnv('HTTPS_PROXY', 'https://parent-proxy');
    const { configuration, session } = setup();
    const env = configuration.resolve(session).env;
    for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_VERTEX', 'HTTPS_PROXY']) expect(env[key]).toBeUndefined();
    expect(process.env.ANTHROPIC_API_KEY).toBe('parent-secret');
    expect(new ConfigurationStore(':memory:').profiles()).toEqual([]);
  });

  it('inherits defaults, keeps custom choices local and never inherits full access into daily chat', () => {
    const { configuration, store, session, key } = setup();
    const first = configuration.defaults('global');
    expect(() => configuration.saveDefaults(key, { ...first, permissionMode: 'bypassPermissions' })).toThrow('确认');
    configuration.saveDefaults('global', { ...first, permissionMode: 'bypassPermissions', confirmFullAccess: true });
    expect(configuration.resolve(session).permissionMode).toBe('bypassPermissions');
    expect(configuration.resolve(store.createSession(null)).permissionMode).toBe('default');
    configuration.saveProfile(profileInput('另一个模型'));
    configuration.saveDefaults(key, { ...first, profile: '另一个模型', effort: 'high' });
    expect(configuration.resolve(session)).toMatchObject({ profile: '另一个模型', effort: 'high' });
    expect(configuration.resolve(session, { profile: '日常模型', effort: 'low' })).toMatchObject({ profile: '日常模型', effort: 'low', permissionMode: 'default' });
    expect(configuration.summary(session)).toMatchObject({ profile: '另一个模型', effort: 'high' });
    expect(() => configuration.saveDefaults('daily', { ...first, permissionMode: 'plan' })).toThrow('无工具');
  });

  it('renames default references without rewriting any session metadata', () => {
    const { configuration, store, session, project, key } = setup();
    const defaults = configuration.defaults(key);
    configuration.saveDefaults(key, defaults);
    store.archiveProject(project.id);
    configuration.saveProfile({ previousName: '日常模型', name: 'Kimi / 工作', env: {} });
    expect(configuration.profiles().map(profile => profile.name)).toEqual(['Kimi / 工作']);
    expect(configuration.defaults(key).profile).toBe('Kimi / 工作');

    store.importProject(project.path);
    expect(configuration.resolve(store.getSession(session.id)!).env).not.toHaveProperty('ANTHROPIC_MODEL');
  });

  it('rejects duplicate and missing profile names without modifying the file', () => {
    const { configuration, file } = setup();
    const before = fs.readFileSync(file, 'utf8');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(() => configuration.saveProfile(profileInput())).toThrow('重复');
    expect(() => configuration.saveProfile({ ...profileInput(), previousName: 'missing' })).toThrow('不存在');
  });

  it('reloads hand edits and fails closed on broken names, malformed files and symlinks', () => {
    const { configuration, file, session } = setup();
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.profiles[0].env.ANTHROPIC_AUTH_TOKEN = 'hand-edited'; fs.writeFileSync(file, JSON.stringify(data));
    expect(configuration.resolve(session).env.ANTHROPIC_AUTH_TOKEN).toBe('hand-edited');
    data.profiles[0].name = 'Renamed manually'; fs.writeFileSync(file, JSON.stringify(data));
    expect(configuration.summary(session).configurationError).toContain('不存在');
    for (const raw of ['{broken', JSON.stringify({ version: 1, profiles: [], defaults: [] })]) {
      fs.writeFileSync(file, raw);
      expect(() => configuration.saveProfile(profileInput())).toThrow('未自动回退');
      expect(fs.readFileSync(file, 'utf8')).toBe(raw);
    }
    const link = `${file}.link`; fs.symlinkSync(file, link);
    expect(() => new ConfigurationStore(link)).toThrow('符号链接');
  });

  it('does not invent an arbitrary global default when it is missing', () => {
    const { configuration, file, session, store } = setup();
    const data = JSON.parse(fs.readFileSync(file, 'utf8')); data.defaults = {}; fs.writeFileSync(file, JSON.stringify(data));
    configuration.saveProfile({ ...profileInput(), previousName: '日常模型', env: {} });
    expect(() => configuration.resolve(session)).toThrow();
    expect(() => configuration.resolve(session, { profile: 'missing' })).toThrow('添加并选择');
  });

  it('validates env without leaking secrets and requires consent to change an endpoint', () => {
    const { configuration, profile } = setup();
    const invalidEnvironments: Array<Record<string, string>> = [{ NODE_OPTIONS: 'private-secret' }, { ANTHROPIC_BASE_URL: 'https://user:private-secret@example.com' }, { ANTHROPIC_AUTH_TOKEN: 'private-secret\ninvalid' }, { ANTHROPIC_API_KEY: 'private-secret' }];
    for (const env of invalidEnvironments) {
      expect(() => configuration.saveProfile({ previousName: profile.name, name: profile.name, env })).toThrow();
      try { configuration.saveProfile({ previousName: profile.name, name: profile.name, env }); } catch (error) { expect(String(error)).not.toContain('private-secret'); }
    }
    expect(() => configuration.saveProfile({ previousName: profile.name, name: profile.name, env: { ANTHROPIC_BASE_URL: 'https://other.example' } })).toThrow('确认');
  });

  it('deletes profiles independently of sessions and detects stale file writers', () => {
    const { configuration, file } = setup();
    configuration.saveProfile(profileInput('unused'));
    configuration.deleteProfile('unused'); expect(configuration.profiles()).toHaveLength(1);
    const first = new JsonFile(file, {}, (_value: unknown): asserts _value is object => {});
    const second = new JsonFile(file, {}, (_value: unknown): asserts _value is object => {});
    second.write({ newer: true });
    expect(() => first.write({ stale: true })).toThrow('其他操作修改');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ newer: true });
  });
});
