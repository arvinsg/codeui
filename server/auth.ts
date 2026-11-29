import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type AuthConfiguration = { enabled: boolean; token?: string; sessionTtlDays?: number };
type AuthPolicy = { enabled: boolean; token: string; sessionTtlDays: number };
type LoginAttempt = { failures: number; until: number };
export type AuthStatus = { enabled: boolean; authenticated: boolean; expiresAt: number | null };

export class AuthError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly retryAfter?: number) { super(message); }
}

export function validateAuthConfiguration(value: unknown): asserts value is AuthConfiguration | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('auth 必须为配置对象');
  const auth = value as AuthConfiguration;
  if (Object.keys(auth).some(key => !['enabled', 'token', 'sessionTtlDays'].includes(key)) || typeof auth.enabled !== 'boolean') throw new Error('auth 配置字段无效');
  if (auth.token !== undefined && (typeof auth.token !== 'string' || !/^[\x21-\x7e]{32,1024}$/.test(auth.token))) throw new Error('访问 Token 必须为 32 至 1024 个不含空白的 ASCII 字符，请随机生成');
  if (auth.enabled && !auth.token) throw new Error('启用鉴权后必须配置有效的访问 Token');
  if (auth.sessionTtlDays !== undefined && (!Number.isInteger(auth.sessionTtlDays) || auth.sessionTtlDays < 1 || auth.sessionTtlDays > 30)) throw new Error('登录有效期必须为 1 至 30 天');
}

const digest = (value: string) => createHash('sha256').update(value).digest();
const attemptWindow = 5 * 60_000;

export class AuthService {
  private policy!: AuthPolicy;
  private fingerprint = '';
  private readonly sessions = new Map<string, number>();
  private readonly attempts = new Map<string, LoginAttempt>();
  private globalAttempt: LoginAttempt = { failures: 0, until: 0 };

  constructor(private readonly readConfiguration: () => AuthConfiguration | undefined, readonly cookieName = 'arvin_session', private readonly now = Date.now, private readonly requireEnabled = false) {
    this.refresh();
  }

  private refresh(): AuthPolicy {
    try {
      const auth = this.readConfiguration();
      validateAuthConfiguration(auth);
      const policy = { enabled: auth?.enabled ?? false, token: auth?.token ?? '', sessionTtlDays: auth?.sessionTtlDays ?? 7 };
      if (this.requireEnabled && !policy.enabled) throw new Error('非本机监听或公开访问必须启用 Token 鉴权');
      const fingerprint = digest(JSON.stringify(policy)).toString('hex');
      if (fingerprint !== this.fingerprint) { this.sessions.clear(); this.fingerprint = fingerprint; }
      this.policy = policy;
      return policy;
    } catch {
      this.sessions.clear();
      throw new AuthError(`访问安全配置无效，请在服务端检查 config.json${this.requireEnabled ? ' 的 auth.enabled 和有效访问 Token；非本机监听或公开访问不允许免登录' : '；未切换为免登录模式'}`, 503, 'AUTH_CONFIGURATION_INVALID');
    }
  }

  private sessionKey(cookie: string | undefined): string | null {
    const values = (cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith(`${this.cookieName}=`));
    if (values.length !== 1) return null;
    const value = values[0].slice(this.cookieName.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? digest(value).toString('hex') : null;
  }

  status(cookie?: string): AuthStatus {
    const policy = this.refresh();
    if (!policy.enabled) return { enabled: false, authenticated: true, expiresAt: null };
    const key = this.sessionKey(cookie);
    const expiresAt = key ? this.sessions.get(key) : undefined;
    if (!expiresAt || expiresAt <= this.now()) {
      if (key) this.sessions.delete(key);
      return { enabled: true, authenticated: false, expiresAt: null };
    }
    return { enabled: true, authenticated: true, expiresAt };
  }

  login(token: unknown, address: string, cookie?: string): { token: string; expiresAt: number } {
    const policy = this.refresh();
    if (!policy.enabled) throw new AuthError('当前工作台未启用 Token 登录', 409, 'AUTH_DISABLED');
    const now = this.now();
    for (const [key, attempt] of this.attempts) if (attempt.until <= now) this.attempts.delete(key);
    if (this.globalAttempt.until <= now) this.globalAttempt = { failures: 0, until: now + attemptWindow };
    const attempt = this.attempts.get(address) || { failures: 0, until: now + attemptWindow };
    const blockedUntil = Math.max(attempt.failures >= 5 ? attempt.until : 0, this.globalAttempt.failures >= 50 ? this.globalAttempt.until : 0);
    if (blockedUntil > now) throw new AuthError('登录尝试过于频繁，请稍后再试', 429, 'AUTH_RATE_LIMITED', Math.ceil((blockedUntil - now) / 1000));
    const candidate = typeof token === 'string' && token.length <= 1024 ? token : '';
    if (!timingSafeEqual(digest(candidate), digest(policy.token))) {
      attempt.failures += 1;
      this.attempts.set(address, attempt);
      this.globalAttempt.failures += 1;
      throw new AuthError('访问 Token 不正确', 401, 'AUTH_INVALID_TOKEN');
    }
    this.attempts.delete(address);
    for (const [key, expiresAt] of this.sessions) if (expiresAt <= now) this.sessions.delete(key);
    const previous = this.sessionKey(cookie);
    if (previous) this.sessions.delete(previous);
    if (this.sessions.size >= 128) throw new AuthError('有效登录数量已达上限，请注销旧登录或轮换 Token', 429, 'AUTH_SESSION_LIMIT');
    const sessionToken = randomBytes(32).toString('base64url');
    const expiresAt = now + policy.sessionTtlDays * 86_400_000;
    this.sessions.set(digest(sessionToken).toString('hex'), expiresAt);
    return { token: sessionToken, expiresAt };
  }

  logout(cookie?: string): void {
    this.refresh();
    const key = this.sessionKey(cookie);
    if (key) this.sessions.delete(key);
  }

  cookie(token: string, expiresAt: number, secure: boolean): string {
    return `${this.cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor((expiresAt - this.now()) / 1000))}; Expires=${new Date(expiresAt).toUTCString()}${secure ? '; Secure' : ''}`;
  }
}
