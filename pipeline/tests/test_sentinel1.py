import json
from datetime import date

import numpy as np

from pipeline import sentinel1 as s1


def test_signal_rule_needs_two_correlated_passes_in_a_row():
    passes = [
        {"corr": 0.7, "fracVh3": 0.0},  # first high corr alone: no signal
        {"corr": None, "fracVh3": None},  # no corr: does not break the chain
        {"corr": 0.5, "fracVh3": 0.1},  # second in a row: signal
        {"corr": 0.3, "fracVh3": 0.0},
        {"corr": 0.6, "fracVh3": 0.0},  # previous corr was low: no signal
        {"corr": 0.1, "fracVh3": 0.65},  # VH rise alone: signal
    ]
    s1.apply_signal_rule(passes)
    assert [p["signal"] for p in passes] == [False, False, True, False, False, True]


def test_pass_features_correlation_and_vh_rise():
    rng = np.random.default_rng(0)
    mask = np.ones((40, 40), bool)
    pattern = rng.normal(-20, 2, (40, 40))
    cur = (pattern + rng.normal(0, 0.3, (40, 40)), np.full((40, 40), -26.0))
    prev = (pattern, np.full((40, 40), -31.0))
    baseline = np.full((40, 40), -31.0)
    f = s1.pass_features(mask, cur, prev, baseline)
    assert f["valid"] == 1.0 and f["corr"] > 0.95 and f["fracVh3"] == 1.0

    noise = (rng.normal(-20, 2, (40, 40)), np.full((40, 40), -31.0))
    assert abs(s1.pass_features(mask, noise, prev)["corr"]) < 0.2


def test_pass_features_skips_mostly_missing_images():
    mask = np.ones((40, 40), bool)
    vv = np.full((40, 40), np.nan)
    vv[:5] = -20
    f = s1.pass_features(mask, (vv, vv), (vv, vv))
    assert f["valid"] < s1.MIN_VALID_SHARE and f["corr"] is None


def test_baseline_roundtrip_keeps_nan():
    a = np.array([[-31.234, np.nan], [-28.5, -30.0]])
    b = s1.decode_baseline(json.loads(json.dumps(s1.encode_baseline(a))))
    assert np.isnan(b[0, 1]) and abs(b[0, 0] + 31.23) < 1e-9 and b[1, 0] == -28.5


def test_list_passes_groups_slices_by_date_and_orbit():
    class FakeClient:
        def post(self, path, body, accept="application/json"):
            feats = [
                {"properties": {"datetime": "2026-11-25T04:41:10Z", "sat:orbit_state": "descending", "sat:relative_orbit": 153}},
                {"properties": {"datetime": "2026-11-25T04:41:35Z", "sat:orbit_state": "descending", "sat:relative_orbit": 153}},
                {"properties": {"datetime": "2026-11-24T16:04:32Z", "sat:orbit_state": "ascending", "sat:relative_orbit": 58}},
            ]
            return json.dumps({"features": feats, "context": {}}).encode()

    passes = s1.list_passes(FakeClient(), [0, 0, 1, 1], date(2026, 11, 1), date(2026, 11, 28))
    assert [p["key"] for p in passes] == ["2026-11-24_A58", "2026-11-25_D153"]
    assert passes[1]["datetime"] == "2026-11-25T04:41:10Z"
    assert (passes[1]["t1"] - passes[1]["t0"]).seconds == 25


def test_radar_window():
    assert s1.radar_window(date(2025, 9, 1), date(2026, 8, 31)) == (date(2025, 9, 1), date(2025, 10, 31), date(2026, 5, 31))
    assert s1.radar_window(date(2026, 9, 1), date(2026, 11, 28))[2] == date(2026, 11, 28)


def test_client_not_configured_without_credentials(monkeypatch):
    for k in ("CDSE_CLIENT_ID", "CDSE_CLIENT_SECRET", "CDSE_PROXY_AUTH"):
        monkeypatch.delenv(k, raising=False)
    assert not s1.CdseClient().configured
    monkeypatch.setenv("CDSE_CLIENT_ID", "sh-x")
    monkeypatch.setenv("CDSE_CLIENT_SECRET", "y")
    assert s1.CdseClient().configured
