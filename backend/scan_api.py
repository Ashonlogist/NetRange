"""Pure scan-payload logic for the app-facing scan endpoints.

This module is the single implementation of "what a POST /api/scan payload
becomes". It used to live inline in ``app.api_scan_post`` (and, in a second
copy, in the Cloudflare Worker), which is how the two backends drifted apart:
the Worker accepted ``location.lat`` aliases the Flask route did not, and
its carrier table spelled 62007 "Glocom" instead of "Globacom".

Everything here is pure -- no request, no database -- so the record-building
rules can be unit-tested without a client. The Flask routes in ``app.py``
are thin wrappers: parse the request, call a helper, persist, respond.

Contract notes (see API_CONTRACT.md):

* Signal values are unitless on the wire. Negative means dBm and is passed
  through; 0-100 is a percentage and is converted (``scanner.signal_to_dbm``).
  A missing or unusable reading stays ``None`` -- never an invented number.
* A cellular ``signalDbm`` (an explicit TelephonyManager reading) wins over
  the ambiguous ``signalStrength`` field whenever it is a real number.
* Cellular identity comes from the PLMN (``carrier_identity``), never from the
  carrier name the phone happened to display.
"""

from algorithm import carrier_identity, normalize_plmn, scan_matches
from scanner import signal_to_dbm


def build_scan_records(payload, query_lat=None, query_lon=None):
    """Turn a POST /api/scan JSON body into storage records.

    ``query_lat``/``query_lon`` are the already-parsed ``?lat=``/``?lon=``
    fallbacks, used only when the body carries no location. Returns a list of
    record dicts ready for ``db.save_scan``; an empty list means the payload
    contributed nothing (no visible WiFi, no cellular reading).
    """
    data = payload or {}
    wifi = data.get("wifi") or []
    cellular = data.get("cellular")
    loc = data.get("location") or {}
    lat = loc.get("latitude")
    lon = loc.get("longitude")
    if lat is None or lon is None:
        lat = query_lat if lat is None else lat
        lon = query_lon if lon is None else lon
    target = (data.get("targetSsid") or "").strip()
    device_id = data.get("deviceId") or ""
    timestamp = data.get("timestamp")
    download_speed = data.get("download_speed_mbps")

    records = []
    seen_bssids = set()
    for n in wifi:
        if not isinstance(n, dict):
            continue
        ssid = (n.get("ssid") or "").strip()
        if target and ssid.lower() != target.lower():
            continue
        if not ssid:
            continue
        bssid = n.get("bssid", "")
        if bssid and bssid in seen_bssids:
            continue
        seen_bssids.add(bssid)
        signal_dbm = signal_to_dbm(n.get("strength"))
        signal_pct = None if signal_dbm is None else max(0, min(100, round((signal_dbm + 100) * 2)))
        records.append({
            "ssid": ssid,
            "bssid": bssid,
            "signal_dbm": signal_dbm,
            "signal_pct": signal_pct,
            "strength_raw": n.get("strength"),
            "channel": n.get("channel"),
            "frequency": n.get("frequency"),
            "lat": lat,
            "lon": lon,
            "accuracy": loc.get("accuracy"),
            "device_id": device_id,
            "source": "mobile",
            "timestamp": timestamp,
            "download_speed_mbps": download_speed,
        })

    if cellular and isinstance(cellular, dict):
        # signalDbm is an explicit reading from the active SIM (TelephonyManager
        # SignalStrength) and is taken as-is. signalStrength is the older,
        # unit-ambiguous field and still needs signal_to_dbm() to tell a dBm
        # from a percentage; prefer the unambiguous one whenever the app sends
        # it. A missing reading stays NULL -- substituting a plausible -70 is
        # what made every cellular scan look identical.
        signal_dbm_raw = cellular.get("signalDbm")
        signal_strength = cellular.get("signalStrength")
        if isinstance(signal_dbm_raw, (int, float)) and not isinstance(signal_dbm_raw, bool):
            cell_dbm = float(signal_dbm_raw)
        else:
            cell_dbm = signal_to_dbm(signal_strength)

        # Which network this scan belongs to is decided by the PLMN, not by the
        # carrier name the phone happened to display. The two can disagree --
        # 62002 is branded Telecel on the SIM while the network is Vodafone
        # Ghana -- and the name is also the field a user override writes to, so
        # it is the one input that cannot be trusted as an identity.
        identity, display, _canonical = carrier_identity(
            cellular.get("carrierNumeric"), cellular.get("carrier"))

        records.append({
            "ssid": display,
            # Stable grouping key. `ssid` above stays a human-readable label
            # and keeps the name the user's own phone shows.
            "carrier_identity": identity,
            "carrier_numeric": normalize_plmn(cellular.get("carrierNumeric")),
            "carrier_name": (cellular.get("carrier") or "").strip() or None,
            "bssid": "",
            "signal_dbm": cell_dbm,
            "signal_pct": None,
            "strength_raw": signal_dbm_raw if signal_dbm_raw is not None else signal_strength,
            "channel": None,
            "frequency": None,
            "lat": lat,
            "lon": lon,
            "accuracy": loc.get("accuracy"),
            "device_id": device_id,
            "source": "cellular",
            "timestamp": timestamp,
            "download_speed_mbps": download_speed,
        })

    return records


def heatmap_points(scans, ssid_filter):
    """Shape stored scans into heatmap points for GET /api/heatmap.

    Returns ``(points, skipped_no_signal)``. Rows with no signal reading are
    dropped (there is no weight to derive) but counted and reported back, so
    an empty map can say "N scans saved without a signal reading" instead of
    looking identical to "no scans yet".
    """
    points = []
    skipped_no_signal = 0
    for s in scans:
        if s.get("lat") is not None and s.get("lon") is not None:
            if not scan_matches(s, ssid_filter):
                continue
            if s.get("signal_dbm") is None:
                skipped_no_signal += 1
                continue
            weight = max(0.1, min(1.0, (s["signal_dbm"] + 100) / 50))
            points.append({
                "lat": s["lat"],
                "lng": s["lon"],
                "weight": weight,
                "ssid": s.get("ssid", ""),
                "signal_dbm": s["signal_dbm"],
            })
    return points, skipped_no_signal


def scan_result_message(records, count, target):
    """Human-readable explanation for a POST /api/scan response, or None.

    Kept beside ``build_scan_records`` so the two stay consistent: a message
    about "no signal reading" counts the same records the builder produced.
    """
    no_signal = sum(1 for r in records if r.get("signal_dbm") is None)
    if count == 0 and target:
        return f"No scan data for SSID '{target}'. Make sure the phone sees that network."
    if no_signal:
        return (f"{no_signal} of {len(records)} records had no signal reading and were "
                f"stored without one. The device did not report a signal strength.")
    return None


def scan_no_signal_count(records):
    """How many built records carried no signal reading."""
    return sum(1 for r in records if r.get("signal_dbm") is None)
