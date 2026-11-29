import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BrandMark } from '../components/BrandMark';

describe('Arvin brand mark', () => {
  it('renders a decorative vector without adding focus targets or duplicate labels', () => {
    const html = renderToStaticMarkup(<BrandMark />);
    expect(html).toContain('viewBox="0 0 32 32"');
    expect(html).toContain('width="32" height="32"');
    expect(html).toContain('aria-hidden="true" focusable="false"');
    expect(html).not.toMatch(/tabindex|<title|<image|href=/);
  });

  it('supports hero size and inherits the selected application theme', () => {
    const html = renderToStaticMarkup(<BrandMark size={56} className="welcome-brand" />);
    expect(html).toContain('class="brand-mark welcome-brand"');
    expect(html).toContain('width="56" height="56"');
    expect(html).toContain('fill="var(--brand-fill)"');
    expect(html).toContain('fill="var(--brand-ink)"');
    expect(html).not.toContain('stroke=');
  });

  it('keeps the favicon geometry aligned with the application mark and supports dark browser chrome', () => {
    const favicon = readFileSync(new URL('../../public/favicon.svg', import.meta.url), 'utf8');
    const html = renderToStaticMarkup(<BrandMark />);
    const faviconPath = favicon.match(/<path d="([^"]+)"/)?.[1];
    expect(faviconPath).toBeTruthy();
    expect(faviconPath).toBe(html.match(/<path d="([^"]+)"/)?.[1]);
    expect(faviconPath?.match(/M/g)).toHaveLength(2);
    expect(favicon).toContain('viewBox="0 0 32 32"');
    expect(favicon).toContain('prefers-color-scheme: dark');
    expect(favicon).not.toMatch(/<script|<image|href=/);
    expect(readFileSync(new URL('../../index.html', import.meta.url), 'utf8')).toContain('href="/favicon.svg?v=2"');
  });
});
