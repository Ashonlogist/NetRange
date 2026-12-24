import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { theme, signalBand, signalColor } from '@/lib/theme';

/** Back-compat export for older imports. */
export const T = theme;

/* ── Primitives matching the design board ─────────────────────────── */

export function PrimaryButton({
  title, onPress, disabled, loading, style,
}: {
  title: string; onPress: () => void; disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={[styles.primaryBtn, disabled && styles.disabled, style]}
      accessibilityRole="button"
    >
      {loading ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.primaryBtnText}>{title}</Text>}
    </Pressable>
  );
}

export function GhostButton({
  title, onPress, disabled, loading, style,
}: {
  title: string; onPress: () => void; disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={[styles.ghostBtn, disabled && styles.disabled, style]}
      accessibilityRole="button"
    >
      {loading ? <ActivityIndicator color={theme.primary} size="small" /> : <Text style={styles.ghostBtnText}>{title}</Text>}
    </Pressable>
  );
}

/** Legacy alias. */
export const Button = PrimaryButton;

export function TextField({
  label, value, onChangeText, placeholder, keyboardType, secureTextEntry, style, autoCapitalize,
}: {
  label?: string; value: string; onChangeText: (t: string) => void; placeholder?: string;
  keyboardType?: 'default' | 'numeric' | 'email-address' | 'url'; secureTextEntry?: boolean;
  style?: StyleProp<ViewStyle>; autoCapitalize?: 'none' | 'sentences' | 'words';
}) {
  return (
    <View style={style}>
      {label ? <Text style={styles.fieldLabel}>{label}</Text> : null}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.muted}
        keyboardType={keyboardType}
        secureTextEntry={secureTextEntry}
        autoCapitalize={autoCapitalize ?? 'none'}
        style={styles.fieldInput}
      />
    </View>
  );
}

export const Input = TextField;

export function ScreenTitle({ children, size = 28 }: { children: React.ReactNode; size?: number }) {
  return <Text style={[styles.screenTitle, { fontSize: size }]}>{children}</Text>;
}

/** Label + sub-label row with a right-aligned action (design board's rows). */
export function Row({
  title, sub, action, onPress, actionStyle, style,
}: {
  title: string; sub?: string; action?: string; onPress?: () => void;
  actionStyle?: StyleProp<TextStyle>; style?: StyleProp<ViewStyle>;
}) {
  const inner = (
    <>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{title}</Text>
        {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
      </View>
      {action ? <Text style={[styles.rowAction, actionStyle]}>{action}</Text> : null}
    </>
  );
  return onPress ? (
    <Pressable onPress={onPress} style={[styles.row, style]} accessibilityRole="button">{inner}</Pressable>
  ) : (
    <View style={[styles.row, style]}>{inner}</View>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.statCard}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

export function SignalLegend({ style }: { style?: StyleProp<ViewStyle> }) {
  const items: { label: string; color: string }[] = [
    { label: 'Strong', color: theme.strong },
    { label: 'Good', color: theme.good },
    { label: 'Fair', color: theme.fair },
    { label: 'Weak', color: theme.weak },
  ];
  return (
    <View style={[styles.legend, style]}>
      {items.map(i => (
        <View key={i.label} style={styles.legendItem}>
          <View style={[styles.legendSwatch, { backgroundColor: i.color }]} />
          <Text style={styles.legendText}>{i.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** Two-option segmented control used for "Colour by: Signal · Speed". */
export function Segmented<T extends string>({
  options, value, onChange, style,
}: {
  options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.segmented, style]}>
      {options.map(o => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            style={[styles.segmentBtn, active && styles.segmentActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 1–10 rating grid from the rate-and-report / rating-prompt screens. */
export function RatingGrid({ value, onChange }: { value: number | null; onChange: (n: number) => void }) {
  return (
    <View style={styles.ratingGrid}>
      {Array.from({ length: 10 }, (_, i) => i + 1).map(n => {
        const active = value === n;
        return (
          <Pressable
            key={n}
            onPress={() => onChange(n)}
            style={[styles.ratingBtn, active && styles.ratingBtnActive]}
            accessibilityRole="button"
            accessibilityLabel={`${n} out of 10`}
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.ratingBtnText, active && styles.ratingBtnTextActive]}>{n}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export const COMPLAINTS = ['No signal', 'Slow', 'Drops', 'Calls fail'] as const;

export function ComplaintChips({ selected, onToggle }: { selected: string[]; onToggle: (c: string) => void }) {
  return (
    <View style={styles.chips}>
      {COMPLAINTS.map(c => {
        const active = selected.includes(c);
        return (
          <Pressable
            key={c}
            onPress={() => onToggle(c)}
            style={[styles.chip, active && styles.chipActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>{c}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function EmptyState({
  title, description, actionTitle, onAction,
}: {
  title: string; description: string; actionTitle?: string; onAction?: () => void;
}) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDesc}>{description}</Text>
      {actionTitle && onAction ? <PrimaryButton title={actionTitle} onPress={onAction} style={{ alignSelf: 'stretch' }} /> : null}
    </View>
  );
}

export function Badge({ label, style }: { label: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.badge, style]}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

/** Signal reading with its band dot — one rendering for every list. */
export function SignalValue({ dbm, style }: { dbm: number | null | undefined; style?: StyleProp<TextStyle> }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: signalColor(dbm) }} />
      <Text style={[styles.signalValue, style]}>{dbm == null ? '—' : `${Math.round(dbm)}`}</Text>
      {dbm != null ? <Text style={styles.signalBand}>{signalBand(dbm)}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  primaryBtn: {
    minHeight: 48, paddingHorizontal: 20, borderRadius: theme.radius,
    backgroundColor: theme.primary, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: theme.primary,
  },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  ghostBtn: {
    minHeight: 48, paddingHorizontal: 20, borderRadius: theme.radius,
    backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: theme.border,
  },
  ghostBtnText: { color: theme.ink, fontWeight: '700', fontSize: 15 },
  disabled: { opacity: 0.45 },
  fieldLabel: { fontSize: 14, fontWeight: '600', color: theme.ink, marginBottom: 6 },
  fieldInput: {
    minHeight: 46, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radius,
    paddingHorizontal: 12, paddingVertical: 10, backgroundColor: theme.surface,
    color: theme.ink, fontSize: 15,
  },
  screenTitle: { fontSize: 28, lineHeight: 30, fontWeight: '700', letterSpacing: -0.5, color: theme.ink },
  row: {
    flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between',
    gap: 12, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  rowTitle: { fontSize: 15, fontWeight: '700', color: theme.ink },
  rowSub: { fontSize: 13, color: theme.muted, marginTop: 2 },
  rowAction: { fontSize: 18, fontWeight: '700', color: theme.ink },
  card: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radius, padding: 16 },
  statCard: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radius, padding: 20 },
  statLabel: { color: theme.muted, fontSize: 14 },
  statValue: { fontSize: 32, fontWeight: '700', color: theme.ink, marginTop: 4 },
  legend: { flexDirection: 'row', gap: 16, flexWrap: 'wrap' },
  legendItem: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  legendSwatch: { width: 12, height: 12, borderRadius: 2 },
  legendText: { fontSize: 13, color: theme.ink },
  segmented: { flexDirection: 'row', gap: 8 },
  segmentBtn: {
    minHeight: 44, paddingHorizontal: 16, borderRadius: theme.radius,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  segmentActive: { backgroundColor: theme.primary, borderColor: theme.primary },
  segmentText: { fontWeight: '700', color: theme.ink },
  segmentTextActive: { color: '#fff' },
  ratingGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  ratingBtn: {
    width: '18.5%', minHeight: 48, borderRadius: theme.radius, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  ratingBtnActive: { backgroundColor: theme.primary, borderColor: theme.primary },
  ratingBtnText: { fontWeight: '700', color: theme.ink, fontSize: 15 },
  ratingBtnTextActive: { color: '#fff' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1, borderColor: theme.border, borderRadius: 20,
    backgroundColor: theme.surface, paddingHorizontal: 14, paddingVertical: 10,
  },
  chipActive: { borderColor: theme.primary, backgroundColor: theme.primarySoft },
  chipText: { fontWeight: '600', color: theme.ink },
  chipTextActive: { color: theme.primary },
  empty: {
    flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12,
    paddingHorizontal: 32, textAlign: 'center',
  },
  emptyTitle: { fontSize: 26, fontWeight: '700', letterSpacing: -0.4, color: theme.ink, textAlign: 'center' },
  emptyDesc: { color: theme.muted, lineHeight: 22, textAlign: 'center' },
  badge: { backgroundColor: theme.primarySoft, borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start' },
  badgeText: { color: theme.primary, fontSize: 11, fontWeight: '700' },
  signalValue: { fontSize: 18, fontWeight: '700', color: theme.ink },
  signalBand: { fontSize: 12, color: theme.muted, fontWeight: '600' },
});
