// Network access to the three v0 sources. All of them send
// Access-Control-Allow-Origin: *, so the browser calls them directly.
import { parseDms, haversineKm } from "./ice-logic.js";

export const SYKE_WMS = "https://geoserver2.ymparisto.fi/geoserver/eo/wms";
export const ICE_LAYER = "EO_MR_VIIRS_LIE";
const SYKE_HYDRO = "https://rajapinnat.ymparisto.fi/api/Hydrologiarajapinta/1.1/odata";
const FMI_WFS = "https://opendata.fmi.fi/wfs";

async function fetchWithRetry(url, { tries = 2, timeoutMs = 60000 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      return res;
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/** Run `fn` over `items` with at most `limit` in flight. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------- SYKE EO: VIIRS lake ice extent ----------

export function iceWmsTileUrl(date) {
  return (
    `${SYKE_WMS}?service=WMS&version=1.3.0&request=GetMap&layers=${ICE_LAYER}&styles=` +
    `&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true&time=${date}`
  );
}

/**
 * Fetch the ice layer for one day on the region grid, 1:1 with the native
 * pixels, and return its RGBA bytes. An empty (all transparent) image means no
 * product that day: polar-night darkness, or not processed yet.
 */
export async function fetchIceGrid(grid, date) {
  const url =
    `${SYKE_WMS}?service=WMS&version=1.3.0&request=GetMap&layers=${ICE_LAYER}&styles=` +
    `&crs=EPSG:4326&bbox=${grid.south},${grid.west},${grid.north},${grid.east}` +
    `&width=${grid.width}&height=${grid.height}&format=image/png&transparent=true&time=${date}`;
  const res = await fetchWithRetry(url);
  const type = res.headers.get("content-type") || "";
  if (!type.startsWith("image/")) throw new Error(`SYKE WMS returned ${type || "no image"} for ${date}`);
  const bmp = await createImageBitmap(await res.blob(), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(grid.width, grid.height)
      : Object.assign(document.createElement("canvas"), { width: grid.width, height: grid.height });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, grid.width, grid.height).data;
}

// ---------- SYKE hydrology OData: ice thickness stations ----------

const odata = (path, params) => {
  const q = new URLSearchParams(params);
  return fetchWithRetry(`${SYKE_HYDRO}/${path}?${q}`).then((r) => r.json());
};

/** Active ("Jatkuva") SYKE ice-thickness stations. */
export async function fetchIceStations() {
  const json = await odata("Paikka", {
    $filter: "Suure_Id eq 9 and Tila_Id eq 1",
    $select: "Paikka_Id,Nimi,JarviNimi,KuntaNimi,KoordLat,KoordLong",
  });
  return json.value
    .map((p) => ({
      id: p.Paikka_Id,
      name: p.Nimi.trim(),
      lake: (p.JarviNimi || "").replace(/\s*\(.*$/, "").trim(),
      municipality: p.KuntaNimi,
      lat: parseDms(p.KoordLat),
      lon: parseDms(p.KoordLong),
    }))
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
}

export function nearestStations(stations, lat, lon, n = 2) {
  return stations
    .map((s) => ({ ...s, distanceKm: haversineKm(lat, lon, s.lat, s.lon) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, n);
}

// Lippu_Id codes in Jaanpaksuus (from the OData Lippu table).
const FLAG = { 37: "snow", 38: "waterLevel", 41: "total", 43: "weak", 112: "slush", 113: "clearIce", 114: "waterLayer" };

/**
 * Ice-thickness readings for one station up to `asOf`, grouped by date,
 * newest first: [{date, total, snow, slush, clearIce, weak}]
 */
export async function fetchThickness(stationId, asOf) {
  const json = await odata("Jaanpaksuus", {
    $filter: `Paikka_Id eq ${Number(stationId)} and Aika le datetime'${asOf}T23:59:59'`,
    $orderby: "Aika desc",
    $top: "120",
  });
  const byDate = new Map();
  for (const row of json.value) {
    const date = row.Aika.slice(0, 10);
    if (!byDate.has(date)) byDate.set(date, { date });
    const key = FLAG[row.Lippu_Id];
    if (key) byDate.get(date)[key] = key === "weak" ? true : row.Arvo;
  }
  return [...byDate.values()];
}

// ---------- FMI open data: daily mean air temperature ----------

/**
 * Daily mean temperatures (tday) from the FMI station nearest to lat/lon,
 * from `start` to `end` inclusive. Returns {lat, lon, distanceKm, daily}.
 */
export async function fetchDailyTemps(lat, lon, start, end) {
  const bbox = [lon - 0.45, lat - 0.25, lon + 0.45, lat + 0.25].map((v) => v.toFixed(3)).join(",");
  const params = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "getFeature",
    storedquery_id: "fmi::observations::weather::daily::simple",
    bbox,
    starttime: `${start}T00:00:00Z`,
    endtime: `${end}T00:00:00Z`,
    parameters: "tday",
  });
  const res = await fetchWithRetry(`${FMI_WFS}?${params}`);
  const xml = new DOMParser().parseFromString(await res.text(), "application/xml");
  const els = xml.getElementsByTagNameNS("http://xml.fmi.fi/schema/wfs/2.0", "BsWfsElement");
  const byPos = new Map();
  for (const el of els) {
    const pos = el.getElementsByTagNameNS("http://www.opengis.net/gml/3.2", "pos")[0]?.textContent.trim();
    const time = el.getElementsByTagNameNS("http://xml.fmi.fi/schema/wfs/2.0", "Time")[0]?.textContent;
    const value = Number(el.getElementsByTagNameNS("http://xml.fmi.fi/schema/wfs/2.0", "ParameterValue")[0]?.textContent);
    if (!pos || !time) continue;
    if (!byPos.has(pos)) byPos.set(pos, []);
    byPos.get(pos).push({ date: time.slice(0, 10), t: value });
  }
  const candidates = [...byPos.entries()].map(([pos, daily]) => {
    const [plat, plon] = pos.split(/\s+/).map(Number);
    const valid = daily.filter((d) => Number.isFinite(d.t)).length;
    return { lat: plat, lon: plon, distanceKm: haversineKm(lat, lon, plat, plon), daily, completeness: valid / daily.length };
  });
  const good = candidates.filter((c) => c.completeness >= 0.8).sort((a, b) => a.distanceKm - b.distanceKm);
  return good[0] ?? null;
}
