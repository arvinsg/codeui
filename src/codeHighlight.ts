import highlight from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import sql from 'highlight.js/lib/languages/sql';
import diff from 'highlight.js/lib/languages/diff';

for (const [name, grammar] of Object.entries({ javascript, typescript, python, bash, json, css, xml, yaml, sql, diff })) highlight.registerLanguage(name, grammar);

export function highlightCode(code: string, language: string): string | undefined {
  if (code.length > 30_000 || !language || !highlight.getLanguage(language)) return undefined;
  try { return highlight.highlight(code, { language, ignoreIllegals: true }).value; }
  catch { return undefined; }
}
