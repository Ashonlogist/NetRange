"""Anonymous 1-10 network ratings (the "What people say" / rating prompt).

A rating is a person's judgement, not a radio measurement, so it is kept in
its own table and aggregated its own way -- never averaged into dBm.

Publication rule, shared with the rest of NetRange: a network's score is
only shown once at least MIN_CONTRIBUTORS distinct reports exist for it.
Below that the row is returned in a separate `hidden` list with no score,
so a network with one angry report cannot be ranked on it.
"""

from collections import Counter, defaultdict

# Matches analytics.MIN_DEVICES_PER_CELL. Imported lazily at call time in
# app.py rather than here, to keep this module dependency-free for tests.
MIN_CONTRIBUTORS = 3

COMPLAINT_LABELS = ("No signal", "Slow", "Drops", "Calls fail")


def normalise_complaint(value):
    """Map a client spelling to a canonical label, or None if unrecognised."""
    if not isinstance(value, str):
        return None
    key = value.strip().lower()
    for label in COMPLAINT_LABELS:
        if key == label.lower():
            return label
    return None


def validate_rating(payload):
    """Validate a POST /api/ratings body. Returns (row, error)."""
    if not isinstance(payload, dict):
        return None, "JSON object required."
    score = payload.get("score")
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return None, "score must be a number from 1 to 10."
    score = int(score)
    if score < 1 or score > 10:
        return None, "score must be between 1 and 10."
    network = str(payload.get("network") or "").strip()[:80]
    if not network:
        return None, "network is required."
    complaints = []
    for raw in payload.get("complaints") or []:
        label = normalise_complaint(raw)
        if label and label not in complaints:
            complaints.append(label)
    include_location = bool(payload.get("include_location"))
    lat = lon = None
    if include_location:
        try:
            lat = float(payload.get("lat"))
            lon = float(payload.get("lon"))
        except (TypeError, ValueError):
            lat = lon = None
        if lat is not None and not (-90 <= lat <= 90 or -180 <= lon <= 180):
            lat = lon = None
    comment = str(payload.get("comment") or "").strip()[:500] or None
    return {
        "network": network,
        "score": score,
        "complaints": complaints,
        "comment": comment,
        "lat": lat,
        "lon": lon,
    }, None


def aggregate_ratings(rows, min_contributors=MIN_CONTRIBUTORS):
    """Group ratings by network.

    Returns {"networks": [...published...], "hidden": [...], "complaints": [...]}
    where published networks carry average + report_count + top_complaint,
    and hidden ones carry only network + report_count (no score).
    """
    by_network = defaultdict(list)
    all_complaints = Counter()
    for r in rows or []:
        name = (r.get("network") or "").strip()
        score = r.get("score")
        if not name or not isinstance(score, (int, float)) or isinstance(score, bool):
            continue
        by_network[name].append(r)
        for c in r.get("complaints") or []:
            label = normalise_complaint(c)
            if label:
                all_complaints[label] += 1
    networks, hidden = [], []
    for name, items in sorted(by_network.items(), key=lambda kv: -len(kv[1])):
        if len(items) < min_contributors:
            hidden.append({"network": name, "report_count": len(items)})
            continue
        counts = Counter()
        for r in items:
            for c in r.get("complaints") or []:
                label = normalise_complaint(c)
                if label:
                    counts[label] += 1
        networks.append({
            "network": name,
            "average": round(sum(r["score"] for r in items) / len(items), 1),
            "report_count": len(items),
            "top_complaint": counts.most_common(1)[0][0] if counts else None,
        })
    total = sum(all_complaints.values())
    complaints = [
        {"label": label, "share": round(count / total * 100) if total else 0}
        for label, count in all_complaints.most_common()
    ]
    return {"networks": networks, "hidden": hidden, "complaints": complaints}
