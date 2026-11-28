// Building blocks for the native screens: flat surfaces, hairline borders, one accent colour.
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { useTheme } from '../theme';

const RADIUS = 8;
const HAIRLINE = StyleSheet.hairlineWidth * 2;

export type Tone = 'info' | 'good' | 'warn' | 'danger';

export function Card({ children, panel, style, padding = 16 }: { children: ReactNode; panel?: boolean; style?: StyleProp<ViewStyle>; padding?: number }) {
  const { colors } = useTheme();
  return (
    <View style={[{ backgroundColor: panel ? colors.panel : colors.surface, borderWidth: HAIRLINE, borderColor: colors.border, borderRadius: RADIUS, padding }, style]}>
      {children}
    </View>
  );
}

export function Button({ label, onPress, variant = 'default', disabled, busy, small }: {
  label: string; onPress: () => void; variant?: 'primary' | 'default' | 'danger'; disabled?: boolean; busy?: boolean; small?: boolean;
}) {
  const { colors } = useTheme();
  const primary = variant === 'primary';
  const textColor = primary ? colors.onInk : variant === 'danger' ? colors.danger : colors.text;
  return (
    <Pressable onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={label}>
      {({ pressed }) => (
        <View style={{
          backgroundColor: primary ? colors.ink : pressed ? colors.hover : colors.surface,
          borderWidth: HAIRLINE, borderColor: primary ? colors.ink : colors.borderStrong, borderRadius: 7,
          height: small ? 32 : 44, paddingHorizontal: small ? 10 : 16, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8,
          opacity: disabled ? 0.45 : pressed && primary ? 0.85 : 1,
        }}>
          {busy && <ActivityIndicator color={textColor} size="small" />}
          <Text style={{ color: textColor, fontWeight: '500', fontSize: small ? 13 : 15 }}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function Chip({ label, selected, onPress }: { label: string; selected?: boolean; onPress?: () => void }) {
  const { colors } = useTheme();
  const body = (
    <View style={{
      borderWidth: HAIRLINE, borderColor: selected ? colors.ink : colors.border, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 11,
      backgroundColor: selected ? colors.ink : colors.surface,
    }}>
      <Text style={{ color: selected ? colors.onInk : colors.muted, fontWeight: '500', fontSize: 13 }}>{label}</Text>
    </View>
  );
  if (!onPress) return body;
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={label}>{body}</Pressable>;
}

export function Field({ label, ...props }: { label: string } & TextInputProps) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.muted, fontWeight: '500', fontSize: 13 }}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.faint}
        accessibilityLabel={label}
        {...props}
        style={[{ borderWidth: HAIRLINE, borderColor: colors.borderStrong, borderRadius: 7, backgroundColor: colors.surface, color: colors.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 }, props.style]}
      />
    </View>
  );
}

export function Banner({ text, tone = 'info' }: { text: string; tone?: Tone }) {
  const { colors } = useTheme();
  const map = {
    info: [colors.accentSoft, colors.accent],
    good: [colors.goodSoft, colors.good],
    warn: [colors.warnSoft, colors.warn],
    danger: [colors.dangerSoft, colors.danger],
  } as const;
  const [background, color] = map[tone];
  return (
    <View style={{ backgroundColor: background, borderRadius: RADIUS, paddingVertical: 10, paddingHorizontal: 12 }}>
      <Text style={{ color, fontSize: 14, lineHeight: 20 }}>{text}</Text>
    </View>
  );
}

export function Heading({ children, size = 22 }: { children: ReactNode; size?: number }) {
  const { colors } = useTheme();
  return <Text style={{ color: colors.text, fontSize: size, fontWeight: '600', letterSpacing: -0.4 }}>{children}</Text>;
}

export function Label({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '500', letterSpacing: 0.4, textTransform: 'uppercase' }}>{children}</Text>;
}

export function Body({ children, muted, bold }: { children: ReactNode; muted?: boolean; bold?: boolean }) {
  const { colors } = useTheme();
  return <Text style={{ color: muted ? colors.muted : colors.text, fontSize: 15, lineHeight: 21, fontWeight: bold ? '600' : '400' }}>{children}</Text>;
}
