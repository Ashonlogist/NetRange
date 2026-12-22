# NetRange

Campus WiFi / cellular coverage mapping: scan signal strength at GPS-tagged
locations on your phone, push scans to a backend, and view an interpolated
coverage heatmap on a map. The UI follows the “NetRange app screens” design
board — light Inter theme, `#1d4ed8` primary, Strong/Good/Fair/Weak signal
legend. See `DESIGN.md` for the screen-by-screen map.

## Structure

- `backend/` — Flask API + the web site (landing, map, analytics, Data & API,
  owner accounts, admin). Stores scans in Supabase and computes an
  IDW-interpolated coverage grid.
  - Endpoints: `POST /api/scan`, `GET /api/scans`, `/api/heatmap`,
    `/api/mesh`, `/api/coverage`, `/api/current`, `/api/networks`,
    `POST /api/ratings`, `GET /api/ratings/summary`, `POST /api/my-data`,
    `/api/analytics`, `/api/insights`, `/api/data/coverage`, `/api/data/carriers`
- `app/` — Expo (React Native) mobile app with Map / Scan / Settings tabs.
  Scans WiFi + cellular networks with GPS, syncs to the backend, and renders
  the coverage overlay on a map.
- `worker/` — Cloudflare Worker: static host for the Expo web export that
  proxies `/api/*` (and `/map`, `/widget.js`, `/download/*`) to the Flask
  backend. No API logic of its own.
- The app-facing API contract (endpoints, auth, signal semantics) is
  documented in `API_CONTRACT.md`.

## Backend (local dev)

```bash
cd backend
python3 -m venv venv && venv/bin/pip install -r requirements.txt
# Required env vars (see SUPABASE_SETUP.md): DASHBOARD_SECRET,
# DASHBOARD_USERNAME, DASHBOARD_PASSWORD, OWNER_SESSION_SECRET,
# SMS_PHONE_PEPPER, SUPABASE_URL, SUPABASE_SERVICE_KEY
venv/bin/python app.py          # serves on 0.0.0.0:5000
```

Preview the redesigned web pages without Supabase (in-memory stub, seeded):

```bash
python3 -m venv /tmp/nr-venv
/tmp/nr-venv/bin/pip install -r backend/requirements.txt
/tmp/nr-venv/bin/python scripts/preview_server.py
```

## Mobile app (local dev)

```bash
npm install
npx expo start                  # scan QR with Expo Go on your phone
```

Set the backend URL in Settings (default
`https://netrange.ashonlogist.website`).

## Tests

```bash
cd backend && python3 -m unittest discover   # Python API / auth / insights
npm test                                     # cellular SIM-selection policy
npx tsc --noEmit                             # TypeScript
```

## Coverage API

`POST /api/scan` accepts scan data (network BSSID/SSID, signal dBm, lat/lon)
with a per-device token (see `backend/device_auth.py`). `GET /api/coverage`
returns an interpolated grid for a given network using inverse distance
weighting. Aggregated, k-anonymous (3+ contributors) data is what leaves
the building via `/api/data/*`; raw exports are internal only.
