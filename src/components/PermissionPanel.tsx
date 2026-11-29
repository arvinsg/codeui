import { useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import type { PermissionRequest } from '../../shared/types';

type Question = {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: Array<{ label: string; description?: string }>;
};

export function PermissionPanel({ request, onRespond, disabled = false }: {
  request: PermissionRequest;
  onRespond: (allow: boolean, updatedInput?: Record<string, unknown>) => void;
  disabled?: boolean;
}) {
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const questions = request.toolName === 'AskUserQuestion' && Array.isArray(request.input.questions)
    ? request.input.questions as Question[] : [];
  const answers = Object.fromEntries(questions.map(question => [question.question, custom[question.question]?.trim() || choices[question.question]?.join(', ') || '']));
  const answered = questions.every(question => answers[question.question]);
  const choose = (question: Question, label: string) => {
    setCustom(current => ({ ...current, [question.question]: '' }));
    setChoices(current => {
      if (!question.multiSelect) return { ...current, [question.question]: [label] };
      const selected = current[question.question] || [];
      const next = selected.includes(label) ? selected.filter(value => value !== label) : [...selected, label];
      return { ...current, [question.question]: next };
    });
  };
  return (
    <section className="permission-panel" aria-label="工具权限确认">
      <div className="permission-heading"><ShieldCheck size={17} /><strong>需要你的确认</strong><span>{request.toolName}</span></div>
      {questions.length > 0 ? (
        <div className="question-list">
          {questions.map(question => (
            <fieldset key={question.question}>
              <legend>{question.header || question.question}</legend>
              <p>{question.question}</p>
              <div className="question-options">
                {(question.options || []).map(option => {
                  const selected = !custom[question.question]?.trim() && choices[question.question]?.includes(option.label);
                  return <button key={option.label} type="button" disabled={disabled} aria-pressed={Boolean(selected)} className={selected ? 'selected' : ''} onClick={() => choose(question, option.label)} title={option.description}>{option.label}</button>;
                })}
              </div>
              <input className="question-custom" aria-label={`${question.header || question.question}：其他回答`} placeholder="或者输入你自己的回答…" disabled={disabled} value={custom[question.question] || ''} onChange={event => setCustom(current => ({ ...current, [question.question]: event.target.value }))} />
            </fieldset>
          ))}
        </div>
      ) : (
        <div className="permission-summary">
          {typeof request.input.command === 'string' ? <code>{request.input.command}</code> : <code>{String(request.input.file_path || request.input.description || request.toolName)}</code>}
          <details><summary>查看调用参数</summary><pre>{JSON.stringify(request.input, null, 2).slice(0, 6000)}</pre></details>
        </div>
      )}
      <div className="permission-actions">
        <button type="button" className="button secondary" disabled={disabled} onClick={() => onRespond(false)}><X size={15} />拒绝</button>
        <button type="button" className="button primary" disabled={disabled || (questions.length > 0 && !answered)} onClick={() => onRespond(true, questions.length > 0 ? { ...request.input, answers } : undefined)}><ShieldCheck size={15} />{questions.length ? '提交回答' : '允许本次'}</button>
      </div>
    </section>
  );
}
