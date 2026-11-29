import fs from 'node:fs';
import { config } from './config.js';
import { JsonFile } from './json-file.js';
import { validateAuthConfiguration, type AuthConfiguration } from './auth.js';
import type { SessionRecord } from './store.js';
import type { AgentSettings, ProfileInput, ModelProfile, EnvironmentField, RunSelection, SessionSummary, SettingsInput, SettingsView } from '../shared/types.js';

export type Environment = Record<string, string | null>;
type StoredProfile = { name: string; env: Environment };
export type ConfigurationData = { version: 1; profiles: StoredProfile[]; defaults: Record<string, AgentSettings>; auth?: AuthConfiguration };
const BASE: AgentSettings = { profile: '', effort: 'default', permissionMode: 'default' };
export const ENV_KEYS = new Set(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'API_TIMEOUT_MS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']);
const SAFE_VALUES = new Set(['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'API_TIMEOUT_MS']);
const publicEnvironment = (env: Environment): EnvironmentField[] => Object.entries(env).map(([key, value]) => ({ key, unset: value === null, secret: !SAFE_VALUES.has(key), ...((value !== null && SAFE_VALUES.has(key)) ? { value } : {}) }));
const profileName = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 80 || /[\x00-\x1f]/.test(value)) throw new Error('模型名称无效');
  return value.trim();
};
const mergeEnvironment = (current: Environment, patch: unknown, removeKeys: unknown): Environment => {
  if (patch !== undefined && (!patch || typeof patch !== 'object' || Array.isArray(patch))) throw new Error('环境变量必须为键值对象');
  if (removeKeys !== undefined && (!Array.isArray(removeKeys) || !removeKeys.every(key => typeof key === 'string' && ENV_KEYS.has(key)))) throw new Error('移除的变量名无效');
  const result = { ...current };
  for (const key of (removeKeys || []) as string[]) delete result[key];
  for (const [key, value] of Object.entries(patch || {})) {
    if (!ENV_KEYS.has(key)) throw new Error(`不支持的环境变量：${key}`);
    if (value !== null && (typeof value !== 'string' || value.length > 8000 || /[\x00\r\n]/.test(value))) throw new Error(`变量 ${key} 的值无效`);
    if (key === 'ANTHROPIC_BASE_URL' && value) {
      let url: URL;
      try { url = new URL(value); } catch { throw new Error('服务地址必须为完整 HTTP(S) URL'); }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('服务地址不允许凭证、查询参数或非 HTTP(S) 协议');
    }
    result[key] = value as string | null;
  }
  if (!result.ANTHROPIC_BASE_URL) throw new Error('请配置 ANTHROPIC_BASE_URL');
  if (result.ANTHROPIC_AUTH_TOKEN && result.ANTHROPIC_API_KEY) throw new Error('请选择一种认证方式，不能同时配置 Auth Token 和 API Key');
  return result;
};
function validateSettings(settings: AgentSettings, daily = false) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('配置无效');
  if (settings.profile !== '') profileName(settings.profile);
  if (!['default', 'low', 'medium', 'high', 'xhigh', 'max'].includes(settings.effort)) throw new Error('推理强度无效');
  if (!['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(settings.permissionMode)) throw new Error('权限模式无效');
  if (daily && settings.permissionMode !== 'default') throw new Error('日常会话仅支持无工具问答');
}
function validateData(value: unknown): asserts value is ConfigurationData {
  const data = value as ConfigurationData;
  if (!data || data.version !== 1 || !Array.isArray(data.profiles) || !data.defaults || typeof data.defaults !== 'object' || Array.isArray(data.defaults)) throw new Error('配置结构无效，请使用 profiles: [{ name, env }]');
  validateAuthConfiguration(data.auth);
  const names = new Set<string>();
  for (const entry of data.profiles) {
    const name = profileName(entry?.name);
    if (name !== entry.name || names.has(name) || !entry.env) throw new Error('模型名称不能重复或包含首尾空格');
    names.add(name);
    mergeEnvironment({}, entry.env, []);
  }
  for (const [key, entry] of Object.entries(data.defaults)) {
    if (!['global', 'daily'].includes(key) && !/^project:[a-f0-9]{16}$/.test(key)) throw new Error('默认配置范围无效');
    validateSettings(entry, key === 'daily');
  }
}

export class ConfigurationStore {
  private readonly file: JsonFile<ConfigurationData>;
  auth(): AuthConfiguration | undefined { return this.file.read().auth; }
  constructor(filePath = config.settingsPath) {
    this.file = new JsonFile(filePath, { version: 1, profiles: [], defaults: {} }, validateData);
    if (filePath !== ':memory:' && !fs.existsSync(filePath)) this.file.write(this.file.read());
  }

  profiles(): ModelProfile[] { return this.file.read().profiles.map(({ name, env }) => ({ name, environment: publicEnvironment(env) })); }

  saveProfile(input: ProfileInput): ModelProfile {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('模型配置无效');
    const data = this.file.read();
    const existing = data.profiles.find(entry => entry.name === input.previousName);
    if (input.previousName !== undefined && !existing) throw new Error('模型配置不存在');
    const name = profileName(input.name);
    if (data.profiles.some(entry => entry.name === name && entry !== existing)) throw new Error('模型名称不能重复');
    const env = mergeEnvironment(existing?.env || {}, input.env, input.removeKeys);
    if (existing && env.ANTHROPIC_BASE_URL !== existing.env.ANTHROPIC_BASE_URL && input.confirmProviderChange !== true) throw new Error('修改服务地址前请确认已有上下文可能发送给新的服务商');
    const entry = { name, env };
    if (existing && existing.name !== name) {
      for (const settings of Object.values(data.defaults)) if (settings.profile === existing.name) settings.profile = name;
    }
    data.profiles = existing ? data.profiles.map(item => item === existing ? entry : item) : [...data.profiles, entry];
    if (!existing && data.profiles.length === 1 && !data.defaults.global?.profile) data.defaults.global = { ...BASE, ...data.defaults.global, profile: name };
    this.file.write(data);
    return this.profiles().find(item => item.name === name)!;
  }

  deleteProfile(name: string, replacement?: unknown) {
    const data = this.file.read();
    if (!data.profiles.some(entry => entry.name === name)) throw new Error('模型配置不存在');
    const remaining = data.profiles.filter(entry => entry.name !== name);
    if (replacement !== undefined && (typeof replacement !== 'string' || !remaining.some(entry => entry.name === replacement))) throw new Error('替代默认模型不存在');
    const globalProfile = data.defaults.global?.profile;
    if (name === globalProfile && remaining.length && !replacement) throw new Error('删除全局默认模型前，请选择替代默认模型');
    const nextProfile = typeof replacement === 'string' ? replacement : remaining.some(entry => entry.name === globalProfile) ? globalProfile! : '';
    for (const settings of Object.values(data.defaults)) if (settings.profile === name) settings.profile = nextProfile;
    this.file.write({ ...data, profiles: remaining });
  }

  private storedDefaults(data: ConfigurationData, key: string): AgentSettings {
    const settings = { ...(data.defaults[key] || data.defaults.global || BASE), ...(key === 'daily' ? { permissionMode: 'default' as const } : {}) };
    if (key !== 'global' && !data.profiles.some(entry => entry.name === settings.profile)) settings.profile = data.defaults.global?.profile || '';
    return settings;
  }
  defaults(key: string): SettingsView { return this.storedDefaults(this.file.read(), key); }

  private validateWith(data: ConfigurationData, settings: AgentSettings, daily = false) {
    if (settings?.profile === '') throw new Error('请先在左下角设置中添加并选择模型');
    validateSettings(settings, daily);
    if (!data.profiles.some(entry => entry.name === settings.profile)) throw new Error(`模型配置不存在：${settings.profile}。请在左下角设置中选择模型`);
  }
  validate(settings: AgentSettings, daily = false) { this.validateWith(this.file.read(), settings, daily); }

  saveDefaults(key: string, input: SettingsInput): SettingsView {
    const data = this.file.read();
    this.validateWith(data, input, key === 'daily');
    const previous = this.storedDefaults(data, key);
    if (input.permissionMode === 'bypassPermissions' && previous.permissionMode !== 'bypassPermissions' && input.confirmFullAccess !== true) throw new Error('开启完全访问前必须明确确认风险');
    const settings: AgentSettings = { profile: input.profile, effort: input.effort, permissionMode: input.permissionMode };
    this.file.write({ ...data, defaults: { ...data.defaults, [key]: settings } });
    return settings;
  }

  key(session: SessionRecord): string { return session.scope === 'daily' ? 'daily' : `project:${session.projectId}`; }
  resolve(session: SessionRecord, selection: RunSelection = {}) {
    const data = this.file.read();
    const settings = this.storedDefaults(data, this.key(session));
    if (selection.profile !== undefined) {
      profileName(selection.profile);
      if (data.profiles.some(entry => entry.name === selection.profile)) settings.profile = selection.profile;
    }
    if (selection.effort !== undefined) settings.effort = selection.effort;
    if (selection.permissionMode !== undefined) {
      if (session.scope === 'daily' && selection.permissionMode !== 'default') throw new Error('日常会话仅支持无工具问答');
      if (selection.permissionMode === 'bypassPermissions' && settings.permissionMode !== 'bypassPermissions' && selection.confirmFullAccess !== true) throw new Error('临时开启完全访问前必须明确确认风险');
      settings.permissionMode = selection.permissionMode;
    }
    this.validateWith(data, settings, session.scope === 'daily');
    const profile = data.profiles.find(entry => entry.name === settings.profile)!;
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (ENV_KEYS.has(key) || key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_USE_') || key.startsWith('ARVINUI_') || key === 'CLAUDECODE') delete env[key];
    for (const [key, value] of Object.entries(profile.env)) { if (value !== null) env[key] = value; }
    return { ...settings, env };
  }

  summary(session: SessionRecord): SessionSummary {
    const { jsonlPath, projectPath, ...publicSession } = session;
    const base = { ...publicSession, projectPath: session.scope === 'daily' ? undefined : projectPath, hasTranscript: Boolean(jsonlPath) };
    try {
      const { env: _env, ...settings } = this.resolve(session);
      return { ...base, ...settings };
    } catch (error) {
      let effective: AgentSettings = { ...BASE };
      try { effective = this.defaults(this.key(session)); } catch {}
      return { ...base, ...effective, configurationError: error instanceof Error ? error.message : '配置无效' };
    }
  }
}
