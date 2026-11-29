import { homedir } from 'node:os';
import path from 'node:path';

const dataDirectory = path.resolve(process.env.ARVINUI_HOME || path.join(homedir(), '.arvinui'));
const publicOrigin = process.env.ARVINUI_PUBLIC_ORIGIN?.trim();
if (publicOrigin) {
  const parsed = new URL(publicOrigin);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('ARVINUI_PUBLIC_ORIGIN 必须为不含路径或凭据的 HTTPS 来源');
}

export const config = {
  host: '127.0.0.1',
  publicOrigin: publicOrigin ? new URL(publicOrigin).origin : undefined,
  port: Number(process.env.ARVINUI_PORT || 4310),
  webPort: Number(process.env.ARVINUI_WEB_PORT || 5173),
  cliPath: process.env.CLAUDE_CLI_PATH || 'claude',
  agyPath: process.env.AGY_CLI_PATH || 'agy',
  agentDirectory: path.join(dataDirectory, 'agents'),
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
  dataDirectory,
  statePath: path.join(dataDirectory, 'state.json'),
  settingsPath: path.join(dataDirectory, 'config.json'),
  dailyDirectory: path.join(dataDirectory, 'daily'),
};

export const isAllowedOrigin = (origin: string | undefined): boolean => Boolean(origin && (origin === config.publicOrigin || isLoopbackOrigin(origin, config.port, config.webPort)));
export const isAllowedHost = (host: string | undefined): boolean => Boolean(host && (isLoopbackOrigin(`http://${host}`, config.port, config.webPort) || (config.publicOrigin && `https://${host}` === config.publicOrigin)));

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
