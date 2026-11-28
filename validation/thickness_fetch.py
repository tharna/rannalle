"""Fetch earlier winters for the thickness calibration (validation/thickness_calibration.mjs).

For each pilot lake's nearest ice station (from the 2025-26 season file):
SYKE readings, FMI daily air temperature and snow depth, and SYKE observer
freeze-up / break-up records within 30 km, for winters 2023-24 and 2024-25.
Winter 2025-26 is read from the committed season files.

Run: python validation/thickness_fetch.py   (writes validation/.cache/thickness-winters.json)
"""
from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from pipeline import fmi, syke_hydro  # noqa: E402

CACHE = ROOT / "validation" / ".cache" / "thickness-winters.json"
WINTERS = (2023, 2024)
OBSERVER_KM = 30


def main() -> None:
    lakes = json.loads((ROOT / "web" / "data" / "lakes.json").read_text())["lakes"]
    obs_sites = syke_hydro.active_observer_sites()
    out = {}
    for y in WINTERS:
        season = f"{y}-{str(y + 1)[2:]}"
        start, end = date(y, 9, 1), date(y + 1, 4, 30)
        for lake in lakes:
            current = json.loads((ROOT / "web" / "data" / "seasons" / "2025-26" / f"{lake['id']}.json").read_text())
            station = current["stations"][0]
            lat, lon = lake["center"]
            weather = fmi.daily_temps(lat, lon, start, end)
            snow = fmi.daily_snow(lat, lon, start, end)
            observers = []
            for site in syke_hydro.nearest(obs_sites, lat, lon, 6):
                if site["distanceKm"] > OBSERVER_KM:
                    continue
                for ev in syke_hydro.observer_events(site["id"], start, end):
                    observers.append({**ev, "site": site["name"], "distanceKm": site["distanceKm"]})
            out[f"{season}/{lake['id']}"] = {
                "station": station["name"],
                "readings": syke_hydro.readings(station["id"], start, end),
                "weather": weather and weather["daily"],
                "snow": snow and snow["daily"],
                "observers": observers,
            }
            print(season, lake["id"], flush=True)
    CACHE.parent.mkdir(parents=True, exist_ok=True)
    CACHE.write_text(json.dumps(out))
    print(f"wrote {CACHE}")


if __name__ == "__main__":
    main()
