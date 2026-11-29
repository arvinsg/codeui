import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { Monitor, Server } from 'lucide-react';
import type { InstanceIdentity } from '../../shared/types';
import { instanceColor, instanceFavicon, instanceTitle } from '../branding';
import '../styles/instance.css';

const InstanceContext = createContext<InstanceIdentity | null>(null);

export function InstanceProvider({ instance, children }: { instance: InstanceIdentity | null; children: ReactNode }) {
  useEffect(() => {
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!instance || !favicon) return;
    const previous = favicon.href;
    favicon.href = instanceFavicon(instance);
    return () => { favicon.href = previous; };
  }, [instance?.name, instance?.kind]);
  return <InstanceContext.Provider value={instance}>{children}</InstanceContext.Provider>;
}

export function useInstanceTitle(title: string) {
  const instance = useContext(InstanceContext);
  useEffect(() => { document.title = instanceTitle(instance, title); }, [instance?.name, title]);
}

export function InstanceBadge({ className = '' }: { className?: string }) {
  const instance = useContext(InstanceContext);
  if (!instance) return null;
  const Icon = instance.kind === 'local' ? Monitor : Server;
  const address = typeof window === 'undefined' ? '' : window.location.origin;
  return <span className={`instance-badge ${className}`.trim()} aria-label={`当前实例：${instance.name}`} title={`${instance.name} · ${instance.kind === 'local' ? '本机监听' : '远端服务'}\n${address}`}>
    <Icon size={13} color={instanceColor(instance)} aria-hidden="true" />
    <span>{instance.name}</span>
  </span>;
}
