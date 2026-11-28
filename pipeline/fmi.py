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


def _fetch(lat: float, lon: float, start: date, end: date, scale: float = 1, parameter: str = "tday") -> dict[tuple[float, float], dict[str, float]]:
    params = {
        "service": "WFS",
        "version": "2.0.0",
        "request": "getFeature",
        "storedquery_id": "fmi::observations::weather::daily::simple",
        "bbox": ",".join(f"{v:.3f}" for v in (lon - 0.45 * scale, lat - 0.25 * scale, lon + 0.45 * scale, lat + 0.25 * scale)),
        "starttime": f"{start.isoformat()}T00:00:00Z",
        "endtime": f"{end.isoformat()}T00:00:00Z",
        "parameters": parameter,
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
    {lat, lon, distanceKm, daily: [{date, t}]} (t is null when missing).
    Widens the search box (x2, x3) when no complete station is near."""
    for scale in (1, 2, 3):
        best = _nearest_complete(lat, lon, start, end, scale)
        if best:
            return best
    return None


def _nearest_complete(
    lat: float, lon: float, start: date, end: date, scale: float, parameter: str = "tday", min_share: float = 0.8, key: str = "t"
) -> dict | None:
    merged: dict[tuple[float, float], dict[str, float]] = {}
    chunk_start = start
    while chunk_start <= end:
        chunk_end = min(end, chunk_start + timedelta(days=CHUNK_DAYS - 1))
        fetched = _fetch(lat, lon, chunk_start, chunk_end, scale) if parameter == "tday" else _fetch(lat, lon, chunk_start, chunk_end, scale, parameter)
        for pos, series in fetched.items():
            merged.setdefault(pos, {}).update(series)
        chunk_start = chunk_end + timedelta(days=1)

    expected = (end - start).days + 1
    best = None
    for (plat, plon), series in merged.items():
        valid = sum(1 for v in series.values() if not math.isnan(v))
        if valid / expected < min_share:
            continue
        dist = haversine_km(lat, lon, plat, plon)
        if best is None or dist < best["distanceKm"]:
            best = {
                "lat": plat,
                "lon": plon,
                "distanceKm": round(dist, 1),
                "daily": [
                    {"date": d, key: None if math.isnan(v) else v} for d, v in sorted(series.items())
                ],
            }
    return best


SNOW_FROM = (11, 1)  # snow depth is fetched from 1 Nov


def daily_snow(lat: float, lon: float, start: date, end: date) -> dict | None:
    """Snow depth on land (cm, FMI 'snow') from the nearest station that
    reports it on >= 60% of days from 1 Nov: {lat, lon, distanceKm,
    daily: [{date, cm}]}. Fewer stations measure snow than temperature, so
    the search widens up to x4. Snow on a lake is usually thinner (wind)."""
    s = max(start, date(start.year, *SNOW_FROM))
    if end < s:
        return None
    for scale in (1, 2, 3, 4):
        best = _nearest_complete(lat, lon, s, end, scale, parameter="snow", min_share=0.6, key="cm")
        if best:
            for d in best["daily"]:
                if d["cm"] is not None and d["cm"] < 0:  # -1 = no snow
                    d["cm"] = 0.0
            return best
    return None


FORECAST_QUERY = "fmi::forecast::edited::weather::scandinavia::point::simple"
MIN_HOURS_PER_DAY = 12  # a day needs at least this many hourly values to count


def parse_hourly(xml_bytes: bytes) -> list[tuple[str, float]]:
    """[(ISO time, value)] from a BsWfs 'simple' response, NaNs dropped."""
    root = ET.fromstring(xml_bytes)
    out = []
    for el in root.iter(f"{{{NS['BsWfs']}}}BsWfsElement"):
        t = el.find("BsWfs:Time", NS)
        v = el.find("BsWfs:ParameterValue", NS)
        if t is None or v is None:
            continue
        try:
            value = float(v.text)
        except (TypeError, ValueError):
            continue
        if not math.isnan(value):
            out.append((t.text, value))
    return out


def daily_means(hourly: list[tuple[str, float]], min_hours: int = MIN_HOURS_PER_DAY) -> list[dict]:
    """Hourly (UTC) values -> [{date, t}] for days with enough hours."""
    by_day: dict[str, list[float]] = {}
    for ts, v in hourly:
        by_day.setdefault(ts[:10], []).append(v)
    return [
        {"date": d, "t": round(sum(vs) / len(vs), 2)}
        for d, vs in sorted(by_day.items())
        if len(vs) >= min_hours
    ]


def forecast_daily(lat: float, lon: float, days: int = 10) -> dict:
    """FMI's edited point forecast (about 9-10 days) as daily mean air
    temperatures: {issued, daily: [{date, t}]}."""
    from datetime import datetime, timezone

    now = datetime.now(timezone.utc)
    params = {
        "service": "WFS",
        "version": "2.0.0",
        "request": "getFeature",
        "storedquery_id": FORECAST_QUERY,
        "latlon": f"{lat:.4f},{lon:.4f}",
        "parameters": "Temperature",
        "timestep": "60",
        "endtime": (now + timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z"),
    }
    body, _ = http_get(f"{WFS}?{urllib.parse.urlencode(params)}")
    return {"issued": now.replace(microsecond=0).isoformat().replace("+00:00", "Z"), "daily": daily_means(parse_hourly(body))}
