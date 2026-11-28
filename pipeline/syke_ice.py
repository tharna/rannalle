"""SYKE VIIRS lake ice extent (EO_MR_VIIRS_LIE), clipped to each lake's mask."""
from __future__ import annotations

import io
from concurrent.futures import ThreadPoolExecutor
from datetime import date

from PIL import Image

from .common import http_get

WMS = "https://geoserver2.ymparisto.fi/geoserver/eo/wms"
LAYER = "EO_MR_VIIRS_LIE"

# Palette from the layer's GetLegendGraphic. Keep in sync with web/js/ice-logic.js.
PALETTE = {
    (57, 184, 163): "ice",  # 1 snow-covered ice
    (171, 217, 233): "ice",  # 2 ice, partly snow-covered or snow-free
    (69, 117, 180): "open",  # 3 open water
    (254, 224, 144): "cloud",  # 5 cloud
}


def classify(r: int, g: int, b: int, a: int) -> str:
    if a == 0:
        return "missing"
    best, best_d = "missing", 30 * 30 + 1
    for rgb, kind in PALETTE.items():
        d = (r - rgb[0]) ** 2 + (g - rgb[1]) ** 2 + (b - rgb[2]) ** 2
        if d < best_d:
            best, best_d = kind, d
    return best


def count_classes(pixels, runs) -> dict:
    """pixels: PixelAccess of an RGBA image on the region grid; runs: [[row, c0, c1], ...]."""
    counts = {"ice": 0, "open": 0, "cloud": 0, "missing": 0, "total": 0}
    for row, c0, c1 in runs:
        for col in range(c0, c1):
            counts[classify(*pixels[col, row])] += 1
            counts["total"] += 1
    return counts


def grid_url(grid: dict, day: date) -> str:
    return (
        f"{WMS}?service=WMS&version=1.3.0&request=GetMap&layers={LAYER}&styles="
        f"&crs=EPSG:4326&bbox={grid['south']},{grid['west']},{grid['north']},{grid['east']}"
        f"&width={grid['width']}&height={grid['height']}&format=image/png&transparent=true"
        f"&time={day.isoformat()}"
    )


def fetch_day(grid: dict, day: date):
    """RGBA PixelAccess for one day. An all-transparent image means no product
    that day (polar-night darkness, or not processed yet)."""
    body, ctype = http_get(grid_url(grid, day))
    if not ctype.startswith("image/"):
        raise RuntimeError(f"SYKE WMS returned {ctype or 'no image'} for {day}: {body[:200]!r}")
    return Image.open(io.BytesIO(body)).convert("RGBA").load()


def lake_days(grid: dict, lakes: list[dict], days: list[date], workers: int = 4) -> dict[str, list[dict]]:
    """Per lake: [{date, ice, open, cloud, missing, total}] or {date, error} per day."""
    out: dict[str, list[dict]] = {lake["id"]: [] for lake in lakes}

    def one(day: date):
        try:
            return day, fetch_day(grid, day), None
        except Exception as err:  # one bad day must not sink the run
            return day, None, str(err)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for day, px, err in pool.map(one, days):
            for lake in lakes:
                if not lake["runs"]:
                    continue
                entry = {"date": day.isoformat()}
                if px is None:
                    entry["error"] = err
                else:
                    entry.update(count_classes(px, lake["runs"]))
                out[lake["id"]].append(entry)
    return out
