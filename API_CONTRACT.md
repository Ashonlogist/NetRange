# NetRange app API contract

This is the single source of truth for the endpoints the mobile app and the
web build call. The implementation is `backend/app.py` (Flask, Supabase);
the Cloudflare Worker (`worker/index.js`) is only a static host + proxy for
these routes — it contains no API logic of its own, so there is exactly one
backend and one dataset.

Base URL: the value in Settings > Backend URL, default
`https://netrange.ashonlogist.website` (see `lib/apiUrl.ts`).

## Authentication

| Endpoint | Auth |
|---|---|
| `POST /api/register-device` | Open (throttled: 20/hour/IP) |
| `POST /api/scan` | `Authorization: Bearer <device token>` (see below) |
| `POST /api/my-data` | `Authorization: Bearer <device token>` |
| Everything else in this document | None |

Device-token flow (`lib/api.ts`):

1. On first use, `POST /api/register-device` with `{"deviceId": "<install id>"}`.
   The server mints a random token and stores only its SHA-256.
   Response: `{"registered": true, "token": "..."}`.
2. Every scan write sends `Authorization: Bearer <token>`.
3. On a `401`, the client drops the stored token and retries exactly once
   after re-registering. A second `401` is surfaced to the user.

`POST /api/scan` and `POST /api/my-data` derive the device from the token,
never from a client-supplied `deviceId` (the body `deviceId` is used only
for the legacy, pre-token migration window controlled by
`SCAN_AUTH_ENFORCED_AT`; see `backend/device_auth.py`).

## Endpoints

### `GET /api/version`
Latest published app version. The only source of truth for the version
string and release notes is `APP_VERSION` / `RELEASE_NOTES` in
`backend/app.py`.

Response:
```json
{ "version": "1.5.3", "apkUrl": "https://github.com/.../netrange.apk", "notes": ["..."] }
```

### `GET /api/health`
`{"status": "ok", "database": "ok"}` or `503 {"status": "degraded", "database": "error"}`.

### `POST /api/register-device`
Request: `{"deviceId": "<string, <=128 chars>"}`.
Errors: `400` missing/overlong `deviceId`; `429` rate-limited; `503` storage failure.
Re-registering a `deviceId` re-mints (and replaces) its token.

### `POST /api/scan` (device token)
Upload one scan event. Request:

```json
{
  "wifi": [{ "ssid": "Campus", "bssid": "aa:bb:cc", "strength": -48,
             "frequency": 2437, "channel": 6 }],
  "cellular": { "carrier": "Telecel", "carrierNumeric": "62002",
                "signalDbm": -83, "networkType": "4G", "isConnected": true },
  "location": { "latitude": 5.6, "longitude": -0.2, "accuracy": 5 },
  "targetSsid": "Campus", "deviceId": "<install id>",
  "timestamp": "2026-12-22T00:00:00Z", "download_speed_mbps": 12.5
}
```

Rules (implemented once, in `backend/scan_api.py`):

- **WiFi**: filtered to `targetSsid` when given (case-insensitive), blank
  SSIDs dropped, duplicate BSSIDs keep the first. `location` falls back to
  `?lat=`/`?lon=` per field.
- **Signal**: `strength`/`signalStrength` are unitless on the wire. Negative
  is dBm and passes through; `0–100` is a percentage and is converted
  (`pct/2 - 100`). Missing or unusable readings are stored as `NULL` — the
  client must omit the field rather than guess a value.
- **Cellular**: an explicit `signalDbm` (TelephonyManager) is taken verbatim
  and beats `signalStrength`. Identity is the PLMN (`carrierNumeric`), never
  the display name; the row's `ssid` is the canonical display name for the
  PLMN (e.g. `62002` → `Telecel`), with the raw name kept in `carrier_name`.

Response:
```json
{ "count": 2, "totalScans": 118, "noSignal": 0, "message": null }
```
`message` is set when nothing matched the target or when some records had no
signal reading. `totalScans` is a real `COUNT(*)`, not the size of the
5000-row read window.

### `GET /api/scan` (server-side, nmcli only)
Same response shape as above with `networks` added. Only works on a host
with a WiFi adapter; the phone app never uses it.

### `GET /api/scans`
`{"total": N, "scans": [...]}` — newest 5000 rows, reshaped by `db.load_scans`.

### `GET /api/heatmap?ssid=<filter>`
`{"points": [{"lat", "lng", "weight", "ssid", "signal_dbm"}], "skipped_no_signal": N}`.
Points are capped to `weight = clamp((signal_dbm + 100) / 50, 0.1, 1.0)`.
Rows with no signal reading are excluded but counted in
`skipped_no_signal`, so an empty map can be explained.

### `GET /api/mesh?ssid=<filter>`
Delaunay triangle mesh: `{"triangles": [{"vertices": [...], "avg_signal_dbm", "avg_download_speed_mbps"}], "points": [...]}`.
This is the coverage view the app renders first; `/api/heatmap` is the
fallback when fewer than 3 usable points exist.

### `GET /api/coverage?ssid=&step=&power=&radius=`
Interpolated grid + `stats` (`min`/`max`/`avg`/`points`). Empty grid returns
`{"grid": [], "message": "Not enough data points..."}`.

### `GET /api/contours?ssid=&step=&power=&radius=`
Marching-squares contours: `{"contours": [{"level", "label", "color", "polygon"}], "count": N}`.

### `GET /api/current`
Server host's current connection (`connected`, `ssid`, `device`) plus
heatmap points for that SSID. Phone app does not use it; the map page does.

### `GET /api/networks`
Server-side nmcli scan, sorted by signal. Phone app does not use it.

### `GET /api/geocode?q=&lat=&lon=`
Forward geocoding proxy (Photon/OSM) for the map search box. Results are
cached 15 minutes server-side. `q` shorter than 3 chars returns
`{"results": []}`; upstream failure is `502 {"results": [], "error": "geocoder unavailable"}`.

### `POST /api/ratings` (anonymous)
```json
{ "network": "MTN", "score": 7, "complaints": ["slow"], "comment": "...",
  "include_location": true, "lat": 5.6, "lon": -0.2 }
```
Validated by `backend/ratings.py`: score is an int 1–10, network required;
location is stored only when `include_location` is true. Response
`{"ok": true}`; `400` invalid, `429` throttled, `503` storage failure.

### `GET /api/ratings/summary`
`{"networks": [...], "hidden": [...], "complaints": [...]}`. A network only
appears in `networks` (with `average`, `report_count`, `top_complaint`) once
it has **3+ reports**; below that it appears in `hidden` as
`{"network", "report_count"}` with no score.

### `POST /api/my-data` (device token)
Deletes every scan belonging to the token's device. Response
`{"deleted": N}`.

### `GET /map`
Server-rendered map page. The app opens it in a WebView as
`${apiUrl}/map?app=1`.

### `GET /widget.js`, `GET /download/<filename>`
Widget embed script; APK download redirect to the GitHub release asset.

## Filtering

`?ssid=` filters match by stable identity first (PLMN / `carrier_identity`),
then by `ssid` or `carrier_name` case-insensitively, then by the canonical
carrier name for the row's PLMN. A filter of `MTN` and one of `62001`
return the same rows. See `algorithm.scan_matches`.

## Not in this contract

Dashboard/admin (`/dashboard`, `/api/analytics`, …), owner accounts
(`/get-access`, `/owner/*`), widget ingestion (`/api/widget-scan`), and SMS
reports (`/api/sms/inbound`) are server-side surfaces, not app API. The
Worker proxies them too, but the app never calls them.
