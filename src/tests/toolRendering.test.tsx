import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolCard, ToolTimeline } from '../components/ToolCard';
import type { ToolBlock } from '../../shared/types';

const tool = (index: number): ToolBlock => ({
  id: `message:${index}`, kind: 'tool', toolUseId: `tool-${index}`, name: 'Bash',
  input: { command: `command-${index}` }, output: `very long output ${index}`, status: 'complete',
});

describe('quiet tool rendering', () => {
  it('shows only the latest four of six steps by default', () => {
    const html = renderToStaticMarkup(<ToolTimeline tools={Array.from({ length: 6 }, (_, index) => tool(index))} />);
    expect((html.match(/class="tool-card/g) || []).length).toBe(4);
    expect(html).toContain('展开全部 6 步');
    expect(html).not.toContain('very long output');
  });

  it('shows edit statistics without expanding the diff or raw output', () => {
    const edit: ToolBlock = {
      id: 'message:0', kind: 'tool', toolUseId: 'tool-edit', name: 'Edit',
      input: { file_path: '/tmp/example.ts', old_string: 'before', new_string: 'after' },
      output: 'full tool output', status: 'complete',
    };
    const html = renderToStaticMarkup(<ToolCard tool={edit} />);
    expect(html).toContain('+1');
    expect(html).toContain('−1');
    expect(html).toContain('/tmp/example.ts');
    expect(html).not.toContain('full tool output');
    expect(html).not.toContain('diff-line');
  });
});
