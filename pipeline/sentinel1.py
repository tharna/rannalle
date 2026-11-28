"""Sentinel-1 radar ice signal per lake, from the Copernicus Data Space (CDSE).

Method (tested on winter 2025-26 and autumn 2026, see docs/week2-radar.md):
for every Sentinel-1 IW pass over a lake we fetch VV and VH backscatter on a
~40 m grid, average 3x3 blocks (~120 m) inside the lake mask, and compute

  corr     correlation of VV (dB) with the previous pass on the same relative
           orbit (6-13 days earlier). Ice keeps its surface pattern between
           passes; wind on open water does not.
  fracVh3  share of lake blocks whose VH (dB) is >= 3 dB above that orbit's
           open-water baseline (median of the season's Sept-Oct passes).
           Wet snow on ice in late winter brightens VH.

A pass has an ice signal if corr >= 0.45 on it AND on the previous pass with
a correlation (any orbit), or if fracVh3 >= 0.6. Radar never says "open
water": no signal only means no clear ice signal.

State: each run reads the season's radar file (local or the published copy),
fetches only passes it has not seen, and writes the file back. The file holds
the per-pass results plus each orbit's baseline (int16, dB x 100).
"""
from __future__ import annotations

import base64
import io
import json
import os
import time
import warnings
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import tifffile

from .common import USER_AGENT

TOKEN_URL = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
SH = "https://sh.dataspace.copernicus.eu"

RX, RY = 0.0008, 0.0004  # degrees: ~43 m E-W, ~44 m N-S at 61 N
BLOCK = 3  # average 3x3 pixels (~120 m) before comparing
MAX_PAIR_GAP_DAYS = 13
CORR_MIN = 0.45
VH_RISE_DB = 3.0
FRAC_MIN = 0.6
MIN_BASELINE_PASSES = 3
MIN_VALID_SHARE = 0.5

EVALSCRIPT = """//VERSION=3
function setup(){return {input:[{bands:["VV","VH","dataMask"]}],output:{bands:3,sampleType:"FLOAT32"}};}
function evaluatePixel(s){return [s.VV,s.VH,s.dataMask];}"""


# ---------------------------------------------------------------- client

class CdseClient:
    """Client-credentials auth. Credentials come from CDSE_CLIENT_ID and
    CDSE_CLIENT_SECRET; with CDSE_PROXY_AUTH=1 the request is sent bare and a
    credential-injecting proxy signs it (the Claude Code cloud sandbox)."""

    def __init__(self):
        self.client_id = os.environ.get("CDSE_CLIENT_ID", "").strip()
        self.client_secret = os.environ.get("CDSE_CLIENT_SECRET", "").strip()
        self.proxy_auth = os.environ.get("CDSE_PROXY_AUTH") == "1"
        self._token, self._expires = None, 0.0
        self.requests = 0

    @property
    def configured(self) -> bool:
        return bool(self.client_id and self.client_secret) or self.proxy_auth

    def token(self) -> str:
        if self._token and time.time() < self._expires - 60:
            return self._token
        headers = {"User-Agent": USER_AGENT, "Content-Type": "application/x-www-form-urlencoded"}
        if self.client_id and self.client_secret:
            # client_secret_basic (RFC 6749 2.3.1), the method tested against CDSE
            pair = f"{urllib.parse.quote(self.client_id, safe='')}:{urllib.parse.quote(self.client_secret, safe='')}"
            headers["Authorization"] = "Basic " + base64.b64encode(pair.encode()).decode()
        req = urllib.request.Request(TOKEN_URL, data=b"grant_type=client_credentials", method="POST", headers=headers)
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.load(resp)
        self._token, self._expires = data["access_token"], time.time() + data.get("expires_in", 600)
        return self._token

    def post(self, path: str, body: dict, accept: str = "application/json", tries: int = 3) -> bytes:
        last = None
        for attempt in range(tries):
            req = urllib.request.Request(
                f"{SH}{path}",
                data=json.dumps(body).encode(),
                method="POST",
                headers={
                    "Authorization": f"Bearer {self.token()}",
                    "Content-Type": "application/json",
                    "Accept": accept,
                    "User-Agent": USER_AGENT,
                },
            )
            try:
                self.requests += 1
                with urllib.request.urlopen(req, timeout=300) as resp:
                    return resp.read()
            except urllib.error.HTTPError as err:
                last = f"HTTP {err.code}: {err.read()[:300]!r}"
                if 400 <= err.code < 500 and err.code != 429:
                    break  # a client error will not fix itself
            except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
                last = str(err)
            time.sleep(5 * (attempt + 1))
        raise RuntimeError(f"CDSE {path} failed: {last}")


# ---------------------------------------------------------------- lake grid

def lake_grid(lake: dict, viirs_grid: dict) -> dict:
    """Radar grid over the lake's bounding box, and the lake mask in blocks
    (a block counts only if all its pixels are inside the satellite lake mask)."""
    geom = lake["outline"]
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    coords = [c for poly in polys for ring in poly for c in ring]
    west, east = min(c[0] for c in coords), max(c[0] for c in coords)
    south, north = min(c[1] for c in coords), max(c[1] for c in coords)
    w, h = round((east - west) / RX), round((north - south) / RY)

    vm = np.zeros((viirs_grid["height"], viirs_grid["width"]), bool)
    for row, c0, c1 in lake["runs"]:
        vm[row, c0:c1] = True
    lon = west + (np.arange(w) + 0.5) * (east - west) / w
    lat = north - (np.arange(h) + 0.5) * (north - south) / h
    ci = np.clip(((lon - viirs_grid["west"]) / viirs_grid["res"]).astype(int), 0, viirs_grid["width"] - 1)
    ri = np.clip(((viirs_grid["north"] - lat) / viirs_grid["res"]).astype(int), 0, viirs_grid["height"] - 1)
    mask = vm[ri][:, ci]
    return {"bbox": [west, south, east, north], "w": w, "h": h, "mask": block_mean(mask.astype(float)) > 0.99}


def block_mean(a: np.ndarray, k: int = BLOCK) -> np.ndarray:
    hh, ww = a.shape[0] // k * k, a.shape[1] // k * k
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN blocks
        return np.nanmean(a[:hh, :ww].reshape(hh // k, k, ww // k, k), axis=(1, 3))


# ---------------------------------------------------------------- passes

def list_passes(client: CdseClient, bbox: list[float], start: date, end: date) -> list[dict]:
    """IW dual-pol passes over bbox, one entry per (date, orbit), oldest first."""
    feats, nxt = [], None
    while True:
        body = {
            "collections": ["sentinel-1-grd"],
            "bbox": bbox,
            "datetime": f"{start.isoformat()}T00:00:00Z/{end.isoformat()}T23:59:59Z",
            "limit": 100,
            "filter": "sar:instrument_mode = 'IW' and s1:polarization = 'DV'",
            "filter-lang": "cql2-text",
            "fields": {
                "include": ["properties.datetime", "properties.sat:orbit_state", "properties.sat:relative_orbit"],
                "exclude": ["assets", "links", "geometry", "bbox"],
            },
        }
        if nxt is not None:
            body["next"] = nxt
        out = json.loads(client.post("/api/v1/catalog/1.0.0/search", body, accept="application/geo+json"))
        feats.extend(out.get("features", []))
        nxt = out.get("context", {}).get("next")
        if nxt is None:
            break
    groups: dict[str, dict] = {}
    for f in feats:
        p = f["properties"]
        t = datetime.fromisoformat(p["datetime"].replace("Z", "+00:00"))
        direction = "A" if p["sat:orbit_state"] == "ascending" else "D"
        orbit = f"{direction}{p['sat:relative_orbit']}"
        key = f"{t.date().isoformat()}_{orbit}"
        g = groups.setdefault(key, {"key": key, "date": t.date().isoformat(), "orbit": orbit, "t0": t, "t1": t})
        g["t0"], g["t1"] = min(g["t0"], t), max(g["t1"], t)
    passes = sorted(groups.values(), key=lambda g: g["t0"])
    for g in passes:
        g["datetime"] = g["t0"].strftime("%Y-%m-%dT%H:%M:%SZ")
    return passes


def fetch_pass(client: CdseClient, grid: dict, p: dict, cache_dir: Path | None, lake_id: str):
    """(VV dB, VH dB, valid) block arrays for one pass. Uses an on-disk cache
    named <lake>_<date>_<A|D>.tif when cache_dir is given."""
    cache = cache_dir / f"{lake_id}_{p['date']}_{p['orbit'][0]}.tif" if cache_dir else None
    if cache and cache.exists():
        raw = cache.read_bytes()
    else:
        t0 = p["t0"] - timedelta(minutes=2)
        t1 = p["t1"] + timedelta(minutes=2)
        body = {
            "input": {
                "bounds": {"bbox": grid["bbox"], "properties": {"crs": "http://www.opengis.net/def/crs/OGC/1.3/CRS84"}},
                "data": [
                    {
                        "type": "sentinel-1-grd",
                        "dataFilter": {
                            "timeRange": {"from": t0.strftime("%Y-%m-%dT%H:%M:%SZ"), "to": t1.strftime("%Y-%m-%dT%H:%M:%SZ")},
                            "orbitDirection": "ASCENDING" if p["orbit"][0] == "A" else "DESCENDING",
                            "acquisitionMode": "IW",
                            "polarization": "DV",
                            "resolution": "HIGH",
                        },
                        "processing": {"backCoeff": "SIGMA0_ELLIPSOID", "orthorectify": True, "demInstance": "COPERNICUS"},
                    }
                ],
            },
            "output": {"width": grid["w"], "height": grid["h"], "responses": [{"identifier": "default", "format": {"type": "image/tiff"}}]},
            "evalscript": EVALSCRIPT,
        }
        raw = client.post("/api/v1/process", body, accept="image/tiff")
        if cache:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(raw)
    return to_db_blocks(tifffile.imread(io.BytesIO(raw)))


def to_db_blocks(a: np.ndarray):
    a = a.astype(float)
    vv, vh, dm = a[..., 0], a[..., 1], a[..., 2]
    ok = (dm > 0) & (vv > 0) & (vh > 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        vv_db = np.where(ok, 10 * np.log10(np.where(ok, vv, 1)), np.nan)
        vh_db = np.where(ok, 10 * np.log10(np.where(ok, vh, 1)), np.nan)
    return block_mean(vv_db), block_mean(vh_db)


# ---------------------------------------------------------------- features

def pass_features(mask, cur, prev=None, baseline=None) -> dict:
    vv, vh = cur
    m = mask & np.isfinite(vv)
    out = {"valid": round(float(m.sum() / max(mask.sum(), 1)), 3), "corr": None, "fracVh3": None}
    if out["valid"] < MIN_VALID_SHARE:
        return out
    if prev is not None:
        pv = prev[0]
        mm = m & np.isfinite(pv)
        if mm.sum() > 200:
            c = np.corrcoef(vv[mm], pv[mm])[0, 1]
            out["corr"] = round(float(c), 3) if np.isfinite(c) else None
    if baseline is not None:
        mm = m & np.isfinite(vh) & np.isfinite(baseline)
        if mm.sum() > 0:
            out["fracVh3"] = round(float((vh[mm] - baseline[mm] >= VH_RISE_DB).mean()), 3)
    return out


def apply_signal_rule(passes: list[dict]) -> None:
    """Set pass["signal"] in place; passes must be in time order."""
    last_corr = None
    for p in passes:
        c, f = p.get("corr"), p.get("fracVh3")
        p["signal"] = bool(
            (c is not None and c >= CORR_MIN and last_corr is not None and last_corr >= CORR_MIN)
            or (f is not None and f >= FRAC_MIN)
        )
        if c is not None:
            last_corr = c


def encode_baseline(a: np.ndarray) -> dict:
    q = np.where(np.isfinite(a), np.round(a * 100), -32768).astype("<i2")
    return {"shape": list(a.shape), "db100": base64.b64encode(q.tobytes()).decode()}


def decode_baseline(d: dict) -> np.ndarray:
    q = np.frombuffer(base64.b64decode(d["db100"]), dtype="<i2").reshape(d["shape"]).astype(float)
    return np.where(q == -32768, np.nan, q / 100)


# ---------------------------------------------------------------- per lake

def radar_window(season_start: date, until: date) -> tuple[date, date, date]:
    """(start, baseline end, end): radar runs 1 Sept - 31 May; Sept-Oct is the
    open-water baseline."""
    return season_start, date(season_start.year, 10, 31), min(until, date(season_start.year + 1, 5, 31))


def update_lake(client, lake, viirs_grid, season_start, until, state, cache_dir=None, log=print) -> dict:
    """Return the new radar state for one lake (does not mutate `state`)."""
    start, base_end, end = radar_window(season_start, until)
    grid = lake_grid(lake, viirs_grid)
    passes_old = {p["key"]: p for p in (state or {}).get("passes", [])}
    baselines = dict((state or {}).get("baselines", {}))
    if end < start:
        return {"passes": [], "baselines": {}}

    catalog = list_passes(client, grid["bbox"], start, end)
    images: dict[str, tuple] = {}

    def image(p):
        if p["key"] not in images:
            images[p["key"]] = fetch_pass(client, grid, p, cache_dir, lake["id"])
        return images[p["key"]]

    by_orbit: dict[str, list[dict]] = {}
    for p in catalog:
        by_orbit.setdefault(p["orbit"], []).append(p)

    # Baselines: once an orbit has passed the baseline window, build it once.
    for orbit, ps in by_orbit.items():
        if orbit in baselines:
            continue
        in_window = [p for p in ps if p["date"] <= base_end.isoformat()]
        after = any(p["date"] > base_end.isoformat() for p in ps) or until > base_end
        if after and len(in_window) >= MIN_BASELINE_PASSES:
            stack = np.stack([image(p)[1] for p in in_window])
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                baselines[orbit] = {**encode_baseline(np.nanmedian(stack, axis=0)), "dates": [p["date"] for p in in_window]}

    new = [p for p in catalog if p["key"] not in passes_old]
    log(f"  radar {lake['id']}: {len(catalog)} passes, {len(new)} new")
    results = dict(passes_old)
    for p in new:
        prev = None
        same = [q for q in by_orbit[p["orbit"]] if q["t0"] < p["t0"]]
        if same and (p["t0"] - same[-1]["t0"]).days <= MAX_PAIR_GAP_DAYS:
            prev = image(same[-1])
        base = decode_baseline(baselines[p["orbit"]]) if p["orbit"] in baselines and p["date"] > base_end.isoformat() else None
        feats = pass_features(grid["mask"], image(p), prev, base)
        results[p["key"]] = {"key": p["key"], "datetime": p["datetime"], "date": p["date"], "orbit": p["orbit"], **feats}
        if len(same) > 1:
            images.pop(same[-2]["key"], None)  # keep memory bounded

    passes = sorted(results.values(), key=lambda r: r["datetime"])
    apply_signal_rule(passes)
    return {"passes": passes, "baselines": baselines}


def load_state(local: Path, remote_url: str | None) -> dict | None:
    if local.exists():
        return json.loads(local.read_text(encoding="utf-8"))
    if remote_url:
        try:
            req = urllib.request.Request(remote_url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except Exception:
            return None
    return None


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
