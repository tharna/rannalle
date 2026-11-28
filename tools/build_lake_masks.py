#!/usr/bin/env python3
"""Build web/data/lakes.json: pilot lake masks on the VIIRS lake-ice grid.

v0 has no lake register polygons yet (week 2 swaps in the SYKE lake register).
Instead, each pilot lake is defined as the satellite product's own lake pixels:
the VIIRS lake-ice layer only ever labels lake pixels (even on cloudy days), so
one cloudy or clear day gives a fixed lake mask. A lake = the connected group(s)
of mask pixels that contain its seed point(s).

Output per lake:
  - runs:    [[row, colStart, colEndExclusive], ...] in the region grid, so the
             browser can count pixel classes on a WMS image of the same grid
  - outline: GeoJSON (Multi)Polygon of those pixels, for drawing on the map

Run once (needs network access to geoserver2.ymparisto.fi):
    python3 tools/build_lake_masks.py
Requires: pillow, shapely
"""
from __future__ import annotations

import io
import json
import math
import sys
import urllib.request
from datetime import date
from pathlib import Path

from PIL import Image
from shapely.geometry import box, mapping
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "data" / "lakes.json"

WMS = "https://geoserver2.ymparisto.fi/geoserver/eo/wms"
LAYER = "EO_MR_VIIRS_LIE"
# Dates with data (any class, cloud included) are enough: the mask is fixed.
MASK_DATES = ["2026-10-20", "2026-10-15", "2026-09-20", "2026-06-20", "2026-04-20"]

# Region grid, aligned to the layer's native 0.0025 degree grid
# (layer bbox starts at lon -11.00125, lat 72.00125).
REGION = {"south": 60.94875, "north": 61.84875, "west": 23.39875, "east": 24.59875, "res": 0.0025}

PILOT_LAKES = [
    {
        "id": "nasijarvi",
        "name": "Näsijärvi",
        "why": "Large open basin, known for big cracks",
        "seeds": [[61.60, 23.72]],
        "center": [61.62, 23.72],
    },
    {
        "id": "pyhajarvi-tampere",
        "name": "Pyhäjärvi (Tampere)",
        "why": "Urban, heavy winter use",
        "seeds": [[61.488, 23.68]],
        "center": [61.45, 23.62],
        "maskNote": "The satellite lake mask covers only the northern basin by the city.",
    },
    {
        "id": "vanajavesi",
        "name": "Vanajavesi",
        "why": "Large, regulated, river inflows: uneven ice",
        "seeds": [[61.15, 24.20]],
        "center": [61.15, 24.19],
    },
    {
        "id": "mallasvesi",
        "name": "Mallasvesi",
        "why": "Mid-size, popular for skating",
        "seeds": [[61.30, 24.20]],
        "center": [61.30, 24.19],
    },
    {
        "id": "iidesjarvi",
        "name": "Iidesjärvi",
        "why": "Small lake (< 1 km², to confirm): where the satellite product stops working",
        "seeds": [[61.4885, 23.8155]],
        "center": [61.4885, 23.8155],
        "small": True,
    },
]


def fetch_mask() -> tuple[list[list[bool]], int, int]:
    r = REGION
    w = round((r["east"] - r["west"]) / r["res"])
    h = round((r["north"] - r["south"]) / r["res"])
    mask = [[False] * w for _ in range(h)]
    for d in MASK_DATES:
        url = (
            f"{WMS}?service=WMS&version=1.3.0&request=GetMap&layers={LAYER}&styles="
            f"&crs=EPSG:4326&bbox={r['south']},{r['west']},{r['north']},{r['east']}"
            f"&width={w}&height={h}&format=image/png&transparent=true&time={d}"
        )
        print("fetch", d, file=sys.stderr)
        with urllib.request.urlopen(url, timeout=120) as resp:
            im = Image.open(io.BytesIO(resp.read())).convert("RGBA")
        alpha = im.split()[3].load()
        for y in range(h):
            for x in range(w):
                if alpha[x, y]:
                    mask[y][x] = True
    return mask, w, h


def component(mask, w, h, start):
    sx, sy = start
    if not mask[sy][sx]:
        return set()
    seen = {(sx, sy)}
    stack = [(sx, sy)]
    while stack:
        x, y = stack.pop()
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                q = (x + dx, y + dy)
                if 0 <= q[0] < w and 0 <= q[1] < h and q not in seen and mask[q[1]][q[0]]:
                    seen.add(q)
                    stack.append(q)
    return seen


def snap_seed(mask, w, h, lat, lon, radius=3):
    r = REGION
    x = int((lon - r["west"]) / r["res"])
    y = int((r["north"] - lat) / r["res"])
    best = None
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            q = (x + dx, y + dy)
            if 0 <= q[0] < w and 0 <= q[1] < h and mask[q[1]][q[0]]:
                dist = dx * dx + dy * dy
                if best is None or dist < best[0]:
                    best = (dist, q)
    return best[1] if best else None


def to_runs(pixels):
    rows: dict[int, list[int]] = {}
    for x, y in pixels:
        rows.setdefault(y, []).append(x)
    runs = []
    for y in sorted(rows):
        xs = sorted(rows[y])
        start = prev = xs[0]
        for x in xs[1:]:
            if x != prev + 1:
                runs.append([y, start, prev + 1])
                start = x
            prev = x
        runs.append([y, start, prev + 1])
    return runs


def outline(pixels):
    r = REGION
    boxes = [
        box(
            r["west"] + x * r["res"],
            r["north"] - (y + 1) * r["res"],
            r["west"] + (x + 1) * r["res"],
            r["north"] - y * r["res"],
        )
        for x, y in pixels
    ]
    geom = unary_union(boxes).simplify(r["res"] * 0.3, preserve_topology=True)
    gj = mapping(geom)

    def rnd(c):
        if isinstance(c, (list, tuple)) and c and isinstance(c[0], (int, float)):
            return [round(c[0], 5), round(c[1], 5)]
        return [rnd(v) for v in c]

    return {"type": gj["type"], "coordinates": rnd(gj["coordinates"])}


def main():
    mask, w, h = fetch_mask()
    lat_mid = (REGION["north"] + REGION["south"]) / 2
    px_km2 = (REGION["res"] * 111.32) * (REGION["res"] * 111.32 * math.cos(math.radians(lat_mid)))
    lakes = []
    for lake in PILOT_LAKES:
        pixels: set = set()
        for lat, lon in lake["seeds"]:
            seed = snap_seed(mask, w, h, lat, lon)
            if seed:
                pixels |= component(mask, w, h, seed)
        entry = {k: v for k, v in lake.items() if k != "seeds"}
        entry["pixelCount"] = len(pixels)
        entry["maskAreaKm2"] = round(len(pixels) * px_km2, 1)
        entry["runs"] = to_runs(pixels) if pixels else []
        entry["outline"] = outline(pixels) if pixels else None
        lakes.append(entry)
        print(f"{lake['name']}: {len(pixels)} px, {entry['maskAreaKm2']} km2", file=sys.stderr)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(
            {
                "generated": date.today().isoformat(),
                "source": f"SYKE {LAYER} lake mask (WMS {WMS}), dates {', '.join(MASK_DATES)}",
                "grid": {**REGION, "width": w, "height": h},
                "lakes": lakes,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        + "\n",
        encoding="utf-8",
    )
    print("wrote", OUT, file=sys.stderr)


if __name__ == "__main__":
    main()
