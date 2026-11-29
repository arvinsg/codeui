export function BrandMark({ size = 32, className = '' }: { size?: number; className?: string }) {
  return <svg className={`brand-mark ${className}`.trim()} width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <rect width="32" height="32" rx="9" fill="var(--brand-fill)" />
    <path d="M7.4 23.5 14 9.1Q14.5 8 15.7 8H18.2L11.1 23.5Z M19.2 10.5 25 23.5H21.2L19.7 20H14.4L15.8 17H18.4L17.3 14.6Z" fill="var(--brand-ink)" />
  </svg>;
}
