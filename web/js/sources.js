// Data access. Since week 2 the daily pipeline (pipeline/build.py) fetches
// SYKE and FMI and publishes one JSON file per lake per ice season; the app
// reads those. Only the map's ice imagery still comes from SYKE directly.

export const SYKE_WMS = "https://geoserver2.ymparisto.fi/geoserver/eo/wms";
export const ICE_LAYER = "EO_MR_VIIRS_LIE";

export function iceWmsTileUrl(date) {
  return (
    `${SYKE_WMS}?service=WMS&version=1.3.0&request=GetMap&layers=${ICE_LAYER}&styles=` +
    `&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true&time=${date}`
  );
}

async function getJson(path) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/** {seasons: [{season, start, end, generated}]} */
export const loadSeasonIndex = () => getJson("data/seasons/index.json");

const lakeFiles = new Map();
/** One lake's file for one season, or null if that season has no file. */
export function loadLakeSeason(season, lakeId) {
  const key = `${season}/${lakeId}`;
  if (!lakeFiles.has(key)) {
    lakeFiles.set(
      key,
      getJson(`data/seasons/${season}/${lakeId}.json`).catch((err) => {
        console.warn(err);
        return null;
      }),
    );
  }
  return lakeFiles.get(key);
}
