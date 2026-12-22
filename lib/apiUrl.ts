/**
 * Backend URL resolution -- the one place that decides which server the app
 * talks to.
 *
 * The default is the Flask service (the only backend; see API_CONTRACT.md).
 * Older installs may still hold a Render URL from before the custom domain
 * existed; those are migrated on load so every install converges on the same
 * server instead of writing to a stale deployment.
 *
 * Pure and dependency-free so it is unit-testable: see
 * lib/__tests__/apiUrl.test.ts.
 */

export const DEFAULT_API_URL = 'https://netrange.ashonlogist.website';

export const LEGACY_API_URLS = [
  'https://netrange.onrender.com',
  'https://netrange-dkb6.onrender.com',
  'https://netrange-backend.onrender.com',
];

/**
 * Resolve a stored `apiUrl` value to the URL the app should use.
 *
 * Empty, unparseable, or legacy values fall back to the default; a custom
 * URL kept by the user (Settings > Backend URL) is preserved, minus any
 * trailing slashes so `${apiUrl}/api/...` never produces a double slash.
 */
export function resolveApiUrl(saved: string | null | undefined): string {
  const cleaned = (saved || '').trim().replace(/\/+$/, '');
  if (!cleaned || LEGACY_API_URLS.includes(cleaned)) return DEFAULT_API_URL;
  return cleaned;
}
