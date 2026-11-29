"""Sentinel-2 lake ice from the L2A scene classification, via CDSE Sentinel Hub.

For every Sentinel-2 L2A acquisition over a lake, fetch the scene
classification (SCL) and green / SWIR reflectance on the same lake grid as
the radar (pipeline.sentinel1.lake_grid) and count lake pixels: clear (no
cloud or shadow), snow/ice (SCL 11) and water (SCL 6). From that, one status
per pass:

  cloud   less than half the lake clear
  frozen  ice >= 60% of the clear lake, or (Feb-May) classed water but bright:
          snow-free melting ice that the classification calls water
  unsure  (Feb-May) classed water with green reflectance 0.012-0.02
  open    water >= 50% of the clear lake (and dark in Feb-May)
  partly  anything else

Thresholds and their test on winters 2024-25 and 2025-26 against SYKE
observer records: docs/sentinel2-test-2025-26.md. Uses the same CDSE client
and credentials as Sentinel-1.
"""
from __future__ import annotations

import io
import json
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import tifffile

from . import sentinel1 as s1

COLLECTION = "sentinel-2-l2a"
EVALSCRIPT = """//VERSION=3
function setup() {
  return {input: [{bands: ["SCL", "B03", "B11", "dataMask"]}],
          output: {bands: 4, sampleType: "UINT16"}};
}
function evaluatePixel(s) {
  return [s.SCL, Math.round(s.B03 * 10000), Math.round(s.B11 * 10000), s.dataMask];
}"""
CLOUD = (3, 8, 9, 10)  # cloud shadow, cloud medium / high probability, thin cirrus
INVALID = (0, 1)  # no data, saturated or defective
MIN_CLEAR = 0.5
ICE_MIN = 0.6
WATER_MIN = 0.5
SPRING_MONTHS = (2, 3, 4, 5)
BRIGHT_ICE_GREEN = 0.02  # spring: "water" brighter than this is melting ice
DARK_WATER_GREEN = 0.012  # spring: "water" darker than this is open water
REFETCH_DAYS = 3  # L2A for the last days may still be processing


def acquisitions(client: s1.CdseClient, bbox: list[float], start: date, end: date) -> list[str]:
    """Dates with a Sentinel-2 L2A acquisition over bbox, oldest first."""
    body = {
        "collections": [COLLECTION],
        "bbox": bbox,
        "datetime": f"{start.isoformat()}T00:00:00Z/{end.isoformat()}T23:59:59Z",
        "limit": 100,
        "fields": {"include": ["properties.datetime"], "exclude": ["assets", "links", "geometry", "bbox"]},
    }
    feats, nxt = [], None
    while True:
        if nxt is not None:
            body["next"] = nxt
        out = json.loads(client.post("/api/v1/catalog/1.0.0/search", body, accept="application/geo+json"))
        feats.extend(out.get("features", []))
        nxt = out.get("context", {}).get("next")
        if nxt is None:
            break
    return sorted({f["properties"]["datetime"][:10] for f in feats})


def fetch(client: s1.CdseClient, grid: dict, day: str, cache_dir: Path | None, lake_id: str) -> np.ndarray:
    """(h, w, 4) array: SCL, green x1e4, SWIR x1e4, data mask."""
    cache = cache_dir / f"{lake_id}_{day}.tif" if cache_dir else None
    if cache and cache.exists():
        raw = cache.read_bytes()
    else:
        d = date.fromisoformat(day)
        body = {
            "input": {
                "bounds": {"bbox": grid["bbox"], "properties": {"crs": "http://www.opengis.net/def/crs/OGC/1.3/CRS84"}},
                "data": [{"type": COLLECTION, "dataFilter": {"timeRange": {"from": f"{d}T00:00:00Z", "to": f"{d + timedelta(days=1)}T00:00:00Z"}, "mosaickingOrder": "leastCC"}}],
            },
            "output": {"width": grid["w"], "height": grid["h"], "responses": [{"identifier": "default", "format": {"type": "image/tiff"}}]},
            "evalscript": EVALSCRIPT,
        }
        raw = client.post("/api/v1/process", body, accept="image/tiff")
        if cache:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(raw)
    return tifffile.imread(io.BytesIO(raw))


def pixel_mask(grid: dict) -> np.ndarray:
    """The lake mask at pixel resolution (lake_grid gives it in blocks)."""
    m = np.repeat(np.repeat(grid["mask"], s1.BLOCK, axis=0), s1.BLOCK, axis=1)
    out = np.zeros((grid["h"], grid["w"]), bool)
    out[: m.shape[0], : m.shape[1]] = m
    return out


def classify(a: np.ndarray, mask: np.ndarray) -> dict | None:
    """Shares of lake pixels: clear, and ice / water within the clear part."""
    scl, b03, b11, dm = (a[..., i].astype(float) for i in range(4))
    lake = mask & (dm > 0) & ~np.isin(scl, INVALID)
    n = int(lake.sum())
    if not n:
        return None
    clear = lake & ~np.isin(scl, CLOUD)
    nc = int(clear.sum())
    out = {"clear": round(nc / n, 3), "ice": None, "water": None, "green": None}
    if nc:
        out["ice"] = round(float((clear & (scl == 11)).sum() / nc), 3)
        out["water"] = round(float((clear & (scl == 6)).sum() / nc), 3)
        out["green"] = round(float(np.median(b03[clear]) / 10000), 4)
    return out


def status(p: dict) -> str:
    """One status per pass from its shares (see module docstring)."""
    if p.get("clear") is None or p["clear"] < MIN_CLEAR or p.get("ice") is None:
        return "cloud"
    if p["ice"] >= ICE_MIN:
        return "frozen"
    if p["water"] >= WATER_MIN:
        if int(p["date"][5:7]) in SPRING_MONTHS and p.get("green") is not None:
            if p["green"] >= BRIGHT_ICE_GREEN:
                return "frozen"
            if p["green"] >= DARK_WATER_GREEN:
                return "unsure"
        return "open"
    return "partly"


def window(season_start: date, until: date) -> tuple[date, date]:
    """Sentinel-2 runs 1 Sept - 31 May."""
    return season_start, min(until, date(season_start.year + 1, 5, 31))


def update_lake(client, lake, viirs_grid, season_start, until, old_passes=None, cache_dir=None, log=print) -> list[dict]:
    """All passes this season, reusing earlier results except the last
    REFETCH_DAYS days. [{date, clear, ice, water, green, status}], oldest first."""
    start, end = window(season_start, until)
    if end < start:
        return []
    grid = s1.lake_grid(lake, viirs_grid)
    mask = pixel_mask(grid)
    keep_before = (end - timedelta(days=REFETCH_DAYS)).isoformat()
    known = {p["date"]: p for p in (old_passes or []) if p["date"] < keep_before}
    out, new = [], 0
    for day in acquisitions(client, grid["bbox"], start, end):
        if day in known:
            out.append(known[day])
            continue
        c = classify(fetch(client, grid, day, cache_dir, lake["id"]), mask)
        new += 1
        if c is None:
            continue
        p = {"date": day, **c}
        p["status"] = status(p)
        out.append(p)
    log(f"  sentinel-2 {lake['id']}: {len(out)} passes, {new} fetched")
    return out


def backfill(season_dir: Path, cache_dir: Path | None = None) -> None:
    """Add Sentinel-2 passes to existing lake files of one season:
    python -m pipeline.sentinel2 web/data/seasons/2025-26 [cache dir]"""
    from datetime import datetime, timezone

    root = Path(__file__).resolve().parents[1]
    masks = json.loads((root / "web" / "data" / "lakes.json").read_text())
    grids = masks.get("grids") or {"tampere": masks["grid"]}
    season = season_dir.name
    start, end = date(int(season[:4]), 9, 1), date(int(season[:4]) + 1, 8, 31)
    client = s1.CdseClient()
    for lake in masks["lakes"]:
        path = season_dir / f"{lake['id']}.json"
        if not path.exists() or not lake.get("runs"):
            continue
        doc = json.loads(path.read_text(encoding="utf-8"))
        doc["sentinel2"] = update_lake(client, lake, grids[lake.get("region", "tampere")], start, end, doc.get("sentinel2"), cache_dir)
        doc.setdefault("sources", {})["sentinel2"] = {
            "name": "Copernicus Sentinel-2 L2A scene classification via CDSE Sentinel Hub (lake shares of clear, snow/ice and water pixels)",
            "url": s1.SH,
            "fetched": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            "method": "docs/sentinel2-test-2025-26.md",
        }
        path.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    import sys

    backfill(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None)
