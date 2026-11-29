export type InputTrigger = { kind: '/' | '@'; start: number; end: number; query: string };

export function inputTrigger(text: string, start: number, end = start): InputTrigger | null {
  if (start !== end) return null;
  const before = text.slice(0, start);
  const slash = /^\s*\/([\p{L}\p{N}_:-]*)$/u.exec(before);
  if (slash) return { kind: '/', start: before.lastIndexOf('/'), end: start, query: slash[1] };
  const mention = /(?:^|\s)@([^\s@"`<>]*)$/u.exec(before);
  if (mention) return { kind: '@', start: before.lastIndexOf('@'), end: start, query: mention[1] };
  return null;
}

export function insertCompletion(text: string, trigger: InputTrigger, completion: string): { text: string; caret: number } {
  let end = trigger.end;
  while (end < text.length && /[^\s@"`<>]/u.test(text[end])) end += 1;
  if (text[end] === ' ') end += 1;
  const inserted = `${completion} `;
  return { text: text.slice(0, trigger.start) + inserted + text.slice(end), caret: trigger.start + inserted.length };
}

export const referenceText = (relativePath: string): string => `@${JSON.stringify(relativePath)}`;

export function promptReferences(text: string): string[] {
  const references = new Set<string>();
  for (const match of text.matchAll(/(?:^|\s)@("(?:[^"\\\r\n]|\\.)*")/gu)) {
    try {
      const value: unknown = JSON.parse(match[1]);
      if (typeof value === 'string') references.add(value);
    } catch {}
    if (references.size > 32) throw new Error('每条消息最多引用 32 个文件或目录');
  }
  return [...references];
}

export const slashCommandName = (text: string): string | undefined => /^\/([\p{L}\p{N}_:-]+)(?:\s|$)/u.exec(text.trimStart())?.[1];
