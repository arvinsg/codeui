import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Cpu, LoaderCircle, Maximize2, Minimize2, Square } from 'lucide-react';
import { SelectMenu } from './SelectMenu';
import { SessionPermissionMenu } from './PermissionControls';
import type { ModelProfile, PermissionMode } from '../../shared/types';
import { useComposerCompletion } from './useComposerCompletion';

const EFFORT_OPTIONS = [
  { id: 'default', label: '默认强度', description: '跟随模型与 Agent 设置' },
  { id: 'low', label: 'Low', description: '更快响应，较少推理' },
  { id: 'medium', label: 'Medium', description: '速度与推理深度均衡' },
  { id: 'high', label: 'High', description: '适合复杂编码任务' },
  { id: 'xhigh', label: 'XHigh', description: '更充分的分析与验证' },
  { id: 'max', label: 'Max', description: '模型支持时使用最大推理强度' },
];

export function Composer({ value, onChange, profiles, profile, effort, permissionMode, defaultPermissionMode, onProfileChange, onEffortChange, onPermissionChange, onSend, onAbort, projectId, running, connected, disabled, sending = false, autoFocus = false, hero = false, daily = false }: {
  projectId?: string | null;
  daily?: boolean;
  value: string;
  onChange: (value: string) => void;
  profiles: ModelProfile[];
  profile: string;
  effort: string;
  permissionMode?: PermissionMode | null;
  defaultPermissionMode: PermissionMode;
  onProfileChange: (value: string) => void;
  onEffortChange: (value: string) => void;
  onPermissionChange: (value: PermissionMode | undefined) => void;
  onSend: () => void;
  onAbort: () => void;
  running: boolean;
  connected: boolean;
  disabled?: boolean;
  sending?: boolean;
  autoFocus?: boolean;
  hero?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(false);
  const completion = useComposerCompletion({ value, onChange, textareaRef, projectId, profile, daily, running, disabled });
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = '0px';
    textarea.style.height = `${Math.min(textarea.scrollHeight, expanded ? Math.min(window.innerHeight * .55, 560) : 240)}px`;
  }, [value, expanded]);
  useEffect(() => { if (autoFocus && !disabled) textareaRef.current?.focus(); }, [autoFocus, disabled]);

  const selectedEffort = EFFORT_OPTIONS.find(option => option.id === effort);
  const selectedProfile = profiles.find(option => option.name === profile);

  return (
    <div className={`composer-seat ${hero ? 'hero' : ''} ${expanded ? 'expanded' : ''}`}>
      {completion.menu}
      <div className="composer-card">
        <textarea
          ref={textareaRef}
          {...completion.textareaProps}
          value={value}
          onChange={event => { onChange(event.target.value); completion.track(); }}
          onKeyDown={event => {
            if (completion.handleKeyDown(event)) return;
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (!event.repeat && !running && !sending && value.trim() && connected && !disabled) onSend();
            }
            if (event.key === 'Escape' && expanded) { event.preventDefault(); setExpanded(false); }
          }}
          placeholder={running ? '任务进行中，可以先写下一个想法…' : daily ? '有什么想聊的？提问、写作，或整理一个想法…' : '描述任务、提出问题，或一起探索代码…'}
          aria-label="消息输入"
          rows={hero ? 3 : 2}
          maxLength={100_000}
          disabled={disabled}
        />
        <div className="composer-toolbar">
          <div className="composer-options">
            <SelectMenu
              triggerLabel={`${profile || '选择模型'}${selectedProfile?.engine === 'codex' ? ' · Codex' : selectedProfile?.engine === 'antigravity' ? ' · Antigravity' : ''}${effort !== 'default' ? ` · ${selectedEffort?.label || effort}` : ''}`}
              triggerIcon={<Cpu size={15} />}
              title="模型与推理强度"
              selected={{ profile, effort }}
              groups={[
                { id: 'profile', title: '模型', options: profiles.filter(option => !daily || option.engine !== 'codex').map(option => ({ id: option.name, label: option.name, ...(option.engine === 'codex' ? { badge: 'Codex' } : option.engine === 'antigravity' ? { badge: 'Antigravity' } : {}) })) },
                ...(selectedProfile?.engine === 'antigravity' ? [] : [{ id: 'effort', title: '推理强度', options: EFFORT_OPTIONS.filter(option => selectedProfile?.engine !== 'codex' || option.id !== 'max') }]),
              ]}
              onSelect={(group, option) => {
                if (group === 'profile') onProfileChange(option);
                else onEffortChange(option);
              }}
              width={280}
            />
            {!daily && <SessionPermissionMenu value={permissionMode} defaultValue={defaultPermissionMode} onChange={onPermissionChange} />}
          </div>
          <div className="composer-send-actions"><button type="button" className="icon-button" aria-label={expanded ? '收起输入框' : '展开输入框'} title={expanded ? '收起输入框' : '展开输入框'} aria-pressed={expanded} onClick={() => { setExpanded(current => !current); textareaRef.current?.focus(); }}>{expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>{running ? (
            <button type="button" className="send-button stop" disabled={!connected} onClick={onAbort} aria-label="停止任务"><Square size={14} fill="currentColor" /></button>
          ) : (
            <button type="button" className="send-button" onClick={onSend} disabled={!value.trim() || !connected || disabled || sending} aria-label="发送消息">{sending ? <LoaderCircle className="spin" size={18} /> : <ArrowUp size={18} />}</button>
          )}</div>
        </div>
      </div>
      <div className={`composer-hint ${running ? 'running-hint' : ''}`}><span>{sending ? '正在等待服务端确认…' : !connected ? '连接中断 · 草稿已保留' : running ? '正在执行 · 停止后可继续发送' : 'Enter 发送 · Shift + Enter 换行'}</span><span>{running ? '模型与权限切换在下一轮生效' : daily ? '' : '/ 技能 · @ 文件与目录'}</span></div>
      {!daily && selectedProfile?.engine === 'antigravity' && selectedProfile.connection === 'openai' && <p className="composer-capability-note" role="note">当前为内置转换模式，不提供原生 Google 搜索；其他可用工具保持不变。</p>}
      {!daily && selectedProfile?.engine === 'antigravity' && selectedProfile.connection === 'openai-direct' && <p className="composer-capability-note" role="note">OpenAI 兼容直连，不使用内置转换；Google 原生搜索等专有能力需另行验证。</p>}
      {!daily && selectedProfile?.engine === 'codex' && <p className="composer-capability-note" role="note">Codex 原生 Agent · 标准权限使用项目写入沙箱；计划模式为只读。暂不支持 / 命令或桌面专属工具。</p>}
    </div>
  );
}
