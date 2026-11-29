import { afterEach, describe, expect, it, vi } from 'vitest';
import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import fs from 'node:fs/promises';
import { discoverCommands } from '../command-discovery.js';
import { openAntigravity } from '../antigravity.js';
import type { PreparedProfile } from '../configuration.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
vi.mock('../antigravity.js', () => ({ openAntigravity: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });
const profile: PreparedProfile = { engine: 'claude', connection: 'genai', env: { ANTHROPIC_BASE_URL: 'https://unused.example', ANTHROPIC_AUTH_TOKEN: 'test-only-token' } };

describe('metadata-only command discovery', () => {
  it('reads installed SDK skills without prompts, persistence, tools, MCP servers or hooks', async () => {
    const close = vi.fn();
    const commands = [{ name: 'docx', description: 'Word documents', argumentHint: '' }];
    vi.mocked(query).mockReturnValue({ supportedCommands: async () => commands, close } as unknown as Query);
    expect(await discoverCommands('/project', profile, new AbortController().signal)).toEqual(commands);
    const options = vi.mocked(query).mock.calls[0][0];
    expect(options.options).toMatchObject({ cwd: '/project', persistSession: false, tools: [], strictMcpConfig: true, mcpServers: {}, settingSources: ['user', 'project', 'local'], settings: { disableAllHooks: true, apiKeyHelper: '' } });
    expect(options.options).not.toHaveProperty('sessionId');
    expect(options.options).not.toHaveProperty('resume');
    const received: SDKUserMessage[] = [];
    for await (const message of options.prompt as AsyncIterable<SDKUserMessage>) received.push(message);
    expect(received).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes the SDK process on errors and timeouts rather than retaining a silent discovery', async () => {
    const close = vi.fn();
    vi.mocked(query).mockReturnValue({ supportedCommands: async () => { throw new Error('CLI unavailable'); }, close } as unknown as Query);
    await expect(discoverCommands('/project', profile, new AbortController().signal)).rejects.toThrow('CLI unavailable');
    expect(close).toHaveBeenCalledOnce();
    vi.useFakeTimers();
    vi.mocked(query).mockReturnValue({ supportedCommands: () => new Promise(() => {}), close } as unknown as Query);
    const result = expect(discoverCommands('/project', profile, new AbortController().signal)).rejects.toThrow('取消或超时');
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('uses a disposable ACP session, never prompts the agent, and removes all temporary files', async () => {
    let temporary = '';
    const close = vi.fn(async () => {});
    const call = vi.fn(async () => ({ sessionId: 'discovery-session' }));
    vi.mocked(openAntigravity).mockImplementation(async (_profile, directory, _cwd, _mode, _signal, update) => {
      temporary = directory;
      await fs.writeFile(`${directory}/native-session`, 'temporary');
      update({ sessionId: 'discovery-session', update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', input: { hint: '<file>' } }] } });
      return { client: { call }, close } as unknown as Awaited<ReturnType<typeof openAntigravity>>;
    });
    expect(await discoverCommands('/project', { ...profile, engine: 'antigravity' }, new AbortController().signal)).toEqual([{ name: 'review', input: { hint: '<file>' } }]);
    expect(call.mock.calls).toEqual([['session/new', { cwd: '/project', mcpServers: [] }]]);
    expect(close).toHaveBeenCalledOnce();
    await expect(fs.stat(temporary)).rejects.toThrow();
  });

  it('does not report an empty catalog when ACP omits discovery, and cleans up on failure', async () => {
    let temporary = '';
    const close = vi.fn(async () => {});
    vi.mocked(openAntigravity).mockImplementation(async (_profile, directory) => {
      temporary = directory;
      return { client: { call: async () => ({ sessionId: 'unsupported' }) }, close } as unknown as Awaited<ReturnType<typeof openAntigravity>>;
    });
    await expect(discoverCommands('/project', { ...profile, engine: 'antigravity' }, new AbortController().signal)).rejects.toThrow('未提供技能或命令列表');
    expect(close).toHaveBeenCalledOnce();
    await expect(fs.stat(temporary)).rejects.toThrow();
  });
});
