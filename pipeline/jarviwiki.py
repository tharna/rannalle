"""Ice reports from Järvi-meriwiki (SYKE's lake and sea wiki), via its
Semantic MediaWiki API. Text content is CC BY 4.0: cite Järvi-meriwiki and,
where possible, the observer.

Two queries per season: all ice observations in the date range (nationwide,
about 900 a winter), then coordinates for just the sites that appear. Each
pilot lake gets the reports within RADIUS_KM, marked onLake when the site's
lake name matches the pilot lake and it is close.
"""
from __future__ import annotations

import html
import json
import re
import urllib.parse
from datetime import date

from .common import haversine_km, http_get

API = "https://www.jarviwiki.fi/w/api.php"
RADIUS_KM = 30
ON_LAKE_MAX_KM = 25  # a same-named lake farther than this is another lake

OFFICIAL_SITE = "Ympäristöhallinnon havaintopaikka"

# ObsICE categories (DataJSON "cat"), as the wiki labels them.
CATEGORIES = {
    0: "no-ice",
    1: "freezing",
    2: "ice-cover-begins",
    3: "solid-ice",
    4: "break-up",
    5: "ice-free",
}


def _ask(query: str) -> dict:
    """All results of an SMW #ask query, following offsets."""
    out: dict = {}
    offset = 0
    while True:
        url = f"{API}?{urllib.parse.urlencode({'action': 'ask', 'query': f'{query}|offset={offset}', 'format': 'json'})}"
        body, _ = http_get(url, timeout=180)
        data = json.loads(body)
        if "error" in data:
            raise RuntimeError(f"Järvi-meriwiki ask failed: {data['error']}")
        out.update(data.get("query", {}).get("results") or {})
        offset = data.get("query-continue-offset")
        if not offset:
            return out


def parse_smw_date(raw: str) -> tuple[str, str | None]:
    """'1/2026/1/3/19/26/0/0' -> ('2026-01-03', '2026-01-03T19:26')."""
    parts = raw.split("/")
    y, m, d = int(parts[1]), int(parts[2]), int(parts[3])
    day = f"{y:04d}-{m:02d}-{d:02d}"
    if len(parts) >= 6:
        return day, f"{day}T{int(parts[4]):02d}:{int(parts[5]):02d}"
    return day, None


def lake_of(site_name: str) -> str:
    """'Näsijärvi (yhd.)/Tampella' -> 'Näsijärvi'; 'Juojärvi (04.711.1.004)/x' -> 'Juojärvi'."""
    lake = site_name.split("/")[0]
    return re.sub(r"\s*\(.*?\)\s*", "", lake).strip()


def parse_observation(key: str, value: dict) -> dict | None:
    p = value.get("printouts", {})
    if not p.get("Päivämäärä") or not p.get("SiteID"):
        return None
    day, at = parse_smw_date(p["Päivämäärä"][0]["raw"])
    try:
        data = json.loads(p.get("DataJSON", ["{}"])[0])
    except (ValueError, IndexError):
        data = {}
    try:
        cat = int(data.get("cat"))
    except (TypeError, ValueError):
        cat = None
    site = p.get("SiteName", [{}])[0] if p.get("SiteName") else {}
    clean = lambda s: html.unescape(s).replace("\xa0", " ").strip() if s else None  # noqa: E731
    thickness = data.get("val") if cat == 3 and isinstance(data.get("val"), (int, float)) and data.get("val") > 0 else None
    return {
        "date": day,
        "datetime": at,
        "siteId": str(p["SiteID"][0]),
        "site": site.get("fulltext"),
        "lake": lake_of(site.get("fulltext") or ""),
        "url": site.get("fullurl"),
        "category": CATEGORIES.get(cat),
        "thicknessCm": thickness,
        "text_fi": clean((p.get("Display fi") or [None])[0]),
        "text_en": clean((p.get("Display en") or [None])[0]),
        # Sites named "Ympäristöhallinnon havaintopaikka" are the environmental
        # administration's own observation sites (the same readings as the SYKE
        # station data); everything else comes from members of the public.
        "observer": "official" if OFFICIAL_SITE in (site.get("fulltext") or "") else "public",
    }


def season_reports(start: date, end: date) -> list[dict]:
    """All ice reports in [start, end], each with site coordinates."""
    results = _ask(
        f"[[ObsCode::ice]] [[Päivämäärä::≥{start.isoformat()}]] [[Päivämäärä::≤{end.isoformat()}]]"
        "|?Päivämäärä|?SiteID|?SiteName|?DataJSON|?Display fi|?Display en|?Source|limit=500"
    )
    reports = [r for r in (parse_observation(k, v) for k, v in results.items()) if r]
    coords = site_coordinates(sorted({r["siteId"] for r in reports}))
    out = []
    for r in reports:
        if r["siteId"] in coords:
            r["lat"], r["lon"] = coords[r["siteId"]]
            out.append(r)
    return out


def site_coordinates(site_ids: list[str], batch: int = 10) -> dict[str, tuple[float, float]]:
    # The wiki rejects queries with many OR-ed values, so ask in small batches.
    coords: dict[str, tuple[float, float]] = {}
    for i in range(0, len(site_ids), batch):
        ids = "||".join(site_ids[i : i + batch])
        for v in _ask(f"[[Luokka:Paikka]] [[SiteID::{ids}]]|?SiteID|?Koordinaatit|limit=500").values():
            p = v.get("printouts", {})
            if p.get("SiteID") and p.get("Koordinaatit"):
                c = p["Koordinaatit"][0]
                coords[str(p["SiteID"][0])] = (round(c["lat"], 5), round(c["lon"], 5))
    return coords


def reports_near(reports: list[dict], lake: dict, radius_km: float = RADIUS_KM) -> list[dict]:
    """Reports within radius of the lake centre, newest first."""
    lat, lon = lake["center"]
    name = lake_of(lake["name"]).lower()
    out = []
    for r in reports:
        d = haversine_km(lat, lon, r["lat"], r["lon"])
        if d > radius_km:
            continue
        out.append({**r, "distanceKm": round(d, 1), "onLake": r["lake"].lower() == name and d <= ON_LAKE_MAX_KM})
    return sorted(out, key=lambda r: (r["date"], r["datetime"] or ""), reverse=True)
