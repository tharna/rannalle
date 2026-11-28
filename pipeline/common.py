"""Shared helpers: HTTP with retries, dates, distances."""
from __future__ import annotations

import math
import time
import urllib.error
import urllib.request
from datetime import date, timedelta

USER_AGENT = "rannalle-lake-pipeline/0.2 (+https://github.com/tharna/rannalle)"


def http_get(url: str, *, timeout: float = 90, tries: int = 3) -> tuple[bytes, str]:
    """GET with retries and backoff. Returns (body, content type)."""
    last: Exception | None = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read(), resp.headers.get("Content-Type", "")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
            last = err
            if attempt < tries - 1:
                time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"GET failed after {tries} tries: {url[:120]}: {last}")


def season_of(day: date) -> str:
    """Ice season label, 1 Sept – 31 Aug: 2026-11-28 -> "2026-27"."""
    start = day.year if day.month >= 9 else day.year - 1
    return f"{start}-{str(start + 1)[2:]}"


def season_bounds(season: str) -> tuple[date, date]:
    start = int(season[:4])
    return date(start, 9, 1), date(start + 1, 8, 31)


def date_range(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


def parse_dms(s: str | None) -> float:
    """SYKE coordinates "613034" (DDMMSS) -> 61.50944."""
    s = (s or "").strip()
    if len(s) != 6 or not s.isdigit():
        return math.nan
    return int(s[:2]) + int(s[2:4]) / 60 + int(s[4:]) / 3600


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = math.radians
    a = math.sin(r(lat2 - lat1) / 2) ** 2 + math.cos(r(lat1)) * math.cos(r(lat2)) * math.sin(r(lon2 - lon1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(a))
