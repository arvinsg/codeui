import { describe, expect, it } from 'vitest';
import { inputTrigger, insertCompletion, promptReferences, referenceText, slashCommandName } from '../../shared/prompt-input';

describe('composer input parsing', () => {
  it('opens commands only at the beginning and references at word boundaries', () => {
    expect(inputTrigger('/rev', 4)).toEqual({ kind: '/', start: 0, end: 4, query: 'rev' });
    expect(inputTrigger('检查 @src/组', 9)?.kind).toBe('@');
    for (const text of ['https://example.com/', '邮箱 me@example.com', '路径 /usr/', '普通 /model', '@"src/file" ']) expect(inputTrigger(text, text.length)).toBeNull();
    expect(inputTrigger('@src', 4, 0)).toBeNull();
  });

  it('replaces the entire active token and preserves the text after the caret', () => {
    const text = '检查 @source/file 后面的说明';
    const trigger = inputTrigger(text, 7)!;
    const updated = insertCompletion(text, trigger, referenceText('src/中文 空格.ts'));
    expect(updated.text).toBe('检查 @"src/中文 空格.ts" 后面的说明');
    expect(updated.text.slice(0, updated.caret)).toBe('检查 @"src/中文 空格.ts" ');
  });

  it('round trips quoted paths without interpreting emails and decorators as references', () => {
    const reference = referenceText('src/文件 "引用".ts');
    expect(promptReferences(`检查 ${reference}\n${reference}`)).toEqual(['src/文件 "引用".ts']);
    expect(promptReferences('email@example.com @decorator @普通提及')).toEqual([]);
    expect(slashCommandName('/review 参数')).toBe('review');
    expect(slashCommandName('/Users/me/code')).toBeUndefined();
    expect(() => promptReferences(Array.from({ length: 33 }, (_, index) => referenceText(`${index}.ts`)).join(' '))).toThrow('最多引用');
  });
});
