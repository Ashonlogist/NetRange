"""
Network-owner accounts, widget-site registration, and the trust model for
browser-submitted widget scans.

This is deliberately a SEPARATE identity system from the admin dashboard.

  * The admin dashboard (app.py `_check_dashboard_auth`) is HTTP Basic with
    DASHBOARD_USERNAME / DASHBOARD_PASSWORD over every /dashboard* route. It is
    not session-based and not user-facing.
  * These accounts are password-only, session-based, and scoped to a single
    owner's own rows. They are not self-serve: an account records interest and
    is unapproved until a person approves it, because whether NetRange reports
    a venue's coverage for free or for a fee depends on the scale of the
    network.

They do not share a signing key, a password store, or a guard function. A
flaw in owner auth must not be able to reach the admin dashboard, and rotating
DASHBOARD_SECRET must not log every site owner out. `OWNER_SESSION_SECRET` is
its own required env var for exactly that reason.

WHY THE SESSION SECRET IS NOT DASHBOARD_SECRET
----------------------------------------------
app.secret_key is DASHBOARD_SECRET today. Flask signs every session cookie with
app.secret_key, so pointing a second, unrelated login system at the same key
would make one leak (a session cookie captured from an owner, a weak key chosen
for the dashboard, a careless log) sufficient to mint admin sessions too. Separate
key, separate blast radius. Both are required -- there is no fallback, because a
silent fallback to the admin secret is precisely the coupling we're avoiding.

WHY PASSWORD HASHING IS werkzeug's, NOT OURS
---------------------------------------------
`generate_password_hash(method="scrypt")` from werkzeug.security -- a library
that ships with Flask. scrypt is memory-hard, which is the property that makes
GPU cracking expensive. Hand-rolling a hash (even with hashlib) is how you end
up with something without a salt policy, without a work factor, or without
constant-time comparison. Swapping in bcrypt later is a two-line change.
"""

import hmac
import os
import re
import secrets
import threading
import time
from functools import wraps
from hashlib import sha256
from urllib.parse import urlsplit

import requests

from datetime import datetime, timedelta, timezone

from flask import abort, g, redirect, render_template, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from db import get_client

OWNER_SESSION_SECRET = os.environ.get("OWNER_SESSION_SECRET")
SMS_PHONE_PEPPER = os.environ.get("SMS_PHONE_PEPPER")

# Session cookie name is distinct from anything the admin dashboard sets, so the
# two never shadow each other in the same jar.
OWNER_SESSION_KEY = "owner_id"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat()

MIN_PASSWORD_LENGTH = 10
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")

# Login throttling. Owner accounts are password-only with no email, so there is
# no second factor and no lockout-by-notification: an unthrottled endpoint here
# is a free offline-cracking oracle.
_LOGIN_MAX_PER_WINDOW = 10
_LOGIN_WINDOW_SECONDS = 600
_LOGIN_ATTEMPTS: dict[str, list[float]] = {}
_LOGIN_LOCK = threading.Lock()

# Origin-checked widget submissions.
#
# Sized for the real deployment shape, which is a single public IP per venue:
# a cafe or campus WiFi puts every visitor behind one address, so a limit tuned
# to stop one abusive client would also stop that venue's ordinary visitors. At
# 200/hour a busy venue still has headroom while a single IP is bounded.
#
# This is the same shape as device_auth.registration_throttled (a fixed window
# over an in-process map, not a shared store), which is deliberate -- it is a
# cheap, dependency-free brake on volume, not the security boundary. The actual
# boundary is the Origin check plus k-anonymity suppression downstream.
#
# Known limitation: the counter lives in process memory, so on Render's
# multi-instance deploys the effective limit is per-instance. That makes the
# ceiling softer, not the trust weaker.
_WIDGET_MAX_PER_WINDOW = 200
_WIDGET_WINDOW_SECONDS = 3600
_WIDGET_ATTEMPTS: dict[str, list[float]] = {}
_WIDGET_LOCK = threading.Lock()


def require_owner_config():
    """Fail loudly and early rather than running with a guessable key."""
    missing = [
        name
        for name, val in (
            ("OWNER_SESSION_SECRET", OWNER_SESSION_SECRET),
            ("SMS_PHONE_PEPPER", SMS_PHONE_PEPPER),
        )
        if not val
    ]
    if missing:
        raise RuntimeError(
            f"Missing required environment variable(s): {', '.join(missing)}. "
            "Generate with: python3 -c \"import secrets; print(secrets.token_urlsafe(48))\""
        )


def normalize_number(number: str) -> str:
    """
    Reduce a phone number to one canonical form, in E.164 where possible.

    This is not cosmetic. k-anonymity counts DISTINCT phone_hash values, so if
    the same person can be hashed two different ways then one person counts as
    two contributors -- and a cell can be published that only one real person
    ever contributed to. That is the guarantee failing, not just a duplicate.

    The formats that actually reach us: Africa's Talking sends E.164
    ("+233201234567"), a person reading a prompt off a screen may type the local
    form ("0201234567"), and people paste with spaces or dots in between. All
    three are the same handset and must hash identically.
    """
    raw = re.sub(r"[^\d+]", "", (number or "").strip())
    # A sign with no number is not a number; hashing it would invent a
    # "contributor" that never existed.
    if not re.search(r"\d", raw):
        return ""
    if raw.startswith("+"):
        return raw                       # already unambiguous
    if raw.startswith("00"):
        return "+" + raw[2:]             # 00233... is E.164 written longhand
    if raw.startswith("0"):
        # Local national format. Ghana only: a bare national number is
        # ambiguous across countries, and guessing wrong would merge two
        # different people, which is worse than failing to merge.
        return "+233" + raw[1:]
    if raw.startswith("233") and len(raw) == 12:
        return "+" + raw                 # country code, plus dropped in transit
    # Anything else is left alone. A bare national number from another country
    # is genuinely ambiguous, and this function does not guess: failing to merge
    # two spellings of one person costs a duplicate session, while merging two
    # different people would collapse a k-anonymity cell that should be withheld.
    return raw


def hash_phone(number: str) -> str:
    """
    Keyed digest of a phone number. See the table comment in
    db/schema_data_sources.sql for why an unsalted hash is not acceptable.

    Normalized first: see normalize_number for why the same handset must not be
    able to produce two different hashes.
    """
    require_owner_config()
    digits = normalize_number(number)
    if not digits:
        return ""
    return hmac.new(
        SMS_PHONE_PEPPER.encode(), digits.encode(), sha256
    ).hexdigest()


# --------------------------------------------------------------------------
# Throttling
# --------------------------------------------------------------------------

def _throttled(store, lock, key, max_hits, window):
    now = time.time()
    cutoff = now - window
    with lock:
        hits = [t for t in store.get(key, []) if t > cutoff]
        if len(hits) >= max_hits:
            store[key] = hits
            return True
        hits.append(now)
        store[key] = hits
        return False


def login_throttled() -> bool:
    ip = client_ip()
    return _throttled(_LOGIN_ATTEMPTS, _LOGIN_LOCK, ip,
                      _LOGIN_MAX_PER_WINDOW, _LOGIN_WINDOW_SECONDS)


def widget_throttled() -> bool:
    ip = client_ip()
    return _throttled(_WIDGET_ATTEMPTS, _WIDGET_LOCK, ip,
                      _WIDGET_MAX_PER_WINDOW, _WIDGET_WINDOW_SECONDS)


def client_ip() -> str:
    # Render terminates TLS and sets X-Forwarded-For; the left-most entry is the
    # real client. Same helper shape device_auth.py already relies on.
    return request.headers.get("X-Forwarded-For", "").split(",")[0].strip() or "unknown"


# --------------------------------------------------------------------------
# Domains and origins
# --------------------------------------------------------------------------

def normalize_domain(raw: str) -> str:
    """
    Reduce whatever the owner pasted to a bare hostname.

    Owners paste full URLs, host:port, paths and stray whitespace, and the
    comparison in /api/widget-scan has to be exact. Normalizing once at
    registration and comparing the parsed Origin later is what makes that
    comparison meaningful.
    """
    if not raw:
        return ""
    value = raw.strip().lower()
    if "://" not in value:
        value = "https://" + value
    host = urlsplit(value).hostname or ""
    host = host.lstrip("www.")
    return host


def domain_is_valid(domain: str) -> bool:
    if not domain or len(domain) > 253:
        return False
    # A single label like "localhost" is deliberately rejected: it would let
    # any site on a developer's machine claim any other. No scheme, no port,
    # no path, no wildcard.
    if "." not in domain:
        return False
    return bool(re.match(r"^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$", domain))


def origin_allowed(domain: str) -> bool:
    """
    Does this request actually come from the registered site?

    TRUST MODEL -- why this is not a weaker /api/scan
    --------------------------------------------------
    /api/scan is authenticated by a device token: a registered install presents
    a secret it holds, the server validates it, and every row is attributable to
    a device row we can revoke. A website visitor has no install and no secret
    to hold, so there is nothing to attach a token to. Origin checking plus IP
    throttling is the honest substitute, not a watered-down version of the same
    control.

    Its limits are real and worth stating plainly:
      * `Origin` is only trustworthy because browsers refuse to let script set
        it. curl, a server-side proxy, or a native HTTP client sets whatever it
        likes. So this is a strong signal against drive-by third-party scripts
        and a weak one against a determined non-browser caller.
      * It says "this page is on your domain", not "this page is your widget".
        Any XSS or compromised script on the site inherits the allowance.
      * IP throttling bounds the damage but is shared across a whole NAT, so a
        busy venue can exhaust its own budget.

    What makes this acceptable for the data it produces: a widget row is
    already anonymous and k-anonymity-gated before anything is published, so the
    worst an origin-spoofing caller achieves is contributing a low-value
    pseudonymous sample to a cell that will be suppressed unless three distinct
    contributors agree. It is NOT acceptable for privileged actions, which is
    why nothing in this module trusts an origin for authorization -- origins only
    ever pick which widget_site a row is attributed to.
    """
    header = request.headers.get("Origin") or ""
    if not header:
        # Some same-origin navigations omit Origin. Fall back to Referer, but
        # never treat "neither present" as consent to write.
        ref = request.headers.get("Referer") or ""
        header = ref if ref else ""
        if not header:
            return False
    parts = urlsplit(header if "://" in header else "https://" + header)
    host = (parts.hostname or "").lstrip("www.")
    return bool(host) and host == domain


# --------------------------------------------------------------------------
# Accounts
# --------------------------------------------------------------------------

def create_owner(username: str, password: str, email: str | None = None,
                  organisation: str | None = None) -> tuple[int | None, str | None]:
    """Returns (owner_id, error_message).

    `email` / `organisation` are the display identity the registration form
    collects; `username` stays the internal login key. Both are stored when
    given (see the `email` / `organisation` columns added to
    db/schema_data_sources.sql) so sign-in can accept an email address.
    """
    require_owner_config()
    username = (username or "").strip().lower()
    if not USERNAME_RE.match(username):
        return None, "Username must be 3-32 characters: lowercase letters, digits, dot, dash, underscore."
    if len(password or "") < MIN_PASSWORD_LENGTH:
        return None, f"Password must be at least {MIN_PASSWORD_LENGTH} characters."
    clean_email = (email or "").strip().lower() or None
    if clean_email and "@" not in clean_email:
        return None, "Enter a valid email address."
    client = get_client()
    # Check first for a friendly message, but the unique constraint is the real
    # enforcement -- a lost race here must not create a duplicate.
    existing = client.table("network_owners").select("id").eq("username", username).execute()
    if existing.data:
        return None, "That username is taken."
    if clean_email:
        by_email = client.table("network_owners").select("id").eq("email", clean_email).execute()
        if by_email.data:
            return None, "That email is already registered."
    row = {
        "username": username,
        "password_hash": generate_password_hash(password, method="scrypt"),
    }
    if clean_email:
        row["email"] = clean_email
    if organisation and organisation.strip():
        row["organisation"] = organisation.strip()[:120]
    try:
        resp = client.table("network_owners").insert(row).execute()
    except Exception:
        return None, "Could not create that account."
    return (resp.data[0]["id"] if resp.data else None), None


def username_from_email(email: str) -> str | None:
    """Derive an internal username from an email address, or None.

    The local part is normalised into USERNAME_RE's charset. Returns None when
    it cannot produce a legal username (e.g. a one-letter local part), so the
    caller can show a message instead of silently creating an unusable login.
    """
    local = (email or "").split("@", 1)[0].lower()
    local = re.sub(r"[^a-z0-9._-]", "-", local)
    local = re.sub(r"-+", "-", local).strip("-._")[:32]
    return local if USERNAME_RE.match(local) else None


def verify_login(username: str, password: str) -> int | None:
    """Returns owner_id on success, None on any failure (same message for both).

    Accepts an email address as well as a username: the sign-in form asks for
    an email, so an address containing '@' is looked up by email first and
    falls back to the derived username.
    """
    require_owner_config()
    identifier = (username or "").strip().lower()
    if "@" in identifier:
        owner_id = verify_login_by_email(identifier, password)
        if owner_id is not None:
            return owner_id
        derived = username_from_email(identifier)
        if derived and derived != identifier:
            return verify_login(derived, password)
        return None
    client = get_client()
    resp = client.table("network_owners").select("id,password_hash").eq("username", identifier).execute()
    row = (resp.data or [None])[0]
    if not row:
        # Hash a dummy value anyway so a missing username and a wrong password
        # cost the same wall-clock time, and cannot be told apart by timing.
        check_password_hash(
            "scrypt:32768:8:1$placeholder$" + sha256(b"x").hexdigest(), password or ""
        )
        return None
    if not check_password_hash(row["password_hash"], password or ""):
        return None
    return row["id"]


def verify_login_by_email(email: str, password: str) -> int | None:
    """Email-first login. Returns owner_id on success, None otherwise."""
    require_owner_config()
    client = get_client()
    resp = client.table("network_owners").select("id,password_hash").eq("email", (email or "").strip().lower()).execute()
    row = (resp.data or [None])[0]
    if not row:
        check_password_hash(
            "scrypt:32768:8:1$placeholder$" + sha256(b"x").hexdigest(), password or ""
        )
        return None
    if not check_password_hash(row["password_hash"], password or ""):
        return None
    return row["id"]


def csrf_token() -> str:
    tok = session.get("owner_csrf")
    if not tok:
        tok = secrets.token_urlsafe(32)
        session["owner_csrf"] = tok
    return tok


def check_csrf() -> None:
    """
    Reject state-changing owner requests without a matching CSRF token.

    Both the stored and the submitted token must be non-empty before they are
    compared. Comparing two empty strings would be a bypass: compare_digest("", "")
    is True, and a session that has never minted a token (nobody has opened a
    form yet) stores "", so an attacker could post with no token field at all
    and pass the check.
    """
    sent = request.headers.get("X-CSRF-Token") or (request.form.get("csrf_token") or "")
    stored = session.get("owner_csrf") or ""
    if not sent or not stored or not hmac.compare_digest(sent, stored):
        abort(400, "Invalid or missing CSRF token.")


def owner_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        oid = session.get(OWNER_SESSION_KEY)
        if not oid:
            # A plain redirect, not abort(): these are browser pages, and the
            # visitor should land on the login form rather than a 401.
            return redirect("/owner/login")
        g.owner_id = oid
        return fn(*args, **kwargs)

    return wrapper


def owner_sites(owner_id: int) -> list[dict]:
    client = get_client()
    resp = (
        client.table("widget_sites")
        .select("*")
        .eq("owner_id", owner_id)          # query-level scoping, not UI hiding
        .order("created_at", desc=True)
        .execute()
    )
    return resp.data or []


def site_for_domain(domain: str) -> dict | None:
    """
    The site a widget scan may be attributed to -- VERIFIED ones only.

    This is the enforcement point for domain ownership, and it is the reason
    registering a domain is not the same as being able to collect from it. An
    unverified or failed site is invisible here, so the widget endpoint cannot
    be made to accept one by any other route.

    An unverified domain gets "unregistered origin", the same answer as a domain
    nobody claimed. It does not confirm that the site exists.
    """
    resp = (
        get_client().table("widget_sites").select("*")
        .eq("domain", domain).eq("verification_status", "verified")
        .limit(1).execute()
    )
    return (resp.data or [None])[0]


def site_for_domain_any_status(domain: str) -> dict | None:
    """Unfiltered lookup, for the owner's own dashboard and for admin. Never
    call this from a path that collects or attributes data."""
    resp = get_client().table("widget_sites").select("*").eq("domain", domain).limit(1).execute()
    return (resp.data or [None])[0]


# ---------------------------------------------------------------------------
# Approval gate
# ---------------------------------------------------------------------------
# Registering an account records interest. It does not grant the widget.
#
# Coverage reporting is not self-serve: a venue reaches out by email, NetRange
# decides whether to approve, and whether it is free or billed depends on the
# scale of the network. Without this gate, /owner/register would hand out a
# working widget to anyone who wanted one, which skips that decision entirely.
#
# The gate is enforced here, at the point of use, rather than by hiding buttons
# in the templates. A hidden button is a UI convention; this is the rule.

def owner_approved(owner_id: int) -> bool:
    """Has this account been approved for widget access?"""
    resp = (
        get_client()
        .table("network_owners")
        .select("approved_at")
        .eq("id", owner_id)
        .limit(1)
        .execute()
    )
    rows = resp.data or []
    return bool(rows and rows[0].get("approved_at"))


def require_approval(fn):
    """
    Decorator for owner routes that grant or depend on widget access.

    A pending owner can sign in and see why they are waiting, but cannot add a
    site, and by extension cannot obtain a widget snippet that would collect
    anything.
    """
    def wrapper(*args, **kwargs):
        oid = session.get(OWNER_SESSION_KEY)
        if not oid:
            return redirect("/owner/login")
        if not owner_approved(oid):
            return render_template(
                "owner-pending.html",
                csrf=csrf_token(),
            ), 403
        return fn(*args, **kwargs)
    wrapper.__name__ = getattr(fn, "__name__", "wrapper")
    return wrapper


def set_approval(owner_id: int, approved: bool, decided_by: str,
                 note: str = "") -> None:
    """Record a decision. Called from the Basic-auth admin route only."""
    get_client().table("network_owners").update({
        "approved_at": _iso(_now()) if approved else None,
        "approved_by": decided_by or None,
        "decision_note": (note or None),
    }).eq("id", owner_id).execute()


def log_venue_request(org_name: str, contact_email: str, domain: str | None,
                      network_type: str | None, scale: str | None,
                      use_case: str | None, message: str | None) -> int | None:
    """
    Record what a venue asked for, before any human decides anything.

    Kept in the database rather than only emailed, because an intent that lives
    only in someone's inbox is lost the first time a mail is missed. The email is
    the notification; this is the record.
    """
    clean = lambda v, n: (v or "").strip()[:n] or None  # noqa: E731
    resp = (
        get_client()
        .table("venue_requests")
        .insert({
            "org_name": clean(org_name, 160) or "(unnamed)",
            "contact_email": clean(contact_email, 200) or "(not given)",
            "domain": normalize_domain(domain) if domain else None,
            "network_type": clean(network_type, 80),
            "scale": clean(scale, 200),
            "use_case": clean(use_case, 400),
            "message": clean(message, 2000),
        })
        .execute()
    )
    rows = resp.data or []
    return rows[0].get("id") if rows else None


def pending_requests(status: str = "new") -> list[dict]:
    resp = (
        get_client()
        .table("venue_requests")
        .select("*")
        .eq("status", status)
        .order("created_at", desc=True)
        .execute()
    )
    return resp.data or []


def pending_owners() -> list[dict]:
    resp = (
        get_client()
        .table("network_owners")
        .select("id,username,created_at")
        .is_("approved_at", "null")
        .order("created_at", desc=True)
        .execute()
    )
    return resp.data or []


# ---------------------------------------------------------------------------
# Domain ownership verification
# ---------------------------------------------------------------------------
# Approval answers "is this person a real venue?". It does not answer "does this
# person control example.com?" An approved owner could otherwise register any
# domain and collect its traffic -- a competitor's included -- and under a
# per-venue pricing model that is not a nuisance bug, it is the core promise
# failing.
#
# Proof is a DNS TXT record holding an unguessable per-site token. Adding one
# requires control of the domain's DNS, which is exactly the claim being made.
#
# The resolver is DNS-over-HTTPS rather than UDP/53 because cloud PaaS commonly
# blocks outbound port 53, and DoH needs no new dependency. Google is used
# because it returns plain JSON with no Accept negotiation.

SITE_VERIFICATION_PREFIX = "_netrange"
SITE_VERIFICATION_TTL = 300          # seconds; a DNS change takes time to settle
_DOH_ENDPOINT = "https://dns.google/resolve"
_VERIFY_COOLDOWN = 20                # seconds between DNS checks for one site
_verify_last_check: dict[int, float] = {}


def verification_txt_name(domain: str) -> str:
    """
    The name a venue must publish the token at.

    Always a fixed prefix under the domain, including for an apex domain. Using
    the apex directly would force a second, differently-shaped instruction for
    the most common case, and a fixed child name keeps the published token out
    of the record a domain's SPF/DKIM policy lives in.
    """
    return f"{SITE_VERIFICATION_PREFIX}.{domain}"


def new_verification_token() -> str:
    """32 chars of entropy. Short enough to paste into a DNS panel, long enough
    that guessing one is not a way to claim someone else's domain."""
    return secrets.token_urlsafe(24)


def _txt_strings(data: str) -> list[str]:
    """
    Reduce one TXT record to the string value it publishes.

    Resolvers disagree on formatting and getting this wrong means verification
    silently never succeeds:

      * Google's JSON API returns the text bare -- v=spf1 include:_spf.x ~all
      * Cloudflare's wraps it in quotes -- "v=spf1 include:_spf.x ~all"
      * a record long enough to exceed 255 bytes is split into several
        character-strings, which Cloudflare renders as "part one" "part two"

    Per RFC 1035 the segments of a single record concatenate, so all three
    shapes have to reduce to the same value.
    """
    quoted = re.findall(r'"((?:[^"\\]|\\.)*)"', data)
    if quoted:
        joined = "".join(quoted)
        return [re.sub(r"\\(.)", r"\1", joined)]
    return [data.strip()]


# Status 3 is NXDOMAIN: a valid answer meaning "no such name". Status 0 is a
# valid answer. Anything else (SERVFAIL, REFUSED, an unparseable body) is a
# failed query, and failing over on those -- but never on a real no-match --
# keeps a second resolver from doubling load on the common case.
_DOH_VALID_STATUS = (0, 3)
_DOH_RESOLVERS = (
    "https://dns.google/resolve",
    "https://cloudflare-dns.com/dns-query",
)


def check_dns_txt(name: str, token: str) -> bool:
    """
    True if `name` publishes a TXT record containing `token`.

    Returns False on ANY error -- resolver down, malformed JSON, timeout, a
    malformed name. The caller reads False as "not verified yet" and says so, so
    it must never be mistaken for "verified".
    """
    # "_" is legal in a DNS label and our own prefix uses it, so excluding it
    # here would reject every name this function generates.
    if not re.fullmatch(r"[a-z0-9_.-]{1,253}", name or ""):
        return False

    for endpoint in _DOH_RESOLVERS:
        try:
            resp = requests.get(
                endpoint,
                params={"name": name, "type": "TXT"},
                headers={"accept": "application/dns-json"},
                timeout=5,
            )
            if resp.status_code != 200:
                continue
            body = resp.json()
        except Exception:
            continue

        if body.get("Status") not in _DOH_VALID_STATUS:
            continue        # failed query; the next resolver may still answer

        for a in body.get("Answer") or []:
            if not isinstance(a, dict) or a.get("type") != 16:
                continue   # an A record is not proof of control
            for value in _txt_strings(str(a.get("data", ""))):
                if hmac.compare_digest(value.strip(), token):
                    return True
        return False        # a valid answer with no match is authoritative

    return False            # every resolver failed: not verified


def request_site_verification(owner_id: int, site_id: int) -> tuple[dict | None, str | None]:
    """
    Mint (or re-mint) the token for one of THIS owner's sites and return the
    instructions to publish it.

    Scoped by owner_id in the update itself: a site_id belonging to someone else
    must update zero rows, never reissue a token against another venue's domain.
    """
    token = new_verification_token()
    try:
        resp = (
            get_client().table("widget_sites")
            .update({
                "verification_token": token,
                "verification_status": "pending",
                "verification_method": None,
                "verified_at": None,
                "verified_by": None,
            })
            .eq("id", site_id)
            .eq("owner_id", owner_id)          # <- the scoping that matters
            .execute()
        )
    except Exception:
        return None, "Could not start verification."
    if not (resp.data or None):
        return None, "That site is not yours."
    return resp.data[0], None


def run_site_verification(owner_id: int, site_id: int) -> tuple[dict | None, str | None]:
    """
    Look up the token the owner was given and see if it is published.

    Returns the site on success. On a mismatch the token is kept, because the
    usual cause is a typo or DNS that has not propagated yet, and the owner
    needs to retry the same token rather than be handed a new one each time.
    """
    site = _owned_site(owner_id, site_id)
    if not site:
        return None, "That site is not yours."
    if site.get("verification_status") == "verified":
        return site, None

    # The resolver is the only outbound call an owner can aim at will, so it is
    # the thing worth rate limiting. Minting a token costs nothing and stays free.
    if time.time() - _verify_last_check.get(site_id, 0) < _VERIFY_COOLDOWN:
        return None, "Wait a few seconds before checking again."
    _verify_last_check[site_id] = time.time()

    token = site.get("verification_token")
    if not token:
        return None, "Start verification first."

    if not check_dns_txt(verification_txt_name(site["domain"]), token):
        return None, (
            f"No matching TXT record at {verification_txt_name(site['domain'])} yet. "
            "DNS can take a few minutes to propagate."
        )
    return set_site_verification(site_id, True, "owner-dns", token=token), None


def set_site_verification(site_id: int, verified: bool, by: str,
                          token: str | None = None) -> dict | None:
    """
    Record a verification decision.

    The token is cleared on success: it has done its job, and a live token
    sitting in the table is a credential-shaped string with no reason to exist.
    On failure it is kept so the owner can retry with the same value.
    """
    patch = {
        "verification_status": "verified" if verified else "failed",
        "verification_method": by,
        # ISO string, not a datetime. The in-memory test stub stores whatever it
        # is handed, so a raw datetime passes every test and then fails at the
        # client, which cannot JSON-encode one.
        "verified_at": _iso(_now()) if verified else None,
        "verified_by": by if verified else None,
    }
    if verified:
        patch["verification_token"] = None
    resp = (
        get_client().table("widget_sites").update(patch)
        .eq("id", site_id).execute()
    )
    return (resp.data or [None])[0]


def _owned_site(owner_id: int, site_id: int) -> dict | None:
    resp = (
        get_client().table("widget_sites").select("*")
        .eq("id", site_id).eq("owner_id", owner_id).limit(1).execute()
    )
    return (resp.data or [None])[0]


# ---------------------------------------------------------------------------
# Site location and carrier
# ---------------------------------------------------------------------------
# SMS attribution needs to know WHERE a site is. Asking a venue manager to type
# "5.6037, -0.1870" is asking the wrong question of the wrong person -- they
# know their venue, not their latitude. So a Maps link is accepted too, because
# that is what a venue actually has to hand, and it removes any need for a
# forward geocoder (which would mean forwarding a user's location text to a
# third party, a disclosure the SMS consent prompt does not make).

# Ghanaian carriers, for the picker. Free text is still accepted so a venue on a
# reseller or a private MVNO is not stuck.
GHANA_CARRIERS = ("MTN", "Vodafone", "Telecel", "AirtelTigo")

_COORD_PAIR = re.compile(
    r"^\s*(-?\d{1,3}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$")


def parse_location_input(text: str) -> tuple[float | None, float | None, str | None]:
    """
    Read a location from whatever a venue is likely to paste.

    Accepts "5.6037, -0.1870" and the common Google Maps / OpenStreetMap URL
    shapes, because a venue has one of those and does not have coordinates.
    Returns (lat, lon, error); a location that cannot be read is an error
    rather than a silent None, so the venue is not left wondering why their
    reports never arrive.
    """
    raw = (text or "").strip()
    if not raw:
        return None, None, None            # not supplied, which is allowed

    m = _COORD_PAIR.match(raw)
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return lat, lon, None
        return None, None, "Latitude must be -90 to 90 and longitude -180 to 180."

    # The order of !3d and !4d is not consistent across Google's URL forms --
    # /place/ emits !4d<lon>!3d<lat> -- so both orders are matched rather than
    # assuming one. Every pattern is (lat, lon) once reordered.
    for pat, swap in (
        (r"@(-?\d+\.\d+),(-?\d+\.\d+)", False),            # .../@lat,lon,17z
        (r"!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)", False),         # !3d<lat>!4d<lon>
        (r"!4d(-?\d+\.\d+)!3d(-?\d+\.\d+)", True),          # !4d<lon>!3d<lat>
        (r"[?&](?:q|ll|center|query|destination)=(-?\d+\.\d+)[,/](-?\d+\.\d+)", False),
        (r"#map=\d+(?:\.\d+)?/(-?\d+\.\d+)/(-?\d+\.\d+)", False),   # OSM
    ):
        m = re.search(pat, raw)
        if m:
            a, b = float(m.group(1)), float(m.group(2))
            lat, lon = (b, a) if swap else (a, b)
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                return lat, lon, None
            return None, None, "That link points outside the valid coordinate range."

    if "://" in raw or "maps." in raw.lower():
        return None, None, ("Could not read coordinates from that link. "
                            "Paste the link, or type \"latitude, longitude\".")
    return None, None, ("Could not read that location. Type \"latitude, longitude\", "
                        "or paste a Google Maps link.")


def register_site(owner_id: int, domain: str, label: str,
                  location: str = "", carrier: str = "") -> tuple[dict | None, str | None]:
    domain = normalize_domain(domain)
    if not domain_is_valid(domain):
        return None, "Enter a bare domain like volta.example.com (no https://, no path)."
    label = (label or "").strip()[:80]
    lat, lon, loc_error = parse_location_input(location)
    if loc_error:
        return None, loc_error
    carrier_name = (carrier or "").strip()[:40] or None
    client = get_client()
    existing = (
        client.table("widget_sites").select("id")
        .eq("owner_id", owner_id).eq("domain", domain).execute()
    )
    if existing.data:
        if label:
            client.table("widget_sites").update({"label": label}).eq("id", existing.data[0]["id"]).execute()
        resp = client.table("widget_sites").select("*").eq("id", existing.data[0]["id"]).execute()
        return (resp.data or [None])[0], None
    try:
        resp = client.table("widget_sites").insert({
            "owner_id": owner_id, "domain": domain, "label": label,
            # Explicit, not left to the column DEFAULT: registering a domain
            # must never be mistaken for being allowed to collect from it.
            "verification_status": "pending",
            "lat": lat, "lon": lon, "sms_carrier": carrier_name,
            # Explicit rather than left to the column DEFAULT, for the same
            # reason as verification_status: the code should say what it means,
            # and a reader should not have to go to the schema to learn that a
            # new site starts with SMS off.
            "sms_reporting_enabled": False,
        }).execute()
    except Exception:
        return None, "Could not register that domain."
    return (resp.data or [None])[0], None


# ---------------------------------------------------------------------------
# Password reset
# ---------------------------------------------------------------------------
# Token-based, single-use, one-hour expiry. Only the SHA-256 of the token is
# stored (see db/schema_data_sources.sql: password_reset_tokens), so a table
# dump cannot be replayed as a reset link. There is no mail server in this
# codebase, so the request route returns the link only in development
# (app.debug); in production the operator delivers it out of band until an
# SMTP sender is configured. The token flow itself is complete either way.
RESET_TOKEN_TTL_SECONDS = 3600


def create_reset_token(email: str):
    """Mint a reset token for an existing account. Returns the plaintext token
    or None when no account exists for the address (callers must not reveal
    which case happened)."""
    require_owner_config()
    client = get_client()
    resp = client.table("network_owners").select("id").eq("email", (email or "").strip().lower()).execute()
    row = (resp.data or [None])[0]
    if not row:
        return None
    token = secrets.token_urlsafe(32)
    client.table("password_reset_tokens").insert({
        "owner_id": row["id"],
        "token_hash": sha256(token.encode("utf-8")).hexdigest(),
        "expires_at": _iso(_now() + timedelta(seconds=RESET_TOKEN_TTL_SECONDS)),
        "used_at": None,
    }).execute()
    return token


def consume_reset_token(token: str, new_password: str) -> tuple[bool, str | None]:
    """Redeem a reset token. Returns (ok, error_message)."""
    require_owner_config()
    if len(new_password or "") < MIN_PASSWORD_LENGTH:
        return False, f"Password must be at least {MIN_PASSWORD_LENGTH} characters."
    client = get_client()
    resp = (
        client.table("password_reset_tokens")
        .select("*")
        .eq("token_hash", sha256((token or "").encode("utf-8")).hexdigest())
        .execute()
    )
    row = (resp.data or [None])[0]
    if not row:
        return False, "That reset link is not valid."
    if row.get("used_at"):
        return False, "That reset link has already been used."
    try:
        if datetime.fromisoformat(str(row["expires_at"])).replace(tzinfo=timezone.utc) < _now():
            return False, "That reset link has expired."
    except (ValueError, TypeError):
        return False, "That reset link has expired."
    client.table("network_owners").update({
        "password_hash": generate_password_hash(new_password, method="scrypt"),
    }).eq("id", row["owner_id"]).execute()
    client.table("password_reset_tokens").update({
        "used_at": _iso(_now()),
    }).eq("id", row["id"]).execute()
    return True, None
