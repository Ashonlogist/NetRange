"""Tests for the redesign pages and their backend routes.

Pins the behaviours the design board introduced:
  * anonymous ratings are stored without identity and only published at 3+;
  * password reset tokens are single-use, hashed at rest, and never reveal
    whether an email exists;
  * "Delete my data" deletes only the token's own device rows;
  * owner registration works with Organisation + Email and sign-in by email.
"""

import unittest

import tests_env  # noqa: F401  (must precede `import app`)

import app as appmod  # noqa: E402
import db  # noqa: E402
import owner_auth  # noqa: E402
import ratings  # noqa: E402
from device_auth import issue_token_for_device  # noqa: E402
from test_sms_reports import _Db  # noqa: E402


class RatingsTests(unittest.TestCase):
    def test_validation_rejects_bad_scores(self):
        for bad in (0, 11, "8", None, True):
            row, err = ratings.validate_rating({"network": "X", "score": bad})
            self.assertIsNone(row, bad)
            self.assertIsNotNone(err)

    def test_location_only_when_opted_in(self):
        row, _ = ratings.validate_rating(
            {"network": "X", "score": 7, "include_location": False, "lat": 5.6, "lon": -0.18})
        self.assertIsNone(row["lat"])
        row, _ = ratings.validate_rating(
            {"network": "X", "score": 7, "include_location": True, "lat": 5.6, "lon": -0.18})
        self.assertEqual(row["lat"], 5.6)

    def test_aggregation_suppresses_under_three(self):
        rows = [
            {"network": "Campus-WiFi", "score": 8, "complaints": ["Slow"]},
            {"network": "Campus-WiFi", "score": 6, "complaints": ["Slow"]},
            {"network": "Campus-WiFi", "score": 9, "complaints": []},
            {"network": "Library-Net", "score": 4, "complaints": ["Drops"]},
        ]
        out = ratings.aggregate_ratings(rows)
        self.assertEqual(len(out["networks"]), 1)
        self.assertEqual(out["networks"][0]["average"], 7.7)
        self.assertEqual(out["networks"][0]["top_complaint"], "Slow")
        self.assertEqual(out["hidden"], [{"network": "Library-Net", "report_count": 1}])
        self.assertNotIn("average", out["hidden"][0])


class RedesignRouteTests(unittest.TestCase):
    def setUp(self):
        self.fake = _Db()
        db._client = self.fake
        appmod.get_client = lambda: self.fake
        owner_auth.OWNER_SESSION_SECRET = "test-owner-session-secret"
        owner_auth.SMS_PHONE_PEPPER = "test-phone-pepper"
        owner_auth._LOGIN_ATTEMPTS.clear()
        owner_auth._WIDGET_ATTEMPTS.clear()
        self.c = appmod.app.test_client()

    def test_public_pages_render(self):
        for path in ("/", "/map", "/data", "/reviews", "/rate",
                     "/widget-consent", "/states", "/get-access"):
            r = self.c.get(path)
            self.assertEqual(r.status_code, 200, path)
            self.assertIn("NetRange", r.get_data(as_text=True), path)
        self.assertIn("Map your campus signal", self.c.get("/").get_data(as_text=True))
        self.assertIn("Data &amp; API", self.c.get("/data").get_data(as_text=True))

    def test_ratings_post_and_summary(self):
        for score in (8, 6, 9):
            r = self.c.post("/api/ratings", json={
                "network": "Campus-WiFi", "score": score, "complaints": ["Slow"]})
            self.assertEqual(r.status_code, 200)
        summary = self.c.get("/api/ratings/summary").get_json()
        self.assertEqual(summary["networks"][0]["report_count"], 3)
        self.assertEqual(len(self.fake.rows("network_ratings")), 3)

    def test_ratings_bad_score_is_400(self):
        r = self.c.post("/api/ratings", json={"network": "X", "score": 99})
        self.assertEqual(r.status_code, 400)

    def test_delete_my_data_only_deletes_own_device(self):
        # Seed two devices' scans directly, then delete as device A.
        self.fake.table("scans").insert([
            {"device_id": "device_A", "ssid": "X"},
            {"device_id": "device_A", "ssid": "Y"},
            {"device_id": "device_B", "ssid": "X"},
        ]).execute()
        token = issue_token_for_device("device_A")
        r = self.c.post("/api/my-data", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["deleted"], 2)
        remaining = self.fake.rows("scans")
        self.assertEqual([row["device_id"] for row in remaining], ["device_B"])

    def test_delete_my_data_requires_token(self):
        self.assertEqual(self.c.post("/api/my-data").status_code, 401)

    def test_email_registration_and_login(self):
        r = self.c.post("/owner/register", data={
            "organisation": "KNUST", "email": "wifi@knust.edu.gh",
            "password": "a-long-enough-pass"})
        self.assertEqual(r.status_code, 302)
        row = self.fake.rows("network_owners")[0]
        self.assertEqual(row["email"], "wifi@knust.edu.gh")
        self.assertEqual(row["organisation"], "KNUST")
        self.c.get("/owner/logout")
        r = self.c.post("/owner/login", data={
            "email": "wifi@knust.edu.gh", "password": "a-long-enough-pass"})
        self.assertEqual(r.status_code, 302)

    def test_reset_token_is_single_use_and_hashed(self):
        self.c.post("/owner/register", data={
            "organisation": "KNUST", "email": "wifi@knust.edu.gh",
            "password": "a-long-enough-pass"})
        token = owner_auth.create_reset_token("wifi@knust.edu.gh")
        self.assertTrue(token)
        stored = self.fake.rows("password_reset_tokens")[0]
        self.assertNotEqual(stored["token_hash"], token)
        ok, err = owner_auth.consume_reset_token(token, "a-brand-new-pass")
        self.assertTrue(ok, err)
        ok, err = owner_auth.consume_reset_token(token, "a-brand-new-pass")
        self.assertFalse(ok)
        self.assertIsNone(owner_auth.create_reset_token("ghost@example.com"))

    def test_reset_request_does_not_reveal_unknown_email(self):
        a = self.c.post("/owner/reset-password", data={"email": "ghost@example.com"})
        self.assertEqual(a.status_code, 200)
        self.assertIn("Check your inbox", a.get_data(as_text=True))


if __name__ == "__main__":
    unittest.main()
