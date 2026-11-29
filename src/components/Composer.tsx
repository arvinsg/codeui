import { useEffect, useRef } from 'react';
import { ArrowUp, Cpu, LoaderCircle, Square } from 'lucide-react';
import { SelectMenu } from './SelectMenu';
import { SessionPermissionMenu } from './PermissionControls';
import type { ModelProfile, PermissionMode } from '../../shared/types';

const EFFORT_OPTIONS = [
  { id: 'default', label: '默认强度', description: '跟随模型与 Claude CLI 设置' },
  { id: 'low', label: 'Low', description: '更快响应，较少推理' },
  { id: 'medium', label: 'Medium', description: '速度与推理深度均衡' },
  { id: 'high', label: 'High', description: '适合复杂编码任务' },
  { id: 'xhigh', label: 'XHigh', description: '更充分的分析与验证' },
  { id: 'max', label: 'Max', description: '模型支持时使用最大推理强度' },
];

export function Composer({ value, onChange, profiles, profile, effort, permissionMode, defaultPermissionMode, onProfileChange, onEffortChange, onPermissionChange, onSend, onAbort, running, connected, disabled, sending = false, autoFocus = false, hero = false, daily = false }: {
  daily?: boolean;
  value: string;
  onChange: (value: string) => void;
  profiles: ModelProfile[];
  profile: string;
  effort: string;
  permissionMode?: PermissionMode;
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
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = '0px';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 240)}px`;
  }, [value]);
  useEffect(() => { if (autoFocus && !disabled) textareaRef.current?.focus(); }, [autoFocus, disabled]);

  const selectedEffort = EFFORT_OPTIONS.find(option => option.id === effort);

  return (
    <div className={`composer-seat ${hero ? 'hero' : ''}`}>
      <div className="composer-card">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={event => onChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (!running && !sending && value.trim() && connected && !disabled) onSend();
            }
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
              triggerLabel={`${profile || '选择模型'}${effort !== 'default' ? ` · ${selectedEffort?.label || effort}` : ''}`}
              triggerIcon={<Cpu size={15} />}
              title="模型与推理强度"
              selected={{ profile, effort }}
              groups={[
                { id: 'profile', title: '模型', options: profiles.map(option => ({ id: option.name, label: option.name })) },
                { id: 'effort', title: '推理强度', options: EFFORT_OPTIONS },
              ]}
              onSelect={(group, option) => {
                if (group === 'profile') onProfileChange(option);
                else onEffortChange(option);
              }}
              width={280}
            />
            {!daily && <SessionPermissionMenu value={permissionMode} defaultValue={defaultPermissionMode} onChange={onPermissionChange} />}
          </div>
          {running ? (
            <button type="button" className="send-button stop" disabled={!connected} onClick={onAbort} aria-label="停止任务"><Square size={14} fill="currentColor" /></button>
          ) : (
            <button type="button" className="send-button" onClick={onSend} disabled={!value.trim() || !connected || disabled || sending} aria-label="发送消息">{sending ? <LoaderCircle className="spin" size={18} /> : <ArrowUp size={18} />}</button>
          )}
        </div>
      </div>
      <div className={`composer-hint ${running ? 'running-hint' : ''}`}><span>{sending ? '正在等待服务端确认…' : !connected ? '连接中断 · 草稿已保留' : running ? '正在执行 · 停止后可继续发送' : 'Enter 发送 · Shift + Enter 换行'}</span><span>{running ? '模型与权限切换在下一轮生效' : ''}</span></div>
    </div>
  );
}
