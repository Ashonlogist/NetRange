/**
 * NetRange design tokens — the "NetRange app screens" board.
 *
 * Light theme: Inter, #f9fafb page, #111827 ink, #4b5563 muted, #1d4ed8
 * primary, #e8f0fe primary tint, #e5e7eb hairlines, 12px radius, 48px
 * minimum touch targets. The web side mirrors these in
 * backend/static/design.css.
 *
 * Signal scale (one definition, used by the app, the web map legend and
 * the analytics page): Strong ≥ −55 · Good ≥ −65 · Fair ≥ −75 · else Weak.
 */

export const theme = {
  bg: '#f9fafb',
  surface: '#ffffff',
  ink: '#111827',
  muted: '#4b5563',
  border: '#e5e7eb',
  primary: '#1d4ed8',
  primaryHover: '#1e40af',
  primarySoft: '#e8f0fe',
  strong: '#1d4ed8',
  good: '#60a5fa',
  fair: '#fcd34d',
  weak: '#ea580c',
  danger: '#dc2626',
  radius: 12,
  radiusLg: 16,
  shadow: 'rgba(0,0,0,0.08)',
} as const;

/** Back-compat alias for the old UI token name. */
export const T = theme;

export type SignalBand = 'Strong' | 'Good' | 'Fair' | 'Weak';

export function signalBand(dbm: number | null | undefined): SignalBand {
  if (dbm == null || !Number.isFinite(dbm)) return 'Weak';
  if (dbm >= -55) return 'Strong';
  if (dbm >= -65) return 'Good';
  if (dbm >= -75) return 'Fair';
  return 'Weak';
}

export function signalColor(dbm: number | null | undefined): string {
  const band = signalBand(dbm);
  return band === 'Strong' ? theme.strong
    : band === 'Good' ? theme.good
    : band === 'Fair' ? theme.fair
    : theme.weak;
}

export function formatDbm(dbm: number | null | undefined): string {
  return dbm == null || !Number.isFinite(dbm) ? '—' : `${Math.round(dbm)} dBm`;
}
