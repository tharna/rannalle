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

# Region grids, aligned to the layer's native 0.0025 degree grid (layer bbox
# starts at lon -11.00125, lat 72.00125). One WMS image per region per day.
RES = 0.0025


def aligned(south, north, west, east):
    snap_lat = lambda v: round(72.00125 - round((72.00125 - v) / RES) * RES, 5)  # noqa: E731
    snap_lon = lambda v: round(-11.00125 + round((v + 11.00125) / RES) * RES, 5)  # noqa: E731
    return {"south": snap_lat(south), "north": snap_lat(north), "west": snap_lon(west), "east": snap_lon(east), "res": RES}


REGIONS = {
    "tampere": {"south": 60.94875, "north": 61.84875, "west": 23.39875, "east": 24.59875, "res": RES},
    "saimaa-lappeenranta": aligned(60.95, 61.35, 27.90, 28.70),
    "puruvesi": aligned(61.65, 62.12, 28.95, 29.95),
    "paijanne-south": aligned(61.05, 61.45, 25.20, 25.80),
    "kallavesi": aligned(62.62, 63.06, 27.35, 28.15),
    "pielinen-nurmes": aligned(63.22, 63.62, 28.90, 29.70),
}
REGION = REGIONS["tampere"]  # kept for older callers

PILOT_LAKES = [
    {
        "id": "nasijarvi",
        "jarviwiki": "Näsijärvi (yhd.)",
        "name": "Näsijärvi",
        "why": "Large open basin, known for big cracks",
        "seeds": [[61.60, 23.72]],
        "center": [61.62, 23.72],
    },
    {
        "id": "pyhajarvi-tampere",
        "jarviwiki": "Pyhäjärvi (35.211.1.001)",
        "name": "Pyhäjärvi (Tampere)",
        "why": "Urban, heavy winter use",
        "seeds": [[61.488, 23.68]],
        "center": [61.45, 23.62],
        "maskNote": "The satellite lake mask covers only the northern basin by the city.",
    },
    {
        "id": "vanajavesi",
        "jarviwiki": "Vanajavesi (yhd.)",
        "name": "Vanajavesi",
        "why": "Large, regulated, river inflows: uneven ice",
        "seeds": [[61.15, 24.20]],
        "center": [61.15, 24.19],
    },
    {
        "id": "mallasvesi",
        "jarviwiki": "Mallasvesi (35.711.1.001)",
        "name": "Mallasvesi",
        "why": "Mid-size, popular for skating",
        "seeds": [[61.30, 24.20]],
        "center": [61.30, 24.19],
    },
    {
        "id": "roine",
        "jarviwiki": "Roine (yhd.)",
        "name": "Roine",
        "why": "Clear lake between Kangasala and Pälkäne, south-east of Tampere",
        "seeds": [[61.403, 24.076], [61.351, 24.133]],
        "center": [61.38, 24.10],
        "maskNote": "The satellite lake mask covers about half of Roine (21 km²).",
    },
    {
        "id": "palkanevesi",
        "jarviwiki": "Pälkänevesi (yhd.)",
        "name": "Pälkänevesi",
        "why": "Lake in Pälkäne, east of Mallasvesi",
        "seeds": [[61.371, 24.335], [61.375, 24.451]],
        "center": [61.373, 24.39],
        "maskNote": "The satellite lake mask covers only the open western part (6 km²).",
    },
    {
        "id": "lotilanjarvi",
        "jarviwiki": "Vanajavesi (yhd.)/Lotilanjärvi",
        "name": "Lotilanjärvi",
        "why": "Small lake in Valkeakoski, part of the Vanajavesi system",
        "seeds": [[61.2745, 24.0030]],
        "center": [61.2745, 24.0030],
        "small": True,
    },
    {
        "id": "iidesjarvi",
        "jarviwiki": "Iidesjärvi (35.214.1.001)",
        "name": "Iidesjärvi",
        "why": "Small lake (< 1 km², to confirm): where the satellite product stops working",
        "seeds": [[61.4885, 23.8155]],
        "center": [61.4885, 23.8155],
        "small": True,
    },
    {
        "id": "saimaa-lappeenranta",
        "jarviwiki": "Saimaa (04.112.1.001)",
        "name": "Saimaa (Lappeenranta)",
        "region": "saimaa-lappeenranta",
        "why": "Finland's largest lake; the basin by Lappeenranta, with a long observer record (Lauritsala)",
        "seeds": [[61.10, 28.30], [61.15, 28.20], [61.20, 28.35]],
        "center": [61.12, 28.30],
        "maskNote": "Only the part of Saimaa inside the Lappeenranta map region.",
    },
    {
        "id": "puruvesi",
        "jarviwiki": "Puruvesi (Saimaa) (04.181.1.001)",
        "name": "Puruvesi",
        "region": "puruvesi",
        "why": "Very clear, deep lake in eastern Finland",
        "seeds": [[61.90, 29.51], [61.85, 29.35], [61.95, 29.60]],
        "center": [61.88, 29.45],
    },
    {
        "id": "paijanne-south",
        "jarviwiki": "Päijänne (yhd.)",
        "name": "Päijänne (Vääksy)",
        "region": "paijanne-south",
        "why": "Finland's second-largest lake; the southern end by Vääksy and Lahti",
        "seeds": [[61.20, 25.55], [61.30, 25.50], [61.38, 25.55]],
        "center": [61.25, 25.53],
        "maskNote": "Only the southern end of Päijänne inside the Vääksy map region.",
    },
    {
        "id": "kallavesi",
        "jarviwiki": "Kallavesi (yhd.)",
        "name": "Kallavesi (Kuopio)",
        "region": "kallavesi",
        "why": "City lake in Kuopio with heavy winter use",
        "seeds": [[62.85, 27.75], [62.76, 27.78], [62.95, 27.60]],
        "center": [62.85, 27.72],
    },
    {
        "id": "pielinen-nurmes",
        "jarviwiki": "Pielinen (04.411.1.001)",
        "name": "Pielinen (Nurmes)",
        "region": "pielinen-nurmes",
        "why": "Large northern lake with long ice seasons; the Nurmes end",
        "seeds": [[63.45, 29.25], [63.35, 29.40], [63.52, 29.15]],
        "center": [63.42, 29.30],
        "maskNote": "Only the northern part of Pielinen inside the Nurmes map region.",
    },
]


def fetch_mask(r: dict) -> tuple[list[list[bool]], int, int]:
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


def snap_seed(mask, w, h, lat, lon, r, radius=4):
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


def outline(pixels, r):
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
    grids, lakes = {}, []
    for region_id, r in REGIONS.items():
        members = [l for l in PILOT_LAKES if l.get("region", "tampere") == region_id]
        if not members:
            continue
        mask, w, h = fetch_mask(r)
        grids[region_id] = {**r, "width": w, "height": h}
        lat_mid = (r["north"] + r["south"]) / 2
        px_km2 = (r["res"] * 111.32) * (r["res"] * 111.32 * math.cos(math.radians(lat_mid)))
        for lake in members:
            pixels: set = set()
            # "small": too few pixels to read; shown as a point without satellite data
            for lat, lon in [] if lake.get("small") else lake["seeds"]:
                seed = snap_seed(mask, w, h, lat, lon, r)
                if seed:
                    pixels |= component(mask, w, h, seed)
            entry = {k: v for k, v in lake.items() if k != "seeds"}
            entry["region"] = region_id
            entry["pixelCount"] = len(pixels)
            entry["maskAreaKm2"] = round(len(pixels) * px_km2, 1)
            entry["runs"] = to_runs(pixels) if pixels else []
            entry["outline"] = outline(pixels, r) if pixels else None
            lakes.append(entry)
            print(f"{lake['name']}: {len(pixels)} px, {entry['maskAreaKm2']} km2", file=sys.stderr)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(
        json.dumps(
            {
                "generated": date.today().isoformat(),
                "source": f"SYKE {LAYER} lake mask (WMS {WMS}), dates {', '.join(MASK_DATES)}",
                "grids": grids,
                "grid": grids["tampere"],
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
