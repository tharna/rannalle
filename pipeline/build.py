"""Build per-lake season files for the web app.

    python -m pipeline.build                      # current season, up to today
    python -m pipeline.build --season 2025-26     # a whole past season (backfill)

Writes web/data/seasons/<season>/<lake id>.json and updates
web/data/seasons/index.json. Each file holds raw, dated values with their
source; the app derives status, timeline and estimates from them
(web/js/ice-logic.js), so the same files serve any "as of" date.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from . import fmi, jarviwiki, sentinel1, sentinel2, syke_hydro, syke_ice
from .common import date_range, season_bounds, season_of

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "web" / "data"
SCHEMA = 1
WATER_MAX_KM = 40  # show a water temperature site only if it is this close
OBSERVER_MAX_KM = 30  # observer freeze-up / break-up sites within this distance


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def build(season: str, until: date, out_dir: Path, workers: int = 4, s1_cache: Path | None = None, radar_lakes: set | None = None) -> dict:
    masks = json.loads((DATA / "lakes.json").read_text(encoding="utf-8"))
    lakes = masks["lakes"]
    grids = masks.get("grids") or {"tampere": masks["grid"]}
    region_of = lambda lake: lake.get("region", "tampere")  # noqa: E731
    start, end = season_bounds(season)
    end = min(end, until)
    if end < start:
        raise SystemExit(f"Season {season} has not started by {until}")
    days = date_range(start, end)
    log(f"Season {season}: {start} – {end} ({len(days)} days), {len(lakes)} lakes")

    # Satellite: one region image per day, counted per lake.
    sat_fetched = now_iso()
    # One WMS image per map region per day, counted per lake.
    sat = {}
    for region_id, grid in grids.items():
        members = [l for l in lakes if region_of(l) == region_id]
        if members:
            sat.update(syke_ice.lake_days(grid, members, days, workers=workers))
    failed_days = {d["date"] for series in sat.values() for d in series if "error" in d}
    log(f"Satellite: {len(days) - len(failed_days)}/{len(days)} days fetched")
    if len(failed_days) > len(days) / 2:
        # Better to keep yesterday's site than to publish a mostly empty one.
        raise SystemExit(f"Satellite fetch failed for {len(failed_days)} of {len(days)} days; not publishing")

    # Stations: active list once, then readings for each lake's nearest two.
    st_fetched, st_error, stations = now_iso(), None, []
    try:
        stations = syke_hydro.active_ice_stations()
    except Exception as err:
        st_error = str(err)
        log(f"Stations failed: {err}")
    readings_cache: dict[int, list] = {}

    # Radar: incremental per lake; state lives next to the lake files and is
    # published with the site, so the next run can pick it up from there.
    # Ice reports from Järvi-meriwiki: one nationwide query, split per lake.
    jw_fetched, jw_error, jw_reports = now_iso(), None, []
    try:
        jw_reports = jarviwiki.season_reports(start, end)
        log(f"Järvi-meriwiki: {len(jw_reports)} ice reports with coordinates")
    except Exception as err:
        jw_error = str(err)
        log(f"Järvi-meriwiki failed: {err}")

    # Surface water temperature sites (SYKE), and whether the season is live
    # (forecasts only make sense for the current season).
    wt_fetched, wt_error, wt_sites = now_iso(), None, []
    try:
        wt_sites = syke_hydro.active_water_temperature_sites()
    except Exception as err:
        wt_error = str(err)
        log(f"Water temperature sites failed: {err}")
    live = end >= date.today() - timedelta(days=1)

    # SYKE observer freeze-up / break-up records near each lake.
    ob_fetched, ob_error, ob_sites = now_iso(), None, []
    try:
        ob_sites = syke_hydro.active_observer_sites()
    except Exception as err:
        ob_error = str(err)
        log(f"Observer sites failed: {err}")
    ob_cache: dict[int, list] = {}

    s1 = sentinel1.CdseClient()
    season_open = until < season_bounds(season)[1]
    pages = os.environ.get("PAGES_BASE_URL", "").rstrip("/")
    if not s1.configured:
        log("Radar skipped: CDSE_CLIENT_ID / CDSE_CLIENT_SECRET not set")

    summary = {"season": season, "start": start.isoformat(), "end": end.isoformat(), "lakes": []}
    lake_dir = out_dir / "seasons" / season
    lake_dir.mkdir(parents=True, exist_ok=True)

    for lake in lakes:
        lat, lon = lake["center"]
        near = []
        if stations:
            for s in syke_hydro.nearest(stations, lat, lon, 2):
                if s["id"] not in readings_cache:
                    try:
                        readings_cache[s["id"]] = syke_hydro.readings(s["id"], start, end)
                    except Exception as err:
                        log(f"Readings for station {s['id']} failed: {err}")
                        readings_cache[s["id"]] = None
                near.append({**s, "readings": readings_cache[s["id"]]})

        w_fetched, w_error, weather = now_iso(), None, None
        try:
            weather = fmi.daily_temps(lat, lon, start, min(end, date.today() - timedelta(days=1)))
        except Exception as err:
            w_error = str(err)
            log(f"FMI for {lake['id']} failed: {err}")

        s_fetched, s_error, snow = now_iso(), None, None
        try:
            snow = fmi.daily_snow(lat, lon, start, min(end, date.today() - timedelta(days=1)))
        except Exception as err:
            s_error = str(err)
            log(f"FMI snow for {lake['id']} failed: {err}")

        # Nearest active water temperature site within WATER_MAX_KM.
        water = None
        near_wt = syke_hydro.nearest(wt_sites, lat, lon, 1) if wt_sites else []
        if near_wt and near_wt[0]["distanceKm"] <= WATER_MAX_KM:
            site = near_wt[0]
            try:
                water = {**site, "daily": syke_hydro.water_temperatures(site["id"], start, end)}
            except Exception as err:
                wt_error = str(err)
                log(f"Water temperature for {lake['id']} failed: {err}")

        observers = []
        for site in syke_hydro.nearest(ob_sites, lat, lon, 5) if ob_sites else []:
            if site["distanceKm"] > OBSERVER_MAX_KM:
                continue
            if site["id"] not in ob_cache:
                try:
                    ob_cache[site["id"]] = syke_hydro.observer_events(site["id"], start, end)
                except Exception as err:
                    ob_error = str(err)
                    ob_cache[site["id"]] = []
            on_lake = bool(site["lake"]) and lake["name"].lower().startswith(site["lake"].lower().split(" ")[0])
            for ev in ob_cache[site["id"]]:
                observers.append({**ev, "site": site["name"], "lake": site["lake"], "distanceKm": site["distanceKm"], "onLake": on_lake})

        forecast, f_error = None, None
        if live:
            try:
                forecast = fmi.forecast_daily(lat, lon)
            except Exception as err:
                f_error = str(err)
                log(f"Forecast for {lake['id']} failed: {err}")

        radar, r_error, r_fetched = None, None, now_iso()
        if not lake["runs"]:
            r_error = "Lake is not in the satellite lake mask"
        elif not s1.configured:
            r_error = "CDSE credentials not configured"
        elif radar_lakes is not None and lake["id"] not in radar_lakes:
            r_error = "Radar not computed for this lake in this run"
        else:
            local = lake_dir / "radar" / f"{lake['id']}.json"
            remote = f"{pages}/data/seasons/{season}/radar/{lake['id']}.json" if pages else None
            old = sentinel1.load_state(local, remote)
            try:
                radar = sentinel1.update_lake(s1, lake, grids[region_of(lake)], start, end, old, s1_cache, log)
            except Exception as err:
                r_error = str(err)
                log(f"Radar for {lake['id']} failed: {err}")
                radar = old
            if radar and season_open:
                local.parent.mkdir(parents=True, exist_ok=True)
                local.write_text(json.dumps({"lakeId": lake["id"], "season": season, "updated": now_iso(), **radar}, separators=(",", ":")) + "\n", encoding="utf-8")

        s2_passes, s2_error, s2_fetched = [], None, now_iso()
        if not lake["runs"]:
            s2_error = "Lake is not in the satellite lake mask"
        elif not s1.configured:
            s2_error = "CDSE credentials not configured"
        else:
            prev = sentinel1.load_state(lake_dir / f"{lake['id']}.json", f"{pages}/data/seasons/{season}/{lake['id']}.json" if pages else None)
            old_s2 = (prev or {}).get("sentinel2") or []
            try:
                s2_passes = sentinel2.update_lake(s1, lake, grids[region_of(lake)], start, end, old_s2, s1_cache and s1_cache.parent / "s2", log)
            except Exception as err:
                s2_error = str(err)
                log(f"Sentinel-2 for {lake['id']} failed: {err}")
                s2_passes = old_s2

        doc = {
            "schema": SCHEMA,
            "lakeId": lake["id"],
            "season": season,
            "coverage": {"start": start.isoformat(), "end": end.isoformat()},
            "generated": now_iso(),
            "sources": {
                "satellite": {
                    "name": "SYKE VIIRS lake ice extent",
                    "layer": syke_ice.LAYER,
                    "url": syke_ice.WMS,
                    "fetched": sat_fetched,
                    "daysFailed": sorted(failed_days),
                    **({"note": "Lake is not in the product's lake mask"} if not lake["runs"] else {}),
                },
                "stations": {
                    "name": "SYKE hydrology API, ice thickness",
                    "url": syke_hydro.ODATA,
                    "fetched": st_fetched,
                    **({"error": st_error} if st_error else {}),
                },
                "radar": {
                    "name": "Copernicus Sentinel-1 GRD via CDSE Sentinel Hub (ice signal from pass-to-pass pattern correlation and VH rise)",
                    "url": sentinel1.SH,
                    "fetched": r_fetched,
                    "method": "docs/week2-radar.md",
                    **({"error": r_error} if r_error else {}),
                },
                "sentinel2": {
                    "name": "Copernicus Sentinel-2 L2A scene classification via CDSE Sentinel Hub (lake shares of clear, snow/ice and water pixels)",
                    "url": sentinel1.SH,
                    "fetched": s2_fetched,
                    "method": "docs/sentinel2-test-2025-26.md",
                    **({"error": s2_error} if s2_error else {}),
                },
                "reports": {
                    "name": "Järvi-meriwiki ice observations (SYKE), public and official observers",
                    "url": "https://www.jarviwiki.fi/",
                    "fetched": jw_fetched,
                    "licence": "CC BY 4.0",
                    "radiusKm": jarviwiki.RADIUS_KM,
                    **({"error": jw_error} if jw_error else {}),
                },
                "forecast": {
                    "name": "FMI open data, edited point forecast of air temperature (daily means of hourly values)",
                    "url": fmi.WFS,
                    "licence": "CC BY 4.0",
                    **({"error": f_error} if f_error else {}),
                },
                "observers": {
                    "name": "SYKE hydrology API, observer freeze-up and break-up records (JaatJaanlahto)",
                    "url": syke_hydro.ODATA,
                    "fetched": ob_fetched,
                    "maxDistanceKm": OBSERVER_MAX_KM,
                    **({"error": ob_error} if ob_error else {}),
                },
                "water": {
                    "name": "SYKE hydrology API, surface water temperature",
                    "url": syke_hydro.ODATA,
                    "fetched": wt_fetched,
                    "maxDistanceKm": WATER_MAX_KM,
                    **({"error": wt_error} if wt_error else {}),
                },
                "snow": {
                    "name": "FMI open data, daily snow depth on land (snow)",
                    "url": fmi.WFS,
                    "fetched": s_fetched,
                    "licence": "CC BY 4.0",
                    **({"error": s_error} if s_error else {}),
                },
                "weather": {
                    "name": "FMI open data, daily mean air temperature (tday)",
                    "url": fmi.WFS,
                    "fetched": w_fetched,
                    "licence": "CC BY 4.0",
                    **({"error": w_error} if w_error else {}),
                },
            },
            "satellite": sat.get(lake["id"], []),
            "stations": near,
            "weather": weather,
            "snow": snow,
            "forecast": forecast,
            "water": water,
            "observers": sorted(observers, key=lambda e: e["date"]),
            "reports": [
                {k: r[k] for k in ("date", "datetime", "site", "lake", "url", "category", "thicknessCm", "text_fi", "text_en", "observer", "distanceKm", "onLake")}
                for r in jarviwiki.reports_near(jw_reports, lake)
            ],
            "radar": [
                {k: p.get(k) for k in ("datetime", "date", "orbit", "corr", "fracVh3", "valid", "signal")}
                for p in (radar or {}).get("passes", [])
            ],
            "sentinel2": s2_passes,
        }
        path = lake_dir / f"{lake['id']}.json"
        path.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        summary["lakes"].append(lake_summary(lake, doc))
        log(f"Wrote {path}")

    update_index(out_dir, season, start, end)
    return summary


def lake_summary(lake: dict, doc: dict) -> dict:
    views = [
        d for d in doc["satellite"]
        if "error" not in d and d["total"] and (d["ice"] + d["open"]) / d["total"] >= 0.5
    ]
    latest = views[-1]["date"] if views else None
    readings = [r for s in doc["stations"] for r in (s["readings"] or []) if r.get("total") is not None]
    return {
        "id": lake["id"],
        "name": lake["name"],
        "satelliteDays": len(doc["satellite"]),
        "lastSatelliteView": latest,
        "lastStationReading": max((r["date"] for r in readings), default=None),
        "weatherDays": len(doc["weather"]["daily"]) if doc["weather"] else 0,
        "radarPasses": len(doc["radar"]),
        "sentinel2Views": sum(1 for p in doc.get("sentinel2") or [] if p["status"] != "cloud"),
        "lastRadarPass": doc["radar"][-1]["date"] if doc["radar"] else None,
        "lastRadarIce": max((p["date"] for p in doc["radar"] if p["signal"]), default=None),
        "reports": len(doc["reports"]),
        "reportsOnLake": sum(r["onLake"] for r in doc["reports"]),
    }


def update_index(out_dir: Path, season: str, start: date, end: date) -> None:
    path = out_dir / "seasons" / "index.json"
    index = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"seasons": []}
    index["seasons"] = [s for s in index["seasons"] if s["season"] != season]
    index["seasons"].append({"season": season, "start": start.isoformat(), "end": end.isoformat(), "generated": now_iso()})
    index["seasons"].sort(key=lambda s: s["season"])
    path.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")


def write_step_summary(summary: dict) -> None:
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    lines = [
        f"### Lake data, season {summary['season']} ({summary['start']} – {summary['end']})",
        "",
        "| Lake | Satellite days | Last satellite view | Last station reading | Weather days | Radar passes | Last radar pass | Last radar ice signal | Sentinel-2 views | Reports within 30 km (on lake) |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for l in summary["lakes"]:
        lines.append(
            f"| {l['name']} | {l['satelliteDays']} | {l['lastSatelliteView'] or '—'} | "
            f"{l['lastStationReading'] or '—'} | {l['weatherDays']} | {l['radarPasses']} | "
            f"{l['lastRadarPass'] or '—'} | {l['lastRadarIce'] or '—'} | {l['sentinel2Views']} | {l['reports']} ({l['reportsOnLake']}) |"
        )
    text = "\n".join(lines) + "\n"
    if target:
        with open(target, "a", encoding="utf-8") as fh:
            fh.write(text)
    else:
        print(text)


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--season", help="e.g. 2025-26; default: the season containing --until")
    p.add_argument("--until", type=date.fromisoformat, default=date.today(), help="last day (default today)")
    p.add_argument("--out", type=Path, default=DATA, help="data directory (default web/data)")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--s1-cache", type=Path, help="cache directory for Sentinel-1 images (backfills, local runs)")
    p.add_argument("--radar-lakes", help="comma-separated lake ids to compute radar for (default: all)")
    args = p.parse_args(argv)
    season = args.season or season_of(args.until)
    radar_lakes = set(args.radar_lakes.split(",")) if args.radar_lakes else None
    summary = build(season, args.until, args.out, args.workers, args.s1_cache, radar_lakes)
    write_step_summary(summary)


if __name__ == "__main__":
    main()
