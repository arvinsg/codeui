import fs from 'node:fs';
import path from 'node:path';
import type { ProjectSearch } from '../shared/types.js';
import { promptReferences } from '../shared/prompt-input.js';

const excluded = new Set(['.git', '.hg', '.svn', 'node_modules', 'dist', 'dist-server', 'build', 'coverage', '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__', 'vendor', 'target', '.ssh', '.aws', '.gnupg']);
const hidden = (name: string): boolean => excluded.has(name) || /^\.env(?:\.|$)/i.test(name) || /^(?:credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519|ecdsa)(?:\..*)?)$/i.test(name) || /\.(?:pem|key|p12|pfx)$/i.test(name) || /[\u0000-\u001f\u007f]/u.test(name);
const inside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

function checkPath(relative: string): void {
  if (!relative || relative.length > 1000 || path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some(part => part === '..' || hidden(part))) throw new Error('只能引用项目内的普通文件或目录，不能引用敏感或被排除的路径');
}

export function validatePromptReferences(root: string, text: string, daily = false): void {
  const references = promptReferences(text);
  if (!references.length) return;
  if (daily) throw new Error('日常会话不支持项目文件引用，请切换到项目会话');
  const realRoot = fs.realpathSync(root);
  for (const relative of references) {
    checkPath(relative);
    let target: string;
    try { target = fs.realpathSync(path.join(realRoot, relative)); }
    catch { throw new Error(`引用的路径不存在或不可访问：${relative}`); }
    if (!inside(realRoot, target)) throw new Error(`引用不能越出项目目录：${relative}`);
    checkPath(path.relative(realRoot, target));
    const stat = fs.statSync(target);
    if (!stat.isFile() && !stat.isDirectory()) throw new Error(`不支持引用此类型的路径：${relative}`);
  }
}

export class ProjectFiles {
  private readonly cache = new Map<string, { expires: number; result: ProjectSearch }>();
  private readonly pending = new Map<string, Promise<ProjectSearch>>();

  async search(root: string, query: string): Promise<ProjectSearch> {
    if (query.length > 200 || /[\u0000-\u001f\u007f\\]/u.test(query) || path.isAbsolute(query) || query.split('/').includes('..')) throw new Error('文件搜索路径无效');
    const key = JSON.stringify([root, query]);
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.result;
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.pending.size >= 4) throw new Error('文件搜索繁忙，请稍后重试');
    const task = this.scan(root, query).then(result => {
      this.cache.delete(key);
      this.cache.set(key, { expires: Date.now() + 5000, result });
      while (this.cache.size > 48) this.cache.delete(this.cache.keys().next().value!);
      return result;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  private async scan(root: string, query: string): Promise<ProjectSearch> {
    const realRoot = await fs.promises.realpath(root);
    const slash = query.lastIndexOf('/');
    const prefix = slash >= 0 ? query.slice(0, slash + 1) : '';
    if (prefix) checkPath(prefix);
    const base = path.join(realRoot, prefix);
    try {
      const target = await fs.promises.realpath(base);
      if (!inside(realRoot, target)) throw new Error('搜索不能越出项目目录');
      if (target !== realRoot) checkPath(path.relative(realRoot, target));
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) return { entries: [], truncated: false };
      throw error;
    }
    const queue = [{ directory: base, relative: prefix, depth: 0 }];
    const result: ProjectSearch = { entries: [], truncated: false };
    const started = Date.now();
    let visited = 0;
    const needle = query.toLocaleLowerCase();
    const finish = () => {
      result.entries.sort((first, second) => first.kind.localeCompare(second.kind) || first.path.localeCompare(second.path));
      return result;
    };
    while (queue.length) {
      if (Date.now() - started > 250) { result.truncated = true; break; }
      const current = queue.shift()!;
      let directory: fs.Dir;
      try {
        const target = await fs.promises.realpath(current.directory);
        if (!inside(realRoot, target)) { result.truncated = true; continue; }
        if (target !== realRoot) checkPath(path.relative(realRoot, target));
        directory = await fs.promises.opendir(target);
      }
      catch (error) {
        if (current.directory === base) throw error;
        result.truncated = true;
        continue;
      }
      for await (const entry of directory) {
        visited += 1;
        if (visited > 8000 || Date.now() - started > 250 || result.entries.length >= 50) { result.truncated = true; return finish(); }
        if (hidden(entry.name) || entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) continue;
        const relative = `${current.relative}${entry.name}`;
        if (relative.length > 1000) { result.truncated = true; continue; }
        if (!needle || relative.toLocaleLowerCase().includes(needle)) result.entries.push({ path: relative + (entry.isDirectory() ? '/' : ''), kind: entry.isDirectory() ? 'directory' : 'file' });
        if (entry.isDirectory() && current.depth < 12 && queue.length < 1000) queue.push({ directory: path.join(current.directory, entry.name), relative: `${relative}/`, depth: current.depth + 1 });
        else if (entry.isDirectory()) result.truncated = true;
      }
    }
    return finish();
  }
}
