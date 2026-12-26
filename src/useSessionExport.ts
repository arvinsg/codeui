import { useEffect, useRef, useState } from 'react';
import type { SessionSummary } from '../shared/types';
import { fetchSessionExport, saveSessionExport } from './sessionExport';

export function useSessionExport() {
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; error?: boolean } | null>(null);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; active.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!notice || notice.error || exportingId) return;
    const timer = window.setTimeout(() => setNotice(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [notice, exportingId]);
  const exportSession = async (session: SessionSummary) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setExportingId(session.id);
    setNotice({ message: `正在导出「${session.title}」的完整已保存正文…` });
    const timeout = window.setTimeout(() => controller.abort(new Error('导出超时，请稍后重试')), 125_000);
    try {
      const { blob, filename } = await fetchSessionExport(session.id, controller.signal);
      controller.signal.throwIfAborted();
      if (!mounted.current) return;
      saveSessionExport(blob, filename);
      setNotice({ message: '已交给浏览器下载，可将 Markdown 上传给其他 AI。分享前请检查正文中的敏感信息。' });
    } catch (error) {
      if (mounted.current) setNotice(controller.signal.aborted && controller.signal.reason?.name === 'AbortError' ? { message: '已取消导出' } : { error: true, message: error instanceof Error ? error.message : '导出失败，请重试' });
    } finally {
      window.clearTimeout(timeout);
      active.current = null;
      if (mounted.current) setExportingId(null);
    }
  };
  return { exportingId, notice, exportSession, cancel: () => active.current?.abort(), dismiss: () => setNotice(null) };
}
