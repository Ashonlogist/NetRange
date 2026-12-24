#!/usr/bin/env python3
"""Dev-only preview server for the redesigned web pages.

Runs the real Flask app but replaces Supabase with an in-memory stub
(backend/test_sms_reports.py's _Db) seeded with sample scans, one approved
owner with a verified site, and ratings above the 3+ publication threshold.
Nothing here is imported by production code paths.

Usage:
    python3 -m venv /tmp/nr-venv
    /tmp/nr-venv/bin/pip install -r backend/requirements.txt
    /tmp/nr-venv/bin/python scripts/preview_server.py
Then open http://localhost:5000/  (dashboard Basic auth: test-user / test-pass)
"""

import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import tests_env  # noqa: F401,E402  (sets test env vars before importing app)
import db  # noqa: E402
import owner_auth  # noqa: E402
from test_sms_reports import _Db  # noqa: E402

fake = _Db()
db._client = fake
import app as appmod  # noqa: E402
appmod.get_client = lambda: fake
owner_auth.OWNER_SESSION_SECRET = "test-owner-session-secret"
owner_auth.SMS_PHONE_PEPPER = "test-phone-pepper"

# --- seed scans: 6 days, 5 devices, 3 networks ---------------------------
now = datetime.now(timezone.utc)
rows = []
i = 0
for day in range(6):
    for dev in range(5):
        for ssid, base in (("Campus-WiFi", -52), ("Library-Net", -61), ("Telecel", -70)):
            i += 1
            ts = (now - timedelta(days=day, hours=(i * 3) % 20)).isoformat()
            rows.append({
                "ssid": ssid, "bssid": f"aa:bb:cc:00:00:{i % 256:02x}",
                "signal_dbm": base + ((i * 7) % 11) - 5,
                "signal_pct": 60, "strength_raw": -60, "channel": "6",
                "frequency": 2437, "lat": 5.6037 + ((i % 13) - 6) * 0.0012,
                "lon": -0.1870 + ((i % 11) - 5) * 0.0012, "accuracy": 5.0,
                "device_id": f"device_{dev}", "source": "mobile",
                "ingest_source": "app", "timestamp": ts, "client_timestamp": ts, "created_at": ts,
                "download_speed_mbps": round(8 + ((i * 13) % 40) / 4, 1),
                "carrier_identity": "plmn:62002" if ssid == "Telecel" else None,
                "carrier_numeric": "62002" if ssid == "Telecel" else None,
                "carrier_name": "Telecel" if ssid == "Telecel" else None,
            })
fake.table("scans").insert(rows).execute()

# --- approved owner with a verified site ---------------------------------
oid, err = owner_auth.create_owner(
    "knustwifi", "preview-password-1",
    email="wifi@knust.edu.gh", organisation="KNUST")
assert oid, err
owner_auth.set_approval(oid, True, "preview")
site, err = owner_auth.register_site(oid, "wifi.knust.edu.gh", "Main campus",
                                     "5.6037, -0.1870", "MTN")
assert site, err
owner_auth.set_site_verification(site["id"], True, "preview")

# --- ratings above the 3+ publication threshold ---------------------------
for score in (8, 7, 9, 6):
    fake.table("network_ratings").insert({
        "network": "Campus-WiFi", "score": score,
        "complaints": ["Slow"] if score < 8 else [],
        "comment": None, "lat": 5.6037, "lon": -0.1870,
    }).execute()

if __name__ == "__main__":
    print("NetRange preview (stub DB, seeded sample data)")
    print("  public:  http://localhost:5000/")
    print("  owner:   wifi@knust.edu.gh / preview-password-1")
    print("  admin:   Basic auth test-user / test-pass")
    appmod.app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5000")))
