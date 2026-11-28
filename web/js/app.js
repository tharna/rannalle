import {
  ICE_CLASSES,
  STATUS_TEXT,
  countLakeClasses,
  dayStatus,
  latestView,
  continuousIceSince,
  lastOpenBefore,
  freezingDegreeDays,
  stefanRange,
  describeSatellite,
  dateRangeBack,
  addDays,
  daysBetween,
  seasonStart,
  ageText,
  formatDate,
  formatShortDate,
  hasView,
  STEFAN_ALPHA_LOW,
  STEFAN_ALPHA_HIGH,
} from "./ice-logic.js";
import {
  fetchIceGrid,
  iceWmsTileUrl,
  fetchIceStations,
  nearestStations,
  fetchThickness,
  fetchDailyTemps,
  mapLimit,
} from "./sources.js";

// How many days back the satellite timeline looks.
const WINDOW_DAYS = 45;
// A recent open-water view this fresh suppresses the thickness estimate.
const OPEN_VIEW_BLOCKS_ESTIMATE_DAYS = 3;
const JARVIWIKI_SEARCH = "https://www.jarviwiki.fi/index.php?search=";
const JARVIWIKI_ICE_GUIDE = "https://www.jarviwiki.fi/wiki/J%C3%A4rviwiki:Ohje/N%C3%A4in_teet_havainnot/J%C3%A4%C3%A4tilanne";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const params = new URLSearchParams(location.search);
const today = todayLocal();
const asOf = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") && params.get("date") <= today ? params.get("date") : today;

const state = {
  grid: null,
  lakes: [],
  timelines: new Map(), // lakeId -> [{date, status, ...}]
  scanned: 0,
  scanErrors: 0,
  dates: dateRangeBack(asOf, WINDOW_DAYS),
  selected: params.get("lake"),
  mapDate: addDays(asOf, -1),
  stations: null,
  stationsError: null,
  details: new Map(), // lakeId -> {thickness, temps, ...}
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- boot

init().catch((err) => {
  console.error(err);
  $("#scan-status").innerHTML = `<span class="error">Could not start: ${esc(err.message)}</span>`;
});

async function init() {
  const asofInput = $("#asof");
  asofInput.value = asOf;
  asofInput.max = today;
  asofInput.addEventListener("change", () => {
    if (!asofInput.value) return;
    const p = new URLSearchParams(location.search);
    if (asofInput.value === today) p.delete("date");
    else p.set("date", asofInput.value);
    location.search = p.toString();
  });

  $("#legend-items").innerHTML = ICE_CLASSES.map(
    (c) => `<li><span class="swatch" style="background:rgb(${c.rgb.join(",")})"></span>${esc(c.label)}</li>`,
  ).join("");

  const data = await fetch("data/lakes.json").then((r) => r.json());
  state.grid = data.grid;
  state.lakes = data.lakes;
  for (const l of state.lakes) state.timelines.set(l.id, []);
  if (!state.lakes.some((l) => l.id === state.selected)) state.selected = null;

  renderList();
  initMap();
  if (state.selected) selectLake(state.selected);

  fetchIceStations()
    .then((s) => (state.stations = s))
    .catch((e) => (state.stationsError = e.message))
    .finally(() => state.selected && renderDetail());

  await scanSatellite();
}

// ---------------------------------------------------------------- satellite scan

async function scanSatellite() {
  renderScanStatus();
  await mapLimit(state.dates, 4, async (date) => {
    let rgba = null;
    try {
      rgba = await fetchIceGrid(state.grid, date);
    } catch (err) {
      console.warn("ice grid", date, err);
      state.scanErrors++;
    }
    for (const lake of state.lakes) {
      let day;
      if (rgba) {
        const counts = countLakeClasses(rgba, state.grid.width, lake.runs);
        day = { date, ...dayStatus(counts), counts };
      } else {
        day = { date, status: lake.runs.length ? "nodata" : "unsupported", error: true };
      }
      state.timelines.get(lake.id).push(day);
    }
    state.scanned++;
    scheduleRender();
  });
  // Point the map layer at the newest day any lake was actually seen.
  const seen = state.dates.find((d) => state.lakes.some((l) => hasView(state.timelines.get(l.id).find((x) => x.date === d))));
  if (seen) setMapDate(seen);
  renderAll();
}

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderAll();
  });
}

function renderAll() {
  renderScanStatus();
  renderList();
  if (state.selected) renderDetail();
  updateMapStatus();
}

function renderScanStatus() {
  const done = state.scanned >= state.dates.length;
  const span = `${formatShortDate(state.dates.at(-1))} – ${formatShortDate(state.dates[0])}`;
  let txt = done
    ? `Satellite days checked: ${span} (${state.dates.length} days).`
    : `Checking satellite days ${span}: ${state.scanned}/${state.dates.length}…`;
  if (state.scanErrors) txt += ` ${state.scanErrors} day(s) failed to load and count as no view.`;
  $("#scan-status").textContent = txt;
}

// ---------------------------------------------------------------- lake list

function lakeSummary(lake) {
  const tl = state.timelines.get(lake.id);
  if (!lake.runs.length) return { status: "unsupported", text: "Too small for the satellite product" };
  const view = latestView(tl);
  const complete = state.scanned >= state.dates.length;
  if (!view) {
    if (!complete) return { status: "loading", text: "Looking for the latest satellite view…" };
    return { status: "nodata", text: `No satellite view since at least ${formatShortDate(state.dates.at(-1))}` };
  }
  const label = view.status === "partly" ? `${Math.round(view.iceShare * 100)}% ice` : STATUS_TEXT[view.status];
  return { status: view.status, text: `${label}, seen ${formatShortDate(view.date)} (${ageText(view.date, asOf)})`, view };
}

function renderList() {
  $("#lake-list").innerHTML = state.lakes
    .map((lake) => {
      const s = lakeSummary(lake);
      const chipText = s.status === "loading" ? "…" : STATUS_TEXT[s.status];
      return `<li><button type="button" class="lake-btn" data-lake="${esc(lake.id)}" aria-pressed="${lake.id === state.selected}">
        <span class="name">${esc(lake.name)}</span>
        <span class="chip ${s.status}">${esc(chipText)}</span>
        <span class="line">${esc(s.text)}</span>
      </button></li>`;
    })
    .join("");
  for (const btn of document.querySelectorAll(".lake-btn")) {
    btn.addEventListener("click", () => selectLake(btn.dataset.lake, { fly: true }));
  }
}

// ---------------------------------------------------------------- lake detail

function selectLake(id, { fly = false } = {}) {
  state.selected = id;
  const p = new URLSearchParams(location.search);
  p.set("lake", id);
  history.replaceState(null, "", `?${p}`);
  const lake = state.lakes.find((l) => l.id === id);
  if (fly && map) map.flyTo({ center: [lake.center[1], lake.center[0]], zoom: lake.runs.length ? 10.5 : 13 });
  renderList();
  renderDetail();
  loadLakeDetails(lake);
}

function loadLakeDetails(lake) {
  if (state.details.has(lake.id)) return;
  const d = { thickness: null, thicknessError: null, temps: null, tempsError: null, loading: true };
  state.details.set(lake.id, d);

  const waitStations = () =>
    state.stations || state.stationsError
      ? Promise.resolve()
      : new Promise((res) => setTimeout(() => waitStations().then(res), 200));

  waitStations()
    .then(async () => {
      if (state.stationsError) throw new Error(state.stationsError);
      d.nearest = nearestStations(state.stations, lake.center[0], lake.center[1], 2);
      d.thickness = await Promise.all(d.nearest.map((s) => fetchThickness(s.id, asOf)));
    })
    .catch((e) => (d.thicknessError = e.message))
    .finally(() => state.selected === lake.id && renderDetail());

  fetchDailyTemps(lake.center[0], lake.center[1], seasonStart(asOf), asOf)
    .then((t) => (d.temps = t))
    .catch((e) => (d.tempsError = e.message))
    .finally(() => state.selected === lake.id && renderDetail());
}

function renderDetail() {
  const lake = state.lakes.find((l) => l.id === state.selected);
  const el = $("#lake-detail");
  if (!lake) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const d = state.details.get(lake.id) || {};
  el.innerHTML = `
    <header>
      <h2>${esc(lake.name)}</h2>
      <p>Pilot lake: ${esc(lake.why)}</p>
    </header>
    ${satelliteCard(lake)}
    ${stationCard(lake, d)}
    ${estimateCard(lake, d)}
    ${communityCard(lake)}
    ${safetyCard()}
  `;
}

function satelliteCard(lake) {
  const tl = state.timelines.get(lake.id);
  const complete = state.scanned >= state.dates.length;
  const src = `<p class="src">Source: SYKE, VIIRS lake ice extent (EO_MR_VIIRS_LIE), daily, published the next day. ${
    lake.runs.length ? `Lake area seen by the satellite: ${lake.maskAreaKm2} km² (${lake.pixelCount} pixels).` : ""
  }</p>`;

  if (!lake.runs.length) {
    return `<div class="card"><h3>Satellite ice</h3>
      <p class="lead">Not supported: this lake is too small for the satellite ice product.</p>
      <p class="note">The product's lake mask has no pixels here. Week 4 tests Sentinel-2 (10 m) for lakes like this.</p>${src}</div>`;
  }

  const view = latestView(tl);
  const lead = !complete && !view ? "Looking for the latest satellite view…" : describeSatellite(tl, asOf);
  const latest = [...tl].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  let dl = "";
  if (view) {
    dl = `<dl>
      <dt>Last view</dt><dd>${formatDate(view.date)} (${ageText(view.date, asOf)})</dd>
      <dt>Ice cover</dt><dd>${Math.round(view.iceShare * 100)}% of the visible lake</dd>
      <dt>Visible that day</dt><dd>${Math.round(view.clearShare * 100)}% of the lake (cloud ${Math.round(view.cloudShare * 100)}%)</dd>
    </dl>`;
  }
  const notes = [];
  if (view && daysBetween(view.date, asOf) > 3) notes.push(`No satellite view for ${daysBetween(view.date, asOf)} days.`);
  if (!view && complete) notes.push("November–January: optical satellites see nothing in the low winter light. Week 2 adds Sentinel-1 radar, which works in the dark.");
  if (latest && latest.status === "nodata" && latest.cloudShare > 0.5) notes.push(`Latest day (${formatShortDate(latest.date)}) was ${Math.round(latest.cloudShare * 100)}% cloud.`);
  if (lake.maskNote) notes.push(lake.maskNote);

  return `<div class="card"><h3>Satellite ice</h3>
    <p class="lead">${esc(lead)}</p>
    ${dl}
    ${timelineStrip(tl)}
    ${notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}
    ${src}</div>`;
}

function timelineStrip(tl) {
  const byDate = new Map(tl.map((d) => [d.date, d]));
  const dates = [...state.dates].reverse(); // oldest -> newest
  const cells = dates
    .map((date) => {
      const d = byDate.get(date);
      const cls = d ? d.status : "pending";
      const title = d
        ? `${formatDate(date)}: ${STATUS_TEXT[d.status] || d.status}${hasView(d) ? `, ${Math.round(d.iceShare * 100)}% ice` : ""}${
            d.cloudShare ? `, cloud ${Math.round(d.cloudShare * 100)}%` : ""
          }`
        : `${formatDate(date)}: loading`;
      return `<span class="${cls}" title="${esc(title)}"></span>`;
    })
    .join("");
  return `<div class="timeline" style="--days:${dates.length}" role="img" aria-label="Satellite status for the last ${dates.length} days">${cells}</div>
    <div class="timeline-axis"><span>${formatShortDate(dates[0])}</span><span>
      <span class="chip frozen">frozen</span> <span class="chip partly">partly</span> <span class="chip open">open</span> <span class="chip nodata">no view</span>
    </span><span>${formatShortDate(dates.at(-1))}</span></div>`;
}

function stationCard(lake, d) {
  const head = `<div class="card"><h3>Measured ice thickness (nearest SYKE station)</h3>`;
  const src = `<p class="src">Source: SYKE hydrology API, ice thickness stations, measured about every 10 days near shore.</p></div>`;
  if (d.thicknessError) return `${head}<p class="error">Station data unavailable: ${esc(d.thicknessError)}</p>${src}`;
  if (!d.thickness) return `${head}<p class="note">Loading station readings…</p>${src}`;

  const rows = d.nearest.map((s, i) => {
    const readings = d.thickness[i];
    const sameLake = s.lake && lake.name.toLowerCase().startsWith(s.lake.toLowerCase());
    const where = `${esc(s.name)} · ${s.distanceKm.toFixed(0)} km from the lake centre${sameLake ? "" : `, on ${esc(s.lake || "another lake")}`}`;
    const latest = readings.find((r) => r.total != null || r.weak);
    if (!latest) return `<p class="note">${where}: no readings this season yet.</p>`;
    const age = ageText(latest.date, asOf);
    const inSeason = latest.date >= seasonStart(asOf);
    let lead;
    if (latest.weak && !(latest.total > 0)) lead = `Ice in sight but too weak to measure, ${formatShortDate(latest.date)} (${age})`;
    else if (latest.total === 0) lead = `No ice at the station, ${formatShortDate(latest.date)} (${age})`;
    else lead = `${latest.total} cm near shore, ${formatShortDate(latest.date)} (${age})`;
    const parts = [];
    if (latest.clearIce != null) parts.push(`clear ice ${latest.clearIce} cm`);
    if (latest.slush != null) parts.push(`slush ice ${latest.slush} cm`);
    if (latest.snow != null) parts.push(`snow ${latest.snow} cm`);
    return `<p class="${i === 0 ? "lead" : "note"}">${esc(lead)}${inSeason ? "" : " · last season"}</p>
      <p class="note">${where}${parts.length ? ` · ${esc(parts.join(", "))}` : ""}</p>`;
  });
  return `${head}${rows.join("")}<p class="note">A shore reading says little about open basins, bays, inflows or currents.</p>${src}`;
}

function estimateCard(lake, d) {
  const head = `<div class="card"><h3>Air-temperature estimate (not a measurement)</h3>`;
  const src = `<p class="src">Source: FMI open data, daily mean air temperature. Stefan's law, ${STEFAN_ALPHA_LOW}–${STEFAN_ALPHA_HIGH} cm per √(°C·day): low end for snow-covered ice, high end for clear ice.</p></div>`;
  if (d.tempsError) return `${head}<p class="error">FMI data unavailable: ${esc(d.tempsError)}</p>${src}`;
  if (!d.temps) return `${head}<p class="note">Loading temperatures…</p>${src}`;

  const tl = state.timelines.get(lake.id);
  const view = latestView(tl);
  if (view && view.status === "open" && daysBetween(view.date, asOf) <= OPEN_VIEW_BLOCKS_ESTIMATE_DAYS) {
    return `${head}<p class="lead">No estimate: the satellite saw open water ${ageText(view.date, asOf)}.</p>${src}`;
  }

  // Ice cannot be older than the last open-water view or the satellite freeze-up.
  const run = continuousIceSince(tl);
  const lastOpen = lastOpenBefore(tl, addDays(asOf, 1));
  const air = freezingDegreeDays(d.temps.daily);
  let from = null;
  let why = "";
  if (run && !run.atLeast) {
    from = run.since;
    why = `since the satellite first saw continuous ice (${formatShortDate(run.since)})`;
  } else if (lastOpen && air && lastOpen > air.start) {
    from = addDays(lastOpen, 1);
    why = `since the last satellite view of open water (${formatShortDate(lastOpen)})`;
  }
  const fdd = from ? freezingDegreeDays(d.temps.daily, from) : air;
  if (!from && fdd) why = `since the air started staying below 0 °C (${formatShortDate(fdd.start)})`;
  const range = fdd && stefanRange(fdd.fdd);
  const station = `FMI station ${d.temps.distanceKm.toFixed(0)} km from the lake centre, data to ${formatShortDate(fdd?.lastDate || asOf)}.`;

  if (!range) {
    return `${head}<p class="lead">Too early to estimate: ${Math.round(fdd?.fdd || 0)} freezing degree-days ${esc(why)}.</p>
      <p class="note">${esc(station)}</p>${src}`;
  }
  return `${head}<p class="lead">${range.low}–${range.high} cm if ice grew undisturbed ${esc(why)}</p>
    <dl><dt>Freezing degree-days</dt><dd>${Math.round(fdd.fdd)} °C·days</dd></dl>
    <p class="note">${esc(station)} Snow, slush, currents and inflows make real ice thinner and uneven. Real ice may also have formed later than the air froze.</p>${src}`;
}

function communityCard(lake) {
  return `<div class="card"><h3>Community reports</h3>
    <p class="note">Ice reports by people on the lake live in SYKE's Järvi-meriwiki. v0 does not read them yet: the access route is being confirmed with SYKE.</p>
    <a class="btn" href="${JARVIWIKI_SEARCH}${encodeURIComponent(lake.name.replace(/\s*\(.*\)/, ""))}" target="_blank" rel="noopener">See reports on Järvi-meriwiki</a>
    <a class="btn primary" href="${JARVIWIKI_ICE_GUIDE}" target="_blank" rel="noopener">Report what you see</a>
  </div>`;
}

function safetyCard() {
  return `<div class="card safety"><h3>Before you go on the ice</h3>
    <ul>
      <li>This page cannot tell you whether the ice will hold you. Satellites cannot measure ice strength.</li>
      <li>Ice is thinner near inflows, outlets, narrows, reeds, piers and under snow.</li>
      <li>Test the ice with an ice pick as you go, wear ice claws, and do not go alone.</li>
      <li>Carry a phone in a waterproof bag. In an emergency call 112.</li>
    </ul></div>`;
}

// ---------------------------------------------------------------- map

let map = null;

function initMap() {
  if (!window.maplibregl) {
    $("#map").innerHTML = `<p class="error" style="margin:1rem">Map library failed to load.</p>`;
    return;
  }
  map = new maplibregl.Map({
    container: "map",
    center: [23.95, 61.4],
    zoom: 8.3,
    attributionControl: { compact: true },
    style: {
      version: 8,
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          maxzoom: 19,
          attribution: "© OpenStreetMap contributors",
        },
      },
      layers: [{ id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.6, "raster-opacity": 0.9 } }],
    },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

  map.on("load", () => {
    map.addSource("ice", {
      type: "raster",
      tiles: [iceWmsTileUrl(state.mapDate)],
      tileSize: 256,
      attribution: "Lake ice: SYKE",
    });
    map.addLayer({ id: "ice", type: "raster", source: "ice", paint: { "raster-opacity": 0.85, "raster-fade-duration": 0 } });

    const outlines = {
      type: "FeatureCollection",
      features: state.lakes.filter((l) => l.outline).map((l) => ({ type: "Feature", id: l.id, properties: { id: l.id, name: l.name }, geometry: l.outline })),
    };
    const points = {
      type: "FeatureCollection",
      features: state.lakes.filter((l) => !l.outline).map((l) => ({ type: "Feature", properties: { id: l.id, name: l.name }, geometry: { type: "Point", coordinates: [l.center[1], l.center[0]] } })),
    };
    map.addSource("lakes", { type: "geojson", data: outlines, promoteId: "id" });
    map.addSource("small-lakes", { type: "geojson", data: points });
    map.addLayer({ id: "lakes-fill", type: "fill", source: "lakes", paint: { "fill-color": "#000", "fill-opacity": 0 } });
    map.addLayer({
      id: "lakes-line",
      type: "line",
      source: "lakes",
      paint: {
        "line-color": "#1f5d99",
        "line-width": ["case", ["boolean", ["feature-state", "selected"], false], 3, 1.2],
      },
    });
    map.addLayer({
      id: "small-lakes",
      type: "circle",
      source: "small-lakes",
      paint: { "circle-radius": 7, "circle-color": "#ece7f3", "circle-stroke-color": "#1f5d99", "circle-stroke-width": 2 },
    });
    for (const layer of ["lakes-fill", "small-lakes"]) {
      map.on("click", layer, (e) => selectLake(e.features[0].properties.id));
      map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    }
    updateMapStatus();
    setMapDate(state.mapDate);
  });

  $("#map-prev").addEventListener("click", () => setMapDate(addDays(state.mapDate, -1)));
  $("#map-next").addEventListener("click", () => setMapDate(addDays(state.mapDate, 1)));
}

function setMapDate(date) {
  if (date > asOf) date = asOf;
  state.mapDate = date;
  $("#map-date-label").textContent = formatDate(date);
  $("#map-next").disabled = date >= asOf;
  const src = map?.getSource?.("ice");
  if (src) src.setTiles([iceWmsTileUrl(date)]);
}

function updateMapStatus() {
  if (!map || !map.getSource("lakes")) return;
  for (const l of state.lakes) {
    if (l.outline) map.setFeatureState({ source: "lakes", id: l.id }, { selected: l.id === state.selected });
  }
}
