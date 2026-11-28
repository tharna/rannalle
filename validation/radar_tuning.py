"""Tune the Sentinel-1 ice signal rule on all pilot lakes, winter 2025-26.

For every lake with radar passes and an observed freeze-up date, try a grid
of (CORR_MIN, FRAC_MIN) thresholds and score:

- freeze-up error: first "signal" date (after the rule's two-in-a-row /
  VH-share test) minus the observed frozen date
- false signals: share of passes with a signal while the lake was observed
  open (before observed freeze-up minus 3 days, or after observed ice-gone
  plus 3 days)
- missed ice: share of passes without a signal while the lake was observed
  frozen (observed freeze-up plus 7 days to ice-gone minus 7 days)

Reference dates come from SYKE observer sites on the lake (in the season
file), else the static proxy sites in reference-2025-26.json.

Run: python validation/radar_tuning.py  (writes docs/radar-tuning.md)
"""
from __future__ import annotations

import json
import statistics
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEASON = ROOT / "web" / "data" / "seasons" / "2025-26"
REF = json.loads((ROOT / "validation" / "reference-2025-26.json").read_text())
LAKES = json.loads((ROOT / "web" / "data" / "lakes.json").read_text())["lakes"]

CORRS = [0.30, 0.35, 0.40, 0.45, 0.50, 0.55, 0.60]
FRACS = [0.40, 0.50, 0.60, 0.70, 0.80, 1.01]  # 1.01 = VH test off
CURRENT = (0.45, 0.60)


def d(s: str) -> date:
    return date.fromisoformat(s)


def reference(lake_id: str, file: dict) -> dict | None:
    frozen, gone = [], []
    for o in file.get("observers") or []:
        if not o.get("onLake"):
            continue
        if o["event"] in ("frozen", "frozen-permanent"):
            frozen.append(o["date"])
        if o["event"] in ("ice-gone", "ice-gone-open-water"):
            gone.append(o["date"])
    source = "own observer site"
    if not frozen:
        near = [o for o in file.get("observers") or [] if not o.get("onLake")]
        frozen = [o["date"] for o in near if o["event"] in ("frozen", "frozen-permanent")]
        gone = [o["date"] for o in near if o["event"] in ("ice-gone", "ice-gone-open-water")]
        if frozen:
            site = next(o for o in near if o["date"] == min(frozen))
            source = f"nearby site ({site['site']}, {site['distanceKm']:.0f} km)"
    if not frozen:
        ids = REF["proxy"].get(lake_id, [])
        sites = [s for s in REF["sites"] if s["id"] in ids]
        frozen = [s["frozen"] for s in sites if s.get("frozen")]
        gone = [s["iceGone"] for s in sites if s.get("iceGone")]
        source = "proxy site"
    if not frozen:
        return None
    return {"frozen": d(min(frozen)), "iceGone": d(max(gone)) if gone else None, "source": source}


def signals(passes: list[dict], corr_min: float, frac_min: float) -> list[tuple[date, bool]]:
    out, last = [], None
    for p in passes:
        c, f = p.get("corr"), p.get("fracVh3")
        sig = bool((c is not None and c >= corr_min and last is not None and last >= corr_min) or (f is not None and f >= frac_min))
        if c is not None:
            last = c
        out.append((d(p["date"]), sig))
    return out


def score(sig: list[tuple[date, bool]], ref: dict) -> dict:
    fz, gone = ref["frozen"], ref["iceGone"]
    # first signal that starts a run lasting into winter: first signal on or
    # after 1 Nov (earlier ones are autumn noise and counted as false signals)
    first = next((t for t, s in sig if s and t >= date(t.year if t.month >= 9 else t.year - 1, 11, 1)), None)
    open_p = [s for t, s in sig if t < fz - timedelta(days=3) or (gone and t > gone + timedelta(days=3))]
    ice_p = [s for t, s in sig if t >= fz + timedelta(days=7) and (not gone or t <= gone - timedelta(days=7))]
    return {
        "err": (first - fz).days if first else None,
        "false": sum(open_p) / len(open_p) if open_p else None,
        "missed": 1 - sum(ice_p) / len(ice_p) if ice_p else None,
        "nOpen": len(open_p),
        "nIce": len(ice_p),
    }


def main() -> None:
    rows = []
    for lake in LAKES:
        f = SEASON / f"{lake['id']}.json"
        if not f.exists():
            continue
        file = json.loads(f.read_text())
        passes = sorted((p for p in file.get("radar") or [] if p.get("date")), key=lambda p: p.get("datetime") or p["date"])
        ref = reference(lake["id"], file)
        if not passes or not ref:
            rows.append((lake, None, ref, len(passes)))
            continue
        grid = {(c, fr): score(signals(passes, c, fr), ref) for c in CORRS for fr in FRACS}
        rows.append((lake, grid, ref, len(passes)))

    scored = [r for r in rows if r[1]]
    combos = []
    for c in CORRS:
        for fr in FRACS:
            errs = [abs(r[1][(c, fr)]["err"]) for r in scored if r[1][(c, fr)]["err"] is not None]
            miss_lakes = sum(1 for r in scored if r[1][(c, fr)]["err"] is None)
            false = [r[1][(c, fr)]["false"] for r in scored if r[1][(c, fr)]["false"] is not None]
            missed = [r[1][(c, fr)]["missed"] for r in scored if r[1][(c, fr)]["missed"] is not None]
            within7 = sum(1 for e in errs if e <= 7)
            combos.append({
                "c": c, "f": fr,
                "mae": statistics.mean(errs) if errs else None,
                "within7": within7, "noSignal": miss_lakes,
                "false": statistics.mean(false) if false else None,
                "missed": statistics.mean(missed) if missed else None,
            })

    def key(x):
        # few false signals first (the app must not claim ice on open water),
        # then freeze-up error, then missed ice
        return ((x["false"] or 0) > 0.05, x["noSignal"], x["mae"] if x["mae"] is not None else 99, x["missed"] or 0)

    combos.sort(key=key)
    best = combos[0]
    cur = next(x for x in combos if (x["c"], x["f"]) == CURRENT)

    def fmt(v, pct=False):
        if v is None:
            return "—"
        return f"{v * 100:.0f}%" if pct else f"{v:+d}" if isinstance(v, int) else f"{v:.1f}"

    L = ["# Radar ice signal: tuning on all pilot lakes, winter 2025–26", "",
         "Generated by `validation/radar_tuning.py`. The rule: signal when VV pattern",
         "correlation ≥ CORR_MIN on two passes in a row, or when the share of pixels",
         "with VH ≥ 3 dB over the autumn baseline ≥ FRAC_MIN.", "",
         "Scores per threshold pair, averaged over lakes:", "",
         "- **Freeze-up error**: first signal from 1 Nov on, minus the observed frozen date",
         "- **False signals**: share of passes with a signal while the lake was observed open",
         "  (before freeze-up − 3 days, after ice-gone + 3 days)",
         "- **Missed ice**: share of passes without a signal while the lake was observed",
         "  frozen (freeze-up + 7 days to ice-gone − 7 days)", "",
         "## Per lake, current thresholds (CORR_MIN 0.45, FRAC_MIN 0.6)", "",
         "| Lake | Reference | Observed frozen | Passes | First signal error (days) | False signals | Missed ice |",
         "| --- | --- | --- | --- | --- | --- | --- |"]
    for lake, grid, ref, n in rows:
        if not grid:
            why = "no radar passes" if not n else "no reference date"
            L.append(f"| {lake['name']} | {ref['source'] if ref else '—'} | {ref['frozen'] if ref else '—'} | {n} | {why} | — | — |")
            continue
        s = grid[CURRENT]
        L.append(f"| {lake['name']} | {ref['source']} | {ref['frozen']} | {n} | {fmt(s['err'])} | {fmt(s['false'], True)} | {fmt(s['missed'], True)} |")
    L += ["", "## Threshold pairs, best first", "",
          "Sorted by: false signals ≤ 5%, every lake gets a signal, freeze-up error, missed ice.", "",
          "| CORR_MIN | FRAC_MIN | Freeze-up MAE (days) | Within ±7 | Lakes with no signal | False signals | Missed ice |",
          "| --- | --- | --- | --- | --- | --- | --- |"]
    for x in combos[:12]:
        mark = " (current)" if x is cur else ""
        fr = "off" if x["f"] > 1 else f"{x['f']:.2f}"
        L.append(f"| {x['c']:.2f}{mark} | {fr} | {fmt(x['mae'])} | {x['within7']} of {len(scored) - x['noSignal']} | {x['noSignal']} | {fmt(x['false'], True)} | {fmt(x['missed'], True)} |")
    if cur not in combos[:12]:
        fr = f"{cur['f']:.2f}"
        L.append(f"| {cur['c']:.2f} (current) | {fr} | {fmt(cur['mae'])} | {cur['within7']} of {len(scored) - cur['noSignal']} | {cur['noSignal']} | {fmt(cur['false'], True)} | {fmt(cur['missed'], True)} |")
    best_f = "off" if best["f"] > 1 else f"{best['f']:.2f}"
    L += ["", f"Best pair: CORR_MIN {best['c']:.2f}, FRAC_MIN {best_f}.", ""]
    out = ROOT / "docs" / "radar-tuning.md"
    out.write_text("\n".join(L))
    print("\n".join(L))


if __name__ == "__main__":
    main()
