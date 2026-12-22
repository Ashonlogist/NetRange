"""Unit tests for scan_api: the one implementation of scan record building.

These pin the contract the app relies on (see API_CONTRACT.md):

* a missing signal reading stays NULL -- never an invented number;
* `signalDbm` (explicit, unambiguous) beats the ambiguous `signalStrength`;
* cellular identity comes from the PLMN, not the display name;
* heatmap rows without a signal are dropped but counted.

They run without Flask or a database -- scan_api is pure by design.
"""

import unittest

from scan_api import (
    build_scan_records,
    heatmap_points,
    scan_no_signal_count,
    scan_result_message,
)


def _wifi_payload(**overrides):
    payload = {
        "wifi": [
            {"ssid": "Campus", "bssid": "aa:bb:cc", "strength": -48,
             "frequency": 2437, "channel": 6},
            {"ssid": "Campus", "bssid": "aa:bb:cc", "strength": -60,
             "frequency": 2437, "channel": 6},  # duplicate bssid
            {"ssid": "Other", "bssid": "dd:ee:ff", "strength": 80,
             "frequency": 5200, "channel": 36},  # percentage strength
            {"ssid": "  ", "bssid": "zz", "strength": -50},  # blank ssid
        ],
        "location": {"latitude": 5.6, "longitude": -0.2, "accuracy": 5},
        "deviceId": "dev-1",
        "timestamp": "2026-12-22T00:00:00Z",
    }
    payload.update(overrides)
    return payload


class BuildScanRecordsWifiTests(unittest.TestCase):
    def test_dedupes_by_bssid_and_skips_blank_ssid(self):
        records = build_scan_records(_wifi_payload())
        self.assertEqual([r["ssid"] for r in records], ["Campus", "Other"])

    def test_negative_strength_is_dbm_passthrough(self):
        records = build_scan_records(_wifi_payload())
        self.assertEqual(records[0]["signal_dbm"], -48.0)
        # (-48 + 100) * 2 = 104, clamped to the 0-100 percentage range.
        self.assertEqual(records[0]["signal_pct"], 100)

    def test_percentage_strength_is_converted(self):
        records = build_scan_records(_wifi_payload())
        other = records[1]
        self.assertEqual(other["signal_dbm"], -60.0)  # 80% -> 80/2 - 100
        self.assertEqual(other["strength_raw"], 80)

    def test_missing_strength_stays_null(self):
        records = build_scan_records({"wifi": [{"ssid": "X", "bssid": "1"}],
                                      "location": {"latitude": 1, "longitude": 2}})
        self.assertIsNone(records[0]["signal_dbm"])
        self.assertIsNone(records[0]["signal_pct"])

    def test_target_filter_is_case_insensitive(self):
        records = build_scan_records(_wifi_payload(targetSsid="campus"))
        self.assertEqual([r["ssid"] for r in records], ["Campus"])

    def test_location_falls_back_to_query_params_per_field(self):
        records = build_scan_records(
            {"wifi": [{"ssid": "X", "bssid": "1", "strength": -50}],
             "location": {"latitude": 5.6}},  # no longitude
            query_lat=9.9, query_lon=-0.2)
        self.assertEqual(records[0]["lat"], 5.6)
        self.assertEqual(records[0]["lon"], -0.2)

    def test_empty_payload_produces_no_records(self):
        self.assertEqual(build_scan_records({}), [])
        self.assertEqual(build_scan_records({"wifi": []}), [])


class BuildScanRecordsCellularTests(unittest.TestCase):
    def _cellular(self, cellular, **extra):
        return build_scan_records({"wifi": [], "cellular": cellular,
                                   "location": {"latitude": 5.6, "longitude": -0.2},
                                   "deviceId": "dev-1", **extra})

    def test_signal_dbm_taken_verbatim(self):
        records = self._cellular({"carrier": "Telecel", "signalDbm": -83.0,
                                  "carrierNumeric": "62002"})
        self.assertEqual(records[0]["signal_dbm"], -83.0)

    def test_signal_dbm_zero_is_a_real_reading(self):
        records = self._cellular({"carrier": "Telecel", "signalDbm": 0})
        self.assertEqual(records[0]["signal_dbm"], 0.0)

    def test_signal_dbm_wins_over_ambiguous_strength(self):
        records = self._cellular({"carrier": "Telecel", "signalDbm": -77,
                                  "signalStrength": 42})
        self.assertEqual(records[0]["signal_dbm"], -77.0)

    def test_bool_is_not_a_reading(self):
        records = self._cellular({"carrier": "Telecel", "signalDbm": True})
        self.assertIsNone(records[0]["signal_dbm"])

    def test_missing_signal_stays_null(self):
        records = self._cellular({"carrier": "Telecel"})
        self.assertIsNone(records[0]["signal_dbm"])

    def test_identity_comes_from_plmn_not_display_name(self):
        # 62002 is branded Telecel on the SIM but is Vodafone Ghana; the row
        # must group under the PLMN with the canonical display name.
        records = self._cellular({"carrier": "Telecel", "signalDbm": -70,
                                  "carrierNumeric": "62002"})
        row = records[0]
        self.assertEqual(row["carrier_identity"], "62002")
        self.assertEqual(row["carrier_numeric"], "62002")
        self.assertEqual(row["ssid"], "Telecel")  # canonical display
        self.assertEqual(row["carrier_name"], "Telecel")  # raw, as reported
        self.assertEqual(row["source"], "cellular")
        self.assertEqual(row["bssid"], "")

    def test_ghana_62007_is_globacom(self):
        # The Worker spelled this "Glocom"; Flask is authoritative.
        records = self._cellular({"carrier": "Glocom", "signalDbm": -70,
                                  "carrierNumeric": "62007"})
        self.assertEqual(records[0]["ssid"], "Globacom")

    def test_no_plmn_falls_back_to_lowercased_name(self):
        records = self._cellular({"carrier": "MTN GH", "signalDbm": -70})
        self.assertEqual(records[0]["carrier_identity"], "mtn gh")
        self.assertIsNone(records[0]["carrier_numeric"])


class HeatmapPointsTests(unittest.TestCase):
    SCANS = [
        {"ssid": "Telecel", "lat": 5.6, "lon": -0.2, "signal_dbm": -80},
        {"ssid": "Telecel", "lat": 5.7, "lon": -0.3, "signal_dbm": None},
        {"ssid": "Telecel", "lat": 5.8, "lon": -0.4, "signal_dbm": None},
        {"ssid": "Other", "lat": 5.9, "lon": -0.5, "signal_dbm": -70},
        {"ssid": "Telecel", "lat": None, "lon": -0.6, "signal_dbm": -70},
    ]

    def test_points_and_skipped_count(self):
        points, skipped = heatmap_points(self.SCANS, "Telecel")
        self.assertEqual(len(points), 1)
        self.assertEqual(skipped, 2)
        self.assertEqual(points[0]["lat"], 5.6)
        self.assertEqual(points[0]["lng"], -0.2)  # lon -> lng on the wire
        self.assertEqual(points[0]["weight"], 0.4)

    def test_other_targets_are_not_counted(self):
        points, skipped = heatmap_points(self.SCANS, "Nothing")
        self.assertEqual(points, [])
        self.assertEqual(skipped, 0)

    def test_no_filter_includes_everything_with_a_signal(self):
        points, skipped = heatmap_points(self.SCANS, "")
        self.assertEqual(len(points), 2)
        self.assertEqual(skipped, 2)


class ScanResultMessageTests(unittest.TestCase):
    def test_target_miss_message(self):
        msg = scan_result_message([], 0, "Campus")
        self.assertIn("No scan data for SSID 'Campus'", msg)

    def test_no_signal_message_counts_records(self):
        records = [{"signal_dbm": None}, {"signal_dbm": -70}]
        self.assertEqual(scan_no_signal_count(records), 1)
        msg = scan_result_message(records, 2, "Campus")
        self.assertIn("1 of 2 records had no signal reading", msg)

    def test_clean_save_is_silent(self):
        self.assertIsNone(scan_result_message([{"signal_dbm": -60}], 1, "Campus"))


if __name__ == "__main__":
    unittest.main()
