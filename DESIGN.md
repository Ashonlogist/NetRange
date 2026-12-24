# NetRange — design implementation map

This project was rebuilt to match the **“NetRange app screens”** design board
(32 screens: 12 app, 16 web, 4 phone-web). The old dark purple/cyan theme is
gone. The whole product now uses one light system:

| Token | Value |
|---|---|
| Font | Inter |
| Page / surface | `#f9fafb` / `#fff` |
| Ink / muted | `#111827` / `#4b5563` |
| Primary / primary tint | `#1d4ed8` / `#e8f0fe` |
| Hairline | `#e5e7eb` |
| Radius / min touch target | 12px / 48px |
| Signal legend | Strong `#1d4ed8` · Good `#60a5fa` · Fair `#fcd34d` · Weak `#ea580c` |

Signal bands are one definition everywhere (`lib/theme.ts` and the web
legend): Strong ≥ −55 dBm · Good ≥ −65 · Fair ≥ −75 · else Weak.
Web tokens live in `backend/static/design.css`; app tokens in `lib/theme.ts`.

## App screens → files

| Board screen | Implementation |
|---|---|
| App: map | `app/(tabs)/map.tsx` — live Leaflet map (`/map?app=1`), connected-network banner, signal legend, offline / location-denied / no-scans states |
| App: scan | `app/(tabs)/scan.tsx` — hero dBm, WiFi + cellular rows, Save / Generate map, search, Colour by, Layers |
| App: settings | `app/(tabs)/settings.tsx` — Carrier name, Background scanning, Phone permission, Backend URL, App version, Privacy, What people say, Delete my data |
| App: cellular | `app/cellular.tsx` — SIM cards (PLMN, dBm, network type), pin a SIM, Colour map by, Use as target |
| App: privacy notice | `app/privacy.tsx` — verbatim notice, “I Understand” |
| App: no scans yet | Empty state in `app/(tabs)/map.tsx` + Scan tab |
| App: location denied | `app/(tabs)/map.tsx` location-denied state |
| App: offline | `app/(tabs)/map.tsx` + Scan tab offline state |
| App: update | `components/Updater.tsx` — “Update available / Installed · Latest / Download & Install” modal |
| App: delete my data | `app/delete-data.tsx` → `POST /api/my-data` (device-token scoped, deletes only this install's scans) |
| App: rate and report | `app/rate.tsx` → `POST /api/ratings` (anonymous; location only if ticked) |
| App: what people say | `app/reviews.tsx` → `GET /api/ratings/summary` (scores only at 3+ reports) |

Shared state is in `components/ScanProvider.tsx` (scan, cellular, SIM pin,
phone permission, background scanning, coverage generation). The old
1,293-line `app/index.tsx` and its bottom-sheet panel were deleted.

## Web screens → routes

| Board screen | Route / file |
|---|---|
| Web: landing | `/` — `templates/landing.html` |
| Web: analytics | `/dashboard` and `/analytics` — `templates/analytics.html` (KPI cards, sufficiency, histogram, daily trend, time of day, carrier comparison, weak zones, gaps, leaderboard, completeness — fed by `/api/analytics/product`, `/api/insights`, `/api/leaderboard`, `/api/gaps`) |
| Web: map | `/map` — `templates/map.html` (Leaflet; presentation restyled, JavaScript kept verbatim) |
| Web: widget consent | `/widget-consent` — consent card with the live `/widget.js` wording |
| Web: empty and error states | `/states` — Map unavailable, No readings here, Not enough data, Session expired |
| Web: reset password | `/owner/reset-password` + `/confirm` — token flow (see below) |
| Phone web: landing / map / dashboard / owner | The same routes, stacked by `design.css` responsive rules |
| Web: get access | `/get-access` — Name / Email / Intended use (legacy fields still accepted) |
| Web: data and API | `/data` — Export, Snapshot, API, Website widget |
| Web: what people say | `/reviews` + `/rate` — consensus, complaints, anonymous report form |
| Web: owner sign in | `/owner/login` — Email / Password (username fallback) |
| Web: owner registration | `/owner/register` — Organisation / Email / Password (username derived from the email) |
| Web: owner ratings | `/owner/ratings` — SMS aggregates (k-anon), ask-your-users prompt, signal medians |
| Web: owner pending | `/owner/` when unapproved — `templates/owner-pending.html` |
| Web: owner dashboard | `/owner/` — Samples, weak spots, sites + TXT verification, SMS setup, Areas to fix |
| Web: rating prompt | `/rate` — “How would you rate this network so far?” modal-style prompt |
| Web: admin | `/admin` — Basic-auth approvals for access requests, owner accounts, site verification, integrations |

All pages extend `templates/base.html` (header nav + footer + deterministic
sample-map SVG for pages with no live data).

## Backend additions

- `POST /api/ratings` + `GET /api/ratings/summary` — anonymous 1–10 reports
  (`backend/ratings.py`); publication requires 3+ reports per network.
- `POST /api/my-data` — deletes the token's own device rows (`db.delete_scans_by_device`).
- Password reset — `password_reset_tokens` table, hashed single-use tokens,
  1-hour expiry. No mail server exists in this codebase, so in production
  the operator delivers the link out of band; in `app.debug` the link is
  shown on the confirmation page so the flow can be tested.
- Owner accounts now store `email` + `organisation` (schema additions in
  `db/schema_data_sources.sql` — run the new `ALTER TABLE`s once in Supabase).

## Previewing

```bash
python3 -m venv /tmp/nr-venv
/tmp/nr-venv/bin/pip install -r backend/requirements.txt
/tmp/nr-venv/bin/python scripts/preview_server.py   # stub DB, seeded sample data
```

Owner: `wifi@knust.edu.gh` / `preview-password-1` · Admin Basic auth:
`test-user` / `test-pass`. The production backend still uses Supabase
(`backend/db.py`) — the preview script only monkey-patches `get_client`.

The Cloudflare Worker (`worker/index.js`) serves the scan/coverage API
subset from static assets; it is unchanged by this redesign.
