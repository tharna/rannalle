"""NISAR test: L-band backscatter over the Tampere lakes and Paijanne, autumn 2025 - January 2026.

Reads only the lake pixels from NISAR L2 GCOV (beta) files with HTTP range
requests (needs a NASA Earthdata token for nisar.asf.earthdatacloud.nasa.gov,
plus h5py and pyproj), then prints per pass the lake's median backscatter and
the pattern correlation with the previous pass on the same track, next to the
observed freeze-over date and the Sentinel-1 ice signal. Results: docs/nisar-test.md.

Run: python validation/nisar_test.py
"""
import json, sys, urllib.request, urllib.parse, warnings
import numpy as np, h5py
from pyproj import Transformer
ROOT = __import__("pathlib").Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from pipeline import sentinel1 as s1  # noqa: E402
CACHE = ROOT / "validation" / ".cache" / "nisar-results.json"
import io  # noqa: E402
class RangeFile(io.RawIOBase):
    """Seekable read-only file over HTTP range requests, with a block cache."""
    BLOCK = 1 << 20
    def __init__(self, url):
        # resolve redirect once (signed URL)
        req = urllib.request.Request(url, headers={"Range": "bytes=0-0"})
        with urllib.request.urlopen(req, timeout=120) as r:
            self.url = r.geturl()
            self.size = int(r.headers["Content-Range"].split("/")[1])
        self.pos = 0; self.cache = {}; self.fetched = 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos
    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos
    def _block(self, i):
        if i not in self.cache:
            a = i * self.BLOCK; b = min(self.size, a + self.BLOCK) - 1
            req = urllib.request.Request(self.url, headers={"Range": f"bytes={a}-{b}"})
            with urllib.request.urlopen(req, timeout=120) as r:
                self.cache[i] = r.read()
            self.fetched += b - a + 1
        return self.cache[i]
    def readinto(self, buf):
        n = len(buf); out = 0
        while out < n and self.pos < self.size:
            i, o = divmod(self.pos, self.BLOCK)
            blk = self._block(i)
            k = min(n - out, len(blk) - o)
            buf[out:out + k] = blk[o:o + k]; out += k; self.pos += k
        return out


masks = json.load(open(ROOT / "web" / "data" / "lakes.json"))
LAKES = ["nasijarvi", "pyhajarvi-tampere", "vanajavesi", "mallasvesi", "paijanne-south"]
lakes = {l["id"]: l for l in masks["lakes"] if l["id"] in LAKES}
grids = {lid: s1.lake_grid(l, masks["grids"][l["region"]]) for lid, l in lakes.items()}
def granules(lat, lon):
    out = []
    for short in ("NISAR_L2_GCOV_BETA_V1",):
        q = urllib.parse.urlencode({"short_name": short, "point": f"{lon},{lat}", "temporal": "2025-10-01T00:00:00Z,2026-02-01T00:00:00Z", "page_size": 200})
        for g in json.load(urllib.request.urlopen(f"https://cmr.earthdata.nasa.gov/search/granules.json?{q}", timeout=60))["feed"]["entry"]:
            h = [l["href"] for l in g["links"] if l["href"].startswith("https") and l["href"].endswith(".h5")]
            if h: out.append((g["time_start"], h[0]))
    return out
todo = {}
for lid, l in lakes.items():
    for t, u in granules(*l["center"]):
        todo.setdefault(u, {"t": t, "lakes": []})["lakes"].append(lid)
print(len(todo), "granules", flush=True)
results = []
for u, info in sorted(todo.items(), key=lambda kv: kv[1]["t"]):
    name = u.rsplit("/", 1)[1]
    track = name.split("_")[5] + name.split("_")[6]  # relative orbit + direction
    try:
        f = RangeFile(u); h = h5py.File(f, "r")
        grids_g = h["science/LSAR/GCOV/grids"]
        freq = "frequencyA" if "frequencyA" in grids_g else "frequencyB"
        g = grids_g[freq]
        pols = [p.decode() for p in g["listOfCovarianceTerms"][()]]
        epsg = int(g["projection"][()])
        xs, ys = g["xCoordinates"][()], g["yCoordinates"][()]
        tr = Transformer.from_crs(4326, epsg, always_xy=True)
        for lid in info["lakes"]:
            G = grids[lid]; west, south, east, north = G["bbox"]
            lon = west + (np.arange(G["w"]) + 0.5) * (east - west) / G["w"]
            lat = north - (np.arange(G["h"]) + 0.5) * (north - south) / G["h"]
            LON, LAT = np.meshgrid(lon, lat)
            X, Y = tr.transform(LON, LAT)
            ci = np.round((X - xs[0]) / (xs[1] - xs[0])).astype(int); ri = np.round((Y - ys[0]) / (ys[1] - ys[0])).astype(int)
            ok = (ci >= 0) & (ci < len(xs)) & (ri >= 0) & (ri < len(ys))
            if ok.mean() < 0.5: continue
            c0, c1, r0, r1 = ci[ok].min(), ci[ok].max() + 1, ri[ok].min(), ri[ok].max() + 1
            rec = {"lake": lid, "t": info["t"], "track": track, "freq": freq}
            for pol in pols:
                win = g[pol][r0:r1, c0:c1]
                img = np.full(ci.shape, np.nan)
                img[ok] = win[ri[ok] - r0, ci[ok] - c0]
                with np.errstate(divide="ignore", invalid="ignore"):
                    db = 10 * np.log10(np.where(img > 0, img, np.nan))
                b = s1.block_mean(db)
                M = G["mask"][: b.shape[0], : b.shape[1]]
                v = b[M]
                fin = np.isfinite(v)
                rec[pol] = {"median": float(np.median(v[fin])) if fin.any() else None, "blocks": [None if not np.isfinite(x) else round(float(x), 2) for x in v], "valid": float(fin.mean()) if v.size else 0}
            results.append(rec)
        print(info["t"][:10], track, freq, pols, "fetched MB", f.fetched >> 20, flush=True)
    except Exception as e:
        print("FAIL", info["t"], e, flush=True)
CACHE.parent.mkdir(parents=True, exist_ok=True)
json.dump(results, open(CACHE, "w"))


# ---------------------------------------------------------------- analysis
R = results
TRUTH = {"nasijarvi": "2025-12-31", "pyhajarvi-tampere": "2026-01-05", "vanajavesi": "2025-12-23", "mallasvesi": "2025-12-23", "paijanne-south": "2026-01-07"}
S1 = {}
for lid in TRUTH:
    f = json.load(open(ROOT / "web" / "data" / "seasons" / "2025-26" / f"{lid}.json"))
    S1[lid] = sorted((p["date"], p["signal"], p.get("corr")) for p in f["radar"] if "2025-10-25" <= p["date"] <= "2026-01-25")
def corr(a, b):
    a, b = np.array([np.nan if x is None else x for x in a]), np.array([np.nan if x is None else x for x in b])
    m = np.isfinite(a) & np.isfinite(b)
    return float(np.corrcoef(a[m], b[m])[0, 1]) if m.sum() > 20 else None
for lid, fz in TRUTH.items():
    print(f"\n{lid}  observed frozen {fz}")
    rows = sorted((r for r in R if r["lake"] == lid), key=lambda r: r["t"])
    prev = {}
    for r in rows:
        pols = [p for p in ("VVVV", "HHHH", "HVHV") if p in r]
        cells = []
        for p in pols:
            d = r[p]; c = corr(prev[(r["track"], p)], d["blocks"]) if (r["track"], p) in prev else None
            prev[(r["track"], p)] = d["blocks"]
            cells.append(f"{p[:2]} {d['median']:6.1f} dB r={'  -  ' if c is None else f'{c:5.2f}'}")
        state = "FROZEN" if r["t"][:10] >= fz else "open  "
        s1 = [("ICE" if s else "-") for d, s, c in S1[lid] if abs((np.datetime64(d) - np.datetime64(r["t"][:10])).astype(int)) <= 2]
        print(f"  {r['t'][:10]} {r['track']} {state} valid {r[pols[0]]['valid']:.2f} | " + " | ".join(cells) + f" | S1±2d: {','.join(s1) or 'none'}")
