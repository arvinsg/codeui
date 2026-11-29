import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function acquireDataLock(directory: string): () => void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, '.server.lock');
  const token = JSON.stringify({ pid: process.pid, token: randomUUID() });
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isSymbolicLink()) throw new Error('数据目录锁不能为符号链接');
    let pid: number;
    try { pid = JSON.parse(fs.readFileSync(file, 'utf8')).pid; if (!Number.isInteger(pid) || pid <= 0) throw new Error(); }
    catch { throw new Error('数据目录锁无效，请确认旧服务已停止后移除 .server.lock'); }
    let alive = true;
    try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
    if (alive) throw new Error('该数据目录已被另一个 Arvin 服务使用，请先停止旧服务');
    fs.unlinkSync(file);
  }
  fs.writeFileSync(file, token, { flag: 'wx', mode: 0o600 });
  return () => { if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === token) fs.unlinkSync(file); };
}
