import { createContext, isValidElement, memo, useContext, useEffect, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { CopyButton } from './CopyButton';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const textOf = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node.props as { children?: ReactNode }).children);
  return '';
};

const StreamingContext = createContext(false);
const languages: Record<string, string> = { ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX', js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX', py: 'Python', python: 'Python', sh: 'Bash', bash: 'Bash', shell: 'Shell', json: 'JSON', yaml: 'YAML', yml: 'YAML', html: 'HTML', xml: 'XML', css: 'CSS', sql: 'SQL', diff: 'Diff' };

function CodeBlock({ children }: { children?: ReactNode }) {
  const code = textOf(children).replace(/\n$/, '');
  const className = isValidElement<{ className?: string }>(children) ? children.props.className || '' : '';
  const language = /language-([^\s]+)/.exec(className)?.[1]?.toLowerCase() || '';
  const streaming = useContext(StreamingContext);
  const [highlighted, setHighlighted] = useState<{ code: string; language: string; html: string }>();
  const [wrapped, setWrapped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (streaming || !language || code.length > 30_000) return;
    let cancelled = false;
    void import('../codeHighlight').then(({ highlightCode }) => {
      const html = highlightCode(code, language);
      if (!cancelled && html !== undefined) setHighlighted({ code, language, html });
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [code, language, streaming]);
  const html = !streaming && highlighted?.code === code && highlighted.language === language ? highlighted.html : undefined;
  return (
    <div className={`code-block${wrapped ? ' code-wrapped' : ''}${expanded ? ' code-expanded' : ''}`}>
      <div className="code-block-bar">
        <span>{languages[language] || language || '纯文本'}</span>
        <div className="code-block-actions">
          <CopyButton text={code} label="复制代码" />
          <details className="code-options"><summary aria-label="代码显示选项" title="代码显示选项"><Ellipsis size={15} /></summary><div>
            <button type="button" aria-pressed={wrapped} onClick={() => setWrapped(value => !value)}>自动换行</button>
            <button type="button" aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>完整展开</button>
          </div></details>
        </div>
      </div>
      <pre tabIndex={0} aria-label={`${languages[language] || language || '纯文本'}代码`}>{html === undefined ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}</pre>
    </div>
  );
}

const components: Components = {
  pre: CodeBlock,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
};
const plugins = [remarkGfm];

export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <StreamingContext.Provider value={streaming}>
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={plugins}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
    </StreamingContext.Provider>
  );
});
