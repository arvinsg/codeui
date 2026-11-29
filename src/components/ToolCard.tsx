import { memo, useCallback, useMemo, useState } from 'react';
import { diffLines } from 'diff';
import { Check, ChevronRight, CircleX, FilePenLine, LoaderCircle, Search, Square, Terminal, Wrench } from 'lucide-react';
import type { ToolBlock } from '../../shared/types';

const MAX_OUTPUT = 8000;
const MAX_DIFF_LINES = 180;

const toolTitle = (name: string): string => {
  const titles: Record<string, string> = {
    Edit: '修改文件', MultiEdit: '批量修改', Write: '写入文件', NotebookEdit: '修改 Notebook',
    Bash: '运行命令', Read: '读取文件', Glob: '查找文件', Grep: '搜索内容',
    WebFetch: '读取网页', WebSearch: '搜索网页', Task: '子任务', TodoWrite: '更新任务',
  };
  return titles[name] || name;
};

const filePathOf = (input: Record<string, unknown>): string =>
  String(input.file_path || input.notebook_path || input.path || '');

const summaryOf = (tool: ToolBlock): string => {
  const input = tool.input;
  const filePath = filePathOf(input);
  if (filePath) return filePath;
  if (typeof input.command === 'string') return input.command.split('\n')[0].slice(0, 180);
  for (const key of ['pattern', 'description', 'prompt', 'url', 'query']) {
    if (typeof input[key] === 'string') return String(input[key]).slice(0, 180);
  }
  return '';
};

function changesOf(tool: ToolBlock): { oldText: string; newText: string } | null {
  const input = tool.input;
  if (tool.name === 'Edit') return { oldText: String(input.old_string || ''), newText: String(input.new_string || '') };
  if (tool.name === 'Write') return { oldText: '', newText: String(input.content || '') };
  if (tool.name === 'NotebookEdit') return { oldText: String(input.old_source || ''), newText: String(input.new_source || '') };
  if (tool.name === 'MultiEdit' && Array.isArray(input.edits)) {
    return {
      oldText: input.edits.map(edit => String(edit.old_string || '')).join('\n'),
      newText: input.edits.map(edit => String(edit.new_string || '')).join('\n'),
    };
  }
  return null;
}

function statsOf(tool: ToolBlock): { added: number; removed: number } | null {
  const change = changesOf(tool);
  if (!change) return null;
  let added = 0;
  let removed = 0;
  for (const chunk of diffLines(change.oldText, change.newText)) {
    if (chunk.added) added += chunk.count || 0;
    if (chunk.removed) removed += chunk.count || 0;
  }
  return { added, removed };
}

function ChangeDiff({ tool }: { tool: ToolBlock }) {
  const change = useMemo(() => changesOf(tool), [tool.input, tool.name]);
  const diff = useMemo(() => {
    if (!change) return null;
    const chunks = diffLines(change.oldText, change.newText);
    const rows: Array<{ type: string; text: string }> = [];
    let added = 0;
    let removed = 0;
    let truncated = false;
    for (const chunk of chunks) {
      const type = chunk.added ? 'added' : chunk.removed ? 'removed' : 'context';
      if (chunk.added) added += chunk.count || 0;
      if (chunk.removed) removed += chunk.count || 0;
      for (const line of chunk.value.replace(/\n$/, '').split('\n')) {
        if (rows.length >= MAX_DIFF_LINES) { truncated = true; break; }
        if (line || type !== 'context') rows.push({ type, text: line });
      }
      if (truncated) break;
    }
    return { rows, added, removed, truncated };
  }, [change]);
  if (!diff) return null;
  return (
    <section className="tool-detail">
      <div className="detail-heading">变更内容 <span className="added">+{diff.added}</span> <span className="removed">−{diff.removed}</span></div>
      <div className="diff-block">
        {diff.rows.map((row, index) => <div key={index} className={`diff-line ${row.type}`}><span>{row.type === 'added' ? '+' : row.type === 'removed' ? '−' : ' '}</span>{row.text || ' '}</div>)}
        {diff.truncated && <div className="truncated-note">Diff 较长，仅显示前 {MAX_DIFF_LINES} 行</div>}
      </div>
    </section>
  );
}

export const ToolCard = memo(function ToolCard({ tool, onInspect }: { tool: ToolBlock; onInspect?: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = tool.name === 'Bash' ? Terminal : ['Read', 'Glob', 'Grep', 'WebSearch'].includes(tool.name) ? Search : ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool.name) ? FilePenLine : Wrench;
  const summary = summaryOf(tool);
  const stats = useMemo(() => statsOf(tool), [tool.input, tool.name]);
  const output = tool.output || '';
  return (
    <article className={`tool-card ${tool.status}`}>
      <button type="button" className="tool-summary" onClick={() => { if (!expanded) onInspect?.(); setExpanded(value => !value); }} aria-expanded={expanded}>
        <ChevronRight className={`tool-chevron ${expanded ? 'expanded' : ''}`} size={13} />
        <Icon size={14} className="tool-icon" />
        <span className="tool-name">{toolTitle(tool.name)}{stats && <span className="tool-diff-stats"><span className="added">+{stats.added}</span><span className="removed">−{stats.removed}</span></span>}</span>
        {summary && <span className="tool-path" title={summary}>{summary}</span>}
        <span className="tool-state" aria-label={{ running: '执行中', complete: '已完成', error: '执行失败', stopped: '已停止' }[tool.status]}>
          {tool.status === 'running' ? <LoaderCircle size={13} className="spin" /> : tool.status === 'error' ? <CircleX size={13} /> : tool.status === 'stopped' ? <Square size={12} /> : <Check size={13} />}
        </span>
      </button>
      {expanded && (
        <div className="tool-body">
          <ChangeDiff tool={tool} />
          {output && <section className="tool-detail"><div className="detail-heading">输出</div><pre className="tool-output">{output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}\n… 其余输出已收起 …` : output}</pre></section>}
          <details className="tool-params"><summary>查看参数</summary><pre>{JSON.stringify(tool.input, null, 2).slice(0, 12_000)}</pre></details>
        </div>
      )}
    </article>
  );
});

export function ToolTimeline({ tools, folded = false, onInspect }: { tools: ToolBlock[]; folded?: boolean; onInspect?: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const inspect = useCallback(() => { setShowAll(true); onInspect?.(); }, [onInspect]);
  const visible = showAll || tools.length <= 5 ? tools : tools.filter((tool, index) => index >= tools.length - 4 || tool.status !== 'complete');
  const hidden = folded && tools.every(tool => tool.status === 'complete');
  return (
    <section className="tool-timeline" hidden={hidden} aria-label={`${tools.length} 个工具步骤`}>
      {!folded && tools.length > 5 && <div className="tool-group-title"><span>{tools.length} 个工具步骤</span><button type="button" onClick={() => { onInspect?.(); setShowAll(value => !value); }}>{showAll ? '收起早期步骤' : `展开全部 ${tools.length} 步`}</button></div>}
      {visible.map(tool => <div key={tool.id} className="tool-row" hidden={folded && tool.status === 'complete'}><ToolCard tool={tool} onInspect={inspect} /></div>)}
    </section>
  );
}
