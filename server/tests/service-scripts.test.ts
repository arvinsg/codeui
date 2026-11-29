import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repository = process.cwd();
let directory: string;
let workspace: string;
let environment: NodeJS.ProcessEnv;
const children: ChildProcess[] = [];

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return address.port;
}

function invoke(action: 'start' | 'stop', args: string[] = [], env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ code: number; output: string }>(resolve => {
    execFile('bash', [path.join(workspace, `${action}.sh`), ...args], { cwd: directory, env: { ...environment, ...env }, timeout: 40_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code) || 1 : 0, output: stdout + stderr });
    });
  });
}

async function state(): Promise<{ pid: number; host: string; port: number; token: string }> {
  return JSON.parse(await readFile(path.join(workspace, '.runtime/server.json'), 'utf8'));
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'arvin-service-'));
  workspace = path.join(directory, 'workspace with spaces');
  await mkdir(path.join(workspace, 'scripts'), { recursive: true });
  for (const file of ['start.sh', 'stop.sh', 'scripts/service.mjs']) await copyFile(path.join(repository, file), path.join(workspace, file));
  await symlink(path.join(repository, 'node_modules'), path.join(workspace, 'node_modules'), 'dir');
  environment = { ...process.env, HOME: directory, ARVINUI_HOME: path.join(directory, 'data') };
  for (const key of ['ARVINUI_NODE_BIN', 'ARVINUI_HOST', 'ARVINUI_PORT', 'ARVINUI_WEB_PORT', 'ARVINUI_PUBLIC_ORIGIN', 'DOTENV_CONFIG_PATH', 'DOTENV_CONFIG_OVERRIDE']) delete environment[key];
  await writeFile(path.join(workspace, 'package.json'), JSON.stringify({ private: true, type: 'module', scripts: { build: 'node build.mjs' } }));
  await writeFile(path.join(workspace, 'build.mjs'), `
import fs from 'node:fs';
fs.mkdirSync('dist', { recursive: true });
fs.mkdirSync('dist-server/server', { recursive: true });
fs.writeFileSync('dist/index.html', '<html>test</html>');
fs.copyFileSync('server-fixture.mjs', 'dist-server/server/index.js');
fs.appendFileSync('builds.txt', 'build\\n');
`);
  await writeFile(path.join(workspace, 'server-fixture.mjs'), `
import fs from 'node:fs';
import { createServer } from 'node:http';
if (process.env.TEST_START_FAILURE === '1') { console.error('fixture startup failure'); process.exit(1); }
fs.appendFileSync('launches.txt', 'launch\\n');
const server = createServer((request, response) => {
  response.end(JSON.stringify({ port: process.env.ARVINUI_PORT, root: process.cwd(), literal: process.env.TEST_LITERAL }));
});
setTimeout(() => server.listen(Number(process.env.ARVINUI_PORT), '127.0.0.1', () => {
  if (process.connected) process.send({ type: 'arvinui:ready' });
}), Number(process.env.TEST_START_DELAY || 0));
process.once('SIGTERM', () => {
  fs.writeFileSync('stopped.txt', 'SIGTERM');
  server.close(() => process.exit(0));
});
`);
});

afterEach(async () => {
  const stopped = await invoke('stop');
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }
  expect(stopped.code, stopped.output).toBe(0);
  await rm(directory, { recursive: true, force: true });
}, 45_000);

describe('production service scripts', () => {
  it('shows help without starting a process or creating runtime files', async () => {
    expect((await invoke('start', ['--help'])).output).toContain('--port');
    expect((await invoke('stop', ['-h'])).code).toBe(0);
    await expect(stat(path.join(workspace, '.runtime'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await invoke('start', ['--unknown'])).code).toBe(1);
  });

  it.each(['0', '65536', '-1', '1.5', 'abc', ''])('rejects invalid port %j without starting a service', async port => {
    const result = await invoke('start', [`--port=${port}`]);
    expect(result).toMatchObject({ code: 1, output: expect.stringContaining('1–65535') });
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('builds and detaches one server, works outside the repository, and stops gracefully', async () => {
    const port = await freePort();
    const started = await invoke('start', ['--port', String(port)]);
    expect(started.code, started.output).toBe(0);
    const running = await state();
    expect(running.port).toBe(port);
    expect(await fetch(`http://127.0.0.1:${port}`).then(response => response.json())).toMatchObject({ port: String(port), root: await realpath(workspace) });
    expect((await stat(path.join(workspace, '.runtime/server.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(workspace, '.runtime/server.log'))).mode & 0o777).toBe(0o600);
    expect((await invoke('start', ['-p', String(port)])).output).toContain('服务已运行');
    expect(await state()).toEqual(running);
    expect(await readFile(path.join(workspace, 'builds.txt'), 'utf8')).toBe('build\n');
    expect((await invoke('start', ['--port', String(await freePort())])).code).toBe(1);
    await rm(path.join(workspace, 'node_modules'));
    await writeFile(path.join(workspace, '.env'), 'ARVINUI_PORT=99999\n');
    expect((await invoke('stop')).output).toContain('服务已停止');
    expect(await readFile(path.join(workspace, 'stopped.txt'), 'utf8')).toBe('SIGTERM');
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await invoke('stop')).code).toBe(0);
  }, 15_000);

  it('honors CLI > environment > dotenv precedence without evaluating shell expressions', async () => {
    const dotenvPort = await freePort();
    const literal = '$(touch should-not-exist)';
    await writeFile(path.join(workspace, '.env'), `ARVINUI_PORT=${dotenvPort}\nTEST_LITERAL="${literal}"\n`);
    expect((await invoke('start')).code).toBe(0);
    expect((await state()).port).toBe(dotenvPort);
    expect(await fetch(`http://127.0.0.1:${dotenvPort}`).then(response => response.json())).toMatchObject({ literal });
    await expect(stat(path.join(workspace, 'should-not-exist'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await invoke('stop')).code).toBe(0);
    const environmentPort = await freePort();
    expect((await invoke('start', ['--no-build'], { ARVINUI_PORT: String(environmentPort) })).code).toBe(0);
    expect((await state()).port).toBe(environmentPort);
    expect((await invoke('stop')).code).toBe(0);
    const cliPort = await freePort();
    expect((await invoke('start', ['--no-build', '-p', String(cliPort)], { ARVINUI_PORT: String(environmentPort) })).code).toBe(0);
    expect((await state()).port).toBe(cliPort);
    expect(await readFile(path.join(workspace, 'builds.txt'), 'utf8')).toBe('build\n');
    expect((await stat(path.join(workspace, '.runtime/server.log.1'))).isFile()).toBe(true);
  }, 15_000);

  it('rejects an occupied port without building or stopping its owner', async () => {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    try {
      const result = await invoke('start', ['-p', String(address.port)]);
      expect(result).toMatchObject({ code: 1, output: expect.stringContaining('EADDRINUSE') });
      expect(server.listening).toBe(true);
      await expect(stat(path.join(workspace, 'builds.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('clears stale and reused PIDs without signaling unrelated processes', async () => {
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push(unrelated);
    await once(unrelated, 'spawn');
    await mkdir(path.join(workspace, '.runtime'));
    for (const pid of [2_147_483_647, unrelated.pid]) {
      await writeFile(path.join(workspace, '.runtime/server.json'), JSON.stringify({ pid, port: 4310, token: randomUUID() }));
      expect((await invoke('stop')).output).toContain('过期进程记录');
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
    }
  });

  it('fails honestly when the backend exits, cleans up, and can restart', async () => {
    const port = await freePort();
    const failed = await invoke('start', ['-p', String(port)], { TEST_START_FAILURE: '1' });
    expect(failed).toMatchObject({ code: 1, output: expect.stringContaining('启动时退出') });
    expect(failed.output).not.toContain('服务已启动');
    expect(await readFile(path.join(workspace, '.runtime/server.log'), 'utf8')).toContain('fixture startup failure');
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await invoke('start', ['--no-build', '-p', String(port)])).code).toBe(0);
  }, 15_000);

  it('rejects a missing build and a data directory owned by an unmanaged service', async () => {
    const args = ['--no-build', '-p', String(await freePort())];
    expect((await invoke('start', args)).output).toContain('缺少生产构建');
    await mkdir(environment.ARVINUI_HOME!);
    await writeFile(path.join(environment.ARVINUI_HOME!, '.server.lock'), JSON.stringify({ pid: process.pid }));
    expect((await invoke('start', args)).output).toContain('数据目录已被运行中的服务');
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports missing dependencies and never starts an old build after a failed rebuild', async () => {
    const args = ['-p', String(await freePort())];
    expect((await invoke('start', args)).code).toBe(0);
    expect((await invoke('stop')).code).toBe(0);
    await writeFile(path.join(workspace, 'build.mjs'), 'process.exit(1);\n');
    expect((await invoke('start', args))).toMatchObject({ code: 1, output: expect.stringContaining('构建失败') });
    expect(await readFile(path.join(workspace, 'launches.txt'), 'utf8')).toBe('launch\n');
    await rm(path.join(workspace, 'node_modules'));
    expect((await invoke('start', args))).toMatchObject({ code: 1, output: expect.stringContaining('npm ci') });
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
  }, 15_000);

  it('recovers an abandoned control lock and serializes concurrent starts', async () => {
    await mkdir(path.join(workspace, '.runtime'));
    await writeFile(path.join(workspace, '.runtime/control.lock'), JSON.stringify({ pid: 2_147_483_647 }));
    const args = ['-p', String(await freePort())];
    const results = await Promise.all([invoke('start', args, { TEST_START_DELAY: '1000' }), invoke('start', args, { TEST_START_DELAY: '1000' })]);
    expect(results.some(result => result.code === 0), JSON.stringify(results)).toBe(true);
    expect(results.every(result => result.code === 0 || result.output.includes('另一个启停操作正在进行')), JSON.stringify(results)).toBe(true);
    expect(await readFile(path.join(workspace, 'launches.txt'), 'utf8')).toBe('launch\n');
  }, 15_000);

  it('records the configured address, honors host precedence and requires a restart to change it', async () => {
    const port = String(await freePort());
    await writeFile(path.join(workspace, '.env'), 'ARVINUI_HOST=127.0.0.1\n');
    expect((await invoke('start', ['-p', port])).code).toBe(0);
    expect((await state()).host).toBe('127.0.0.1');
    expect((await invoke('start', ['-p', port, '--host', '::1'])).output).toContain('先 ./stop.sh');
    expect((await invoke('stop')).code).toBe(0);
    await writeFile(path.join(workspace, '.env'), 'ARVINUI_HOST=invalid\n');
    expect((await invoke('start', ['-p', port, '--no-build'], { ARVINUI_HOST: '127.0.0.1' })).code).toBe(0);
    expect((await invoke('stop')).code).toBe(0);
    expect((await invoke('start', ['-p', port, '--no-build', '--host', '127.0.0.1'], { ARVINUI_HOST: 'invalid' })).code).toBe(0);
    expect((await state()).host).toBe('127.0.0.1');
  }, 15_000);

  it('rejects missing or invalid remote-access tokens before binding or building', async () => {
    const args = ['--host', '10.0.0.10', '--port', String(await freePort())];
    const configurations = [undefined, {}, { auth: { enabled: false } }, { auth: { enabled: true } }, { auth: { enabled: true, token: 'short-secret' } }];
    await mkdir(environment.ARVINUI_HOME!);
    for (const configuration of configurations) {
      if (configuration) await writeFile(path.join(environment.ARVINUI_HOME!, 'config.json'), JSON.stringify(configuration));
      const result = await invoke('start', args);
      expect(result).toMatchObject({ code: 1, output: expect.stringContaining('必须启用 Token') });
      expect(result.output).not.toContain('short-secret');
      await expect(stat(path.join(workspace, 'builds.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
    }
  });

  it.each(['0.0.0.0', '::', '::ffff:0.0.0.0', 'localhost', '127.0.0.1:8080'])('rejects ambiguous listening address %s', async host => {
    expect((await invoke('start', ['--host', host])).code).toBe(1);
    await expect(state()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('pins a project runtime when non-interactive SSH exposes an incompatible system Node', async () => {
    const binaries = path.join(directory, 'old-system-bin');
    await mkdir(binaries);
    await writeFile(path.join(binaries, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const env = { PATH: `${binaries}:${environment.PATH}` };
    expect((await invoke('start', ['--help'], env))).toMatchObject({ code: 1, output: expect.stringContaining('Node.js 22+') });
    expect((await invoke('start', ['--help'], { ...env, ARVINUI_NODE_BIN: process.execPath })).code).toBe(0);
    await mkdir(path.join(workspace, '.runtime'));
    await symlink(process.execPath, path.join(workspace, '.runtime/node'));
    const started = await invoke('start', ['--port', String(await freePort())], env);
    expect(started.code, started.output).toBe(0);
    expect((await invoke('stop', [], env)).code).toBe(0);
  }, 15_000);
});
