#!/usr/bin/env python3
"""Calibrate the air-temperature freeze-up model on SYKE observer records.

    python3 validation/freezeup_calibration.py [--cache PATH]

Model (causal: each day uses only temperatures up to that day):
  run(t)  = running sum of (T - b) from 15 Sept, T = FMI daily mean air temp
  start   = the last day run() reached a new peak (heat loss starts winning)
  fdd(t)  = peak - run(t), cooling degree-days below b since then
  the lake is modelled frozen over on the first day (from 15 Oct) fdd >= K

b > 0 lets a large lake lose heat before the air drops below 0 °C; K is the
cooling it needs before it freezes over.

Calibrations:
  site   b and K fitted on the lake's own observer site (>= MIN_SITE_SEASONS
         winters). Scored leave-one-winter-out.
  depth  for lakes without a long record: one b for all, and
         K = k0 + k1 * mean depth (m), fitted across every observer site in
         Finland. Scored leave-one-SITE-out, i.e. on lakes it never saw.
Tested and rejected (docs/freezeup-model.md): water temperature, lake area,
a calm-day wind rule.

Reference: SYKE JaatJaanlahto code 29 ("x5, whole view frozen"), the first
one each winter between 15 Oct and 28 Feb, at every observer site with
>= MIN_ANY_SEASONS winters. Seasons up to HOLDOUT-1 are used for fitting;
the HOLDOUT season is kept out as a test.

Writes web/data/freezeup-model.json (used by the app), docs/freezeup-model.md
and test/fixtures/freezeup-vectors.json (JS/Python parity test). FMI
temperatures are cached (--cache), so a re-run does not refetch them.
"""
from __future__ import annotations

import argparse
import json
import math
import statistics as st
import sys
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from pipeline import fmi  # noqa: E402
from pipeline.common import http_get, parse_dms  # noqa: E402
from pipeline.syke_hydro import _odata  # noqa: E402

LAKE_API = "https://rajapinnat.ymparisto.fi/api/jarvirajapinta/1.0/odata/Jarvi"
HOLDOUT = 2025  # winter 2025-26
FIRST = 1990
MIN_ANY_SEASONS = 15
MIN_SITE_SEASONS = 20
GRID_B = [0, 1, 2, 3, 4, 5]
GRID_K = np.arange(0, 401, 5)

# Which observer site calibrates each app lake; lakes without one use the
# depth calibration with the lake's mean depth from SYKE's lake register.
LAKES = {
    "nasijarvi": {"site": 322},
    "saimaa-lappeenranta": {"site": 262},
    "paijanne-south": {"site": 289},
    "kallavesi": {"site": 253},
    "pielinen-nurmes": {"site": 243},
    "pyhajarvi-tampere": {"lake": 20663},  # Pyhäjärvi (Tampere), mean depth 5.5 m
    "vanajavesi": {"lake": 20770},  # Vanajavesi main basin, 7.7 m
    "mallasvesi": {"lake": 23073},  # 6.8 m
    "roine": {"lake": 23080},  # Roine, Kangasala part (the larger), 8.5 m
    "palkanevesi": {"lake": 23103},  # Pälkänevesi western part, 7.6 m
    "puruvesi": {"lake": 3465},  # 8.8 m
    "lotilanjarvi": None,  # small, no depth in the lake register
    "iidesjarvi": None,  # 0.6 km², shallow: freezes far earlier than any calibration lake
}


def season_of(d: date) -> int:
    return d.year if d.month >= 9 else d.year - 1


def predict(series, b: float, k: float):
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


def predict_grid(series, b: float, season: int) -> np.ndarray:
    """Predicted freeze day (days from 1 Sept) for every K in GRID_K at once;
    9999 where the model never freezes over."""
    days = [d for d, _ in series]
    lost = np.zeros(len(series))
    run = peak = 0.0
    for i, (_, t) in enumerate(series):
        if t is not None:
            run += t - b
            peak = max(peak, run)
        lost[i] = peak - run
    valid = np.array([d >= date(season, 10, 15) for d in days])
    hit = (lost[None, :] >= GRID_K[:, None]) & valid[None, :]
    idx = np.where(hit.any(1), hit.argmax(1), -1)
    start = date(season, 9, 1)
    return np.array([(days[i] - start).days if i >= 0 else 9999 for i in idx])


def fetch_observations():
    sites = {p["Paikka_Id"]: p for p in _odata("Paikka", {"$filter": "Suure_Id eq 10", "$select": "Paikka_Id,Nimi,JarviNimi,Jarvi_Id,KoordLat,KoordLong"})}
    rows = _odata("JaatJaanlahto", {"$filter": f"Arvo ge datetime'{FIRST}-09-01T00:00:00' and Lippu_id eq 29", "$select": "Paikka_Id,Arvo"})
    obs = {}
    for r in rows:
        d = date.fromisoformat(r["Arvo"][:10])
        s = season_of(d)
        if date(s, 10, 15) <= d <= date(s + 1, 2, 28) and s <= HOLDOUT:
            key = (r["Paikka_Id"], s)
            obs[key] = min(obs.get(key, d), d)
    counts: dict[int, int] = {}
    for sid, _ in obs:
        counts[sid] = counts.get(sid, 0) + 1
    keep = {sid for sid, n in counts.items() if n >= MIN_ANY_SEASONS and sid in sites}
    return sites, {k: v for k, v in obs.items() if k[0] in keep}


def lake_meta(ids):
    out = {}
    ids = sorted({i for i in ids if i})
    for i in range(0, len(ids), 20):
        f = " or ".join(f"Jarvi_Id eq {j}" for j in ids[i : i + 20])
        body, _ = http_get(f"{LAKE_API}?{urllib.parse.urlencode({'$filter': f, '$select': 'Jarvi_Id,Nimi,Vesiala,SyvyysKeski'}, quote_via=urllib.parse.quote)}")
        for r in json.loads(body)["value"]:
            out[r["Jarvi_Id"]] = r
    return out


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
            return [(k, None if math.isnan(v) else v) for k, v in sorted(best[1].items())]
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
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=ROOT / "validation" / ".cache" / "freezeup-temps.json")
    args = ap.parse_args()

    sites, obs = fetch_observations()
    print(f"{len(obs)} observed site-winters at {len({k[0] for k in obs})} sites", file=sys.stderr)

    cache = json.loads(args.cache.read_text()) if args.cache.exists() else {}
    missing = [k for k in obs if f"{k[0]}|{k[1]}" not in cache]

    def fetch(key):
        m = sites[key[0]]
        try:
            return key, fetch_temps(parse_dms(m["KoordLat"]), parse_dms(m["KoordLong"]), key[1])
        except Exception:
            return key, None

    if missing:
        print(f"fetching temperatures for {len(missing)} winters", file=sys.stderr)
        with ThreadPoolExecutor(4) as pool:
            for key, ser in pool.map(fetch, missing):
                cache[f"{key[0]}|{key[1]}"] = ser
        args.cache.parent.mkdir(parents=True, exist_ok=True)
        args.cache.write_text(json.dumps(cache))

    series = {}
    for k in obs:
        raw = cache.get(f"{k[0]}|{k[1]}")
        if raw:
            series[k] = [(date.fromisoformat(d), t) for d, t in raw]
    keys = sorted(k for k in obs if k in series)
    train = [k for k in keys if k[1] < HOLDOUT]
    test = [k for k in keys if k[1] == HOLDOUT]
    O = {k: (obs[k] - date(k[1], 9, 1)).days for k in keys}
    P = {(k, b): predict_grid(series[k], b, k[1]) for k in keys for b in GRID_B}

    def best(ks, bs=GRID_B):
        """(b, K index) with the lowest mean absolute error on ks."""
        out = None
        for b in bs:
            m = np.abs(np.array([P[(k, b)] for k in ks]) - np.array([O[k] for k in ks])[:, None]).mean(0)
            i = int(m.argmin())
            if out is None or m[i] < out[0]:
                out = (m[i], b, i)
        return out[1], out[2]

    err = lambda k, b, ki: int(P[(k, b)][ki]) - O[k] if P[(k, b)][ki] < 9999 else None  # noqa: E731

    meta = lake_meta([s.get("Jarvi_Id") for s in sites.values()] + [c["lake"] for c in LAKES.values() if c and c.get("lake")])
    depth = {sid: (meta.get(sites[sid].get("Jarvi_Id")) or {}).get("SyvyysKeski") for sid in {k[0] for k in train}}
    site_ids = sorted({k[0] for k in train})
    depth_sites = [s for s in site_ids if depth.get(s)]

    # Baseline: typical date for the site, leave-one-winter-out.
    clim = []
    for k in train:
        others = [O[j] for j in train if j[0] == k[0] and j != k]
        clim.append(round(st.median(others)) - O[k] if others else None)

    # Site calibrations, leave-one-winter-out.
    site_scores, site_params = {}, {}
    for sid in site_ids:
        ks = [k for k in train if k[0] == sid]
        if len(ks) < MIN_SITE_SEASONS:
            continue
        e = []
        for k in ks:
            b, ki = best([j for j in ks if j != k])
            e.append(err(k, b, ki))
        site_scores[sid] = score(e)
        b, ki = best(ks)
        site_params[sid] = {"b": b, "K": int(GRID_K[ki])}

    # Depth calibration and the single "general" one, leave-one-SITE-out.
    def fit_depth(sids):
        b, _ = best([k for k in train if k[0] in sids])
        ks = {s: int(GRID_K[best([k for k in train if k[0] == s], [b])[1]]) for s in sids}
        X = np.array([[1, depth[s]] for s in sids])
        y = np.array([ks[s] for s in sids])
        coef, *_ = np.linalg.lstsq(X, y, rcond=None)
        return b, coef

    gen_e, dep_e = [], []
    for hold in depth_sites:
        rest = [s for s in depth_sites if s != hold]
        tr = [k for k in train if k[0] in rest]
        te = [k for k in train if k[0] == hold]
        b, ki = best(tr)
        gen_e += [err(k, b, ki) for k in te]
        b, coef = fit_depth(rest)
        kd = float(coef[0] + coef[1] * depth[hold])
        ki = int(np.clip(round(kd / 5), 0, len(GRID_K) - 1))
        dep_e += [err(k, b, ki) for k in te]
    general_score, depth_score = score(gen_e), score(dep_e)
    depth_b, depth_coef = fit_depth(depth_sites)

    # Parameters per app lake.
    lakes_out = {}
    for lake_id, cfg in LAKES.items():
        if cfg is None:
            lakes_out[lake_id] = None
        elif cfg.get("site") and cfg["site"] in site_params:
            sid = cfg["site"]
            lakes_out[lake_id] = {**site_params[sid], "calibration": "site", "site": sid, "siteName": sites[sid]["Nimi"].strip(),
                                  "error": {k: site_scores[sid][k] for k in ("n", "mae", "within3", "within7", "p10", "p90")}}
        else:
            d = (meta.get(cfg["lake"]) or {}).get("SyvyysKeski")
            K = int(round(float(depth_coef[0] + depth_coef[1] * d) / 5) * 5)
            lakes_out[lake_id] = {"b": depth_b, "K": K, "calibration": "depth", "meanDepthM": round(d, 1),
                                  "error": {k: depth_score[k] for k in ("n", "mae", "within3", "within7", "p10", "p90")}}

    # Held-out winter at the calibrating sites of the app lakes, and at every site.
    holdout = []
    for k in test:
        sid = k[0]
        if sid in site_params:
            p, how = site_params[sid], "site"
        elif depth.get(sid) or (meta.get(sites[sid].get("Jarvi_Id")) or {}).get("SyvyysKeski"):
            dd = depth.get(sid) or meta[sites[sid]["Jarvi_Id"]]["SyvyysKeski"]
            p, how = {"b": depth_b, "K": float(depth_coef[0] + depth_coef[1] * dd)}, "depth"
        else:
            continue
        pred = predict(series[k], p["b"], p["K"])
        holdout.append({"site": sid, "name": sites[sid]["Nimi"].strip(), "observed": obs[k].isoformat(),
                        "model": pred.isoformat() if pred else None, "error": (pred - obs[k]).days if pred else None, "calibration": how})

    (ROOT / "web" / "data" / "freezeup-model.json").write_text(
        json.dumps({
            "generated": date.today().isoformat(),
            "method": "docs/freezeup-model.md",
            "reference": "SYKE JaatJaanlahto code 29 (whole view frozen)",
            "trainingWinters": f"{FIRST}-{HOLDOUT - 1}",
            "depthModel": {"b": depth_b, "k0": round(float(depth_coef[0]), 1), "k1": round(float(depth_coef[1]), 2)},
            "lakes": lakes_out,
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    vectors = []
    for k in [k for k in keys if k[0] == 322][-3:]:
        p = site_params[322]
        pr = predict(series[k], p["b"], p["K"])
        vectors.append({"b": p["b"], "K": p["K"], "daily": [{"date": d.isoformat(), "t": t} for d, t in series[k]], "expected": pr.isoformat() if pr else None})
    (ROOT / "test" / "fixtures").mkdir(parents=True, exist_ok=True)
    (ROOT / "test" / "fixtures" / "freezeup-vectors.json").write_text(json.dumps(vectors) + "\n", encoding="utf-8")

    write_report(len(train), len(site_ids), score(clim), general_score, depth_score, depth_b, depth_coef,
                 site_scores, site_params, sites, lakes_out, holdout)
    print(json.dumps({"general": general_score, "depth": depth_score, "lakes": lakes_out}, indent=1, default=str))


def write_report(n_train, n_sites, clim, general, dep, depth_b, coef, site_scores, site_params, sites, lakes, holdout):
    pct = lambda x: "—" if x is None else f"{round(x * 100)}%"  # noqa: E731
    name = lambda sid: sites[sid]["Nimi"].strip()  # noqa: E731
    L = ["# Freeze-up from air temperature", ""]
    L.append(
        f"Generated by `python3 validation/freezeup_calibration.py` on {date.today().isoformat()}. "
        f"Calibrated on {n_train} observed winters ({FIRST}–{HOLDOUT - 1}) at {n_sites} SYKE observer sites across Finland "
        f"(sites with at least {MIN_ANY_SEASONS} winters); winter {HOLDOUT}–{str(HOLDOUT + 1)[2:]} is held out as a test."
    )
    L += ["", "## How it works", ""]
    L.append(
        "From 15 September the model adds up each day's mean air temperature minus a base `b`. When that running sum "
        "stops rising, the lake is losing heat. Once it has lost `K` degree-days since then, the model calls the lake "
        "frozen over (whole view frozen, as SYKE observers record it). Each day uses only temperatures up to that day."
    )
    L += ["", "Lakes with their own observer record of at least "
          f"{MIN_SITE_SEASONS} winters get their own `b` and `K`. Other lakes use the depth calibration: `b` = {depth_b} and "
          f"`K` = {coef[0]:.0f} + {coef[1]:.1f} × mean depth (m), from SYKE's lake register. Deeper lakes store more heat and freeze later."]
    L += ["", "## Accuracy", "", "| Approach | How it is scored | Winters | Mean error (days) | Within ±7 days |", "| --- | --- | --- | --- | --- |"]
    L.append(f"| Typical date for the site (baseline) | leave one winter out | {clim['n']} | {clim['mae']} | {pct(clim['within7'])} |")
    L.append(f"| One calibration for all lakes | leave one lake out | {general['n']} | {general['mae']} | {pct(general['within7'])} |")
    L.append(f"| **Depth calibration** | leave one lake out | {dep['n']} | {dep['mae']} | {pct(dep['within7'])} |")
    allsite = [s for s in site_scores.values()]
    mae = st.mean(s["mae"] for s in allsite)
    L.append(f"| **Own site calibration** (mean over {len(allsite)} sites) | leave one winter out | {sum(s['n'] for s in allsite)} | {mae:.1f} | — |")
    L += ["", "The app's lakes:", "", "| Lake | Calibration | b | K | Mean error (days) | Within ±7 days |", "| --- | --- | --- | --- | --- | --- |"]
    for lake_id, p in lakes.items():
        if not p:
            L.append(f"| {lake_id} | not calibrated (small, shallow lake) | | | | |")
            continue
        how = f"site: {p['siteName']}" if p["calibration"] == "site" else f"depth ({p['meanDepthM']} m)"
        L.append(f"| {lake_id} | {how} | {p['b']} | {p['K']} | {p['error']['mae']} | {pct(p['error']['within7'])} |")
    L += ["", f"## Held-out winter {HOLDOUT}–{str(HOLDOUT + 1)[2:]}", ""]
    he = [h["error"] for h in holdout if h["error"] is not None]
    if he:
        L.append(f"{len(holdout)} sites; mean error {st.mean(abs(x) for x in he):.1f} days, within ±7 days at {sum(abs(x) <= 7 for x in he)} of {len(holdout)}.")
        L += ["", "| Site | Observed frozen | Model | Error (days) | Calibration |", "| --- | --- | --- | --- | --- |"]
        for h in sorted(holdout, key=lambda h: h["name"]):
            L.append(f"| {h['name']} | {h['observed']} | {h['model'] or '—'} | {h['error'] if h['error'] is not None else '—'} | {h['calibration']} |")
    L += ["", "## Tested and rejected", ""]
    L.append("- **Water temperature** (July–August, September, 1–15 November) at Näsijärvi and Längelmävesi, 20–27 winters: model error barely correlates with it (|r| ≤ 0.22) and a November correction made leave-one-out errors worse (6.6 → 7.1 and 3.2 → 3.6 days). The running air-temperature sum already captures warm autumns.")
    L.append("- **Lake area**: leave-one-lake-out error 9.4 days against 9.7 without it and 8.6 with depth; adds nothing once depth is known.")
    L.append("- **Wind** (a lake freezes over on the first calm day after enough cooling; calm threshold fitted per site): 607 winters at 33 sites, leave-one-winter-out error 7.7 days against 7.2 without wind. Calm nights rather than calm days might matter, but only daily means were tested.")
    L += ["", "## Caveats", ""]
    L.append("- Observers record when the whole view from their shore site is frozen, not the whole lake.")
    L.append("- Small, shallow lakes freeze much earlier; the model is not used for them.")
    L.append("- A modelled freeze-up is an estimate, never an observation, and says nothing about whether the ice holds.")
    (ROOT / "docs" / "freezeup-model.md").write_text("\n".join(L) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
