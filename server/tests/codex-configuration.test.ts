import { describe, expect, it, vi, afterEach } from 'vitest';
import { ConfigurationStore } from '../configuration.js';
import { AppStore } from '../store.js';

afterEach(() => vi.unstubAllEnvs());

describe('Codex profile isolation and compatibility', () => {
  it('allows host defaults or an explicit model without adding Gemini settings', () => {
    const configuration = new ConfigurationStore(':memory:');
    expect(configuration.saveProfile({ name: 'Local', engine: 'codex', env: {} })).toEqual({ name: 'Local', engine: 'codex', environment: [] });
    configuration.saveProfile({ name: 'Local', previousName: 'Local', env: { CODEX_MODEL: 'my-model' } });
    expect(configuration.prepare('Local')).toMatchObject({ engine: 'codex', env: { CODEX_MODEL: 'my-model' } });
    expect(configuration.profiles()[0]).not.toHaveProperty('connection');
  });

  it('requires a complete HTTPS gateway profile and masks saved credentials', () => {
    const configuration = new ConfigurationStore(':memory:');
    const env = { OPENAI_BASE_URL: 'https://gateway.invalid/v1', OPENAI_API_KEY: 'never-render-this', CODEX_MODEL: 'endpoint-1' };
    expect(() => configuration.saveProfile({ name: 'Gateway', engine: 'codex', env: { OPENAI_BASE_URL: env.OPENAI_BASE_URL } })).toThrow('同时填写');
    expect(() => configuration.saveProfile({ name: 'Gateway', engine: 'codex', env: { ...env, OPENAI_BASE_URL: 'http://gateway.invalid/v1' } })).toThrow('HTTPS');
    expect(() => configuration.saveProfile({ name: 'Gateway', engine: 'codex', env: { ...env, OPENAI_BASE_URL: 'https://gateway.invalid/v1?key=secret' } })).toThrow('查询参数');
    const profile = configuration.saveProfile({ name: 'Gateway', engine: 'codex', env });
    expect(JSON.stringify(profile)).not.toMatch(/never-render-this|gateway.invalid/);
    expect(profile.environment).toContainEqual({ key: 'CODEX_MODEL', value: 'endpoint-1', secret: false, unset: false });
    expect(() => configuration.saveProfile({ name: 'Gateway', previousName: 'Gateway', env: { OPENAI_BASE_URL: 'https://other.invalid/v1' } })).toThrow('服务商');
    expect(() => configuration.saveProfile({ name: 'Gateway', previousName: 'Gateway', env: {}, removeKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'] })).toThrow('服务商');
    configuration.saveProfile({ name: 'Gateway', previousName: 'Gateway', env: {}, removeKeys: ['OPENAI_BASE_URL', 'OPENAI_API_KEY'], confirmProviderChange: true });
    expect(configuration.prepare('Gateway').env.OPENAI_BASE_URL).toBeUndefined();
  });

  it('isolates inherited provider settings and Codex parent thread identity', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'claude-parent'); vi.stubEnv('OPENAI_BASE_URL', 'https://parent.invalid');
    vi.stubEnv('OPENAI_API_KEY', 'host-login-key'); vi.stubEnv('CODEX_THREAD_ID', 'parent-thread');
    vi.stubEnv('CODEX_HOME', '/tmp/codex-host'); vi.stubEnv('AGY_LLM_GATEWAY_API_KEY', 'agy-parent');
    const configuration = new ConfigurationStore(':memory:');
    configuration.saveProfile({ name: 'Local', engine: 'codex', env: {} });
    const env = configuration.prepare('Local').env;
    expect(env.CODEX_HOME).toBe('/tmp/codex-host');
    expect(env.OPENAI_API_KEY).toBe('host-login-key');
    for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'CODEX_THREAD_ID', 'AGY_LLM_GATEWAY_API_KEY']) expect(env[key]).toBeUndefined();
    expect(process.env.ANTHROPIC_API_KEY).toBe('claude-parent');
    configuration.saveProfile({ name: 'Local', previousName: 'Local', env: { OPENAI_API_KEY: null } });
    expect(configuration.prepare('Local').env.OPENAI_API_KEY).toBeUndefined();
  });

  it('keeps native engine binding, rejects daily/tool mismatches and rejects Gemini-only fields', () => {
    const configuration = new ConfigurationStore(':memory:');
    configuration.saveProfile({ name: 'Codex', engine: 'codex', env: {} });
    configuration.saveProfile({ name: 'Claude', env: { ANTHROPIC_BASE_URL: 'https://claude.invalid' } });
    const store = new AppStore(':memory:');
    const project = store.importProject('/tmp/codex-config-tests');
    const session = store.createSession(project.id);
    store.bindEngine(session.id, 'codex', 'native-thread');
    expect(() => configuration.resolve(store.getSession(session.id)!, { profile: 'Claude' })).toThrow('执行引擎');
    expect(configuration.summary(store.getSession(session.id)!)).not.toHaveProperty('cliSessionId');
    expect(() => configuration.saveDefaults('daily', { profile: 'Codex', effort: 'default', permissionMode: 'default' })).toThrow('仅支持项目');
    expect(() => configuration.saveProfile({ name: 'Bad', engine: 'codex', connection: 'openai-direct', env: {} })).toThrow('Gemini');
    expect(() => configuration.saveProfile({ name: 'Bad', engine: 'codex', env: { ANTHROPIC_MODEL: 'wrong' } })).toThrow('不匹配');
    expect(() => configuration.saveDefaults('global', { profile: 'Codex', effort: 'default', permissionMode: 'bypassPermissions' })).toThrow('明确确认');
  });
});
