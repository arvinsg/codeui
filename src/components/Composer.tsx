import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Cpu, ImagePlus, LoaderCircle, Maximize2, Minimize2, Square, X } from 'lucide-react';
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

export type ComposerAttachment = {
  file: File;
  previewUrl: string;
  name: string;
  size: number;
  mimeType: string;
};

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_SIZE = 12 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const fileSize = (size: number): string => size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;

export function Composer({ value, onChange, attachments, onAttachmentsChange, profiles, profile, effort, permissionMode, defaultPermissionMode, onProfileChange, onEffortChange, onPermissionChange, onSend, onAbort, projectId, running, connected, disabled, sending = false, autoFocus = false, hero = false, daily = false }: {
  projectId?: string | null;
  daily?: boolean;
  value: string;
  onChange: (value: string) => void;
  attachments: ComposerAttachment[];
  onAttachmentsChange: (attachments: ComposerAttachment[]) => void;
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
  const [dragging, setDragging] = useState(false);
  const [attachmentError, setAttachmentError] = useState('');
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

  const addFiles = (files: File[]) => {
    setAttachmentError('');
    const available = MAX_ATTACHMENTS - attachments.length;
    if (available <= 0) { setAttachmentError(`每条消息最多附加 ${MAX_ATTACHMENTS} 张图片`); return; }
    const next: ComposerAttachment[] = [];
    for (const file of files) {
      if (next.length >= available) break;
      if (!IMAGE_TYPES.has(file.type)) { setAttachmentError('仅支持 PNG、JPEG、WebP 和 GIF 图片'); continue; }
      if (file.size > MAX_ATTACHMENT_SIZE) { setAttachmentError('单张图片不能超过 12 MB'); continue; }
      next.push({ file, previewUrl: URL.createObjectURL(file), name: file.name || '图片', size: file.size, mimeType: file.type });
    }
    if (next.length) onAttachmentsChange([...attachments, ...next]);
  };

  const removeAttachment = (index: number) => {
    const attachment = attachments[index];
    if (attachment) URL.revokeObjectURL(attachment.previewUrl);
    onAttachmentsChange(attachments.filter((_, current) => current !== index));
  };

  return (
    <div className={`composer-seat ${hero ? 'hero' : ''} ${expanded ? 'expanded' : ''}`}>
      {completion.menu}
      <div className={`composer-card${dragging ? ' composer-dragging' : ''}`} onDragOver={event => { if (!disabled && !sending) { event.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!disabled && !sending) addFiles([...event.dataTransfer.files]); }}>
        {attachments.length > 0 && <div className="composer-attachments" aria-label="待发送图片">
          {attachments.map((attachment, index) => <div className="composer-attachment" key={`${attachment.name}:${attachment.size}:${index}`}>
            <img src={attachment.previewUrl} alt={attachment.name} />
            <span title={attachment.name}>{attachment.name} · {fileSize(attachment.size)}</span>
            <button type="button" className="composer-attachment-remove" aria-label={`移除 ${attachment.name}`} onClick={() => removeAttachment(index)} disabled={sending}><X size={13} /></button>
          </div>)}
        </div>}
        <textarea
          ref={textareaRef}
          {...completion.textareaProps}
          value={value}
          onChange={event => { onChange(event.target.value); completion.track(); }}
          onPaste={event => {
            const files = [...event.clipboardData.items].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => Boolean(file && file.type.startsWith('image/')));
            if (files.length) { event.preventDefault(); addFiles(files); }
          }}
          onKeyDown={event => {
            if (completion.handleKeyDown(event)) return;
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (!event.repeat && !running && !sending && (value.trim() || attachments.length) && connected && !disabled) onSend();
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
            <label className="icon-button composer-image-button" aria-label="添加图片" title="添加图片">
              <ImagePlus size={15} />
              <input className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple disabled={disabled || sending} onChange={event => { addFiles(event.currentTarget.files ? [...event.currentTarget.files] : []); event.currentTarget.value = ''; }} />
            </label>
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
            <button type="button" className="send-button" onClick={onSend} disabled={(!value.trim() && !attachments.length) || !connected || disabled || sending} aria-label="发送消息">{sending ? <LoaderCircle className="spin" size={18} /> : <ArrowUp size={18} />}</button>
          )}</div>
        </div>
      </div>
      <div className={`composer-hint ${running ? 'running-hint' : ''}`}><span>{sending ? '正在等待服务端确认…' : !connected ? '连接中断 · 草稿已保留' : running ? '正在执行 · 停止后可继续发送' : 'Enter 发送 · Shift + Enter 换行'}</span><span>{running ? '模型与权限切换在下一轮生效' : daily ? '' : '/ 技能 · @ 文件与目录'}</span></div>
      {attachmentError && <p className="composer-capability-note composer-attachment-error" role="alert">{attachmentError}</p>}
      {!daily && selectedProfile?.engine === 'antigravity' && selectedProfile.connection === 'openai' && <p className="composer-capability-note" role="note">当前为内置转换模式，不提供原生 Google 搜索；其他可用工具保持不变。</p>}
      {!daily && selectedProfile?.engine === 'antigravity' && selectedProfile.connection === 'openai-direct' && <p className="composer-capability-note" role="note">OpenAI 兼容直连，不使用内置转换；Google 原生搜索等专有能力需另行验证。</p>}
      {!daily && selectedProfile?.engine === 'codex' && <p className="composer-capability-note" role="note">Codex 原生 Agent · 标准权限使用项目写入沙箱；计划模式为只读。暂不支持 / 命令或桌面专属工具。</p>}
    </div>
  );
}
