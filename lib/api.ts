/**
 * The app's backend client -- the only module that knows how to talk to the
 * server (see API_CONTRACT.md for the contract it implements).
 *
 * Everything else in the app goes through here: scan writes with device-token
 * auth (401 self-heal), coverage reads (mesh/heatmap), the version check,
 * ratings, and "delete my data". Previously this logic was split across
 * `lib/deviceAuth.ts` (token + postScan), raw `fetch` calls in ScanProvider,
 * Updater, rate.tsx and reviews.tsx, and a second copy of URL resolution in
 * backgroundTask.ts -- which is how the same endpoint got called slightly
 * differently from five places.
 *
 * Device token: the backend's POST /api/scan is guarded by a bearer token
 * minted once per install. It lives in SecureStore (Keystore/Keychain) so it
 * survives restarts. If registration fails, a null token is returned and the
 * request goes out unauthenticated -- the backend rejects it with 401 and
 * the caller surfaces that honestly, rather than silently dropping a scan
 * that never arrived.
 */

import * as SecureStore from '@/lib/storage';

const TOKEN_KEY = 'deviceToken';

let inFlight: Promise<string | null> | null = null;

export async function getDeviceToken(apiUrl: string, deviceId: string): Promise<string | null> {
  if (!apiUrl || !deviceId) return null;

  try {
    const existing = await SecureStore.getItemAsync(TOKEN_KEY);
    if (existing) return existing;
  } catch {
    // fall through and try to register
  }

  // Collapse concurrent callers (foreground scan + background task can both
  // race on a cold start) onto a single registration request.
  if (!inFlight) {
    inFlight = (async () => {
      try {
        const res = await fetch(`${apiUrl}/api/register-device`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (!data?.token) return null;
        await SecureStore.setItemAsync(TOKEN_KEY, data.token);
        return data.token as string;
      } catch {
        return null;
      } finally {
        inFlight = null;
      }
    })();
  }
  return inFlight;
}

export async function clearDeviceToken(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    // nothing useful to do if the keystore refuses
  }
}

/** A WiFi network as reported by the OS scan list. `strength` is dBm when
 *  present (WifiManager level); omit it rather than guessing when the OS
 *  reports nothing -- the server stores a missing reading as NULL. */
export interface ScanWifiNetwork {
  ssid: string;
  bssid: string;
  strength?: number;
  frequency?: number;
  channel?: number;
  isConnected?: boolean;
}

/** Cellular reading from the active SIM. `signalDbm` is an explicit dBm
 *  reading when the Phone permission granted one; `signalStrength` is the
 *  older unit-ambiguous field. The server prefers `signalDbm`. */
export interface ScanCellular {
  carrier: string;
  signalDbm?: number;
  signalStrength?: number;
  networkType?: string;
  isConnected?: boolean;
  carrierNumeric?: string;
}

export interface ScanPayload {
  wifi?: ScanWifiNetwork[];
  cellular?: ScanCellular | null;
  // expo-location's LocationObjectCoords is assignable to this: `accuracy`
  // is `number | null` there, and the extra coords fields are ignored.
  location?: { latitude: number; longitude: number; accuracy?: number | null };
  targetSsid?: string;
  deviceId?: string;
  timestamp?: string;
  download_speed_mbps?: number | null;
}

export interface ScanResult {
  count: number;
  totalScans: number;
  noSignal: number;
  message: string | null;
}

/**
 * POST a scan payload with the device token attached.
 *
 * On a 401 the stored token is dropped and the request is retried exactly
 * once after a fresh registration, which self-heals the case where the
 * token was revoked or the device row deleted server-side. Returns the
 * `Response` so callers can distinguish "saved" from "unauthorised" and
 * parse `count`/`message` themselves.
 */
export async function postScan(
  apiUrl: string,
  deviceId: string,
  payload: ScanPayload,
  opts: { timeoutMs?: number } = {},
): Promise<Response> {
  const send = async (token: string | null): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30000);
    try {
      return await fetch(`${apiUrl}/api/scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const token = await getDeviceToken(apiUrl, deviceId);
  const res = await send(token);
  if (res.status !== 401) return res;

  await clearDeviceToken();
  const fresh = await getDeviceToken(apiUrl, deviceId);
  return send(fresh);
}

export interface MeshTriangle {
  vertices: { lat: number; lng: number }[];
  avg_signal_dbm: number;
  avg_download_speed_mbps: number | null;
}

export interface MeshPoint {
  lat: number;
  lng: number;
  signal_dbm: number;
  download_speed_mbps: number | null;
}

export interface MeshResponse {
  triangles: MeshTriangle[];
  points: MeshPoint[];
}

export interface HeatmapPoint {
  lat: number;
  lng: number;
  weight: number;
  ssid: string;
  signal_dbm: number;
}

export interface HeatmapResponse {
  points: HeatmapPoint[];
  /** Scans for this target that were saved without a signal reading. */
  skipped_no_signal: number;
}

async function getJson<T>(url: string, timeoutMs = 30000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
    return (await resp.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Delaunay triangle mesh for one target network (GET /api/mesh). */
export function fetchMesh(apiUrl: string, ssid: string): Promise<MeshResponse> {
  return getJson(`${apiUrl}/api/mesh?ssid=${encodeURIComponent(ssid)}`);
}

/** Raw scan points for one target network (GET /api/heatmap). */
export function fetchHeatmap(apiUrl: string, ssid: string): Promise<HeatmapResponse> {
  return getJson(`${apiUrl}/api/heatmap?ssid=${encodeURIComponent(ssid)}`);
}

export interface AppVersion {
  version: string;
  apkUrl: string;
  notes: string[];
}

/** Latest published app version (GET /api/version). */
export function fetchVersion(apiUrl: string): Promise<AppVersion> {
  return getJson(`${apiUrl}/api/version`, 15000);
}

export interface RatingPayload {
  network: string;
  score: number;
  complaints?: string[];
  comment?: string;
  include_location?: boolean;
  lat?: number;
  lon?: number;
}

/** Submit an anonymous 1-10 rating (POST /api/ratings). Returns the
 *  Response so the screen can show the server's status on failure. */
export function postRating(apiUrl: string, payload: RatingPayload): Promise<Response> {
  return fetch(`${apiUrl}/api/ratings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export interface RatingNetworkSummary {
  network: string;
  average: number;
  report_count: number;
  top_complaint: string | null;
}

export interface HiddenRatingNetwork {
  network: string;
  report_count: number;
}

export interface RatingSummary {
  networks: RatingNetworkSummary[];
  /** Networks with fewer than 3 reports -- listed without a score. */
  hidden: HiddenRatingNetwork[];
}

/** Published rating aggregates (GET /api/ratings/summary). Only networks
 *  with 3+ reports appear in `networks`; the rest are listed in `hidden`. */
export function fetchRatingSummary(apiUrl: string): Promise<RatingSummary> {
  return getJson(`${apiUrl}/api/ratings/summary`);
}

/**
 * Delete every scan this device contributed (app: "Delete my data").
 *
 * The device_id is taken from the validated token server-side, so the body
 * carries nothing the server needs to trust. Returns the response so the
 * screen can tell "deleted N" from a failure.
 */
export async function deleteMyData(apiUrl: string, deviceId: string): Promise<Response> {
  const token = await getDeviceToken(apiUrl, deviceId);
  return fetch(`${apiUrl}/api/my-data`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({}),
  });
}
