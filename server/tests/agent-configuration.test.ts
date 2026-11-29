import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../configuration.js';
import { AppStore } from '../store.js';
import { checkAdminGateway } from '../antigravity.js';

const profile = { name: 'Gemini', engine: 'antigravity' as const, connection: 'openai' as const, env: { AGY_LLM_GATEWAY_URL: 'https://gateway.example/api/gateway', AGY_LLM_GATEWAY_API_KEY: 'private-gateway-key', AGY_LLM_GATEWAY_MODELS: 'ep-first-model' } };
const directories: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });

describe('engine-aware configuration and metadata', () => {
  it('stores one model, isolates all inherited provider settings and does not expose credentials', () => {
    vi.stubEnv('AGY_LLM_GATEWAY_WIRE_PROTOCOL', 'openai'); vi.stubEnv('GEMINI_API_KEY', 'inherited'); vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'claude-secret'); vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://wrong.example');
    const configuration = new ConfigurationStore(':memory:');
    const saved = configuration.saveProfile(profile);
    expect(saved).toMatchObject({ engine: 'antigravity', connection: 'openai' });
    expect(JSON.stringify(saved)).not.toMatch(/private-gateway-key|gateway\.example/);
    expect(configuration.prepare('Gemini').env).toMatchObject(profile.env);
    for (const key of ['GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'AGY_LLM_GATEWAY_WIRE_PROTOCOL']) expect(configuration.prepare('Gemini').env).not.toHaveProperty(key);
    configuration.saveProfile({ name: 'Claude', env: { ANTHROPIC_BASE_URL: 'https://claude.example' } });
    expect(Object.keys(configuration.prepare('Claude').env).some(key => /^(AGY_|GEMINI_|GOOGLE_)/.test(key))).toBe(false);
    expect(process.env.GEMINI_API_KEY).toBe('inherited');
  });

  it('rejects ambiguous models, wrong-engine variables and insecure nonlocal gateways', () => {
    const configuration = new ConfigurationStore(':memory:');
    expect(() => configuration.saveProfile({ ...profile, env: { ...profile.env, AGY_LLM_GATEWAY_MODELS: 'one,two' } })).toThrow('一个有效');
    expect(() => configuration.saveProfile({ ...profile, env: { ...profile.env, ANTHROPIC_MODEL: 'wrong' } })).toThrow('不匹配');
    expect(() => configuration.saveProfile({ ...profile, env: { ...profile.env, AGY_LLM_GATEWAY_URL: 'http://gateway.example' } })).toThrow('HTTPS');
    configuration.saveProfile(profile);
    expect(() => configuration.saveProfile({ ...profile, previousName: 'Gemini', engine: 'claude' })).toThrow('不能更换');
  });

  it('binds an engine, not a model, and refuses silently moving an existing conversation', () => {
    const store = new AppStore(':memory:');
    const project = store.importProject('/tmp/agent-config-test');
    const session = store.createSession(project.id);
    const configuration = new ConfigurationStore(':memory:'); configuration.saveProfile(profile);
    configuration.saveProfile({ name: 'Claude', env: { ANTHROPIC_BASE_URL: 'https://claude.example' } });
    expect(configuration.resolve(session).engine).toBe('antigravity');
    store.bindEngine(session.id, 'antigravity', 'native-session');
    expect(() => configuration.resolve(store.getSession(session.id)!, { profile: 'Claude' })).toThrow('引擎');
    expect(() => store.bindEngine(session.id, 'claude')).toThrow('引擎');
    configuration.saveProfile({ ...profile, previousName: 'Gemini', env: { AGY_LLM_GATEWAY_MODELS: 'ep-next-model' } });
    expect(configuration.resolve(store.getSession(session.id)!).env.AGY_LLM_GATEWAY_MODELS).toBe('ep-next-model');
    expect(configuration.summary(store.getSession(session.id)!)).not.toHaveProperty('cliSessionId');
    expect(store.getSession(session.id)).not.toHaveProperty('profile');
    const daily = store.createSession(null);
    expect(configuration.resolve(daily)).toMatchObject({ engine: 'antigravity', permissionMode: 'default' });
    expect(() => configuration.resolve(daily, { permissionMode: 'bypassPermissions', confirmFullAccess: true })).toThrow('无工具');
    expect(configuration.saveDefaults('daily', { profile: 'Gemini', effort: 'default', permissionMode: 'default' })).toMatchObject({ profile: 'Gemini' });
    expect(() => configuration.resolve(store.getSession(session.id)!, { effort: 'high' })).toThrow('默认推理强度');
  });

  it('persists the converter selection independently for each profile and requires consent to change it', () => {
    const configuration = new ConfigurationStore(':memory:');
    configuration.saveProfile(profile);
    configuration.saveProfile({ ...profile, name: 'Other Gemini' });
    expect(() => configuration.saveProfile({ previousName: 'Gemini', name: 'Gemini', connection: 'genai', env: {} })).toThrow();
    configuration.saveProfile({ previousName: 'Gemini', name: 'Gemini', connection: 'genai', env: {}, confirmProviderChange: true });
    expect(configuration.prepare('Gemini').connection).toBe('genai');
    expect(configuration.prepare('Other Gemini').connection).toBe('openai');
    expect(configuration.prepare('Gemini').env.AGY_LLM_GATEWAY_API_KEY).toBe(profile.env.AGY_LLM_GATEWAY_API_KEY);
  });

  it('does not rewrite administrator policy and reports conflicts without revealing values', () => {
    const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-policy-test-')); directories.push(directory);
    const file = path.join(directory, 'admin_settings.json');
    fs.writeFileSync(file, JSON.stringify({ gateway: { enabled: true, wireProtocol: 'openai', apiKey: 'secret-admin-key', url: 'https://private-admin.example' } }));
    const original = fs.readFileSync(file);
    const configuration = new ConfigurationStore(':memory:'); configuration.saveProfile(profile);
    expect(() => checkAdminGateway(configuration.prepare('Gemini'), [file])).toThrow('管理员');
    try { checkAdminGateway(configuration.prepare('Gemini'), [file]); } catch (error) { expect(String(error)).not.toMatch(/secret-admin-key|private-admin/); }
    expect(fs.readFileSync(file)).toEqual(original);
  });
});
