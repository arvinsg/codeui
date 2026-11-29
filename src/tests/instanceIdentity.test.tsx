import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { instanceColor, instanceFavicon, instanceTitle } from '../branding';
import { InstanceBadge, InstanceProvider } from '../components/InstanceIdentity';

describe('instance identity', () => {
  it('generates stable distinct colors for the deployed servers and a neutral local mark', () => {
    expect(instanceColor({ name: 'zero', kind: 'server' })).toBe('#3b82f6');
    expect(instanceColor({ name: 'dev', kind: 'server' })).toBe('#8b5cf6');
    expect(instanceColor({ name: '本地', kind: 'local' })).toBe(instanceColor({ name: 'my-laptop', kind: 'local' }));
    for (const name of ['zero', 'dev', '构建服务器', 'a'.repeat(64)]) {
      const instance = { name, kind: 'server' as const };
      expect(instanceColor(instance)).toMatch(/^#[0-9a-f]{6}$/);
      expect(instanceColor(instance)).toBe(instanceColor({ ...instance }));
    }
  });

  it('prefixes login and conversation titles with the server name', () => {
    expect(instanceTitle({ name: 'dev', kind: 'server' }, '代码检查')).toBe('[dev] 代码检查');
    expect(instanceTitle(null, '连接 Arvin')).toBe('连接 Arvin');
  });

  it('adds only a safe color badge to the existing themed favicon', () => {
    const local = decodeURIComponent(instanceFavicon({ name: '本地', kind: 'local' }));
    const remote = decodeURIComponent(instanceFavicon({ name: '</svg><script>alert(1)</script>', kind: 'server' }));
    expect(local).not.toContain('<circle');
    expect(remote).toContain('<circle');
    expect(remote).toContain('prefers-color-scheme:dark');
    expect(remote).not.toMatch(/<script|alert|<image|href=/);
  });

  it('shows the name as escaped text with an accessible label, not just a color', () => {
    const html = renderToStaticMarkup(<InstanceProvider instance={{ name: '<dev>', kind: 'server' }}><InstanceBadge /></InstanceProvider>);
    expect(html).toContain('当前实例：&lt;dev&gt;');
    expect(html).toContain('远端服务');
    expect(html).not.toContain('<dev>');
    expect(renderToStaticMarkup(<InstanceBadge />)).toBe('');
  });
});
