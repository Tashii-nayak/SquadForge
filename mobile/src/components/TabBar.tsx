import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';

export type TabKey = 'projects' | 'concierge' | 'teams' | 'inbox' | 'profile';

export const TABS: { key: TabKey; label: string; glyph: string; path: string | null }[] = [
  { key: 'projects', label: 'Projects', glyph: '▤', path: '/' },
  { key: 'concierge', label: 'Concierge', glyph: '✦', path: '/concierge' },
  { key: 'teams', label: 'Teams', glyph: '◧', path: '/teams' },
  { key: 'inbox', label: 'Inbox', glyph: '✉', path: '/inbox' },
  { key: 'profile', label: 'Profile', glyph: '☻', path: null }, // native screen
];

/** Which tab a web route belongs to, so deep navigation still highlights the right tab. */
export function tabForPath(path: string): TabKey {
  if (path.startsWith('/concierge')) return 'concierge';
  if (path.startsWith('/teams') || path.startsWith('/join')) return 'teams';
  if (path.startsWith('/inbox')) return 'inbox';
  return 'projects';
}

export function TabBar({ active, onSelect }: { active: TabKey; onSelect: (tab: TabKey) => void }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flexDirection: 'row', paddingHorizontal: 4, paddingTop: 4, paddingBottom: 4 + insets.bottom, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border }}>
      {TABS.map((tab) => {
        const selected = tab.key === active;
        const color = selected ? colors.text : colors.faint;
        return (
          <Pressable key={tab.key} onPress={() => onSelect(tab.key)} style={{ flex: 1 }} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={tab.label}>
            <View style={{ alignItems: 'center', paddingVertical: 6, gap: 2 }}>
              <Text style={{ fontSize: 17, color }}>{tab.glyph}</Text>
              <Text style={{ fontSize: 10.5, fontWeight: selected ? '600' : '500', color }}>{tab.label}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}
