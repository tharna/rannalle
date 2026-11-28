"""SYKE hydrology OData API: ice-thickness stations and readings."""
from __future__ import annotations

import json
import re
import urllib.parse
from datetime import date

from .common import haversine_km, http_get, parse_dms

ODATA = "https://rajapinnat.ymparisto.fi/api/Hydrologiarajapinta/1.1/odata"

# Lippu_Id codes in Jaanpaksuus (from the OData Lippu table).
FLAGS = {37: "snow", 38: "waterLevel", 41: "total", 43: "weak", 112: "slush", 113: "clearIce", 114: "waterLayer"}


def _odata(path: str, params: dict) -> list[dict]:
    rows: list[dict] = []
    url = f"{ODATA}/{path}?{urllib.parse.urlencode(params, quote_via=urllib.parse.quote)}"
    while url:
        body, _ = http_get(url)
        data = json.loads(body)
        rows.extend(data.get("value", []))
        url = data.get("odata.nextLink")
    return rows


def active_ice_stations() -> list[dict]:
    rows = _odata(
        "Paikka",
        {
            "$filter": "Suure_Id eq 9 and Tila_Id eq 1",
            "$select": "Paikka_Id,Nimi,JarviNimi,KuntaNimi,KoordLat,KoordLong",
        },
    )
    out = []
    for p in rows:
        lat, lon = parse_dms(p.get("KoordLat")), parse_dms(p.get("KoordLong"))
        if lat == lat and lon == lon:  # not NaN
            out.append(
                {
                    "id": p["Paikka_Id"],
                    "name": p["Nimi"].strip(),
                    "lake": re.sub(r"\s*\(.*$", "", p.get("JarviNimi") or "").strip(),
                    "municipality": p.get("KuntaNimi"),
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                }
            )
    return out


def nearest(stations: list[dict], lat: float, lon: float, n: int = 2) -> list[dict]:
    ranked = sorted(
        ({**s, "distanceKm": round(haversine_km(lat, lon, s["lat"], s["lon"]), 1)} for s in stations),
        key=lambda s: s["distanceKm"],
    )
    return ranked[:n]


def readings(station_id: int, start: date, end: date) -> list[dict]:
    """Readings grouped by date, newest first: [{date, total, snow, slush, clearIce, weak, ...}]."""
    rows = _odata(
        "Jaanpaksuus",
        {
            "$filter": (
                f"Paikka_Id eq {int(station_id)} and Aika ge datetime'{start.isoformat()}T00:00:00'"
                f" and Aika le datetime'{end.isoformat()}T23:59:59'"
            ),
            "$orderby": "Aika desc",
        },
    )
    by_date: dict[str, dict] = {}
    for row in rows:
        d = row["Aika"][:10]
        entry = by_date.setdefault(d, {"date": d})
        key = FLAGS.get(row["Lippu_Id"])
        if key:
            entry[key] = True if key == "weak" else row["Arvo"]
    return sorted(by_date.values(), key=lambda r: r["date"], reverse=True)


def active_water_temperature_sites() -> list[dict]:
    """Active SYKE surface water temperature sites (Suure_Id 11)."""
    rows = _odata(
        "Paikka",
        {"$filter": "Suure_Id eq 11 and Tila_Id eq 1", "$select": "Paikka_Id,Nimi,JarviNimi,KoordLat,KoordLong"},
    )
    out = []
    for p in rows:
        lat, lon = parse_dms(p.get("KoordLat")), parse_dms(p.get("KoordLong"))
        if lat == lat and lon == lon:
            out.append(
                {
                    "id": p["Paikka_Id"],
                    "name": p["Nimi"].strip(),
                    "lake": re.sub(r"\s*\(.*$", "", p.get("JarviNimi") or "").strip(),
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                }
            )
    return out


def water_temperatures(site_id: int, start: date, end: date) -> list[dict]:
    """Daily surface water temperature [{date, t}], oldest first."""
    rows = _odata(
        "LampoPintavesi",
        {
            "$filter": (
                f"Paikka_Id eq {int(site_id)} and Aika ge datetime'{start.isoformat()}T00:00:00'"
                f" and Aika le datetime'{end.isoformat()}T23:59:59'"
            ),
            "$orderby": "Aika asc",
            "$select": "Aika,Arvo",
        },
    )
    out = []
    for r in rows:
        try:
            out.append({"date": r["Aika"][:10], "t": round(float(r["Arvo"]), 1)})
        except (TypeError, ValueError):
            continue
    return out


# JaatJaanlahto event codes (Lippu_id) from SYKE observers.
OBSERVER_EVENTS = {29: "frozen", 30: "frozen-permanent", 27: "ice-gone-open-water", 28: "ice-gone"}


def active_observer_sites() -> list[dict]:
    """Active freeze-up / break-up observer sites (Suure_Id 10)."""
    rows = _odata(
        "Paikka",
        {"$filter": "Suure_Id eq 10 and Tila_Id eq 1", "$select": "Paikka_Id,Nimi,JarviNimi,KoordLat,KoordLong"},
    )
    out = []
    for p in rows:
        lat, lon = parse_dms(p.get("KoordLat")), parse_dms(p.get("KoordLong"))
        if lat == lat and lon == lon:
            out.append(
                {
                    "id": p["Paikka_Id"],
                    "name": p["Nimi"].strip(),
                    "lake": re.sub(r"\s*\(.*$", "", p.get("JarviNimi") or "").strip(),
                    "lat": round(lat, 5),
                    "lon": round(lon, 5),
                }
            )
    return out


def observer_events(site_id: int, start: date, end: date) -> list[dict]:
    """[{date, event}] for one observer site, oldest first."""
    rows = _odata(
        "JaatJaanlahto",
        {
            "$filter": (
                f"Paikka_Id eq {int(site_id)} and Arvo ge datetime'{start.isoformat()}T00:00:00'"
                f" and Arvo le datetime'{end.isoformat()}T23:59:59'"
            )
        },
    )
    out = [{"date": r["Arvo"][:10], "event": OBSERVER_EVENTS[r["Lippu_id"]]} for r in rows if r.get("Lippu_id") in OBSERVER_EVENTS]
    return sorted(out, key=lambda e: e["date"])
