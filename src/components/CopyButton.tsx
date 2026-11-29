import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setStatus('copied'); }
    catch { setStatus('error'); }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus('idle'), 1800);
  };
  return <button type="button" className="copy-button" onClick={() => void copy()} aria-label={label} title={status === 'error' ? '无法访问剪贴板，请手动选择文本复制' : label}>{status === 'copied' ? <Check size={13} /> : <Copy size={13} />}<span aria-live="polite">{status === 'copied' ? '已复制' : status === 'error' ? '请手动复制' : '复制'}</span></button>;
}
