import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '../useTheme';
import { SelectMenu } from './SelectMenu';

export function ThemeMenu({ preference, onChange }: { preference: ThemePreference; onChange: (value: ThemePreference) => void }) {
  const label = preference === 'system' ? '跟随系统' : preference === 'light' ? '浅色' : '深色';
  return <div className="theme-menu"><SelectMenu title="外观主题" triggerLabel={label} triggerIcon={preference === 'system' ? <Monitor size={16} /> : preference === 'light' ? <Sun size={16} /> : <Moon size={16} />} selected={{ theme: preference }} groups={[{
    id: 'theme', title: '外观', options: [
      { id: 'system', label: '跟随系统', description: '随设备的浅色 / 深色外观自动切换', icon: <Monitor size={15} /> },
      { id: 'light', label: '浅色', description: '雾白底色，清晰安静', icon: <Sun size={15} /> },
      { id: 'dark', label: '深色', description: '石墨灰底色，减轻夜间亮度', icon: <Moon size={15} /> },
    ],
  }]} onSelect={(_group, value) => onChange(value as ThemePreference)} width={260} /></div>;
}
