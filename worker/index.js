import Delaunator from 'delaunator';

const APP_VERSION = '1.5.3';
const APK_URL = `https://github.com/Ashonlogist/NetRange/releases/download/v${APP_VERSION}/netrange.apk`;

const RELEASE_NOTES = {
  '1.5.3': [
    'Carrier: each scan now records the SIM carrier identity and PLMN.',
    'Carrier: Ghana PLMNs are recognised (MTN, Telecel, AT, Expresso, Glocom, Blu).',
    'Settings: shows the detected carrier and PLMN, and marks manual overrides.',
    'Filters: carrier filters match by name or PLMN.',
    'Signal: cellular readings come from the active SIM data subscription.',
  ],
};

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization',
};

const GHANA_MNC = {
  '01': 'MTN',
  '02': 'Telecel',
  '03': 'AT',
  '04': 'Expresso',
  '06': 'AT',
  '07': 'Glocom',
  '10': 'Blu',
};

const registrationAttempts = new Map();
const REGISTRATION_WINDOW_MS = 3600 * 1000;
const REGISTRATION_LIMIT = 20;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function corsPreflight() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function asAssetPath(path) {
  const url = new URL(path, 'https://assets.local');
  return url.pathname;
}

async function serveAsset(request, env, path) {
  const url = new URL(request.url);
  url.pathname = path;
  url.search = '';
  return env.ASSETS.fetch(new Request(url.toString(), {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: request.headers,
  }));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function mintToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function clientIp(request) {
  return request.headers.get('cf-connecting-ip')
    || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
    || 'unknown';
}

function registrationThrottled(request) {
  const ip = clientIp(request);
  const now = Date.now();
  const current = registrationAttempts.get(ip);
  if (!current || current.reset <= now) {
    registrationAttempts.set(ip, { count: 1, reset: now + REGISTRATION_WINDOW_MS });
    return false;
  }
  if (current.count >= REGISTRATION_LIMIT) return true;
  current.count += 1;
  return false;
}

function normalizePlmn(numeric) {
  if (numeric === null || numeric === undefined || typeof numeric === 'boolean') return null;
  const digits = String(numeric).replace(/\D/g, '');
  if (digits.length < 5 || digits === '65535' || digits === '00000') return null;
  return digits;
}

function carrierIdentity(numeric, name) {
  const plmn = normalizePlmn(numeric);
  const canonical = plmn && plmn.startsWith('620') ? GHANA_MNC[plmn.slice(3)] : null;
  const raw = String(name || '').trim();
  return {
    identity: plmn || raw.toLowerCase(),
    display: canonical || raw || 'Cellular',
    canonical,
  };
}

function scanGroupKey(scan) {
  if (scan.carrier_identity) return String(scan.carrier_identity).trim().toLowerCase();
  const plmn = normalizePlmn(scan.carrier_numeric);
  if (plmn) return plmn;
  return String(scan.ssid || '').trim().toLowerCase();
}

function scanMatches(scan, filter) {
  if (!filter || !String(filter).trim()) return true;
  const query = String(filter).trim().toLowerCase();
  if (scanGroupKey(scan) === query) return true;
  for (const field of ['ssid', 'carrier_name']) {
    const value = scan[field];
    if (value && String(value).trim().toLowerCase() === query) return true;
  }
  const plmn = normalizePlmn(scan.carrier_numeric);
  if (plmn && plmn.startsWith('620')) {
    const canonical = GHANA_MNC[plmn.slice(3)];
    if (canonical && canonical.toLowerCase() === query) return true;
  }
  return false;
}

function signalToDbm(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  if (value < 0) return Math.round(value * 10) / 10;
  if (value <= 100) return Math.round((value / 2 - 100) * 10) / 10;
  return null;
}

function toIso(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  return String(value);
}

function parseTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value / 1000 : value;
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms / 1000 : null;
}

function recencyWeight(timestamp, now) {
  const parsed = parseTimestamp(timestamp);
  if (parsed === null) return 1;
  const age = Math.max(0, now - parsed);
  const fast = 900;
  const slow = 3 * 24 * 60 * 60;
  const handover = 0.5 ** (3600 / fast);
  const weight = age <= 3600 ? 0.5 ** (age / fast) : handover * 0.5 ** ((age - 3600) / slow);
  return Math.max(0.01, weight);
}

function accuracyWeight(accuracy) {
  if (accuracy === null || accuracy === undefined) return 1;
  const value = Number(accuracy);
  if (!Number.isFinite(value)) return 1;
  if (value <= 5) return 1;
  return Math.max(0.15, Math.min(1, 0.5 ** ((value - 5) / 20)));
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const radius = 6371000;
  const p1 = lat1 * Math.PI / 180;
  const p2 = lat2 * Math.PI / 180;
  const dPhi = (lat2 - lat1) * Math.PI / 180;
  const dLambda = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dPhi / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLambda / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
}

function preparePoints(scans, filter) {
  const now = Date.now() / 1000;
  const points = [];
  for (const scan of scans) {
    if (filter && !scanMatches(scan, filter)) continue;
    const lat = scan.lat === null || scan.lat === undefined ? null : Number(scan.lat);
    const lon = scan.lon === null || scan.lon === undefined ? null : Number(scan.lon);
    const signal = scan.signal_dbm === null || scan.signal_dbm === undefined ? null : Number(scan.signal_dbm);
    if (lat === null || lon === null || signal === null || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(signal)) continue;
    const timestamp = parseTimestamp(scan.timestamp);
    const accuracy = scan.accuracy === null || scan.accuracy === undefined ? 15 : Number(scan.accuracy);
    points.push({
      lat,
      lon,
      signal_dbm: signal,
      weight: recencyWeight(scan.timestamp, now) * accuracyWeight(scan.accuracy),
      device_id: scan.device_id || null,
      download_speed_mbps: scan.download_speed_mbps === null || scan.download_speed_mbps === undefined
        ? null
        : Number(scan.download_speed_mbps),
      accuracy_m: Number.isFinite(accuracy) ? accuracy : 15,
      timestamp: timestamp === null ? now : timestamp,
    });
  }
  return points;
}

function newAnchor(point) {
  return {
    lat_sum: point.lat * point.weight,
    lon_sum: point.lon * point.weight,
    sig_sum: point.signal_dbm * point.weight,
    w_sum: point.weight,
    lat: point.lat,
    lon: point.lon,
    accuracy_m: point.accuracy_m,
    max_weight: point.weight,
    speeds: point.download_speed_mbps === null ? [] : [point.download_speed_mbps],
  };
}

function mergeAnchor(anchor, point) {
  anchor.lat_sum += point.lat * point.weight;
  anchor.lon_sum += point.lon * point.weight;
  anchor.sig_sum += point.signal_dbm * point.weight;
  anchor.w_sum += point.weight;
  const weight = anchor.w_sum || 1e-9;
  anchor.lat = anchor.lat_sum / weight;
  anchor.lon = anchor.lon_sum / weight;
  anchor.accuracy_m = Math.min(anchor.accuracy_m, point.accuracy_m);
  anchor.max_weight = Math.max(anchor.max_weight, point.weight);
  if (point.download_speed_mbps !== null) anchor.speeds.push(point.download_speed_mbps);
}

function finalizeAnchor(anchor) {
  const weight = anchor.w_sum || 1e-9;
  return {
    lat: anchor.lat,
    lon: anchor.lon,
    signal_dbm: anchor.sig_sum / weight,
    weight: anchor.max_weight,
    download_speed_mbps: anchor.speeds.length
      ? Math.round((anchor.speeds.reduce((sum, value) => sum + value, 0) / anchor.speeds.length) * 100) / 100
      : null,
  };
}

function computeNodeAnchors(points) {
  const byDevice = new Map();
  const singles = [];
  for (const point of points) {
    if (!point.device_id) singles.push(point);
    else {
      if (!byDevice.has(point.device_id)) byDevice.set(point.device_id, []);
      byDevice.get(point.device_id).push(point);
    }
  }
  const anchors = [];
  for (const devicePoints of byDevice.values()) {
    devicePoints.sort((a, b) => a.timestamp - b.timestamp);
    let anchor = null;
    for (const point of devicePoints) {
      if (!anchor) {
        anchor = newAnchor(point);
        continue;
      }
      const distance = haversineMeters(anchor.lat, anchor.lon, point.lat, point.lon);
      const radius = Math.max(12, point.accuracy_m, anchor.accuracy_m);
      if (distance <= radius) mergeAnchor(anchor, point);
      else {
        anchors.push(finalizeAnchor(anchor));
        anchor = newAnchor(point);
      }
    }
    if (anchor) anchors.push(finalizeAnchor(anchor));
  }
  for (const point of singles) anchors.push(finalizeAnchor(newAnchor(point)));
  return anchors;
}

async function saveScans(env, records) {
  if (!records.length) return 0;
  const statement = `INSERT INTO scans (
    ssid, bssid, signal_dbm, signal_pct, strength_raw, channel, frequency,
    lat, lon, accuracy, device_id, source, ingest_source, client_timestamp,
    download_speed_mbps, widget_site_id, effective_type, conn_type,
    downlink_estimate_mbps, rtt_ms, carrier_identity, carrier_numeric, carrier_name
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const batch = records.map((row) => env.DB.prepare(statement).bind(
    row.ssid ?? null,
    row.bssid ?? null,
    row.signal_dbm ?? null,
    row.signal_pct ?? null,
    row.strength_raw ?? null,
    row.channel === null || row.channel === undefined ? null : String(row.channel),
    row.frequency ?? null,
    row.lat ?? null,
    row.lon ?? null,
    row.accuracy ?? null,
    row.device_id ?? null,
    row.source ?? null,
    row.ingest_source ?? 'app',
    row.timestamp ?? null,
    row.download_speed_mbps ?? null,
    row.widget_site_id ?? null,
    row.effective_type ?? null,
    row.conn_type ?? null,
    row.downlink_estimate_mbps ?? null,
    row.rtt_ms ?? null,
    row.carrier_identity ?? null,
    row.carrier_numeric ?? null,
    row.carrier_name ?? null,
  ));
  await env.DB.batch(batch);
  return records.length;
}

function rowToScan(row) {
  return {
    ssid: row.ssid,
    bssid: row.bssid,
    signal_dbm: row.signal_dbm,
    signal_pct: row.signal_pct,
    strength_raw: row.strength_raw,
    channel: row.channel,
    frequency: row.frequency,
    lat: row.lat,
    lon: row.lon,
    accuracy: row.accuracy,
    device_id: row.device_id,
    source: row.source,
    ingest_source: row.ingest_source || 'app',
    timestamp: row.client_timestamp || row.created_at,
    download_speed_mbps: row.download_speed_mbps,
    effective_type: row.effective_type,
    conn_type: row.conn_type,
    downlink_estimate_mbps: row.downlink_estimate_mbps,
    rtt_ms: row.rtt_ms,
    carrier_identity: row.carrier_identity,
    carrier_numeric: row.carrier_numeric,
    carrier_name: row.carrier_name,
  };
}

async function loadScans(env, limit = 5000) {
  const result = await env.DB.prepare('SELECT * FROM scans ORDER BY created_at DESC LIMIT ?').bind(limit).all();
  return (result.results || []).map(rowToScan);
}

async function totalScans(env) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM scans').first();
  return Number(row?.total || 0);
}

async function authorizeDevice(request, env) {
  const header = request.headers.get('authorization') || '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) return { error: json({ error: 'Missing device token. Register this install via POST /api/register-device and send Authorization: Bearer <token>.' }, 401) };
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare('SELECT id, device_id, last_seen_at FROM device_tokens WHERE token_hash = ?').bind(tokenHash).first();
  if (!row) return { error: json({ error: 'Unknown device token.' }, 401) };
  const lastSeen = Date.parse(row.last_seen_at || '');
  if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > 300000) {
    await env.DB.prepare("UPDATE device_tokens SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").bind(row.id).run();
  }
  return { row };
}

async function handleRegisterDevice(request, env) {
  if (registrationThrottled(request)) {
    return json({ error: 'Too many registration attempts. Try again later.' }, 429);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const deviceId = String(body?.deviceId || '').trim();
  if (!deviceId) return json({ error: 'deviceId is required.' }, 400);
  if (deviceId.length > 128) return json({ error: 'deviceId is too long.' }, 400);
  const token = mintToken();
  const tokenHash = await sha256Hex(token);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM device_tokens WHERE device_id = ?').bind(deviceId),
    env.DB.prepare('INSERT INTO device_tokens (device_id, token_hash) VALUES (?, ?)').bind(deviceId, tokenHash),
  ]);
  return json({ registered: true, token });
}

function buildScanRecords(body, url) {
  const wifi = Array.isArray(body?.wifi) ? body.wifi : [];
  const cellular = body?.cellular && typeof body.cellular === 'object' ? body.cellular : null;
  const location = body?.location && typeof body.location === 'object' ? body.location : {};
  const lat = location.latitude ?? location.lat ?? Number(url.searchParams.get('lat'));
  const lon = location.longitude ?? location.lon ?? Number(url.searchParams.get('lon'));
  const target = String(body?.targetSsid || '').trim();
  const deviceId = String(body?.deviceId || '');
  const timestamp = toIso(body?.timestamp);
  const downloadSpeed = body?.download_speed_mbps ?? null;
  const accuracy = location.accuracy ?? null;
  const records = [];
  const seen = new Set();

  for (const network of wifi) {
    const ssid = String(network?.ssid || '').trim();
    if (target && ssid.toLowerCase() !== target.toLowerCase()) continue;
    if (!ssid) continue;
    const bssid = String(network?.bssid || '');
    if (bssid && seen.has(bssid)) continue;
    seen.add(bssid);
    const signalDbm = signalToDbm(network?.strength);
    const signalPct = signalDbm === null ? null : Math.max(0, Math.min(100, Math.round((signalDbm + 100) * 2)));
    records.push({
      ssid,
      bssid,
      signal_dbm: signalDbm,
      signal_pct: signalPct,
      strength_raw: network?.strength ?? null,
      channel: network?.channel ?? null,
      frequency: network?.frequency ?? null,
      lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
      lon: Number.isFinite(Number(lon)) ? Number(lon) : null,
      accuracy,
      device_id: deviceId,
      source: 'mobile',
      timestamp,
      download_speed_mbps: downloadSpeed,
    });
  }

  if (cellular) {
    const rawDbm = cellular.signalDbm;
    let cellDbm;
    if (typeof rawDbm === 'number' && Number.isFinite(rawDbm)) cellDbm = rawDbm;
    else cellDbm = signalToDbm(cellular.signalStrength);
    const identity = carrierIdentity(cellular.carrierNumeric, cellular.carrier);
    records.push({
      ssid: identity.display,
      bssid: '',
      signal_dbm: cellDbm,
      signal_pct: null,
      strength_raw: rawDbm ?? cellular.signalStrength ?? null,
      channel: null,
      frequency: null,
      lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
      lon: Number.isFinite(Number(lon)) ? Number(lon) : null,
      accuracy,
      device_id: deviceId,
      source: 'cellular',
      timestamp,
      download_speed_mbps: downloadSpeed,
      carrier_identity: identity.identity,
      carrier_numeric: normalizePlmn(cellular.carrierNumeric),
      carrier_name: String(cellular.carrier || '').trim() || null,
    });
  }

  return records;
}

async function handleScanPost(request, env, url) {
  const auth = await authorizeDevice(request, env);
  if (auth.error) return auth.error;
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const target = String(body?.targetSsid || '').trim();
  const records = buildScanRecords(body, url);
  const count = await saveScans(env, records);
  const total = await totalScans(env);
  const noSignal = records.filter((row) => row.signal_dbm === null).length;
  let message = null;
  if (count === 0 && target) message = `No scan data for SSID '${target}'. Make sure the phone sees that network.`;
  else if (noSignal) message = `${noSignal} of ${records.length} records had no signal reading and were stored without one. The device did not report a signal strength.`;
  return json({ count, totalScans: total, noSignal, message });
}

function buildMesh(scans, filter) {
  const anchors = computeNodeAnchors(preparePoints(scans, filter));
  const points = anchors.map((point) => ({
    lat: point.lat,
    lng: point.lon,
    signal_dbm: Math.round(point.signal_dbm * 10) / 10,
    download_speed_mbps: point.download_speed_mbps,
  }));
  if (anchors.length < 3) return { triangles: [], points };
  const coords = new Float64Array(anchors.length * 2);
  for (let i = 0; i < anchors.length; i += 1) {
    coords[i * 2] = anchors[i].lon;
    coords[i * 2 + 1] = anchors[i].lat;
  }
  let triangulation;
  try {
    triangulation = new Delaunator(coords);
  } catch {
    return { triangles: [], points };
  }
  const triangles = [];
  for (let i = 0; i < triangulation.triangles.length; i += 3) {
    const a = triangulation.triangles[i];
    const b = triangulation.triangles[i + 1];
    const c = triangulation.triangles[i + 2];
    const vertices = [anchors[a], anchors[b], anchors[c]];
    const speeds = vertices.map((point) => point.download_speed_mbps).filter((value) => value !== null);
    triangles.push({
      vertices: vertices.map((point) => ({ lat: point.lat, lng: point.lon })),
      avg_signal_dbm: Math.round((vertices.reduce((sum, point) => sum + point.signal_dbm, 0) / 3) * 10) / 10,
      avg_download_speed_mbps: speeds.length
        ? Math.round((speeds.reduce((sum, value) => sum + value, 0) / speeds.length) * 100) / 100
        : null,
    });
  }
  return { triangles, points };
}

function buildCoverage(scans, filter, step, power, maxRadius) {
  const anchors = computeNodeAnchors(preparePoints(scans, filter));
  if (!anchors.length) return [];
  let gridStep = Number(step) > 0 ? Number(step) : 0.00005;
  const radius = Number(maxRadius) > 0 ? Number(maxRadius) : 0.005;
  const p = Number(power) > 0 ? Number(power) : 2;
  let minLat = Math.min(...anchors.map((point) => point.lat)) - radius;
  let maxLat = Math.max(...anchors.map((point) => point.lat)) + radius;
  let minLon = Math.min(...anchors.map((point) => point.lon)) - radius;
  let maxLon = Math.max(...anchors.map((point) => point.lon)) + radius;
  let latCells = Math.floor((maxLat - minLat) / gridStep) + 1;
  let lonCells = Math.floor((maxLon - minLon) / gridStep) + 1;
  while (latCells * lonCells > 10000) {
    gridStep *= 2;
    latCells = Math.floor((maxLat - minLat) / gridStep) + 1;
    lonCells = Math.floor((maxLon - minLon) / gridStep) + 1;
  }
  const grid = [];
  for (let lat = minLat; lat <= maxLat; lat += gridStep) {
    for (let lon = minLon; lon <= maxLon; lon += gridStep) {
      let weightSum = 0;
      let signalSum = 0;
      let nearest = Infinity;
      for (const point of anchors) {
        const distance = Math.hypot(lat - point.lat, lon - point.lon);
        nearest = Math.min(nearest, distance);
        if (distance < 1e-12) {
          weightSum = 1;
          signalSum = point.signal_dbm;
          break;
        }
        const weight = 1 / distance ** p;
        weightSum += weight;
        signalSum += point.signal_dbm * weight;
      }
      if (!weightSum || nearest > radius) continue;
      const signal = signalSum / weightSum;
      grid.push({
        lat: Math.round(lat * 1e6) / 1e6,
        lng: Math.round(lon * 1e6) / 1e6,
        signal_dbm: Math.round(signal * 10) / 10,
        weight: Math.max(0.1, Math.min(1, (signal + 100) / 50)),
      });
    }
  }
  return grid;
}

function geocodeLabel(props, kind) {
  const parts = [];
  const name = String(props?.name || '').trim();
  const street = String(props?.street || '').trim();
  const house = String(props?.housenumber || '').trim();
  const city = String(props?.city || props?.district || '').trim();
  const state = String(props?.state || '').trim();
  const country = String(props?.country || '').trim();
  const postcode = String(props?.postcode || '').trim();
  const addressLike = kind === 'street' || kind === 'path' || !name;
  if (name) parts.push(name);
  if (addressLike && street) {
    const label = `${house} ${street}`.trim();
    if (!parts.some((part) => part.toLowerCase() === label.toLowerCase())) parts.push(label);
  }
  if (city && !parts.some((part) => part.toLowerCase() === city.toLowerCase())) parts.push(city);
  for (const extra of [state, country]) {
    if (extra && !parts.some((part) => part.toLowerCase() === extra.toLowerCase())) parts.push(extra);
  }
  let label = parts.filter(Boolean).join(', ');
  if (addressLike && postcode && !label.toLowerCase().includes(postcode.toLowerCase())) label = `${label} ${postcode}`.trim();
  return label || name || country || 'Unnamed place';
}

const GEOCODE_KINDS = {
  'place:city': 'city',
  'place:town': 'town',
  'place:village': 'village',
  'place:suburb': 'suburb',
  'place:neighbourhood': 'suburb',
  'place:quarter': 'suburb',
  'place:hamlet': 'village',
  'place:county': 'region',
  'place:state': 'region',
  'place:island': 'region',
  'highway:primary': 'street',
  'highway:secondary': 'street',
  'highway:tertiary': 'street',
  'highway:residential': 'street',
  'highway:unclassified': 'street',
  'highway:service': 'street',
  'highway:footway': 'path',
  'highway:path': 'path',
  'highway:track': 'path',
  'natural:peak': 'peak',
  'natural:volcano': 'peak',
  'natural:water': 'water',
  'waterway:river': 'water',
  'landuse:reservoir': 'water',
};

async function handleGeocode(url) {
  const query = String(url.searchParams.get('q') || '').trim();
  if (query.length < 3) return json({ results: [] });
  const params = new URLSearchParams({ q: query, limit: '8', lang: 'en' });
  const lat = url.searchParams.get('lat');
  const lon = url.searchParams.get('lon');
  if (lat && lon) {
    params.set('lat', lat);
    params.set('lon', lon);
  }
  try {
    const response = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
      headers: {
        'user-agent': 'NetRange/1.5 (https://github.com/Ashonlogist/NetRange)',
        accept: 'application/json',
      },
    });
    if (!response.ok) return json({ results: [], error: 'geocoder unavailable' }, 502);
    const data = await response.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const seen = new Set();
    const results = [];
    for (const feature of features) {
      const props = feature?.properties || {};
      const coords = feature?.geometry?.coordinates || [];
      if (coords.length < 2) continue;
      const kind = GEOCODE_KINDS[`${props.osm_key}:${props.osm_value}`] || 'place';
      const key = `${Number(coords[0]).toFixed(4)},${Number(coords[1]).toFixed(4)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        label: geocodeLabel(props, kind),
        lat: coords[1],
        lon: coords[0],
        kind,
        type: props.type || '',
        country: props.country || '',
      });
    }
    return json({ results, cached: false });
  } catch {
    return json({ results: [], error: 'geocoder unavailable' }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS' && path.startsWith('/api/')) return corsPreflight();

    if (path === '/api/version') {
      return json({ version: APP_VERSION, apkUrl: APK_URL, notes: RELEASE_NOTES[APP_VERSION] || [] });
    }

    if (path === '/api/health') {
      try {
        await env.DB.prepare('SELECT 1').first();
        return json({ status: 'ok', database: 'ok' });
      } catch {
        return json({ status: 'degraded', database: 'error' }, 503);
      }
    }

    if (path === '/api/register-device' && request.method === 'POST') {
      return handleRegisterDevice(request, env);
    }

    if (path === '/api/scan' && request.method === 'POST') {
      return handleScanPost(request, env, url);
    }

    if (path === '/api/scan' && request.method === 'GET') {
      return json({
        count: 0,
        totalScans: await totalScans(env),
        networks: [],
        message: 'Server-side scanning requires a laptop WiFi adapter. Use the phone app to scan.',
      });
    }

    if (path === '/api/scans') {
      const scans = await loadScans(env);
      return json({ total: scans.length, scans });
    }

    if (path === '/api/heatmap') {
      const scans = await loadScans(env);
      const filter = String(url.searchParams.get('ssid') || '').trim().toLowerCase();
      const points = [];
      let skipped = 0;
      for (const scan of scans) {
        if (scan.lat === null || scan.lon === null) continue;
        if (!scanMatches(scan, filter)) continue;
        if (scan.signal_dbm === null || scan.signal_dbm === undefined) {
          skipped += 1;
          continue;
        }
        const signal = Number(scan.signal_dbm);
        points.push({
          lat: scan.lat,
          lng: scan.lon,
          weight: Math.max(0.1, Math.min(1, (signal + 100) / 50)),
          ssid: scan.ssid || '',
          signal_dbm: signal,
        });
      }
      return json({ points, skipped_no_signal: skipped });
    }

    if (path === '/api/mesh') {
      const scans = await loadScans(env);
      return json(buildMesh(scans, String(url.searchParams.get('ssid') || '').trim()));
    }

    if (path === '/api/coverage') {
      const scans = await loadScans(env);
      const grid = buildCoverage(
        scans,
        String(url.searchParams.get('ssid') || '').trim(),
        url.searchParams.get('step'),
        url.searchParams.get('power'),
        url.searchParams.get('radius'),
      );
      if (!grid.length) return json({ grid: [], message: 'Not enough data points for interpolation. Scan at more locations.' });
      const signals = grid.map((point) => point.signal_dbm);
      return json({
        grid,
        stats: {
          min: Math.min(...signals),
          max: Math.max(...signals),
          avg: Math.round((signals.reduce((sum, value) => sum + value, 0) / signals.length) * 10) / 10,
          points: grid.length,
        },
      });
    }

    if (path === '/api/contours') {
      return json({ contours: [], count: 0 });
    }

    if (path === '/api/current') {
      return json({
        connected: false,
        ssid: null,
        device: null,
        points: [],
        totalScans: await totalScans(env),
      });
    }

    if (path === '/api/networks') {
      return json({
        networks: [],
        message: 'Server-side scanning requires a laptop WiFi adapter. Use the phone app to scan.',
      });
    }

    if (path === '/api/geocode') return handleGeocode(url);

    if (path === '/api/cleanup' && request.method === 'POST') {
      return json({ error: 'Cleanup requires the admin worker endpoint.' }, 403);
    }

    if (path === '/map') return serveAsset(request, env, '/map.html');
    if (path === '/widget.js') return serveAsset(request, env, '/static/widget.js');
    if (path.startsWith('/download/')) return Response.redirect(APK_URL, 302);

    if (path.startsWith('/api/')) return json({ error: 'Not found.' }, 404);

    return env.ASSETS.fetch(request);
  },
};
