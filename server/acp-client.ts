import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export type AcpObject = Record<string, any>;
type Pending = { resolve: (value: AcpObject) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };

export class AcpClient {
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private sequence = 0;
  private buffer = '';
  private ended = false;
  private readonly exited: Promise<void>;

  constructor(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, private readonly update: (params: AcpObject) => void, private readonly request: (method: string, params: AcpObject) => Promise<AcpObject>) {
    this.process = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.process.stdout.setEncoding('utf8');
    this.process.stdout.on('data', chunk => this.receive(String(chunk)));
    this.process.stderr.resume();
    this.process.stdin.on('error', () => this.fail(new Error('Antigravity 输入通道已关闭')));
    this.process.on('error', () => this.fail(new Error('无法启动 Antigravity，请确认 agy 已安装；必要时设置 AGY_CLI_PATH')));
    this.exited = new Promise(resolve => {
      this.process.once('error', () => resolve());
      this.process.once('exit', () => { this.fail(new Error('Antigravity 进程已退出，未自动重发任务')); resolve(); });
    });
  }

  call(method: string, params: AcpObject, timeout = 30_000): Promise<AcpObject> {
    if (this.ended) return Promise.reject(new Error('Antigravity 连接已关闭'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = timeout ? setTimeout(() => { this.pending.delete(id); reject(new Error(`Antigravity ${method} 超时，未自动重试`)); }, timeout) : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: AcpObject): void { if (!this.ended) this.write({ jsonrpc: '2.0', method, params }); }

  private write(message: AcpObject): void {
    if (!this.ended && this.process.stdin.writable) this.process.stdin.write(JSON.stringify(message) + '\n');
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 16 * 1024 * 1024) { this.fail(new Error('Antigravity 消息过大')); void this.close(); return; }
    let end: number;
    while ((end = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line) as AcpObject;
        if (message.jsonrpc !== '2.0') throw new Error('invalid protocol');
        if (message.method && message.id !== undefined) {
          void this.request(String(message.method), message.params || {}).then(result => this.write({ jsonrpc: '2.0', id: message.id, result }), () => this.write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Client operation not supported or denied' } }));
        } else if (message.method === 'session/update') this.update(message.params || {});
        else if (typeof message.id === 'number') {
          const pending = this.pending.get(message.id);
          if (!pending) continue;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) pending.reject(new Error(`Antigravity ACP 请求失败（${Number(message.error.code) || '未知'}），请检查模型、网关与 CLI 配置；未自动切换模型`));
          else pending.resolve(message.result || {});
        }
      } catch { this.fail(new Error('Antigravity 返回了无效 ACP 消息')); void this.close(); return; }
    }
  }

  private fail(error: Error): void {
    this.ended = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }

  async close(): Promise<void> {
    this.fail(new Error('Antigravity 连接已结束'));
    const kill = (signal: NodeJS.Signals) => {
      if (!this.process.pid) return;
      try { if (process.platform === 'win32') this.process.kill(signal); else process.kill(-this.process.pid, signal); } catch {}
    };
    kill('SIGTERM');
    const timer = setTimeout(() => kill('SIGKILL'), 1500);
    await this.exited;
    clearTimeout(timer);
    kill('SIGKILL');
  }
}
