import { describe, expect, it, vi } from 'vitest';
import { AgentCommands, assertCommandAvailable, commandCatalogKey, normalizeCommands } from '../command-catalog.js';

describe('engine command discovery', () => {
  it('isolates the command cache by Antigravity connection mode without changing Claude keys', () => {
    const environment = { AGY_LLM_GATEWAY_API_KEY: 'private-key' };
    const connections = ['genai', 'openai', 'openai-direct'] as const;
    const keys = connections.map(connection => commandCatalogKey('project', 'model', 'antigravity', environment, connection));
    expect(new Set(keys).size).toBe(3);
    expect(keys.join('')).not.toContain('private-key');
    expect(commandCatalogKey('project', 'model', 'antigravity', environment)).toBe(keys[0]);
    expect(commandCatalogKey('project', 'model', 'claude', {}, 'genai')).toBe(commandCatalogKey('project', 'model', 'claude', {}, 'openai-direct'));
  });
  it('accepts SDK and ACP descriptions but filters workspace and CLI configuration operations', () => {
    const commands = normalizeCommands([{ name: 'review', description: '检查代码', input: { hint: '<path>' } }, { name: 'review', description: '新说明', argumentHint: '<file>' }, { name: 'login' }, { name: 'config' }, { name: 'model' }, { name: '../secret' }, { name: 'plugin:review' }]);
    expect(commands).toEqual([{ name: 'review', description: '新说明', argumentHint: '<file>' }, { name: 'plugin:review', description: '', argumentHint: '' }]);
    expect(() => assertCommandAvailable('login', commands)).toThrow('未开放');
  });

  it('replaces dynamic lists, isolates keys and bounds retention', () => {
    const catalog = new AgentCommands();
    catalog.update('claude', [{ name: 'review' }]);
    catalog.update('gemini', [{ name: 'explain' }]);
    catalog.update('claude', []);
    expect(catalog.get('claude')).toEqual({ commands: [], discovered: true });
    expect(catalog.get('gemini').commands[0].name).toBe('explain');
    for (let index = 0; index < 129; index++) catalog.update(String(index), []);
    expect(catalog.get('gemini').discovered).toBe(false);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60_000);
    try { expect(catalog.get('128').discovered).toBe(false); } finally { vi.restoreAllMocks(); }
  });

  it('discovers cold skills once, shares concurrent loads and reuses the short cache', async () => {
    const catalog = new AgentCommands();
    const discover = vi.fn(async () => [{ name: 'docx', description: 'Word documents' }]);
    const [first, second] = await Promise.all([catalog.load('project', discover), catalog.load('project', discover)]);
    expect(first).toEqual(second);
    expect(first.commands[0].name).toBe('docx');
    await catalog.load('project', discover);
    expect(discover).toHaveBeenCalledTimes(1);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try { await catalog.load('project', discover); expect(discover).toHaveBeenCalledTimes(2); }
    finally { vi.restoreAllMocks(); }
  });

  it('bounds discovery concurrency, cancels it on shutdown and does not cache failures', async () => {
    const catalog = new AgentCommands();
    const discover = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      const abort = () => reject(new Error('cancelled'));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    const first = expect(catalog.load('first', discover)).rejects.toThrow('cancelled');
    const second = expect(catalog.load('second', discover)).rejects.toThrow('cancelled');
    await expect(catalog.load('third', discover)).rejects.toThrow('正在读取其他项目');
    await catalog.shutdown();
    await Promise.all([first, second]);
    expect(catalog.get('first').discovered).toBe(false);
    expect((await catalog.load('first', async () => [{ name: 'retry' }])).commands[0].name).toBe('retry');
  });

  it('keeps newer runtime command updates over an older discovery result and isolates environments', async () => {
    const catalog = new AgentCommands();
    let finish = (_value: unknown) => {};
    const loading = catalog.load('project', () => new Promise(resolve => { finish = resolve; }));
    await Promise.resolve();
    catalog.update('project', [{ name: 'new-skill' }]);
    finish([{ name: 'old-skill' }]);
    expect((await loading).commands[0].name).toBe('new-skill');
    const first = commandCatalogKey('project', 'profile', 'claude', { HOME: '/home/first', ANTHROPIC_AUTH_TOKEN: 'secret' });
    expect(first).not.toContain('secret');
    expect(first).not.toBe(commandCatalogKey('project', 'profile', 'claude', { HOME: '/home/second', ANTHROPIC_AUTH_TOKEN: 'secret' }));
    expect(first).toBe(commandCatalogKey('project', 'profile', 'claude', { HOME: '/home/first', ANTHROPIC_AUTH_TOKEN: 'secret', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_AGENT_SDK_VERSION: 'changed-by-sdk' }));
  });
});
