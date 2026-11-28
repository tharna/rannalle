#!/usr/bin/env python3
"""Calibrate the air-temperature freeze-up model on SYKE observer records.

    python3 validation/freezeup_calibration.py

Model (causal: each day uses only temperatures up to that day):
  run(t)  = running sum of (T - b) from 15 Sept, T = FMI daily mean air temp
  start   = the last day run() reached a new peak (heat loss starts winning)
  fdd(t)  = peak - run(t), cooling degree-days below b since then
  the lake is modelled frozen over on the first day (from 15 Oct) fdd >= K

b > 0 lets a large lake lose heat before the air drops below 0 °C; K is the
cooling it needs before it freezes over. Both are fitted per lake where the
lake has >= MIN_SITE_SEASONS observed winters, otherwise one "general" pair
fitted on all sites.

Reference: SYKE JaatJaanlahto code 29 ("x5, whole view frozen"), the first
one each winter between 15 Oct and 28 Feb. Seasons up to HOLDOUT-1 are used
for fitting; the HOLDOUT season is kept out as a test.

Writes web/data/freezeup-model.json (used by the app), docs/freezeup-model.md
and test/fixtures/freezeup-vectors.json (JS/Python parity test).
"""
from __future__ import annotations

import json
import math
import statistics as st
import sys
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from pipeline import fmi  # noqa: E402
from pipeline.common import http_get, parse_dms  # noqa: E402
from pipeline.syke_hydro import _odata  # noqa: E402

HOLDOUT = 2025  # winter 2025-26
FIRST = 1990
MIN_SITE_SEASONS = 20
GRID_B = [-2, -1, 0, 1, 2, 3, 4, 5]
GRID_K = list(range(0, 351, 5))

# Observer sites around the pilot lakes, and which site (if any) calibrates each pilot lake.
SITES = [305, 306, 308, 309, 310, 311, 312, 321, 322, 323, 325, 326]
PILOTS = {
    "nasijarvi": {"site": 322, "note": "Calibrated on the Näsijärvi, Tampere observer site."},
    "pyhajarvi-tampere": {"site": None, "check": 323, "note": "General calibration; the Pyhäjärvi site has too few winters."},
    "vanajavesi": {"site": None, "check": 311, "note": "General calibration; the Vanajavesi site has too few winters."},
    "mallasvesi": {"site": None, "note": "General calibration; no observer site on Mallasvesi."},
    "iidesjarvi": None,  # small, shallow lake: not calibrated
}


def season_of(d: date) -> int:
    return d.year if d.month >= 9 else d.year - 1


def predict(series: list[tuple[date, float | None]], b: float, k: float):
    """First day the model calls the lake frozen over, or None. Mirrors
    freezeUpEstimate() in web/js/ice-logic.js."""
    run = peak = 0.0
    for d, t in series:
        if t is None:
            continue
        run += t - b
        if run >= peak:
            peak = run
        elif peak - run >= k and d >= date(season_of(d), 10, 15):
            return d
    return None


def fetch_observations():
    meta = {p["Paikka_Id"]: p for p in _odata("Paikka", {"$filter": "Suure_Id eq 10", "$select": "Paikka_Id,Nimi,KoordLat,KoordLong"})}
    obs = {}
    for sid in SITES:
        rows = _odata("JaatJaanlahto", {"$filter": f"Paikka_Id eq {sid} and Arvo ge datetime'{FIRST}-09-01T00:00:00'"})
        for r in rows:
            if r["Lippu_id"] != 29:
                continue
            d = date.fromisoformat(r["Arvo"][:10])
            s = season_of(d)
            if date(s, 10, 15) <= d <= date(s + 1, 2, 28):
                obs[(sid, s)] = min(obs.get((sid, s), d), d)
    return meta, obs


def fetch_temps(lat: float, lon: float, season: int):
    """Daily mean temps 15 Sept - 28 Feb from the nearest station with >= 90%
    of days, widening the search box if needed."""
    start, end = date(season, 9, 15), date(season + 1, 2, 28)
    for scale in (1, 2, 3):
        merged: dict = {}
        cs = start
        while cs <= end:
            ce = min(end, cs + timedelta(days=119))
            p = {
                "service": "WFS", "version": "2.0.0", "request": "getFeature",
                "storedquery_id": "fmi::observations::weather::daily::simple",
                "bbox": ",".join(f"{v:.3f}" for v in (lon - 0.45 * scale, lat - 0.25 * scale, lon + 0.45 * scale, lat + 0.25 * scale)),
                "starttime": f"{cs}T00:00:00Z", "endtime": f"{ce}T00:00:00Z", "parameters": "tday",
            }
            body, _ = http_get(f"{fmi.WFS}?{urllib.parse.urlencode(p)}")
            for pos, ser in fmi.parse(body).items():
                merged.setdefault(pos, {}).update(ser)
            cs = ce + timedelta(days=1)
        expected = (end - start).days + 1
        best = None
        for (pl, po), ser in merged.items():
            if sum(not math.isnan(v) for v in ser.values()) / expected < 0.9:
                continue
            dist = math.dist((pl, po * math.cos(math.radians(pl))), (lat, lon * math.cos(math.radians(lat)))) * 111
            if best is None or dist < best[0]:
                best = (dist, ser)
        if best:
            return [(date.fromisoformat(k), None if math.isnan(v) else v) for k, v in sorted(best[1].items())]
    return None


def score(errs):
    n = len(errs)
    e = [x for x in errs if x is not None]
    a = [abs(x) for x in e]
    return {
        "n": n,
        "mae": round(st.mean(a), 1) if a else None,
        "within3": round(sum(x <= 3 for x in a) / n, 2) if n else None,
        "within7": round(sum(x <= 7 for x in a) / n, 2) if n else None,
        "bias": round(st.mean(e), 1) if e else None,
        "p10": sorted(e)[int(0.1 * (len(e) - 1))] if e else None,
        "p90": sorted(e)[int(0.9 * (len(e) - 1))] if e else None,
        "missed": n - len(e),
    }


def main():
    meta, obs = fetch_observations()
    jobs = sorted(obs)
    print(f"{len(jobs)} observed site-winters", file=sys.stderr)

    def temps(key):
        sid, s = key
        m = meta[sid]
        return key, fetch_temps(parse_dms(m["KoordLat"]), parse_dms(m["KoordLong"]), s)

    with ThreadPoolExecutor(4) as pool:
        series = {k: v for k, v in pool.map(temps, jobs) if v}
    keys = sorted(k for k in obs if k in series)
    print(f"{len(keys)} with temperatures", file=sys.stderr)

    cache = {(k, b, K): (lambda p: None if p is None else (p - obs[k]).days)(predict(series[k], b, K)) for k in keys for b in GRID_B for K in GRID_K}

    def fit(train):
        best = None
        for b in GRID_B:
            for K in GRID_K:
                e = [cache[(k, b, K)] for k in train]
                if any(x is None for x in e):
                    continue
                m = st.mean(abs(x) for x in e)
                if best is None or m < best[0]:
                    best = (m, b, K)
        return best[1], best[2]

    train_keys = [k for k in keys if k[1] < HOLDOUT]
    test_keys = [k for k in keys if k[1] == HOLDOUT]
    sites_long = sorted({k[0] for k in train_keys if sum(j[0] == k[0] for j in train_keys) >= MIN_SITE_SEASONS})

    # Leave-one-winter-out cross-validation on the training winters.
    def cv_general(ks):
        out = []
        for s in sorted({k[1] for k in ks}):
            b, K = fit([k for k in train_keys if k[1] != s])
            out += [(k, cache[(k, b, K)]) for k in ks if k[1] == s]
        return out

    def cv_site(sid):
        ks = [k for k in train_keys if k[0] == sid]
        return [(k, cache[(k, *fit([j for j in ks if j != k]))]) for k in ks]

    clim = []
    for k in train_keys:
        others = [(obs[j] - date(j[1], 9, 1)).days for j in train_keys if j[0] == k[0] and j != k]
        clim.append(round(st.median(others)) - (obs[k] - date(k[1], 9, 1)).days if others else None)

    general_cv = cv_general(train_keys)
    report = {
        "climatology": score(clim),
        "general": score([e for _, e in general_cv]),
        "general_by_site": {sid: score([e for k, e in general_cv if k[0] == sid]) for sid in sorted({k[0] for k in train_keys})},
        "site": {sid: score([e for _, e in cv_site(sid)]) for sid in sites_long},
    }
    gb, gK = fit(train_keys)
    params = {"general": {"b": gb, "K": gK}}
    for sid in sites_long:
        b, K = fit([k for k in train_keys if k[0] == sid])
        params[str(sid)] = {"b": b, "K": K}

    holdout = []
    for k in test_keys:
        p = params.get(str(k[0]), params["general"])
        pred = predict(series[k], p["b"], p["K"])
        holdout.append({"site": k[0], "observed": obs[k].isoformat(), "model": pred.isoformat() if pred else None,
                        "error": (pred - obs[k]).days if pred else None, "calibration": "site" if str(k[0]) in params else "general"})

    lakes = {}
    for lake_id, cfg in PILOTS.items():
        if cfg is None:
            lakes[lake_id] = None
            continue
        sid = cfg["site"]
        p = params[str(sid)] if sid else params["general"]
        sc = report["site"][sid] if sid else (report["general_by_site"].get(cfg.get("check")) or report["general"])
        if sid is None and cfg.get("check") and report["general_by_site"].get(cfg["check"], {}).get("n", 0) < 10:
            sc = report["general"]
        lakes[lake_id] = {**p, "calibration": "site" if sid else "general", "site": sid, "note": cfg["note"],
                          "error": {k: sc[k] for k in ("n", "mae", "within3", "within7", "p10", "p90")}}

    out = {
        "generated": date.today().isoformat(),
        "method": "docs/freezeup-model.md",
        "reference": "SYKE JaatJaanlahto code 29 (whole view frozen)",
        "trainingWinters": f"{FIRST}-{HOLDOUT - 1}",
        "lakes": lakes,
    }
    (ROOT / "web" / "data" / "freezeup-model.json").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Parity vectors for the JS implementation.
    vectors = []
    for k in [k for k in keys if k[0] == 322][-3:]:
        ser = series[k]
        p = params["322"]
        vectors.append({"b": p["b"], "K": p["K"], "daily": [{"date": d.isoformat(), "t": t} for d, t in ser],
                        "expected": (predict(ser, p["b"], p["K"]) or date.min).isoformat() if predict(ser, p["b"], p["K"]) else None})
    fx = ROOT / "test" / "fixtures"
    fx.mkdir(parents=True, exist_ok=True)
    (fx / "freezeup-vectors.json").write_text(json.dumps(vectors) + "\n", encoding="utf-8")

    write_report(report, params, holdout, meta, len(keys), len(train_keys))
    print(json.dumps({"report": report, "params": params, "holdout": holdout}, indent=1, default=str))


def write_report(report, params, holdout, meta, n_all, n_train):
    name = lambda sid: meta[int(sid)]["Nimi"].strip() if int(sid) in meta else str(sid)  # noqa: E731
    pct = lambda x: "—" if x is None else f"{round(x * 100)}%"  # noqa: E731
    L = ["# Freeze-up from air temperature", ""]
    L.append(
        f"Generated by `python3 validation/freezeup_calibration.py` on {date.today().isoformat()}. "
        f"Calibrated on {n_train} observed winters ({FIRST}–{HOLDOUT - 1}) at {len({k for k in report['general_by_site']})} SYKE observer sites "
        f"around the pilot lakes; winter {HOLDOUT}–{str(HOLDOUT + 1)[2:]} is held out as a test."
    )
    L += ["", "## How it works", ""]
    L.append(
        "From 15 September the model adds up each day's mean air temperature minus a lake-specific base `b`. "
        "When that running sum stops rising, the lake is losing heat. Once it has lost `K` degree-days since then, "
        "the model calls the lake frozen over (whole view frozen, as SYKE observers record it). "
        "Each day uses only temperatures up to that day, as it would run live."
    )
    L += ["", "## Accuracy (leave-one-winter-out)", "", "| Approach | Winters | Mean error (days) | Within ±3 days | Within ±7 days | Bias (days) |", "| --- | --- | --- | --- | --- | --- |"]
    c, g = report["climatology"], report["general"]
    L.append(f"| Typical date for the site (baseline) | {c['n']} | {c['mae']} | {pct(c['within3'])} | {pct(c['within7'])} | {c['bias']} |")
    L.append(f"| General model (one calibration for all sites) | {g['n']} | {g['mae']} | {pct(g['within3'])} | {pct(g['within7'])} | {g['bias']} |")
    for sid, s in report["site"].items():
        p = params[str(sid)]
        L.append(f"| Site model: {name(sid)} (b={p['b']}, K={p['K']}) | {s['n']} | {s['mae']} | {pct(s['within3'])} | {pct(s['within7'])} | {s['bias']} |")
    L += ["", f"General model: b={params['general']['b']}, K={params['general']['K']}. Positive bias = model late.", ""]
    L += ["General model on sites with few winters:", "", "| Site | Winters | Mean error | Within ±7 days |", "| --- | --- | --- | --- |"]
    for sid, s in report["general_by_site"].items():
        if str(sid) not in params and s["n"]:
            L.append(f"| {name(sid)} | {s['n']} | {s['mae']} | {pct(s['within7'])} |")
    L += ["", f"## Held-out winter {HOLDOUT}–{str(HOLDOUT + 1)[2:]}", "", "| Site | Observed frozen | Model | Error (days) | Calibration |", "| --- | --- | --- | --- | --- |"]
    for h in holdout:
        L.append(f"| {name(h['site'])} | {h['observed']} | {h['model'] or '—'} | {h['error'] if h['error'] is not None else '—'} | {h['calibration']} |")
    L += ["", "## Caveats", ""]
    L.append("- Observers record when the whole view from their shore site is frozen, not the whole lake.")
    L.append("- Lakes without a long record use the general calibration, which is about half as accurate as a site calibration.")
    L.append("- Small, shallow lakes freeze much earlier; the model is not used for them.")
    L.append("- A modelled freeze-up is an estimate, never an observation, and says nothing about whether the ice holds.")
    (ROOT / "docs" / "freezeup-model.md").write_text("\n".join(L) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
