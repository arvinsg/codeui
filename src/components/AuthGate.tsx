import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { LoaderCircle, LockKeyhole, LogOut } from 'lucide-react';
import { api, type AuthStatus } from '../api';
import { AUTH_REQUIRED_EVENT } from '../auth-events';
import { useTheme } from '../useTheme';
import { BrandMark } from './BrandMark';
import { InstanceBadge, InstanceProvider, useInstanceTitle } from './InstanceIdentity';
import type { InstanceIdentity } from '../../shared/types';
import '../styles/auth.css';

const AuthContext = createContext<{ enabled: boolean; expiresAt: number | null; busy: boolean; logout: () => Promise<void> } | null>(null);
const validated = (status: AuthStatus): AuthStatus => {
  if (typeof status.enabled !== 'boolean' || typeof status.authenticated !== 'boolean' || (status.enabled && status.authenticated && (!Number.isFinite(status.expiresAt) || !status.expiresAt))) throw new Error('访问验证响应无效，请确认前后端版本一致');
  return status;
};

export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [instance, setInstance] = useState<InstanceIdentity | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    const check = async () => {
      if (submitting.current) return;
      const request = ++generation.current;
      try {
        const result = validated(await api.authStatus());
        if (active && request === generation.current) { setStatus(result); setInstance(result.instance || null); setError(''); }
      } catch (cause) {
        if (active && request === generation.current) setError(cause instanceof Error ? cause.message : '无法验证访问权限');
      }
    };
    const requireLogin = () => { setStatus(null); void check(); };
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    void check();
    const interval = window.setInterval(() => void check(), 30_000);
    window.addEventListener(AUTH_REQUIRED_EVENT, requireLogin);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      generation.current += 1;
      window.clearInterval(interval);
      window.removeEventListener(AUTH_REQUIRED_EVENT, requireLogin);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [retry]);

  useEffect(() => {
    if (!status?.enabled || !status.authenticated || !status.expiresAt) return;
    const timer = window.setTimeout(() => setRetry(value => value + 1), Math.min(Math.max(0, status.expiresAt - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [status?.enabled, status?.authenticated, status?.expiresAt]);

  const login = async (token: string) => {
    submitting.current = true;
    generation.current += 1;
    setBusy(true);
    setError('');
    try {
      const result = validated(await api.login(token));
      setStatus(result);
      setInstance(result.instance || null);
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '登录失败'); }
    finally { submitting.current = false; setBusy(false); }
  };
  const logout = async () => {
    submitting.current = true;
    generation.current += 1;
    setBusy(true);
    setError('');
    try { await api.logout(); setStatus({ enabled: true, authenticated: false, expiresAt: null }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '退出登录失败，请重试'); }
    finally { submitting.current = false; setBusy(false); }
  };

  return <InstanceProvider instance={instance}>{!status?.authenticated ? <LoginScreen checking={status === null} busy={busy} error={error} onLogin={login} onRetry={() => { setError(''); setRetry(value => value + 1); }} /> : <AuthContext.Provider value={{ enabled: status.enabled, expiresAt: status.expiresAt, busy, logout }}>
    {children}
    {error && <div className="auth-notice" role="alert"><span>{error}</span><button className="button secondary" onClick={() => setError('')}>关闭提示</button></div>}
  </AuthContext.Provider>}</InstanceProvider>;
}

function LoginScreen({ checking, busy, error, onLogin, onRetry }: { checking: boolean; busy: boolean; error: string; onLogin: (token: string) => Promise<void>; onRetry: () => void }) {
  useTheme();
  useInstanceTitle(checking ? '连接 Arvin' : '登录 Arvin');
  const [token, setToken] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !token) return;
    const value = token;
    setToken('');
    void onLogin(value);
  };
  return <main className="auth-page"><section className="auth-card" aria-labelledby="auth-title">
    <div className="auth-brand-row"><BrandMark size={44} /><InstanceBadge /></div>
    <h1 id="auth-title">{checking ? '连接 Arvin' : '登录 Arvin'}</h1>
    <p className="auth-description">{checking ? '正在验证工作台访问权限' : '此工作台已启用访问保护，请输入访问 Token。'}</p>
    {checking ? error ? <button className="button secondary auth-submit" onClick={onRetry}>重新连接</button> : <div className="auth-loading" role="status"><LoaderCircle className="spin" size={20} />正在连接…</div> : <form onSubmit={submit}>
      <label htmlFor="access-token">访问 Token</label>
      <div className="auth-input"><LockKeyhole size={18} /><input id="access-token" name="access-token" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={1024} autoFocus value={token} onChange={event => setToken(event.target.value)} disabled={busy} aria-describedby={error ? 'auth-error' : undefined} /></div>
      <button className="button primary auth-submit" disabled={busy || !token}>{busy && <LoaderCircle className="spin" size={16} />}{busy ? '正在登录…' : '进入工作台'}</button>
    </form>}
    {error && <p id="auth-error" className="auth-error" role="alert">{error}</p>}
    <p className="auth-footnote">关闭页面或登录过期，不会取消已提交的后台任务。</p>
  </section></main>;
}

export function LogoutButton() {
  const auth = useContext(AuthContext);
  if (!auth?.enabled) return null;
  const expiration = auth.expiresAt ? `；登录有效至 ${new Date(auth.expiresAt).toLocaleString()}` : '';
  return <button className="icon-button" aria-label="退出登录" title={`退出登录，不停止后台任务${expiration}`} disabled={auth.busy} onClick={() => void auth.logout()}><LogOut size={16} /></button>;
}
