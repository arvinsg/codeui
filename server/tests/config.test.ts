import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hostname } from 'node:os';

beforeEach(() => {
  vi.resetModules();
  for (const name of ['ARVINUI_HOST', 'ARVINUI_PORT', 'ARVINUI_WEB_PORT', 'ARVINUI_PUBLIC_ORIGIN', 'ARVINUI_INSTANCE_NAME']) vi.stubEnv(name, undefined);
});

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('instance identity', () => {
  it('uses the server hostname when no display name is configured', async () => {
    expect((await import('../config.js')).config.instance).toEqual({ name: hostname(), kind: 'local' });
  });

  it('uses a trimmed deployment name and identifies remote listening', async () => {
    vi.stubEnv('ARVINUI_INSTANCE_NAME', '  zero  ');
    vi.stubEnv('ARVINUI_HOST', '10.0.0.10');
    expect((await import('../config.js')).config.instance).toEqual({ name: 'zero', kind: 'server' });
  });

  it('keeps the deployment name behind a proxy instead of using the browser address', async () => {
    vi.stubEnv('ARVINUI_INSTANCE_NAME', 'dev');
    vi.stubEnv('ARVINUI_PUBLIC_ORIGIN', 'https://arvin.example');
    expect((await import('../config.js')).config.instance).toEqual({ name: 'dev', kind: 'server' });
  });

  it.each(['invalid\nname', 'invalid\u007fname', 'name'.repeat(17)])('rejects invalid display names %j', async name => {
    vi.stubEnv('ARVINUI_INSTANCE_NAME', name);
    await expect(import('../config.js')).rejects.toThrow('ARVINUI_INSTANCE_NAME');
  });
});

describe('server ports', () => {
  it('uses defaults and accepts a custom production port', async () => {
    vi.stubEnv('ARVINUI_PORT', undefined);
    vi.stubEnv('ARVINUI_WEB_PORT', undefined);
    expect((await import('../config.js')).config).toMatchObject({ host: '127.0.0.1', port: 4310, webPort: 5173 });
    vi.resetModules();
    vi.stubEnv('ARVINUI_PORT', '8080');
    const { config, isAllowedHost, isAllowedOrigin } = await import('../config.js');
    expect(config.port).toBe(8080);
    expect(isAllowedHost('127.0.0.1:8080')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:8080')).toBe(true);
    expect(isAllowedHost('127.0.0.1:4310')).toBe(false);
  });

  it.each(['ARVINUI_PORT', 'ARVINUI_WEB_PORT'])('rejects invalid %s instead of binding an unexpected port', async name => {
    for (const value of ['0', '65536', '-1', '1.5', 'NaN', '', '1e3']) {
      vi.resetModules();
      vi.stubEnv(name, value);
      await expect(import('../config.js')).rejects.toThrow(`${name} 必须为 1–65535 的整数`);
    }
  });
});

describe('explicit listening addresses', () => {
  it('requires authentication for a concrete remote IP and only allows its configured origin', async () => {
    vi.stubEnv('ARVINUI_HOST', '10.0.0.10');
    vi.stubEnv('ARVINUI_PORT', '8080');
    const { config, isAllowedHost, isAllowedOrigin } = await import('../config.js');
    expect(config).toMatchObject({ host: '10.0.0.10', requireAuth: true, remoteAccess: true, listenOrigin: 'http://10.0.0.10:8080' });
    expect(isAllowedHost('10.0.0.10:8080')).toBe(true);
    expect(isAllowedOrigin('http://10.0.0.10:8080')).toBe(true);
    for (const host of ['10.0.0.10:5173', '10.0.0.11:8080', 'evil.example:8080', 'user@10.0.0.10:8080', '10.0.0.10:8080/path']) expect(isAllowedHost(host)).toBe(false);
    for (const origin of ['http://10.0.0.10:5173', 'http://10.0.0.11:8080', 'https://evil.example', 'null', 'http://10.0.0.10:8080/path']) expect(isAllowedOrigin(origin)).toBe(false);
  });

  it.each(['', 'localhost', '0.0.0.0', '::', '::ffff:0.0.0.0', '0:0:0:0:0:0:0:0', '10.0.0.10:8080', 'http://10.0.0.10', '[::1]', '::1%lo0'])('rejects ambiguous or wildcard address %j', async host => {
    vi.stubEnv('ARVINUI_HOST', host);
    await expect(import('../config.js')).rejects.toThrow();
  });

  it('normalizes IPv6 and keeps local-only access optional', async () => {
    vi.stubEnv('ARVINUI_HOST', '0:0:0:0:0:0:0:1');
    const { config, isAllowedHost, isAllowedOrigin } = await import('../config.js');
    expect(config).toMatchObject({ host: '::1', remoteAccess: false, requireAuth: false, listenOrigin: 'http://[::1]:4310' });
    expect(isAllowedHost('[::1]:4310')).toBe(true);
    expect(isAllowedOrigin('http://[::1]:4310')).toBe(true);
    vi.resetModules();
    vi.stubEnv('ARVINUI_HOST', 'fd00::1234');
    expect((await import('../config.js')).config).toMatchObject({ requireAuth: true, listenOrigin: 'http://[fd00::1234]:4310' });
  });

  it('does not downgrade HTTPS reverse-proxy access to direct HTTP', async () => {
    vi.stubEnv('ARVINUI_HOST', '10.0.0.10');
    vi.stubEnv('ARVINUI_PUBLIC_ORIGIN', 'https://arvin.example');
    const { config, isAllowedHost, isAllowedOrigin } = await import('../config.js');
    expect(config.requireAuth).toBe(true);
    expect(isAllowedHost('arvin.example')).toBe(true);
    expect(isAllowedOrigin('https://arvin.example')).toBe(true);
    expect(isAllowedHost('10.0.0.10:4310')).toBe(false);
    expect(isAllowedOrigin('http://10.0.0.10:4310')).toBe(false);
  });
});
