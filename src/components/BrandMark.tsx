import { brandPath } from '../branding';

export function BrandMark({ size = 32, className = '' }: { size?: number; className?: string }) {
  return <svg className={`brand-mark ${className}`.trim()} width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <rect width="32" height="32" rx="9" fill="var(--brand-fill)" />
    <path d={brandPath} fill="var(--brand-ink)" />
  </svg>;
}
