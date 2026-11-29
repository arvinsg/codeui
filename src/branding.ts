import type { InstanceIdentity } from '../shared/types';

export const brandPath = 'M7.4 23.5 14 9.1Q14.5 8 15.7 8H18.2L11.1 23.5Z M19.2 10.5 25 23.5H21.2L19.7 20H14.4L15.8 17H18.4L17.3 14.6Z';

const instanceColors = ['#0d9488', '#3b82f6', '#8b5cf6', '#d97706', '#db2777', '#0891b2'];

export function instanceColor(instance: InstanceIdentity): string {
  if (instance.kind === 'local') return '#7c8796';
  let hash = 2166136261;
  for (const character of instance.name) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  return instanceColors[(hash >>> 0) % instanceColors.length];
}

export function instanceTitle(instance: InstanceIdentity | null, title: string): string {
  return `${instance ? `[${instance.name}] ` : ''}${title}`;
}

export function instanceFavicon(instance: InstanceIdentity): string {
  const badge = instance.kind === 'server' ? `<circle cx="26" cy="26" r="5" fill="${instanceColor(instance)}" stroke="#fff" stroke-width="2"/>` : '';
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><style>rect{fill:#2d343c}path{fill:#f5f6f7}@media(prefers-color-scheme:dark){rect{fill:#dce2e8}path{fill:#262c33}}</style><rect width="32" height="32" rx="9"/><path d="${brandPath}"/>${badge}</svg>`)}`;
}
