import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText, createClientId } from '../browser-platform';

afterEach(() => vi.unstubAllGlobals());

describe('browser capabilities for private HTTP access', () => {
  it('uses the native UUID generator when available', () => {
    const randomUUID = vi.fn(() => 'native-request-id');
    vi.stubGlobal('crypto', { randomUUID });
    expect(createClientId()).toBe('native-request-id');
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it('uses secure random bytes for UUIDs when randomUUID is unavailable', () => {
    const getRandomValues = crypto.getRandomValues.bind(crypto);
    vi.stubGlobal('crypto', { getRandomValues });
    const ids = Array.from({ length: 100 }, () => createClientId());
    expect(new Set(ids).size).toBe(100);
    expect(ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))).toBe(true);
  });

  it('uses the clipboard API without changing the document on a secure origin', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyText('complete message');
    expect(writeText).toHaveBeenCalledWith('complete message');
  });

  it('does not bypass a denied clipboard API permission', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('denied'); } } });
    await expect(copyText('message')).rejects.toThrow('denied');
  });
});
