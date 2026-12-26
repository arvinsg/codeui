import { homedir, hostname } from 'node:os';
import { isIP } from 'node:net';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { InstanceIdentity } from '../shared/types.js';

const readPort = (name: string, fallback: number): number => {
  const value = process.env[name] ?? String(fallback);
  const port = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} 必须为 1–65535 的整数`);
  return port;
};

const dataDirectory = path.resolve(process.env.ARVINUI_HOME || path.join(homedir(), '.arvinui'));
const bundledCodex = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
const rawHost = (process.env.ARVINUI_HOST ?? '127.0.0.1').trim();
if (!isIP(rawHost) || rawHost.includes('%')) throw new Error('ARVINUI_HOST 必须为具体 IPv4 或 IPv6 地址，不含端口、方括号或区域 ID');
const host = isIP(rawHost) === 6 ? new URL(`http://[${rawHost}]`).hostname.slice(1, -1) : rawHost;
if (['0.0.0.0', '::', '::ffff:0:0'].includes(host)) throw new Error('请指定具体监听 IP，不支持 0.0.0.0 或 :: 全网卡监听');
const remoteAccess = host !== '::1' && !host.startsWith('127.');
const port = readPort('ARVINUI_PORT', 4310);
const authority = `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
const listenOrigin = new URL(`http://${authority}`).origin;
const publicOrigin = process.env.ARVINUI_PUBLIC_ORIGIN?.trim();
const instanceName = process.env.ARVINUI_INSTANCE_NAME?.trim();
if (instanceName && (Array.from(instanceName).length > 64 || /[\u0000-\u001f\u007f]/.test(instanceName))) throw new Error('ARVINUI_INSTANCE_NAME 最多 64 个字符，不能包含控制字符');
const instance: InstanceIdentity = { name: instanceName || hostname(), kind: remoteAccess || publicOrigin ? 'server' : 'local' };
if (publicOrigin) {
  const parsed = new URL(publicOrigin);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('ARVINUI_PUBLIC_ORIGIN 必须为不含路径或凭据的 HTTPS 来源');
}

export const config = {
  instance,
  host,
  listenOrigin,
  remoteAccess,
  requireAuth: remoteAccess || Boolean(publicOrigin),
  publicOrigin: publicOrigin ? new URL(publicOrigin).origin : undefined,
  port,
  webPort: readPort('ARVINUI_WEB_PORT', 5173),
  cliPath: process.env.CLAUDE_CLI_PATH || 'claude',
  agyPath: process.env.AGY_CLI_PATH || 'agy',
  codexPath: process.env.CODEX_CLI_PATH || (process.platform === 'darwin' && existsSync(bundledCodex) ? bundledCodex : 'codex'),
  agentDirectory: path.join(dataDirectory, 'agents'),
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
  dataDirectory,
  statePath: path.join(dataDirectory, 'state.json'),
  settingsPath: path.join(dataDirectory, 'config.json'),
  dailyDirectory: path.join(dataDirectory, 'daily'),
};

export const isAllowedOrigin = (origin: string | undefined): boolean => Boolean(origin && (origin === config.publicOrigin || (!config.publicOrigin && origin === config.listenOrigin) || isLoopbackOrigin(origin, config.port, config.webPort)));
export const isAllowedHost = (host: string | undefined): boolean => Boolean(host && ((!config.publicOrigin && (host === authority || host === new URL(config.listenOrigin).host)) || isLoopbackOrigin(`http://${host}`, config.port, config.webPort) || (config.publicOrigin && `https://${host}` === config.publicOrigin)));

export const isLoopbackOrigin = (origin: string | undefined, serverPort: number, webPort: number): boolean => {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]' || url.hostname === '::1';
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash && loopback && (port === serverPort || port === webPort);
  } catch {
    return false;
  }
};
