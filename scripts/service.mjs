import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer, isIP } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.join(root, '.runtime');
const statePath = path.join(runtime, 'server.json');
const logPath = path.join(runtime, 'server.log');
const lockPath = path.join(runtime, 'control.lock');
const entry = path.join(root, 'dist-server/server/index.js');
const action = process.argv[2];

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

function managed(state) {
  if (!alive(state.pid)) return false;
  try {
    const command = execFileSync('ps', ['-ww', '-p', String(state.pid), '-o', 'args='], { encoding: 'utf8' }).trim();
    return command.endsWith(` --arvinui-service=${state.token}`);
  } catch (error) {
    if (!alive(state.pid)) return false;
    throw new Error(`无法核对 PID ${state.pid} 的身份；为避免误停其他进程，已取消操作。`, { cause: error });
  }
}

function readState() {
  if (!fs.existsSync(statePath)) return undefined;
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  if (!Number.isSafeInteger(state.pid) || state.pid <= 1 || !/^[a-f0-9-]{36}$/.test(state.token) || !Number.isInteger(state.port) || state.port < 1 || state.port > 65535) {
    throw new Error(`进程记录无效，请检查 ${statePath}；不会据此停止任何进程。`);
  }
  return state;
}

async function lock() {
  const content = JSON.stringify({ pid: process.pid });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      fs.writeFileSync(lockPath, content, { flag: 'wx', mode: 0o600 });
      return () => {
        if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, 'utf8') === content) fs.unlinkSync(lockPath);
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner;
      let existing;
      try { existing = fs.readFileSync(lockPath, 'utf8'); owner = JSON.parse(existing).pid; }
      catch { await delay(50); continue; }
      if (!Number.isSafeInteger(owner) || owner <= 1) throw new Error(`控制锁无效，请确认没有启停脚本运行后移除 ${lockPath}`);
      if (alive(owner)) throw new Error('另一个启停操作正在进行，请稍后再试。');
      try { if (fs.readFileSync(lockPath, 'utf8') === existing) fs.unlinkSync(lockPath); }
      catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
    }
  }
  throw new Error(`无法取得控制锁，请稍后再试；如果锁损坏，请确认没有启停脚本运行后移除 ${lockPath}`);
}

async function waitForStop(state) {
  const deadline = Date.now() + 30_000;
  while (managed(state)) {
    if (Date.now() >= deadline) throw new Error(`PID ${state.pid} 尚未退出，保留进程记录，请检查 ${logPath} 后重试停止。`);
    await delay(150);
  }
  fs.rmSync(statePath, { force: true });
}

async function stop() {
  const state = readState();
  if (!state) {
    console.log('没有由 start.sh 管理的服务；不会停止通过 npm start 等方式启动的进程。');
    return;
  }
  if (!managed(state)) {
    fs.rmSync(statePath);
    console.log('服务已停止，已清除过期进程记录。');
    return;
  }
  console.log(`正在停止服务（PID ${state.pid}），运行中的 Agent 任务也将结束……`);
  try { process.kill(state.pid, 'SIGTERM'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  await waitForStop(state);
  console.log('服务已停止。');
}

async function available(host, port) {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', error => reject(new Error(`无法监听 ${host}:${port}（${error.code}），请确认 IP 属于本机、停止原服务或选择其他端口。`)));
    probe.listen(port, host, () => probe.close(resolve));
  });
}

async function start(options) {
  let dotenv;
  try { dotenv = await import('dotenv'); }
  catch { throw new Error('依赖未安装，请先在项目目录运行 npm ci。'); }
  dotenv.config({ path: path.join(root, '.env') });
  const rawHost = (options.host ?? process.env.ARVINUI_HOST ?? '127.0.0.1').trim();
  if (!isIP(rawHost) || rawHost.includes('%')) throw new Error('监听地址必须为具体 IPv4 或 IPv6 地址，不含端口、方括号或区域 ID');
  const host = isIP(rawHost) === 6 ? new URL(`http://[${rawHost}]`).hostname.slice(1, -1) : rawHost;
  if (['0.0.0.0', '::', '::ffff:0:0'].includes(host)) throw new Error('请指定具体监听 IP，不支持 0.0.0.0 或 :: 全网卡监听');
  process.env.ARVINUI_HOST = host;
  const rawPort = options.port ?? process.env.ARVINUI_PORT ?? '4310';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须是 1–65535 的整数，例如 ./start.sh --port 8080');
  process.env.ARVINUI_PORT = String(port);
  const listenOrigin = new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`).origin;

  const previous = readState();
  if (previous && managed(previous)) {
    if (previous.port !== port || (previous.host ?? '127.0.0.1') !== host) throw new Error(`服务已在 ${previous.host ?? '127.0.0.1'}:${previous.port} 运行，请先 ./stop.sh 再更改地址或端口。`);
    console.log(`服务已运行：${listenOrigin}（PID ${previous.pid}）。修改配置或更新代码后请先停止再启动。`);
    return;
  }
  if (previous) fs.rmSync(statePath);
  const dataDirectory = path.resolve(process.env.ARVINUI_HOME || path.join(homedir(), '.arvinui'));
  if ((host !== '::1' && !host.startsWith('127.')) || process.env.ARVINUI_PUBLIC_ORIGIN?.trim()) {
    const settingsPath = path.join(dataDirectory, 'config.json');
    let auth;
    try { auth = JSON.parse(fs.readFileSync(settingsPath, 'utf8')).auth; } catch {}
    if (auth?.enabled !== true || typeof auth.token !== 'string' || !/^[\x21-\x7e]{32,1024}$/.test(auth.token)) {
      throw new Error(`非本机监听或公开访问必须启用 Token 登录。请在 ${settingsPath} 配置 auth.enabled=true 和有效的 auth.token，然后重试。`);
    }
  }
  await available(host, port);
  const dataLock = path.join(dataDirectory, '.server.lock');
  if (fs.existsSync(dataLock)) {
    const owner = JSON.parse(fs.readFileSync(dataLock, 'utf8')).pid;
    if (Number.isSafeInteger(owner) && owner > 1 && alive(owner)) throw new Error(`数据目录已被运行中的服务（PID ${owner}）使用，请先在原启动方式中停止它。`);
  }

  if (!options['no-build']) {
    console.log('正在构建前端和后端……');
    const result = spawnSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('构建失败，未启动服务。请确认已运行 npm ci，并检查构建输出。');
  }
  if (!fs.existsSync(entry) || !fs.existsSync(path.join(root, 'dist/index.html'))) throw new Error('缺少生产构建，请运行 ./start.sh（不加 --no-build）。');
  if (fs.existsSync(logPath)) fs.renameSync(logPath, `${logPath}.1`);
  const log = fs.openSync(logPath, 'w', 0o600);
  const token = randomUUID();
  let child;
  try {
    child = spawn(process.execPath, [entry, `--arvinui-service=${token}`], { cwd: root, detached: true, stdio: ['ignore', log, log, 'ipc'] });
  } finally {
    fs.closeSync(log);
  }
  const state = { pid: child.pid, token, host, port };
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('服务在 60 秒内未完成启动。')), 60_000);
      const finish = error => { clearTimeout(timeout); if (error) reject(error); else resolve(); };
      child.once('error', finish);
      child.once('exit', (code, signal) => finish(new Error(`服务启动时退出（${signal || code}）。`)));
      child.once('spawn', () => {
        try {
          fs.writeFileSync(`${statePath}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
          fs.renameSync(`${statePath}.tmp`, statePath);
        } catch (error) { finish(error); }
      });
      child.on('message', message => { if (message?.type === 'arvinui:ready') finish(); });
    });
    console.log(`服务已启动（PID ${child.pid}），监听 ${listenOrigin}`);
    console.log(`访问：${process.env.ARVINUI_PUBLIC_ORIGIN?.trim() || listenOrigin}`);
    if (host !== '::1' && !host.startsWith('127.') && !process.env.ARVINUI_PUBLIC_ORIGIN?.trim()) console.log('此为 HTTP 直连，仅用于可信内网/VPN；公网请使用 HTTPS 反向代理。');
    console.log(`日志：${logPath}\n停止：${path.join(root, 'stop.sh')}`);
  } catch (error) {
    if (child.pid) {
      child.kill('SIGTERM');
      await waitForStop(state);
    }
    throw new Error(`${error.message}\n请查看日志：${logPath}`);
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

async function main() {
  if (!['start', 'stop'].includes(action)) throw new Error('请使用 start.sh 或 stop.sh。');
  const { values } = parseArgs({ args: process.argv.slice(3), options: { help: { type: 'boolean', short: 'h' }, ...(action === 'start' ? { host: { type: 'string' }, port: { type: 'string', short: 'p' }, 'no-build': { type: 'boolean' } } : {}) } });
  if (values.help) {
    console.log(action === 'start'
      ? '用法：./start.sh [--host 127.0.0.1] [--port 4310] [--no-build]\n默认构建并后台启动前后端。优先级：命令行 > ARVINUI_HOST / ARVINUI_PORT 环境变量 > .env > 默认值。\n--host 指定具体 IP，非本机地址必须配置 Token；HTTP 直连仅用于可信内网/VPN。\n--no-build 使用现有构建；公网请用 HTTPS 反向代理。'
      : '用法：./stop.sh\n停止由此项目 start.sh 启动的服务，同时结束运行中的 Agent 任务。');
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('需要 Node.js 22+。');
  process.env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`;
  process.chdir(root);
  process.umask(0o077);
  fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const unlock = await lock();
  process.once('exit', unlock);
  try { if (action === 'start') await start(values); else await stop(); }
  finally { unlock(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
