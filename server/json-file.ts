import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class JsonFile<Data> {
  private raw: string | null = null;
  private current: Data;
  private stamp = '';

  constructor(readonly filePath: string, initial: Data, private readonly validate: (value: unknown) => asserts value is Data) {
    this.current = initial;
    this.read();
  }

  read(): Data {
    if (this.filePath === ':memory:') return structuredClone(this.current);
    const stat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error('配置或状态文件不能为符号链接');
    if (!stat) {
      if (this.raw !== null) throw new Error('配置或状态文件已被移除，请恢复文件；未自动回退');
      return structuredClone(this.current);
    }
    const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (stamp === this.stamp) return structuredClone(this.current);
    const raw = fs.readFileSync(this.filePath, 'utf8');
    if (raw !== this.raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        this.validate(parsed);
        this.current = parsed;
        this.raw = raw;
      } catch { throw new Error('配置或状态文件格式无效，请修复 JSON；未自动回退或覆盖文件'); }
    }
    this.stamp = stamp;
    return structuredClone(this.current);
  }

  write(next: Data): void {
    this.validate(next);
    if (this.filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(this.filePath, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) throw new Error('配置或状态文件不能为符号链接');
      const existing = stat ? fs.readFileSync(this.filePath, 'utf8') : null;
      if (existing !== this.raw) throw new Error('文件已被其他操作修改，请刷新后重试');
      const temporary = `${this.filePath}.${randomUUID()}.tmp`;
      const raw = `${JSON.stringify(next, null, 2)}\n`;
      try {
        const descriptor = fs.openSync(temporary, 'wx', 0o600);
        try { fs.writeFileSync(descriptor, raw); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
        fs.renameSync(temporary, this.filePath);
        this.raw = raw;
        this.stamp = '';
      } finally { fs.rmSync(temporary, { force: true }); }
    }
    this.current = structuredClone(next);
  }
}
