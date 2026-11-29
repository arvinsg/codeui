import fs from 'node:fs';
import path from 'node:path';

export const DAILY_AGENT = 'arvin-daily';
export const DAILY_TOOL_ERROR = '日常会话未开放文件、终端或联网工具，已停止本轮工具请求；如需工具，请新建项目会话';

export function prepareDailyAntigravity(directory: string): string {
  const native = path.join(directory, 'native');
  const workspace = path.join(directory, 'workspace');
  const agents = path.join(native, 'config/agents');
  const settings = path.join(native, 'antigravity-cli');
  for (const target of [native, path.join(native, 'config'), agents, settings, workspace]) {
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('日常 Agent 配置目录不能为符号链接');
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  }
  const files = [
    { name: path.join(agents, `${DAILY_AGENT}.md`), content: `---\nname: ${DAILY_AGENT}\ndescription: Daily conversation without file, terminal, web or delegation tools.\ntools: []\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: "off"\nmcpServers: []\nskills: []\nplugins: []\n---\n你是日常问答助手，帮助用户思考、学习和写作。当前没有文件、终端、网页或其他工具，不要调用工具、管理后台任务或委派任务，不要声称已经访问或修改本地文件。直接用文字回答用户的问题。\n` },
    { name: path.join(settings, 'settings.json'), content: JSON.stringify({ toolPermission: 'strict', permissions: { deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] } }) + '\n' },
  ];
  for (const file of files) {
    if (fs.lstatSync(file.name, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('日常 Agent 配置文件不能为符号链接');
    fs.writeFileSync(file.name, file.content, { mode: 0o600 });
  }
  return workspace;
}
