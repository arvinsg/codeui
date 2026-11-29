import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectFiles, validatePromptReferences } from '../project-files.js';
import { referenceText } from '../../shared/prompt-input.js';

let directory: string;
let root: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-file-search-'));
  root = path.join(directory, 'project');
  for (const folder of ['src/组件', 'node_modules/dependency', '.git', 'dist', '.ssh']) fs.mkdirSync(path.join(root, folder), { recursive: true });
  for (const file of ['src/main.ts', 'src/组件/空 格.ts', 'node_modules/dependency/index.js', '.git/config', 'dist/bundle.js', '.env', 'credentials.json', 'server.key', '.ssh/config']) fs.writeFileSync(path.join(root, file), 'fixture');
  fs.writeFileSync(path.join(directory, 'outside.txt'), 'outside');
  fs.symlinkSync(directory, path.join(root, 'escape'));
  fs.symlinkSync(path.join(root, '.ssh'), path.join(root, 'secret-alias'));
});
afterEach(() => { vi.useRealTimers(); fs.rmSync(directory, { recursive: true, force: true }); });

describe('bounded project file lookup', () => {
  it('finds files and directories without exposing dependencies, secrets or symlinks', async () => {
    const files = new ProjectFiles();
    const result = await files.search(root, '');
    expect(result.entries.map(entry => entry.path).sort()).toEqual(['src/', 'src/main.ts', 'src/组件/', 'src/组件/空 格.ts'].sort());
    expect(await files.search(root, '空 格')).toMatchObject({ entries: [{ path: 'src/组件/空 格.ts', kind: 'file' }] });
    expect(await files.search(root, 'src/组件/')).toMatchObject({ entries: [{ path: 'src/组件/空 格.ts' }] });
    expect(await files.search(root, 'unknown/')).toEqual({ entries: [], truncated: false });
  });

  it('rejects traversal, sensitive aliases and references outside the project at send time', async () => {
    const files = new ProjectFiles();
    for (const query of ['../', '/tmp/', 'src/../../', 'escape/', 'secret-alias/']) await expect(files.search(root, query)).rejects.toThrow();
    for (const file of ['../outside.txt', 'escape/outside.txt', '.env', 'secret-alias/config', 'missing.ts', '/etc/passwd']) expect(() => validatePromptReferences(root, referenceText(file))).toThrow();
    expect(() => validatePromptReferences(root, referenceText('src/组件/空 格.ts'))).not.toThrow();
    expect(() => validatePromptReferences(root, referenceText('src/'))).not.toThrow();
    expect(() => validatePromptReferences(root, referenceText('src/main.ts'), true)).toThrow('日常会话');
    fs.unlinkSync(path.join(root, 'src/main.ts'));
    expect(() => validatePromptReferences(root, referenceText('src/main.ts'))).toThrow('不存在');
  });

  it('caps results and expires its small memory cache', async () => {
    for (let index = 0; index < 70; index++) fs.writeFileSync(path.join(root, `file-${index}.txt`), '');
    const files = new ProjectFiles();
    const result = await files.search(root, 'file-');
    expect(result.entries).toHaveLength(50);
    expect(result.truncated).toBe(true);
    expect((await files.search(root, 'new-file')).entries).toHaveLength(0);
    fs.writeFileSync(path.join(root, 'new-file.ts'), '');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000);
    try { expect((await files.search(root, 'new-file')).entries).toHaveLength(1); }
    finally { vi.restoreAllMocks(); }
  });
});
