import { describe, expect, it } from 'vitest';
import { AuthError, AuthService, validateAuthConfiguration, type AuthConfiguration } from '../auth.js';

const token = 'test-access-token-with-at-least-32-characters';
const day = 86_400_000;

describe('access token and browser sessions', () => {
  it.each([null, {}, { enabled: 'true' }, { enabled: true }, { enabled: true, token: 'short' }, { enabled: true, token: `${token}\n` }, { enabled: false, sessionTtlDays: 0 }, { enabled: true, token, sessionTtlDays: 31 }, { enabled: true, token, sessionTtlDays: 1.5 }, { enabled: true, token, typo: true }])('rejects invalid auth configuration: %j', configuration => {
    expect(() => validateAuthConfiguration(configuration)).toThrow();
  });

  it('keeps the existing local-only experience when auth is absent', () => {
    expect(new AuthService(() => undefined).status()).toEqual({ enabled: false, authenticated: true, expiresAt: null });
    expect(() => new AuthService(() => undefined, 'session', Date.now, true)).toThrow(AuthError);
  });

  it('uses an absolute seven-day lifetime without renewing on activity', () => {
    let now = 1000;
    const auth = new AuthService(() => ({ enabled: true, token }), 'session', () => now);
    const session = auth.login(token, 'client');
    const cookie = `session=${session.token}`;
    expect(session.token).not.toBe(token);
    expect(session.expiresAt).toBe(1000 + 7 * day);
    now += 6 * day;
    expect(auth.status(cookie)).toEqual({ enabled: true, authenticated: true, expiresAt: session.expiresAt });
    now = session.expiresAt;
    expect(auth.status(cookie).authenticated).toBe(false);
    expect(auth.login(token, 'client').expiresAt).toBe(now + 7 * day);
  });

  it('supports configured lifetime and restart invalidation', () => {
    const configuration = { enabled: true, token, sessionTtlDays: 1 };
    const auth = new AuthService(() => configuration, 'session', () => 1000);
    const session = auth.login(token, 'client');
    expect(session.expiresAt).toBe(1000 + day);
    expect(new AuthService(() => configuration, 'session').status(`session=${session.token}`).authenticated).toBe(false);
    expect(auth.cookie(session.token, session.expiresAt, true)).toContain('HttpOnly; SameSite=Strict; Max-Age=86400;');
    expect(auth.cookie(session.token, session.expiresAt, true)).toContain('; Secure');
    expect(auth.cookie('', 0, false)).toContain('Max-Age=0;');
    expect(auth.cookie('', 0, false)).not.toContain('Secure');
  });

  it('revokes all sessions on rotation and fails closed on a broken configuration', () => {
    let configuration: AuthConfiguration = { enabled: true, token };
    let broken = false;
    const auth = new AuthService(() => { if (broken) throw new Error('bad json'); return configuration; });
    const session = auth.login(token, 'client');
    const cookie = `arvin_session=${session.token}`;
    configuration = { ...configuration, token: `${token}-rotated` };
    expect(auth.status(cookie).authenticated).toBe(false);
    expect(() => auth.login(token, 'client')).toThrow('访问 Token 不正确');
    const fresh = auth.login(configuration.token, 'client');
    broken = true;
    expect(() => auth.status()).toThrow('未切换为免登录模式');
    broken = false;
    expect(auth.status(`arvin_session=${fresh.token}`).authenticated).toBe(false);
  });

  it('logs out only the selected browser and rejects ambiguous cookies', () => {
    const auth = new AuthService(() => ({ enabled: true, token }));
    const first = auth.login(token, 'client');
    const second = auth.login(token, 'client');
    const firstCookie = `arvin_session=${first.token}`;
    expect(auth.status(`${firstCookie}; ${firstCookie}`).authenticated).toBe(false);
    expect(auth.status('arvin_session=%FF').authenticated).toBe(false);
    expect(auth.status(`arvin_session=${token}`).authenticated).toBe(false);
    auth.logout(firstCookie);
    expect(auth.status(firstCookie).authenticated).toBe(false);
    expect(auth.status(`arvin_session=${second.token}`).authenticated).toBe(true);
  });

  it('rotates browser session IDs when signing in again', () => {
    const auth = new AuthService(() => ({ enabled: true, token }));
    const first = auth.login(token, 'client');
    const cookie = `arvin_session=${first.token}`;
    const second = auth.login(token, 'client', cookie);
    expect(second.token).not.toBe(first.token);
    expect(auth.status(cookie).authenticated).toBe(false);
  });

  it('limits failed logins and allows login after the cooldown', () => {
    let now = 1000;
    const auth = new AuthService(() => ({ enabled: true, token }), 'session', () => now);
    for (let attempt = 0; attempt < 5; attempt += 1) expect(() => auth.login('wrong', 'client')).toThrow('访问 Token 不正确');
    expect(() => auth.login(token, 'client')).toThrow('登录尝试过于频繁');
    now += 5 * 60_000;
    expect(auth.login(token, 'client').token).toBeTruthy();
  });
});
