"""FMI open data: daily mean air temperature (tday) from the nearest station."""
from __future__ import annotations

import math
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import date, timedelta

from .common import haversine_km, http_get

WFS = "https://opendata.fmi.fi/wfs"
NS = {"BsWfs": "http://xml.fmi.fi/schema/wfs/2.0", "gml": "http://www.opengis.net/gml/3.2"}
CHUNK_DAYS = 120  # keep each request well inside FMI's time-span limit


def _fetch(lat: float, lon: float, start: date, end: date) -> dict[tuple[float, float], dict[str, float]]:
    params = {
        "service": "WFS",
        "version": "2.0.0",
        "request": "getFeature",
        "storedquery_id": "fmi::observations::weather::daily::simple",
        "bbox": ",".join(f"{v:.3f}" for v in (lon - 0.45, lat - 0.25, lon + 0.45, lat + 0.25)),
        "starttime": f"{start.isoformat()}T00:00:00Z",
        "endtime": f"{end.isoformat()}T00:00:00Z",
        "parameters": "tday",
    }
    body, _ = http_get(f"{WFS}?{urllib.parse.urlencode(params)}")
    return parse(body)


def parse(xml_bytes: bytes) -> dict[tuple[float, float], dict[str, float]]:
    """{(lat, lon): {"YYYY-MM-DD": t}} from a BsWfs 'simple' response."""
    root = ET.fromstring(xml_bytes)
    out: dict[tuple[float, float], dict[str, float]] = {}
    for el in root.iter(f"{{{NS['BsWfs']}}}BsWfsElement"):
        pos = el.find("BsWfs:Location/gml:Point/gml:pos", NS)
        t = el.find("BsWfs:Time", NS)
        v = el.find("BsWfs:ParameterValue", NS)
        if pos is None or t is None or v is None:
            continue
        lat_s, lon_s = pos.text.split()[:2]
        try:
            value = float(v.text)
        except (TypeError, ValueError):
            value = math.nan
        out.setdefault((float(lat_s), float(lon_s)), {})[t.text[:10]] = value
    return out


def daily_temps(lat: float, lon: float, start: date, end: date) -> dict | None:
    """Nearest station with >= 80% of days present:
    {lat, lon, distanceKm, daily: [{date, t}]} (t is null when missing)."""
    merged: dict[tuple[float, float], dict[str, float]] = {}
    chunk_start = start
    while chunk_start <= end:
        chunk_end = min(end, chunk_start + timedelta(days=CHUNK_DAYS - 1))
        for pos, series in _fetch(lat, lon, chunk_start, chunk_end).items():
            merged.setdefault(pos, {}).update(series)
        chunk_start = chunk_end + timedelta(days=1)

    expected = (end - start).days + 1
    best = None
    for (plat, plon), series in merged.items():
        valid = sum(1 for v in series.values() if not math.isnan(v))
        if valid / expected < 0.8:
            continue
        dist = haversine_km(lat, lon, plat, plon)
        if best is None or dist < best["distanceKm"]:
            best = {
                "lat": plat,
                "lon": plon,
                "distanceKm": round(dist, 1),
                "daily": [
                    {"date": d, "t": None if math.isnan(v) else v} for d, v in sorted(series.items())
                ],
            }
    return best
