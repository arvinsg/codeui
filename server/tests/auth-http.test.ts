import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { get } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerFrame, SessionSummary, RunSnapshot } from '../../shared/types.js';

const token = 'integration-access-token-with-32-random-characters';
const headers = { 'Content-Type': 'application/json', 'X-Arvin-Request': '1' };
type Fixture = { directory: string; origin: string; child: ChildProcess; configuration: Record<string, unknown>; output: () => string };

async function start(publicOrigin = '', enabled = true, host = '127.0.0.1'): Promise<Fixture> {
  const directory = await mkdtemp(path.join(tmpdir(), 'arvin-auth-tests-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, host, resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const configuration = { version: 1, profiles: [{ name: 'test', env: { ANTHROPIC_BASE_URL: 'https://gateway.invalid', ANTHROPIC_API_KEY: 'model-key-not-access-token' } }], defaults: { global: { profile: 'test', effort: 'default', permissionMode: 'default' } }, auth: { enabled, token } };
  await writeFile(path.join(directory, 'config.json'), JSON.stringify(configuration), { mode: 0o600 });
  const executable = path.join(directory, 'fake-claude');
  await writeFile(executable, `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('test-only-cli');process.exit(0)}\nprocess.stdin.resume();setInterval(()=>{},1000);\n`, { mode: 0o700 });
  let output = '';
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, HOME: directory, ARVINUI_HOME: directory, ARVINUI_HOST: host, ARVINUI_PORT: String(port), ARVINUI_WEB_PORT: String(port), ARVINUI_PUBLIC_ORIGIN: publicOrigin, ARVINUI_INSTANCE_NAME: 'test-instance', CLAUDE_CONFIG_DIR: path.join(directory, 'claude'), CLAUDE_CLI_PATH: executable },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', chunk => { output += String(chunk); });
  child.stderr?.on('data', chunk => { output += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Auth test server startup timed out')); }, 10_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Auth server exited: ${code}`)); });
    child.stdout?.on('data', chunk => { if (String(chunk).includes('Arvin UI server:')) { clearTimeout(timer); resolve(); } });
  }).catch(async error => { await rm(directory, { recursive: true, force: true }); throw error; });
  return { directory, origin: `http://${host}:${port}`, child, configuration, output: () => output };
}

async function stop(fixture: Fixture) {
  if (fixture.child.exitCode === null) {
    const exit = once(fixture.child, 'exit');
    const timer = setTimeout(() => fixture.child.kill('SIGKILL'), 4000);
    fixture.child.kill('SIGTERM');
    await exit;
    clearTimeout(timer);
  }
  await rm(fixture.directory, { recursive: true, force: true });
}

async function login(fixture: Fixture, value = token, extraHeaders: Record<string, string> = {}) {
  const response = await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers: { ...headers, ...extraHeaders }, body: JSON.stringify({ token: value }) });
  expect(response.status).toBe(200);
  return { cookie: response.headers.get('set-cookie')!.split(';')[0], response };
}

function socket(fixture: Fixture, cookie?: string, origin = fixture.origin) {
  return new WebSocket(fixture.origin.replace('http:', 'ws:') + '/ws', { origin, headers: cookie ? { Cookie: cookie } : {} });
}

function frame(connection: WebSocket, predicate: (frame: ServerFrame) => boolean): Promise<ServerFrame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { connection.off('message', receive); reject(new Error('Timed out waiting for test frame')); }, 8000);
    const receive = (data: WebSocket.RawData) => {
      const message = JSON.parse(String(data)) as ServerFrame;
      if (predicate(message)) { clearTimeout(timer); connection.off('message', receive); resolve(message); }
    };
    connection.on('message', receive);
  });
}

describe('HTTP and WebSocket token authentication', () => {
  let fixture: Fixture;
  beforeAll(async () => { fixture = await start(); }, 15000);
  afterAll(async () => { if (fixture) await stop(fixture); });

  it('keeps only authentication status public and protects every workspace API', async () => {
    const status = await fetch(fixture.origin + '/api/auth/status');
    expect(status.headers.get('cache-control')).toBe('no-store');
    expect(await status.json()).toEqual({ enabled: true, authenticated: false, expiresAt: null, instance: { name: 'test-instance', kind: 'local' } });
    for (const endpoint of ['/api/profiles', '/api/projects', '/api/sessions', '/api/sessions/private/export', '/api/runs', '/api/storage', '/api/health', '/api/missing']) {
      const response = await fetch(fixture.origin + endpoint);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(token);
    }
    expect((await fetch(fixture.origin + '/api/projects', { method: 'POST', headers, body: '{}' })).status).toBe(401);
    expect((await fetch(fixture.origin + '/api/profiles/test/check', { method: 'POST', headers, body: '{}' })).status).toBe(401);
  });

  it('requires the origin and CSRF boundary, and never accepts a token in the URL', async () => {
    const body = JSON.stringify({ token });
    expect((await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status).toBe(403);
    expect((await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers: { ...headers, Origin: 'https://evil.example' }, body })).status).toBe(403);
    expect((await fetch(fixture.origin + '/api/projects?token=' + token)).status).toBe(401);
    expect((await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ token: 'wrong' }) })).status).toBe(401);
  });

  it('issues an HttpOnly session cookie without exposing the master token and preserves auth on profile edits', async () => {
    const { cookie, response } = await login(fixture);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict; Max-Age=');
    expect(response.headers.get('set-cookie')).not.toContain(token);
    expect(await response.text()).not.toContain(token);
    const status = await fetch(fixture.origin + '/api/auth/status', { headers: { Cookie: cookie } });
    expect(await status.json()).toMatchObject({ instance: { name: 'test-instance', kind: 'local' } });
    const profiles = await fetch(fixture.origin + '/api/profiles', { headers: { Cookie: cookie } });
    expect(profiles.status).toBe(200);
    expect(await profiles.text()).not.toMatch(/integration-access-token|model-key-not-access-token/);
    expect((await fetch(fixture.origin + '/api/profiles', { method: 'POST', headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ name: 'added', env: { ANTHROPIC_BASE_URL: 'https://example.invalid' }, auth: { enabled: false } }) })).status).toBe(200);
    expect(JSON.parse(await readFile(path.join(fixture.directory, 'config.json'), 'utf8')).auth).toEqual({ enabled: true, token });
    expect((await fetch(fixture.origin + '/api/daily/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' })).status).toBe(403);
  });

  it('rejects anonymous and foreign-origin websocket handshakes', async () => {
    const { cookie } = await login(fixture);
    for (const [credential, origin, status] of [[undefined, fixture.origin, 401], [cookie, 'https://evil.example', 403]] as const) {
      const connection = socket(fixture, credential, origin);
      await new Promise<void>((resolve, reject) => {
        connection.once('open', () => { connection.close(); reject(new Error('Unexpected websocket authentication success')); });
        connection.once('error', reject);
        connection.once('unexpected-response', (_request, response) => { expect(response.statusCode).toBe(status); response.resume(); connection.removeAllListeners('error'); connection.on('error', () => {}); connection.terminate(); resolve(); });
      });
    }
  });

  it('keeps a submitted task running across disconnection and logout, without invoking a real model', async () => {
    const { cookie } = await login(fixture);
    const { session } = await fetch(fixture.origin + '/api/daily/sessions', { method: 'POST', headers: { ...headers, Cookie: cookie }, body: '{}' }).then(response => response.json()) as { session: SessionSummary };
    const connection = socket(fixture, cookie);
    await once(connection, 'open');
    const accepted = frame(connection, message => message.type === 'chat.accepted');
    connection.send(JSON.stringify({ type: 'chat.send', requestId: 'auth-background-task', sessionId: session.id, text: 'Wait in the fake CLI without any tools or model calls.' }));
    await accepted;
    const disconnected = once(connection, 'close');
    connection.close();
    await disconnected;
    const second = socket(fixture, cookie);
    await once(second, 'open');
    const closed = once(second, 'close');
    const logout = await fetch(fixture.origin + '/api/auth/logout', { method: 'POST', headers: { ...headers, Cookie: cookie }, body: '{}' });
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await closed)[0]).toBe(4401);
    expect((await fetch(fixture.origin + '/api/runs', { headers: { Cookie: cookie } })).status).toBe(401);
    const next = await login(fixture);
    const { runs } = await fetch(fixture.origin + '/api/runs', { headers: { Cookie: next.cookie } }).then(response => response.json()) as { runs: Array<RunSnapshot & { sessionId: string }> };
    expect(runs).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId: session.id, isRunning: true })]));
    const control = socket(fixture, next.cookie);
    await once(control, 'open');
    const finished = frame(control, message => message.type === 'event' && message.event.type === 'run.finished');
    control.send(JSON.stringify({ type: 'chat.abort', sessionId: session.id }));
    await finished;
    control.close();
  }, 15000);

  it('rejects a malformed websocket host without terminating the backend', async () => {
    const connection = new WebSocket(fixture.origin.replace('http:', 'ws:') + '/ws', { origin: fixture.origin, headers: { Host: '[invalid' } });
    await new Promise<void>((resolve, reject) => {
      connection.once('open', () => { connection.close(); reject(new Error('Unexpected websocket authentication success')); });
      connection.once('error', reject);
      connection.once('unexpected-response', (_request, response) => { expect(response.statusCode).toBe(403); response.resume(); connection.removeAllListeners('error'); connection.on('error', () => {}); connection.terminate(); resolve(); });
    });
    expect((await fetch(fixture.origin + '/api/auth/status')).status).toBe(200);
    expect(fixture.child.exitCode).toBeNull();
  });

  it('revokes existing sessions and idle sockets when the token rotates', async () => {
    const { cookie } = await login(fixture);
    const connection = socket(fixture, cookie);
    await once(connection, 'open');
    const closed = once(connection, 'close');
    await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify({ ...fixture.configuration, auth: { enabled: true, token: `${token}-rotated` } }));
    expect((await closed)[0]).toBe(4401);
    expect((await fetch(fixture.origin + '/api/profiles', { headers: { Cookie: cookie } })).status).toBe(401);
    const next = await login(fixture, `${token}-rotated`);
    expect((await fetch(fixture.origin + '/api/profiles', { headers: { Cookie: next.cookie } })).status).toBe(200);
    await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify(fixture.configuration));
  });

  it('fails closed on malformed or removed configuration', async () => {
    const { cookie } = await login(fixture);
    await writeFile(path.join(fixture.directory, 'config.json'), '{ malformed');
    expect((await fetch(fixture.origin + '/api/auth/status')).status).toBe(503);
    expect((await fetch(fixture.origin + '/api/projects', { headers: { Cookie: cookie } })).status).toBe(503);
    await rm(path.join(fixture.directory, 'config.json'));
    expect((await fetch(fixture.origin + '/api/auth/status')).status).toBe(503);
    await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify(fixture.configuration));
    expect((await fetch(fixture.origin + '/api/projects', { headers: { Cookie: cookie } })).status).toBe(401);
    expect(fixture.output()).not.toContain(token);
  });

  it('rate limits repeated wrong tokens', async () => {
    await login(fixture);
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ token: 'wrong' }) })).status).toBe(401);
    const response = await fetch(fixture.origin + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ token }) });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('explicit HTTPS reverse-proxy deployment', () => {
  it('allows only the configured public origin, uses Secure cookies and refuses unauthenticated public mode', async () => {
    const fixture = await start('https://arvin.example');
    try {
      const extraHeaders = { Origin: 'https://arvin.example', Host: 'arvin.example' };
      const { cookie, response } = await login(fixture, token, extraHeaders);
      expect(cookie).toMatch(/^__Host-arvin_session_/);
      expect(response.headers.get('set-cookie')).toContain('; Secure');
      expect((await fetch(fixture.origin + '/api/projects', { headers: { ...extraHeaders, Cookie: cookie } })).status).toBe(200);
      expect((await fetch(fixture.origin + '/api/projects', { headers: { ...extraHeaders, Origin: 'https://other.example', Cookie: cookie } })).status).toBe(403);
      await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify({ ...fixture.configuration, auth: { enabled: false } }));
      expect((await fetch(fixture.origin + '/api/projects', { headers: { ...extraHeaders, Cookie: cookie } })).status).toBe(503);
    } finally { await stop(fixture); }
    await expect(start('https://arvin.example', false)).rejects.toThrow('Auth server exited');
  }, 20000);
});

const networkAddress = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;

describe.skipIf(!networkAddress)('authenticated private IP access', () => {
  it('refuses to start on a non-loopback interface when authentication is disabled', async () => {
    await expect(start('', false, networkAddress)).rejects.toThrow('Auth server exited');
  }, 15_000);

  it('protects direct-IP HTTP and websocket traffic and fails closed if auth is removed at runtime', async () => {
    const fixture = await start('', true, networkAddress);
    try {
      expect(await fetch(fixture.origin + '/api/auth/status').then(response => response.json())).toMatchObject({ enabled: true, authenticated: false });
      expect((await fetch(fixture.origin + '/api/projects')).status).toBe(401);
      const { cookie, response } = await login(fixture, token, { Origin: fixture.origin });
      expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict;');
      expect(response.headers.get('set-cookie')).not.toContain('Secure');
      expect(cookie).not.toMatch(/^__Host-/);
      expect((await fetch(fixture.origin + '/api/projects', { headers: { Cookie: cookie, Origin: fixture.origin } })).status).toBe(200);
      expect((await fetch(fixture.origin + '/api/projects', { headers: { Cookie: cookie, Origin: 'http://evil.example' } })).status).toBe(403);
      const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
        get(fixture.origin + '/api/projects', { headers: { Cookie: cookie, Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); }).once('error', reject);
      });
      expect(foreignHost).toBe(403);
      expect((await fetch(fixture.origin + '/api/daily/sessions', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
      for (const [credential, origin, status] of [[undefined, fixture.origin, 401], [cookie, 'http://evil.example', 403]] as const) {
        const connection = socket(fixture, credential, origin);
        await new Promise<void>((resolve, reject) => {
          connection.once('open', () => { connection.close(); reject(new Error('Unexpected remote websocket access')); });
          connection.once('error', reject);
          connection.once('unexpected-response', (_request, response) => { expect(response.statusCode).toBe(status); response.resume(); connection.removeAllListeners('error'); connection.on('error', () => {}); connection.terminate(); resolve(); });
        });
      }
      const connection = socket(fixture, cookie);
      await once(connection, 'open');
      try {
        const closed = once(connection, 'close');
        await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify({ ...fixture.configuration, auth: { enabled: false } }));
        expect((await fetch(fixture.origin + '/api/projects', { headers: { Cookie: cookie } })).status).toBe(503);
        expect((await closed)[0]).toBe(4401);
      } finally { connection.close(); }
      for (const auth of [undefined, { enabled: true, token: 'short' }]) {
        await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify({ ...fixture.configuration, auth }));
        expect((await fetch(fixture.origin + '/api/auth/status')).status).toBe(503);
      }
      await writeFile(path.join(fixture.directory, 'config.json'), JSON.stringify(fixture.configuration));
      expect((await fetch(fixture.origin + '/api/projects', { headers: { Cookie: cookie } })).status).toBe(401);
      expect(fixture.output()).not.toContain(token);
    } finally { await stop(fixture); }
  }, 15_000);
});
