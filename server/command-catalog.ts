import type { AgentCommand, CommandCatalog, GatewayConnection } from '../shared/types.js';
import { createHash } from 'node:crypto';
import { AGY_ENV_KEYS, ENV_KEYS } from './configuration.js';

const reserved = new Set(['new', 'model', 'clear', 'reset', 'exit', 'quit', 'resume', 'fork', 'rename', 'rewind', 'sessions', 'agents', 'hooks', 'login', 'logout', 'config', 'settings', 'permissions', 'init', 'install', 'uninstall', 'update', 'upgrade', 'mcp', 'plugin', 'plugins', 'ide', 'terminal-setup', 'doctor', 'theme', 'statusline', 'vim', 'keybindings', 'add-dir', 'memory', 'update-config', 'fewer-permission-prompts', 'auto-mode-setup', 'color', 'output-style', 'effort', 'fast', 'heapdump']);

export function normalizeCommands(value: unknown): AgentCommand[] {
  if (!Array.isArray(value)) return [];
  const commands = new Map<string, AgentCommand>();
  for (const item of value.slice(0, 500)) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, any>;
    if (typeof entry.name !== 'string' || !/^[\p{L}\p{N}_:-]{1,100}$/u.test(entry.name) || entry.name.startsWith('__') || reserved.has(entry.name.toLowerCase())) continue;
    const description = typeof entry.description === 'string' ? entry.description.slice(0, 500) : '';
    const argumentHint = typeof entry.argumentHint === 'string' ? entry.argumentHint : typeof entry.input?.hint === 'string' ? entry.input.hint : '';
    commands.set(entry.name, { name: entry.name, description, argumentHint: argumentHint.slice(0, 200) });
  }
  return [...commands.values()];
}

export function assertCommandAvailable(name: string, commands: AgentCommand[]): void {
  if (!commands.some(command => command.name === name)) throw new Error(`当前引擎未开放 /${name}；请从 / 菜单选择可用命令。配置、登录等操作请在原 CLI 中管理`);
}

export class AgentCommands {
  private readonly entries = new Map<string, { commands: AgentCommand[]; expires: number }>();
  private readonly pending = new Map<string, { promise: Promise<CommandCatalog>; controller: AbortController }>();

  update(key: string, value: unknown): AgentCommand[] {
    const commands = normalizeCommands(value);
    this.entries.delete(key);
    this.entries.set(key, { commands, expires: Date.now() + 60_000 });
    while (this.entries.size > 128) this.entries.delete(this.entries.keys().next().value!);
    return commands;
  }

  get(key: string): CommandCatalog {
    const entry = this.entries.get(key);
    if (entry && entry.expires > Date.now()) return { commands: entry.commands, discovered: true };
    this.entries.delete(key);
    return { commands: [], discovered: false };
  }

  async load(key: string, discover: (signal: AbortSignal) => Promise<unknown>): Promise<CommandCatalog> {
    const cached = this.get(key);
    if (cached.discovered) return cached;
    const pending = this.pending.get(key);
    if (pending) return pending.promise;
    if (this.pending.size >= 2) throw new Error('正在读取其他项目的技能，请稍后重新打开 / 菜单');
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => discover(controller.signal)).then(value => {
      const latest = this.get(key);
      return latest.discovered ? latest : { commands: this.update(key, value), discovered: true };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, { promise, controller });
    return promise;
  }

  async shutdown(): Promise<void> {
    const pending = [...this.pending.values()];
    for (const entry of pending) entry.controller.abort();
    await Promise.allSettled(pending.map(entry => entry.promise));
  }
}

export const commandCatalog = new AgentCommands();
export const commandCatalogKey = (projectId: string, profile: string, engine: string, environment: NodeJS.ProcessEnv, connection: GatewayConnection = 'genai'): string => JSON.stringify([projectId, profile, engine, engine === 'antigravity' ? connection : null, createHash('sha256').update(JSON.stringify([...ENV_KEYS, ...AGY_ENV_KEYS, 'HOME', 'PATH', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME'].map(key => [key, environment[key] || '']))).digest('hex')]);
