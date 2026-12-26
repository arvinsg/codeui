import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export type CodexObject = Record<string, any>;
type Pending = { resolve: (value: CodexObject) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };

export class CodexClient {
  readonly closed: Promise<Error>;
  error?: Error;
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private readonly failureListeners = new Set<(error: Error) => void>();
  private readonly exited: Promise<void>;
  private resolveClosed!: (error: Error) => void;
  private closing?: Promise<void>;
  private sequence = 0;
  private buffer = '';
  private readonly secrets: string[];

  constructor(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, private readonly notification: (method: string, params: CodexObject) => void, private readonly request: (method: string, params: CodexObject) => Promise<CodexObject>) {
    this.secrets = Object.entries(env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key) && value).map(([, value]) => value!);
    this.closed = new Promise(resolve => { this.resolveClosed = resolve; });
    this.process = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    this.process.stdout.setEncoding('utf8');
    this.process.stdout.on('data', chunk => this.receive(String(chunk)));
    this.process.stderr.resume();
    this.process.stdin.on('error', () => this.fail(new Error('Codex 输入通道已关闭')));
    this.exited = new Promise(resolve => {
      this.process.once('error', () => { this.fail(new Error('无法启动 Codex，请安装 CLI 或设置 CODEX_CLI_PATH')); resolve(); });
      this.process.once('exit', () => { this.fail(new Error('Codex 进程已退出，未自动重发任务')); resolve(); });
    });
  }

  safeError(value: unknown): string {
    let message = typeof value === 'string' ? value : 'Codex 请求失败';
    for (const secret of this.secrets) message = message.split(secret).join('[已隐藏]');
    return message.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏]').slice(0, 1500);
  }

  call(method: string, params: CodexObject, timeout = 30_000): Promise<CodexObject> {
    if (this.error) return Promise.reject(this.error);
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = timeout ? setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} 超时，未自动重试`)); }, timeout) : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: CodexObject = {}): void { this.write({ method, params }); }

  onFailure(listener: (error: Error) => void): () => void {
    if (this.error) listener(this.error);
    else this.failureListeners.add(listener);
    return () => this.failureListeners.delete(listener);
  }

  private write(message: CodexObject): void {
    if (!this.error && this.process.stdin.writable) this.process.stdin.write(JSON.stringify(message) + '\n');
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > 16 * 1024 * 1024) { this.fail(new Error('Codex 消息过大')); void this.close(); return; }
    let end: number;
    while (!this.error && (end = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, end).trim();
      this.buffer = this.buffer.slice(end + 1);
      if (!line) continue;
      try {
        const message = JSON.parse(line) as CodexObject;
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('invalid protocol');
        if (typeof message.method === 'string') {
          if (message.id !== undefined) {
            void this.request(message.method, message.params || {}).then(result => this.write({ id: message.id, result }), () => this.write({ id: message.id, error: { code: -32601, message: 'Client operation not supported or denied' } }));
          } else this.notification(message.method, message.params || {});
        } else if (typeof message.id === 'number') {
          const pending = this.pending.get(message.id);
          if (!pending) continue;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) pending.reject(new Error(`Codex：${this.safeError(message.error.message)}`));
          else pending.resolve(message.result || {});
        }
      } catch { this.fail(new Error('Codex 返回了无效的 App Server 消息')); void this.close(); return; }
    }
  }

  private fail(error: Error): void {
    if (this.error) return;
    this.error = error;
    this.resolveClosed(error);
    for (const listener of this.failureListeners) listener(error);
    this.failureListeners.clear();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.fail(new Error('Codex 连接已关闭'));
    this.closing = (async () => {
      const kill = (signal: NodeJS.Signals) => {
        if (!this.process.pid) return;
        try { if (process.platform === 'win32') this.process.kill(signal); else process.kill(-this.process.pid, signal); } catch {}
      };
      kill('SIGTERM');
      const timer = setTimeout(() => kill('SIGKILL'), 1500);
      await this.exited;
      clearTimeout(timer);
      kill('SIGKILL');
    })();
    return this.closing;
  }
}
