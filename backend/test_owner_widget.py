"""
Tests for the network-owner account system and the widget scan endpoint.

The security properties worth protecting here are specific:

  * an owner can only ever see or mutate their OWN sites (scoped in the query,
    not by hiding buttons);
  * the session cookie is not readable from JS and is not a cross-site POST
    credential;
  * /api/widget-scan writes nothing unless the Origin matches a registered
    domain -- and specifically does NOT inherit /api/scan's device-token model,
    which would be wrong here (see owner_auth.origin_allowed);
  * state-changing owner routes require a CSRF token;
  * login is rate limited, because these accounts are password-only with no
    second factor to fall back on.

The stub client honours .eq() filters, so a scoping bug shows up as a test
failure rather than passing silently.
"""

import pathlib
import re
import unittest

import tests_env  # noqa: F401  (must precede `import app`)

import app as appmod  # noqa: E402
import db  # noqa: E402
import owner_auth  # noqa: E402
from analytics import MIN_DEVICES_PER_CELL  # noqa: E402
from test_sms_reports import _Db  # noqa: E402


class OwnerAccountTests(unittest.TestCase):
    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth.OWNER_SESSION_SECRET = "test-owner-session-secret"
        owner_auth.SMS_PHONE_PEPPER = "test-phone-pepper"
        owner_auth._LOGIN_ATTEMPTS.clear()
        self.client = appmod.app.test_client()

    def _approve(self, username="volta"):
        """
        Mark an account approved.

        Most of these tests are about owner scoping and CSRF, not about the
        approval gate (which TestApprovalGate covers). Without approval they
        would all stop at the gate with a 403 and pass for the wrong reason, so
        they approve first and go on to test what they were written for.
        """
        rows = [o for o in self.fake.rows("network_owners") if o["username"] == username]
        if rows:
            owner_auth.set_approval(rows[0]["id"], True, "tester")
        return rows[0]["id"] if rows else None

    # --- registration ----------------------------------------------------

    def test_registration_creates_a_hashed_password(self):
        oid, err = owner_auth.create_owner("volta", "a-long-enough-pass")
        self.assertIsNone(err)
        row = self.fake.rows("network_owners")[0]
        self.assertNotEqual(row["password_hash"], "a-long-enough-pass")
        self.assertIn("scrypt", row["password_hash"], "must use a memory-hard KDF")

    def test_short_password_rejected(self):
        oid, err = owner_auth.create_owner("volta", "short")
        self.assertIsNone(oid)
        self.assertIn("10", err)

    def test_duplicate_username_rejected(self):
        owner_auth.create_owner("volta", "a-long-enough-pass")
        oid, err = owner_auth.create_owner("volta", "another-long-pass")
        self.assertIsNone(oid)
        self.assertIn("taken", err)

    def test_username_charset_enforced(self):
        for bad in ("ab", "Has Upper", "has space", "semi;colon", "x" * 40):
            oid, err = owner_auth.create_owner(bad, "a-long-enough-pass")
            self.assertIsNone(oid, bad)

    # --- login -----------------------------------------------------------

    def test_correct_credentials_log_in(self):
        owner_auth.create_owner("volta", "a-long-enough-pass")
        r = self.client.post("/owner/login", data={"username": "volta",
                                                  "password": "a-long-enough-pass"})
        self.assertEqual(r.status_code, 302)
        self.assertIn("/owner/", r.headers["Location"])

    def test_wrong_password_does_not_log_in(self):
        owner_auth.create_owner("volta", "a-long-enough-pass")
        r = self.client.post("/owner/login", data={"username": "volta", "password": "wrong"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("Incorrect", r.get_data(as_text=True))

    def test_unknown_user_gives_the_same_message_as_a_wrong_password(self):
        owner_auth.create_owner("volta", "a-long-enough-pass")
        a = self.client.post("/owner/login", data={"username": "volta", "password": "nope"})
        b = self.client.post("/owner/login", data={"username": "ghost", "password": "nope"})
        self.assertEqual(
            a.get_data(as_text=True).count("Incorrect"),
            b.get_data(as_text=True).count("Incorrect"),
            "the two failures must be indistinguishable",
        )

    def test_login_is_rate_limited(self):
        for _ in range(owner_auth._LOGIN_MAX_PER_WINDOW):
            self.client.post("/owner/login", data={"username": "x", "password": "y"})
        r = self.client.post("/owner/login", data={"username": "x", "password": "y"})
        self.assertEqual(r.status_code, 429)

    # --- session cookie --------------------------------------------------

    def test_session_cookie_is_httponly_and_samesite(self):
        owner_auth.create_owner("volta", "a-long-enough-pass")
        r = self.client.post("/owner/login", data={"username": "volta",
                                                  "password": "a-long-enough-pass"})
        cookie = r.headers.get("Set-Cookie", "")
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Lax", cookie)
        # Guard the exact bug these flags once had: lowercase config keys are
        # accepted by Flask and then ignored, so the cookie silently loses
        # SameSite/Secure while every test still passed.
        for key, expect in (("SESSION_COOKIE_SAMESITE", "SameSite=Lax"),
                            ("SESSION_COOKIE_SECURE", "Secure")):
            self.assertIn(expect, cookie, f"{key} not applied to the cookie")

    # --- owner scoping ---------------------------------------------------

    def test_dashboard_requires_login(self):
        r = self.client.get("/owner/")
        self.assertEqual(r.status_code, 302)
        self.assertIn("/owner/login", r.headers["Location"])

    def test_sms_toggle_cannot_touch_another_owners_site(self):
        a, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        b, _ = owner_auth.create_owner("beta", "a-long-enough-pass")
        site, _ = owner_auth.register_site(b, "beta.example.com", "Beta")
        self._approve("alpha")
        self.client.post("/owner/login", data={"username": "alpha",
                                               "password": "a-long-enough-pass"})
        # Load the dashboard, which is what mints a CSRF token into the session.
        self.assertEqual(self.client.get("/owner/").status_code, 200)
        with self.client.session_transaction() as sess:
            csrf = sess["owner_csrf"]
        self.assertTrue(csrf, "dashboard should have minted a CSRF token")

        r = self.client.post(f"/owner/sites/{site['id']}/sms",
                             data={"enabled": "1", "csrf_token": csrf})
        self.assertEqual(r.status_code, 404)
        # .get because the stub does not apply column defaults the way Postgres
        # does; the assertion is about the flag never having been flipped.
        self.assertFalse(
            self.fake.rows("widget_sites")[0].get("sms_reporting_enabled"),
            "a cross-owner toggle must update zero rows",
        )
        del a

    def test_owner_sites_only_returns_your_own(self):
        owner_auth.create_owner("alpha", "a-long-enough-pass")
        b, _ = owner_auth.create_owner("beta", "a-long-enough-pass")
        owner_auth.register_site(b, "beta.example.com", "Beta")
        self.assertEqual(owner_auth.owner_sites(1), [])
        self.assertEqual(len(owner_auth.owner_sites(b)), 1)

    def test_rendered_dashboard_exposes_only_your_own_site_ids(self):
        """
        Rendering-level isolation.

        Asserted on the site ids that appear as SMS-toggle targets, not on a
        domain substring: the "add another site" form carries
        placeholder="volta.example.com", so a naive substring check passes for
        the wrong reason. The ids are what an actual request would act on.
        """
        import re
        a, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        b, _ = owner_auth.create_owner("beta", "a-long-enough-pass")
        site_a, _ = owner_auth.register_site(a, "alpha.example.com", "Alpha")
        site_b, _ = owner_auth.register_site(b, "beta.example.com", "Beta")

        for user, own, foreign in (("alpha", site_a, site_b), ("beta", site_b, site_a)):
            self._approve(user)
            c = appmod.app.test_client()
            c.post("/owner/login", data={"username": user,
                                         "password": "a-long-enough-pass"})
            body = c.get("/owner/").get_data(as_text=True)
            targets = set(re.findall(r"/owner/sites/(\d+)/sms", body))
            self.assertIn(str(own["id"]), targets, user)
            self.assertNotIn(str(foreign["id"]), targets,
                             f"{user} dashboard leaked another owner's site")

    # --- CSRF ------------------------------------------------------------

    def test_state_change_without_csrf_is_rejected(self):
        owner_auth.create_owner("alpha", "a-long-enough-pass")
        self._approve("alpha")
        self.client.post("/owner/login", data={"username": "alpha",
                                               "password": "a-long-enough-pass"})
        r = self.client.post("/owner/sites", data={"domain": "x.example.com"})
        self.assertEqual(r.status_code, 400)

    # --- domain validation ----------------------------------------------

    def test_domains_normalize_to_bare_hostnames(self):
        for raw, want in (
            ("https://www.Volta.Example.com/path?q=1", "volta.example.com"),
            ("volta.example.com", "volta.example.com"),
            ("  WWW.VOLTA.EXAMPLE.COM  ", "volta.example.com"),
            ("http://volta.example.com:8080", "volta.example.com"),
        ):
            self.assertEqual(owner_auth.normalize_domain(raw), want, raw)

    def test_single_label_domains_rejected(self):
        # A bare "localhost" would let any local site claim any other.
        for bad in ("localhost", "intranet", "", "volta"):
            self.assertFalse(owner_auth.domain_is_valid(
                owner_auth.normalize_domain(bad)), bad)

    def test_path_or_scheme_in_a_registered_domain_is_rejected(self):
        oid, err = owner_auth.create_owner("volta", "a-long-enough-pass")
        site, err = owner_auth.register_site(oid, "not a domain!", "x")
        self.assertIsNone(site)
        self.assertIn("domain", err.lower())


class WidgetScanTests(unittest.TestCase):
    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth._WIDGET_ATTEMPTS.clear()
        # Verified, because these tests are about the scan itself. A site that
        # has merely been registered collects nothing, which is the point of
        # TestDomainVerification.
        self.fake.table("widget_sites").insert(
            {"id": 1, "owner_id": 1, "domain": "volta.example.com", "label": "Volta",
             "sms_reporting_enabled": False, "verification_status": "verified"}
        ).execute()
        self.client = appmod.app.test_client()

    def _post(self, origin="https://volta.example.com", payload=None):
        headers = {"Origin": origin} if origin else {}
        return self.client.post("/api/widget-scan", json=payload or {
            "contributor_id": "abc", "effective_type": "4g",
            "downlink_estimate_mbps": 10, "lat": 5.60, "lon": -0.19,
        }, headers=headers)

    def test_registered_origin_is_accepted(self):
        self.assertEqual(self._post().status_code, 201)

    def test_stored_row_is_labelled_as_widget_ingest(self):
        self._post()
        row = self.fake.rows("scans")[0]
        self.assertEqual(row["ingest_source"], "widget")

    def test_row_records_the_origin_derived_site_not_a_client_supplied_one(self):
        self._post(payload={"contributor_id": "a", "widget_site_id": 999})
        self.assertEqual(self.fake.rows("scans")[0]["widget_site_id"], 1,
                         "a body-supplied site id must never be trusted")

    def test_unregistered_origin_is_refused(self):
        self.assertEqual(self._post(origin="https://evil.example.net").status_code, 403)
        self.assertEqual(self.fake.rows("scans"), [])

    def test_no_origin_header_is_refused(self):
        self.assertEqual(self._post(origin=None).status_code, 403)
        self.assertEqual(self.fake.rows("scans"), [])

    def test_lookalike_domain_is_refused(self):
        for bad in ("https://volta.example.com.evil.net",
                    "https://notvolta.example.com",
                    "https://evil.net/?volta.example.com"):
            self.assertEqual(self._post(origin=bad).status_code, 403, bad)

    def test_referer_is_accepted_as_a_fallback(self):
        r = self.client.post("/api/widget-scan", json={"contributor_id": "a"},
                             headers={"Referer": "https://volta.example.com/page"})
        self.assertEqual(r.status_code, 201)

    def test_widget_endpoint_needs_no_device_token(self):
        # Explicitly asserted: reusing /api/scan's token scheme here would lock
        # out every visitor, since a browser has no install to hold a token.
        self.assertEqual(self._post().status_code, 201)

    def test_widget_rate_limit(self):
        for _ in range(owner_auth._WIDGET_MAX_PER_WINDOW):
            self._post()
        self.assertEqual(self._post().status_code, 429)

    def test_location_is_optional(self):
        r = self._post(payload={"contributor_id": "a", "effective_type": "4g"})
        self.assertEqual(r.status_code, 201)
        self.assertIsNone(self.fake.rows("scans")[0]["lat"])

    def test_out_of_range_coordinates_are_discarded(self):
        self._post(payload={"contributor_id": "a", "lat": 999, "lon": -0.19})
        self.assertIsNone(self.fake.rows("scans")[0]["lat"])

    def test_estimate_is_not_stored_as_a_measured_speed(self):
        self._post(payload={"contributor_id": "a", "downlink_estimate_mbps": 42})
        row = self.fake.rows("scans")[0]
        self.assertEqual(row["downlink_estimate_mbps"], 42)
        self.assertIsNone(row["download_speed_mbps"],
                          "an estimate must never enter the measured-speed column")

    def test_radio_type_is_left_unknown_rather_than_asserted(self):
        self._post()
        self.assertIsNone(self.fake.rows("scans")[0]["source"],
                          "a browser cannot know wifi vs cellular")

    def test_oversized_strings_are_truncated(self):
        self._post(payload={"contributor_id": "c" * 500, "effective_type": "x" * 500})
        row = self.fake.rows("scans")[0]
        self.assertLessEqual(len(row["device_id"]), 64)
        self.assertLessEqual(len(row["effective_type"]), 32)

    def test_widget_js_is_served_with_nosniff(self):
        r = self.client.get("/widget.js")
        self.assertEqual(r.status_code, 200)
        self.assertIn("nosniff", r.headers.get("X-Content-Type-Options", ""))


if __name__ == "__main__":
    unittest.main()


# --------------------------------------------------------------------------
# The consent notice, pinned verbatim.
# --------------------------------------------------------------------------
# The wording is the agreement. These tests reconstruct the string the browser
# will actually render and compare it to the required copy character by
# character, so a "harmless" reword during a refactor fails the build instead of
# quietly changing what a visitor consents to.

STATIC_WIDGET = pathlib.Path(__file__).resolve().parent / "static" / "widget.js"

REQUIRED_CONSENT = (
    "We'd like to collect anonymous network quality data from this page to help "
    "improve coverage maps.\n"
    "\n"
    "Your data is only shown if at least 3 other people from this area also "
    "reported. Nothing is linked to you.\n"
    "\n"
    "This is optional and anonymous. No account, no personal details, no cookies. "
    "You can change your mind anytime \u2014 the data is only collected once per visit."
)


def _strip_js_comments(src):
    """Remove // and /* */ comments so prose about a rule cannot satisfy a
    test that the rule's code obeys it."""
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    return re.sub(r"(?m)^\s*//.*$", "", src)


def _rendered_consent():
    """Evaluate widget.js's CONSENT array exactly as the browser would."""
    src = pathlib.Path(STATIC_WIDGET).read_text()
    start = src.index("var CONSENT = [")
    end = src.index("].join(", start)
    body = src[start + len("var CONSENT = ["):end]
    out = []
    for m in re.finditer(r"'((?:[^'\\]|\\.)*)'|\"((?:[^\"\\]|\\.)*)\"", body):
        raw = m.group(1) if m.group(1) is not None else m.group(2)
        raw = raw.replace("\\'", "'").replace('\\"', '"')
        # both JS escape forms: \uXXXX and \u{XXXXX}
        raw = re.sub(r"\\u\{([0-9a-fA-F]+)\}",
                     lambda m: chr(int(m.group(1), 16)), raw)
        raw = re.sub(r"\\u([0-9a-fA-F]{4})",
                     lambda m: chr(int(m.group(1), 16)), raw)
        out.append(raw)
    return "\n".join(out)


class TestConsentCopy(unittest.TestCase):
    def test_consent_copy_is_verbatim(self):
        self.assertEqual(_rendered_consent(), REQUIRED_CONSENT)

    def test_copy_states_the_threshold_we_actually_enforce(self):
        self.assertIn(f"at least {MIN_DEVICES_PER_CELL} other people", _rendered_consent())

    def test_copy_states_no_cookies(self):
        self.assertIn("no cookies", _rendered_consent().lower())

    def test_copy_states_nothing_is_linked_to_the_person(self):
        self.assertIn("Nothing is linked to you", _rendered_consent())

    def test_no_fingerprinting_code(self):
        code = _strip_js_comments(pathlib.Path(STATIC_WIDGET).read_text())
        for banned in ("canvas", "toDataURL", "getContext", "AudioContext",
                       "deviceMemory", "hardwareConcurrency", "fonts.check"):
            self.assertNotIn(banned, code, f"{banned} must not appear in widget code")

    def test_nothing_is_sent_before_allow(self):
        """
        Structural check: the only place a request is issued is inside
        collectAndSend(), and the only caller is the Allow handler. The decline
        handler must not reach it.
        """
        code = _strip_js_comments(pathlib.Path(STATIC_WIDGET).read_text())
        senders = [m for m in re.finditer(r"function (collectAndSend|send|onAllow|onDecline)", code)]
        names = [m.group(1) for m in senders]
        self.assertIn("collectAndSend", names)
        self.assertIn("onAllow", names)
        self.assertIn("onDecline", names)
        # collectAndSend is invoked exactly once, from the Allow closure
        # (the "function collectAndSend(prompt)" definition is not a call site)
        sites = [m for m in re.finditer(r"(?<!function )collectAndSend\(prompt\)", code)]
        self.assertEqual(len(sites), 1)
        call = sites[0].start()
        allow_at = code.index("function onAllow")
        decline_at = code.index("function onDecline")
        self.assertGreater(call, allow_at)
        self.assertLess(call, decline_at)
        # the decline handler only tears the prompt down
        decline_body = code[decline_at:decline_at + 220]
        for banned in ("collectAndSend", "send(", "fetch", "beacon"):
            self.assertNotIn(banned, decline_body)


# --------------------------------------------------------------------------
# Venue approval gate.
#
# Coverage reporting is not self-serve: a venue requests it, a person decides,
# and free-vs-billed depends on the scale of the network. These tests pin that
# the decision cannot be skipped by simply registering an account.
# --------------------------------------------------------------------------
class TestApprovalGate(unittest.TestCase):
    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth._LOGIN_ATTEMPTS.clear()
        self.c = appmod.app.test_client()

    def _register(self, name="venue_one"):
        return self.c.post("/owner/register", data={
            "username": name, "password": "a-long-enough-pass"})

    def test_registration_creates_an_unapproved_account(self):
        self._register()
        owners = self.fake.rows("network_owners")
        self.assertEqual(len(owners), 1)
        self.assertIsNone(owners[0].get("approved_at"),
                          "sign-up must not approve itself")

    def test_pending_owner_sees_pending_page_not_a_widget(self):
        self._register()
        r = self.c.get("/owner/")
        body = r.get_data(as_text=True)
        self.assertIn("waiting for approval", body)
        self.assertNotIn("<script", body, "a pending owner must not be handed a snippet")

    def test_pending_owner_cannot_register_a_domain(self):
        self._register()
        self.c.get("/owner/")
        page = self.c.get("/owner/").get_data(as_text=True)
        csrf = re.search(r'name="csrf_token" value="([^"]+)"', page)
        r = self.c.post("/owner/sites", data={
            "csrf_token": csrf.group(1) if csrf else "x",
            "domain": "venue.example.com", "label": "Venue"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.fake.rows("widget_sites"), [],
                         "no domain may be registered before approval")

    def test_approval_unlocks_the_dashboard(self):
        self._register()
        owner_id = self.fake.rows("network_owners")[0]["id"]
        owner_auth.set_approval(owner_id, True, "tester")
        body = self.c.get("/owner/").get_data(as_text=True)
        self.assertIn("Add site", body)
        self.assertNotIn("waiting for approval", body)

    def test_approval_unlocks_domain_registration(self):
        self._register()
        owner_id = self.fake.rows("network_owners")[0]["id"]
        owner_auth.set_approval(owner_id, True, "tester")
        self.c.get("/owner/")
        page = self.c.get("/owner/").get_data(as_text=True)
        csrf = re.search(r'name="csrf_token" value="([^"]+)"', page)
        r = self.c.post("/owner/sites", data={
            "csrf_token": csrf.group(1) if csrf else "x",
            "domain": "venue.example.com", "label": "Venue"})
        self.assertEqual(r.status_code, 302)
        self.assertEqual(len(self.fake.rows("widget_sites")), 1)

    def test_revoking_approval_closes_it_again(self):
        self._register()
        owner_id = self.fake.rows("network_owners")[0]["id"]
        owner_auth.set_approval(owner_id, True, "tester")
        self.assertNotIn("waiting for approval",
                         self.c.get("/owner/").get_data(as_text=True))
        owner_auth.set_approval(owner_id, False, "tester", "billing unresolved")
        self.assertIn("waiting for approval",
                      self.c.get("/owner/").get_data(as_text=True))

    def test_admin_approval_routes_require_basic_auth(self):
        """A venue must not be able to approve itself."""
        for path in ("/api/access-requests/1", "/api/owners/1/approval"):
            r = self.c.post(path, data={"decision": "approved"},
                            headers={"X-Netrange-Admin": "1"})
            self.assertEqual(r.status_code, 401, path)
        self.assertEqual(self.c.get("/api/access-requests").status_code, 401)

    def test_admin_mutation_requires_the_custom_header(self):
        """
        Basic auth alone is not enough. A browser re-sends cached Basic
        credentials to the same origin even from another site's page, and an
        owner_id is a small sequential integer, so a plain cross-site form POST
        would otherwise be able to approve an arbitrary account. A form cannot
        set a custom header; a fetch() that tries gets a CORS preflight.
        """
        owner_auth.set_approval
        r = self.c.post("/api/owners/1/approval", data={"decision": "approved"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("X-Netrange-Admin", r.get_data(as_text=True))

    def test_cors_is_not_global(self):
        """
        CORS(app) reflects the caller's Origin on every route. Only the widget
        and SMS endpoints are meant to be cross-origin.
        """
        r = self.c.get("/api/version", headers={"Origin": "https://evil.net"})
        self.assertNotIn("https://evil.net",
                         r.headers.get("Access-Control-Allow-Origin", ""),
                         "ordinary API routes must not reflect arbitrary origins")
        r = self.c.get("/api/widget-scan", headers={"Origin": "https://evil.net"})
        self.assertEqual(r.headers.get("Access-Control-Allow-Origin"), "*")
        self.assertNotIn("true", r.headers.get("Access-Control-Allow-Credentials", ""),
                         "credentials must never be allowed cross-origin")

    def test_intent_request_is_recorded_even_if_never_emailed(self):
        self.c.get("/get-access")
        page = self.c.get("/get-access").get_data(as_text=True)
        csrf = re.search(r'name="csrf_token" value="([^"]+)"', page)
        r = self.c.post("/get-access", data={
            "csrf_token": csrf.group(1) if csrf else "x",
            "org_name": "KNUST", "contact_email": "wifi@knust.edu.gh",
            "domain": "wifi.knust.edu.gh", "network_type": "campus wifi",
            "scale": "1 campus, ~4000 students", "use_case": "find dead spots"})
        self.assertEqual(r.status_code, 200)
        rows = self.fake.rows("venue_requests")
        self.assertEqual(len(rows), 1, "intent must be durable, not just emailed")
        self.assertEqual(rows[0]["org_name"], "KNUST")
        self.assertEqual(rows[0]["scale"], "1 campus, ~4000 students")
        # and the response must offer the prefilled email
        self.assertIn("netrange@ashonlogist.website",
                      r.get_data(as_text=True))


def _b64(user="admin", pw="admin-pw"):
    import base64
    return "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()


class TestDomainVerification(unittest.TestCase):
    """
    Registering a domain is not the same as being able to collect from it.

    Approval answers "is this a real venue"; only DNS answers "does this venue
    control example.com". Without the second, an approved account registers a
    competitor's domain and receives its visitors' data, which under a
    per-venue pricing model is the central promise failing.
    """

    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth.OWNER_SESSION_SECRET = "test-owner-session-secret"
        owner_auth._verify_last_check.clear()
        appmod.DASHBOARD_USERNAME = "admin"
        appmod.DASHBOARD_PASS = "admin-pw"
        self.c = appmod.app.test_client()
        self.oid, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        self.oid2, _ = owner_auth.create_owner("beta", "a-long-enough-pass")
        for o in (self.oid, self.oid2):
            owner_auth.set_approval(o, True, "tester")

    @staticmethod
    def _basic():
        return _b64()

    def _site(self, owner=None, domain="alpha.example.com"):
        site, err = owner_auth.register_site(owner or self.oid, domain, "Alpha")
        self.assertIsNone(err, err)
        return site

    # --- the enforcement that matters -------------------------------------

    def test_unverified_site_is_invisible_to_the_widget_endpoint(self):
        site = self._site()
        self.assertEqual(site["verification_status"], "pending")
        self.assertIsNone(owner_auth.site_for_domain("alpha.example.com"),
                          "an unverified domain must not resolve for collection")

    def test_verified_site_is_visible(self):
        self._site()
        owner_auth.set_site_verification(self.fake.rows("widget_sites")[0]["id"],
                                         True, "admin")
        self.assertIsNotNone(owner_auth.site_for_domain("alpha.example.com"))

    def test_unverified_site_gets_the_same_answer_as_an_unclaimed_domain(self):
        self._site()
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        head = {"Origin": "https://alpha.example.com"}
        unverified = self.c.post("/api/widget-scan", json={
            "lat": 5.6, "lon": -0.2, "network": {"type": "wifi"}}, headers=head)
        unclaimed = self.c.post("/api/widget-scan", json={
            "lat": 5.6, "lon": -0.2, "network": {"type": "wifi"}},
            headers={"Origin": "https://nobody.example.com"})
        self.assertEqual(unverified.status_code, 403)
        self.assertEqual(unverified.status_code, unclaimed.status_code)
        self.assertEqual(unverified.get_json(), unclaimed.get_json(),
                         "must not confirm that a pending site exists")

    def _site_token(self, owner, site_id):
        """Read a token as a plain string. The stub returns the live row, so
        holding a reference would show the *current* value, not the one issued."""
        site, err = owner_auth.request_site_verification(owner, site_id)
        self.assertIsNone(err, err)
        return site["verification_token"]

    # --- the token --------------------------------------------------------

    def test_token_is_unguessable(self):
        site, _ = owner_auth.request_site_verification(self.oid, self._site()["id"])
        self.assertGreaterEqual(len(site["verification_token"]), 24)

    def test_each_start_mints_a_fresh_token(self):
        sid = self._site()["id"]
        first = self._site_token(self.oid, sid)
        second = self._site_token(self.oid, sid)
        self.assertNotEqual(first, second)

    def test_token_is_cleared_once_verified(self):
        sid = self._site()["id"]
        owner_auth.request_site_verification(self.oid, sid)
        owner_auth.set_site_verification(sid, True, "admin")
        self.assertIsNone(self.fake.rows("widget_sites")[0]["verification_token"],
                          "a live token has no reason to outlive its use")

    def test_txt_name_is_a_fixed_child_of_the_domain(self):
        self.assertEqual(owner_auth.verification_txt_name("wifi.example.com"),
                         "_netrange.wifi.example.com")
        self.assertEqual(owner_auth.verification_txt_name("example.com"),
                         "_netrange.example.com")

    # --- DNS lookup -------------------------------------------------------

    def _dns_returns(self, answers, ok=True, status=0):
        def fake_get(url, params=None, timeout=None, headers=None):
            if not ok:
                raise OSError("resolver unreachable")
            return type("R", (), {
                "status_code": 200,
                "json": lambda s: {"Status": status, "Answer": answers},
            })()
        return fake_get

    def test_matching_txt_verifies(self):
        sid = self._site()["id"]
        site, _ = owner_auth.request_site_verification(self.oid, sid)
        token = site["verification_token"]
        # Both real resolvers are covered: Cloudflare quotes, Google does not.
        owner_auth.requests.get = self._dns_returns(
            [{"name": "_netrange.alpha.example.com", "type": 16,
              "data": f'"{token}"'}])
        self._dns_quoted = True
        got, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertIsNone(err)
        self.assertEqual(got["verification_status"], "verified")
        self.assertEqual(got["verification_method"], "owner-dns")

    def test_unrelated_txt_does_not_verify(self):
        sid = self._site()["id"]
        owner_auth.request_site_verification(self.oid, sid)
        owner_auth.requests.get = self._dns_returns([
            {"name": "alpha.example.com", "type": 16, "data": '"v=spf1 -all"'},
            {"name": "alpha.example.com", "type": 16, "data": '"some-other-token"'},
        ])
        _, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertIsNotNone(err)
        self.assertEqual(self.fake.rows("widget_sites")[0]["verification_status"],
                         "pending")

    def test_resolver_failure_is_not_a_pass(self):
        sid = self._site()["id"]
        owner_auth.request_site_verification(self.oid, sid)
        owner_auth.requests.get = self._dns_returns([], ok=False)
        _, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertIsNotNone(err, "an unreachable resolver must not verify anything")
        self.assertEqual(self.fake.rows("widget_sites")[0]["verification_status"],
                         "pending")

    def test_non_txt_answers_are_ignored(self):
        sid = self._site()["id"]
        site, _ = owner_auth.request_site_verification(self.oid, sid)
        owner_auth.requests.get = self._dns_returns([
            {"name": "x", "type": 1, "data": f'{site["verification_token"]}'},
        ])
        _, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertIsNotNone(err, "an A record is not proof of control")

    def test_token_survives_a_failed_check(self):
        """The usual failure is a typo or slow propagation, so the owner retries
        the same value rather than being handed a new one each time."""
        sid = self._site()["id"]
        site, _ = owner_auth.request_site_verification(self.oid, sid)
        token = site["verification_token"]
        owner_auth.requests.get = self._dns_returns([])
        owner_auth.run_site_verification(self.oid, sid)
        self.assertEqual(self.fake.rows("widget_sites")[0]["verification_token"], token)

    def test_resolver_is_rate_limited(self):
        sid = self._site()["id"]
        owner_auth.request_site_verification(self.oid, sid)
        calls = []

        def counting_get(url, params=None, timeout=None, headers=None):
            calls.append(url)
            return type("R", (), {"status_code": 200,
                                  "json": lambda s: {"Status": 0, "Answer": []}})()
        owner_auth.requests.get = counting_get
        owner_auth.run_site_verification(self.oid, sid)
        owner_auth.run_site_verification(self.oid, sid)
        self.assertEqual(len(calls), 1, "the second check should be refused locally")
        self.assertEqual(len(set(calls)), 1, "one attempt must not fan out to both")

    def test_both_resolver_formats_verify(self):
        """
        Resolvers disagree on TXT formatting, and the bug is silent: the parse
        yields nothing, check_dns_txt returns False, and every venue is told to
        wait for a record it already published. Found by querying a real
        _dmarc record, not by a mock.
        """
        sid = self._site()["id"]
        token = self._site_token(self.oid, sid)
        for label, data in (("cloudflare, quoted", f'"{token}"'),
                            ("google, bare", token),
                            ("cloudflare, split", f'"{token[:10]}" "{token[10:]}"')):
            with self.subTest(label):
                owner_auth.requests.get = self._dns_returns(
                    [{"name": "_netrange.alpha.example.com", "type": 16, "data": data}])
                got, err = owner_auth.run_site_verification(self.oid, sid)
                self.assertIsNone(err, f"{label} should have verified: {err}")
                self.assertEqual(got["verification_status"], "verified")

    def test_a_valid_no_match_does_not_fan_out(self):
        """A real answer saying 'no such record' is authoritative. Consulting a
        second resolver would double resolver load on the common case."""
        calls = []

        def counting_get(url, params=None, timeout=None, headers=None):
            calls.append(url)
            return type("R", (), {"status_code": 200,
                                  "json": lambda s: {"Status": 3, "Answer": []}})()
        sid = self._site()["id"]
        self._site_token(self.oid, sid)
        owner_auth.requests.get = counting_get
        _, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertIsNotNone(err)
        self.assertEqual(len(calls), 1, "NXDOMAIN is an answer, not a failure")

    def test_a_failed_query_does_fall_over(self):
        """SERVFAIL is not an answer, so the second resolver gets a turn -- and
        here it succeeds, which is the behaviour that matters."""
        sid = self._site()["id"]
        token = self._site_token(self.oid, sid)
        seen = []

        def flaky_get(url, params=None, timeout=None, headers=None):
            seen.append(url)
            if len(seen) == 1:
                return type("R", (), {
                    "status_code": 200,
                    "json": lambda s: {"Status": 2, "Answer": []}})()
            return type("R", (), {
                "status_code": 200,
                "json": lambda s: {"Status": 0, "Answer": [
                    {"type": 16, "data": f'"{token}"'}]}})()

        owner_auth.requests.get = flaky_get
        got, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertGreaterEqual(len(seen), 2, "should have tried the second resolver")
        self.assertIsNone(err, err)
        self.assertEqual(got["verification_status"], "verified")

    def test_both_resolvers_failing_is_not_a_pass(self):
        def dead_get(url, params=None, timeout=None, headers=None):
            raise OSError("resolver unreachable")
        sid = self._site()["id"]
        self._site_token(self.oid, sid)
        owner_auth.requests.get = dead_get
        _, err = owner_auth.run_site_verification(self.oid, sid)
        self.assertIsNotNone(err)
        self.assertEqual(self.fake.rows("widget_sites")[0]["verification_status"],
                         "pending")

    # --- scoping ----------------------------------------------------------

    def test_cannot_start_verification_on_another_owners_site(self):
        site = self._site(owner=self.oid2, domain="beta.example.com")
        got, err = owner_auth.request_site_verification(self.oid, site["id"])
        self.assertIsNone(got)
        self.assertIn("not yours", err)
        self.assertIsNone(self.fake.rows("widget_sites")[0].get("verification_token"),
                          "no token may be minted against someone else's domain")

    def test_cannot_run_verification_on_another_owners_site(self):
        site = self._site(owner=self.oid2, domain="beta.example.com")
        got, err = owner_auth.run_site_verification(self.oid, site["id"])
        self.assertIsNone(got)
        self.assertIn("not yours", err)

    def test_one_owner_cannot_verify_another_owners_domain(self):
        """Even with the right token in hand, a foreign site_id must not verify."""
        a = self._site(self.oid, "alpha.example.com")
        b = self._site(self.oid2, "beta.example.com")
        owner_auth.request_site_verification(self.oid, a["id"])
        token = self.fake.rows("widget_sites")[0]["verification_token"]
        owner_auth.requests.get = self._dns_returns(
            [{"type": 16, "data": f'"{token}"'}])
        owner_auth.run_site_verification(self.oid, b["id"])
        beta = [r for r in self.fake.rows("widget_sites") if r["id"] == b["id"]][0]
        self.assertNotEqual(beta["verification_status"], "verified")

    # --- owner-facing surface --------------------------------------------

    def test_pending_owner_dashboard_hides_the_snippet(self):
        self._site()
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        body = self.c.get("/owner/").get_data(as_text=True)
        self.assertNotIn("widget.js", body)
        self.assertIn("Verify you control", body)

    def test_verified_owner_dashboard_shows_the_snippet(self):
        sid = self._site()["id"]
        owner_auth.set_site_verification(sid, True, "admin")
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        body = self.c.get("/owner/").get_data(as_text=True)
        self.assertIn("widget.js", body)
        self.assertNotIn("Verify you control", body)

    def test_dashboard_shows_the_exact_txt_record_to_publish(self):
        sid = self._site()["id"]
        site, _ = owner_auth.request_site_verification(self.oid, sid)
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        body = self.c.get("/owner/").get_data(as_text=True)
        self.assertIn("_netrange.alpha.example.com", body)
        self.assertIn(site["verification_token"], body)

    def test_verification_routes_require_login_and_csrf(self):
        sid = self._site()["id"]
        self.assertEqual(
            self.c.post(f"/owner/sites/{sid}/verify/start").status_code, 302)
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        self.assertEqual(
            self.c.post(f"/owner/sites/{sid}/verify/start").status_code, 400)
        self.c.get("/owner/")
        # Nothing is published in DNS here, so the check must fail closed.
        self.assertEqual(
            self.c.post(f"/owner/sites/{sid}/verify").status_code, 400)

    def test_timestamps_written_are_json_serializable(self):
        """
        The stub stores whatever it is handed, so a raw datetime sails through
        every test here and then fails at the real client, which cannot encode
        one. This asserts the wire format rather than trusting the stub.
        """
        import datetime
        import json
        sid = self._site()["id"]
        owner_auth.set_site_verification(sid, True, "admin")
        value = self.fake.rows("widget_sites")[0]["verified_at"]
        self.assertIsInstance(value, str, "must be an ISO string on the wire")
        self.assertIsInstance(datetime.datetime.fromisoformat(value),
                              datetime.datetime)
        json.dumps(value)   # the failure this guards against

        owner_auth.set_approval(self.oid, True, "tester")
        approved = [o for o in self.fake.rows("network_owners")
                    if o["id"] == self.oid][0]["approved_at"]
        json.dumps(approved)
        self.assertIsInstance(approved, str)

    # --- admin override ---------------------------------------------------

    def test_admin_can_verify_by_hand_for_venues_without_dns_control(self):
        """A captive-portal vendor may refuse to add a DNS record, so the human
        decision the whole model rests on also applies to domain control."""
        sid = self._site()["id"]
        r = self.c.post(f"/api/sites/{sid}/verification",
                        data={"decision": "verified", "by": "admin"},
                        headers={"X-Netrange-Admin": "1",
                                 "Authorization": self._basic()})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["verification_status"], "verified")
        self.assertIsNotNone(owner_auth.site_for_domain("alpha.example.com"),
                             "hand verification must actually unlock collection")

    def test_admin_can_unverify(self):
        sid = self._site()["id"]
        owner_auth.set_site_verification(sid, True, "admin")
        r = self.c.post(f"/api/sites/{sid}/verification",
                        data={"decision": "unverified"},
                        headers={"X-Netrange-Admin": "1",
                                 "Authorization": self._basic()})
        self.assertEqual(r.status_code, 200)
        self.assertIsNone(owner_auth.site_for_domain("alpha.example.com"),
                          "revoking must stop collection immediately")

    def test_admin_verification_needs_both_auth_and_the_header(self):
        sid = self._site()["id"]
        url = f"/api/sites/{sid}/verification"
        no_auth = self.c.post(url, data={"decision": "verified"},
                              headers={"X-Netrange-Admin": "1"})
        self.assertEqual(no_auth.status_code, 401)
        no_header = self.c.post(url, data={"decision": "verified"},
                                headers={"Authorization": self._basic()})
        self.assertEqual(no_header.status_code, 400)
        wrong = self.c.post(url, data={"decision": "verified"},
                            headers={"X-Netrange-Admin": "1",
                                     "Authorization": _b64("admin", "wrong")})
        self.assertEqual(wrong.status_code, 401)

    def test_admin_verification_rejects_a_nonsense_decision(self):
        sid = self._site()["id"]
        r = self.c.post(f"/api/sites/{sid}/verification",
                        data={"decision": "maybe"},
                        headers={"X-Netrange-Admin": "1",
                                 "Authorization": self._basic()})
        self.assertEqual(r.status_code, 400)
        self.assertIsNone(owner_auth.site_for_domain("alpha.example.com"),
                          "an invalid decision must not verify anything")

    def test_admin_verification_of_unknown_site_is_404(self):
        r = self.c.post("/api/sites/9999/verification",
                        data={"decision": "verified"},
                        headers={"X-Netrange-Admin": "1",
                                 "Authorization": self._basic()})
        self.assertEqual(r.status_code, 404)


class TestOwnerDashboardContext(unittest.TestCase):
    """
    Every owner route that re-renders the dashboard must pass the same context.

    The four error paths each built it by hand and all omitted `stats`, which
    the template indexes as stats[site.id]. Jinja raises UndefinedError on that,
    so an ordinary failure -- a rejected domain, a DNS record that has not
    propagated -- returned a 500 instead of a page explaining the problem. The
    success paths passed stats and masked it, which is why a green suite did not
    catch it; it was found by hitting the route in production.
    """

    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth.OWNER_SESSION_SECRET = "test-owner-session-secret"
        owner_auth._verify_last_check.clear()
        self.c = appmod.app.test_client()
        self.oid, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        owner_auth.set_approval(self.oid, True, "tester")
        self.site, _ = owner_auth.register_site(self.oid, "alpha.example.com", "Alpha")
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        body = self.c.get("/owner/").get_data(as_text=True)
        import re
        self.csrf = re.search(r'name="csrf_token" value="([^"]+)"', body).group(1)

    def _assert_page_not_a_crash(self, r, what):
        self.assertNotEqual(r.status_code, 500, f"{what} returned a 500")
        self.assertIn(r.status_code, (200, 302, 400), what)

    def test_dns_check_failure_renders_a_page(self):
        r = self.c.post(f"/owner/sites/{self.site['id']}/verify/start",
                        data={"csrf_token": self.csrf})
        self._assert_page_not_a_crash(r, "start verification")
        r = self.c.post(f"/owner/sites/{self.site['id']}/verify",
                        data={"csrf_token": self.csrf})
        self._assert_page_not_a_crash(r, "failing DNS check")
        self.assertEqual(r.status_code, 400)
        self.assertIn("No matching TXT record", r.get_data(as_text=True))

    def test_bad_domain_renders_a_page(self):
        r = self.c.post("/owner/sites", data={"csrf_token": self.csrf,
                                              "domain": "not a domain"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("bare domain", r.get_data(as_text=True))

    def test_verification_error_page_still_shows_the_dashboard(self):
        """A failure must not cost the venue their instructions, or they cannot
        act on what the page is telling them."""
        self.c.post(f"/owner/sites/{self.site['id']}/verify/start",
                    data={"csrf_token": self.csrf})
        r = self.c.post(f"/owner/sites/{self.site['id']}/verify",
                        data={"csrf_token": self.csrf})
        body = r.get_data(as_text=True)
        self.assertIn("_netrange.alpha.example.com", body)
        self.assertIn("alpha.example.com", body)


class TestSiteLocation(unittest.TestCase):
    """
    A venue knows its venue, not its latitude. These tests pin the shapes a
    venue actually has to hand -- a Maps link, or a coordinate pair -- because
    getting this wrong does not error visibly, it just never attributes.
    """

    def test_reads_a_coordinate_pair(self):
        for text in ("5.6037, -0.1870", "  5.6037 ,  -0.1870 ", "5.6037,-0.1870"):
            with self.subTest(text):
                lat, lon, err = owner_auth.parse_location_input(text)
                self.assertIsNone(err)
                self.assertAlmostEqual(lat, 5.6037)
                self.assertAlmostEqual(lon, -0.1870)

    def test_reads_every_map_link_shape_we_handed_out(self):
        cases = {
            "https://www.google.com/maps/@5.6037,-0.1870,17z": (5.6037, -0.1870),
            "https://maps.google.com/?q=5.6037,-0.1870": (5.6037, -0.1870),
            # /place/ emits !4d<lon> before !3d<lat>; the order is not stable
            # across forms, so both are matched.
            "https://www.google.com/maps/place/X/data=!3m1!4b1!4d-0.1870!3d5.6037": (5.6037, -0.1870),
            "https://www.google.com/maps/place/X/data=!3m1!4b1!3d5.6037!4d-0.1870": (5.6037, -0.1870),
            "https://www.openstreetmap.org/#map=17/5.6037/-0.1870": (5.6037, -0.1870),
        }
        for url, (want_lat, want_lon) in cases.items():
            with self.subTest(url[:52]):
                lat, lon, err = owner_auth.parse_location_input(url)
                self.assertIsNone(err, err)
                self.assertAlmostEqual(lat, want_lat)
                self.assertAlmostEqual(lon, want_lon)

    def test_blank_is_allowed_but_junk_is_an_error(self):
        """Blank is a legitimate answer (widget-only venue). Junk must not be,
        or the venue sits waiting for reports that can never be attributed."""
        self.assertEqual(owner_auth.parse_location_input(""), (None, None, None))
        self.assertEqual(owner_auth.parse_location_input(None), (None, None, None))
        _, _, err = owner_auth.parse_location_input("Accra")
        self.assertIsNotNone(err, "a bare place name cannot be read")
        _, _, err = owner_auth.parse_location_input("https://example.com/nope")
        self.assertIsNotNone(err)

    def test_out_of_range_is_refused(self):
        _, _, err = owner_auth.parse_location_input("95.0, 0.0")
        self.assertIsNotNone(err)
        _, _, err = owner_auth.parse_location_input("5.6, 200.0")
        self.assertIsNotNone(err)

    def test_southern_and_eastern_hemisphere_is_not_mangled(self):
        lat, lon, err = owner_auth.parse_location_input("-33.8688, 151.2093")
        self.assertIsNone(err)
        self.assertAlmostEqual(lat, -33.8688)
        self.assertAlmostEqual(lon, 151.2093)

    def test_registering_stores_location_and_carrier(self):
        fake = _Db()
        db._client = fake
        appmod.get_client = lambda: fake
        oid, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        site, err = owner_auth.register_site(oid, "a.example.com", "A",
                                             "https://maps.google.com/?q=5.6037,-0.1870",
                                             "MTN")
        self.assertIsNone(err, err)
        self.assertAlmostEqual(site["lat"], 5.6037)
        self.assertAlmostEqual(site["lon"], -0.1870)
        self.assertEqual(site["sms_carrier"], "MTN")

    def test_registering_with_a_bad_location_is_refused_not_stored(self):
        fake = _Db()
        db._client = fake
        appmod.get_client = lambda: fake
        oid, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        site, err = owner_auth.register_site(oid, "a.example.com", "A", "Accra", "MTN")
        self.assertIsNone(site)
        self.assertIsNotNone(err)
        self.assertEqual(len(fake.rows("widget_sites")), 0,
                         "a site must not be created with a location nobody can read")


class TestSmsTogglePreconditions(unittest.TestCase):
    """
    SMS reporting that is on but cannot attribute anything looks exactly like
    "we have no reports yet", which is the most expensive kind of silence.
    """

    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth.OWNER_SESSION_SECRET = "test-owner-session-secret"
        # The login limiter is module-level and keyed by address; without this
        # the logins here get locked out once the earlier classes have used it,
        # which surfaces as a confusing "no CSRF token on the page".
        owner_auth._LOGIN_ATTEMPTS.clear()
        appmod.DASHBOARD_USERNAME = "admin"
        appmod.DASHBOARD_PASS = "admin-pw"
        self.c = appmod.app.test_client()
        self.oid, _ = owner_auth.create_owner("alpha", "a-long-enough-pass")
        owner_auth.set_approval(self.oid, True, "tester")
        self.c.post("/owner/login", data={"username": "alpha",
                                          "password": "a-long-enough-pass"})
        import re
        body = self.c.get("/owner/").get_data(as_text=True)
        self.csrf = re.search(r'name="csrf_token" value="([^"]+)"', body).group(1)

    def _site(self, location="", carrier=""):
        site, err = owner_auth.register_site(self.oid, "a.example.com", "A",
                                             location, carrier)
        self.assertIsNone(err, err)
        return site

    def _toggle(self, site_id, enabled="1"):
        return self.c.post(f"/owner/sites/{site_id}/sms",
                           data={"csrf_token": self.csrf, "enabled": enabled})

    def test_cannot_enable_without_a_carrier(self):
        site = self._site("5.6037, -0.1870", "")
        r = self._toggle(site["id"])
        self.assertEqual(r.status_code, 400)
        self.assertIn("network you serve", r.get_data(as_text=True))
        self.assertFalse(self.fake.rows("widget_sites")[0]["sms_reporting_enabled"])

    def test_cannot_enable_without_a_location(self):
        site = self._site("", "MTN")
        r = self._toggle(site["id"])
        self.assertEqual(r.status_code, 400)
        self.assertIn("where this site is", r.get_data(as_text=True))
        self.assertFalse(self.fake.rows("widget_sites")[0]["sms_reporting_enabled"])

    def test_can_enable_with_both(self):
        site = self._site("5.6037, -0.1870", "MTN")
        self.assertEqual(self._toggle(site["id"]).status_code, 302)
        self.assertTrue(self.fake.rows("widget_sites")[0]["sms_reporting_enabled"])

    def test_can_always_turn_it_off(self):
        """Turning it off must never be blocked by a missing precondition,
        or a venue that fixed a mistake could not undo it."""
        site = self._site("", "")
        self._toggle(site["id"], enabled="0")
        self.assertFalse(self.fake.rows("widget_sites")[0]["sms_reporting_enabled"])

    def test_cannot_toggle_another_owners_site(self):
        other, _ = owner_auth.create_owner("beta", "a-long-enough-pass")
        owner_auth.set_approval(other, True, "tester")
        site, _ = owner_auth.register_site(other, "b.example.com", "B",
                                           "5.6037, -0.1870", "MTN")
        r = self._toggle(site["id"])
        self.assertEqual(r.status_code, 404)
        self.assertFalse([s for s in self.fake.rows("widget_sites")
                          if s["id"] == site["id"]][0]["sms_reporting_enabled"])
