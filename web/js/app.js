import {
  ICE_CLASSES,
  STATUS_TEXT,
  latestView,
  thicknessEstimate,
  freezeUpEstimate,
  describeSatellite,
  describeRadar,
  dateRangeBack,
  addDays,
  daysBetween,
  seasonOf,
  timelineFromEntries,
  ageText,
  formatDate,
  formatShortDate,
  hasView,
  STEFAN_ALPHA_LOW,
  STEFAN_ALPHA_HIGH,
} from "./ice-logic.js";
import { iceWmsTileUrl, loadSeasonIndex, loadLakeSeason } from "./sources.js";

// How many days back the satellite timeline looks.
const WINDOW_DAYS = 45;
const JARVIWIKI_SEARCH = "https://www.jarviwiki.fi/index.php?search=";
const JARVIWIKI_ICE_GUIDE = "https://www.jarviwiki.fi/wiki/J%C3%A4rviwiki:Ohje/N%C3%A4in_teet_havainnot/J%C3%A4%C3%A4tilanne";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const params = new URLSearchParams(location.search);
const today = todayLocal();

const state = {
  asOf: null,
  dates: [],
  seasons: [], // from data/seasons/index.json
  lakes: [],
  files: new Map(), // lakeId -> {current, previous} season files (or null)
  timelines: new Map(), // lakeId -> [{date, status, ...}] newest first
  loaded: false,
  selected: params.get("lake"),
  mapDate: null,
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- boot

init().catch((err) => {
  console.error(err);
  $("#scan-status").innerHTML = `<span class="error">Could not load lake data: ${esc(err.message)}</span>`;
});

async function init() {
  $("#legend-items").innerHTML = ICE_CLASSES.map(
    (c) => `<li><span class="swatch" style="background:rgb(${c.rgb.join(",")})"></span>${esc(c.label)}</li>`,
  ).join("");

  const [masks, index, freezeModel] = await Promise.all([
    fetch("data/lakes.json").then((r) => r.json()),
    loadSeasonIndex(),
    fetch("data/freezeup-model.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  state.freezeModel = freezeModel;
  state.lakes = masks.lakes;
  state.seasons = index.seasons;
  if (!state.lakes.some((l) => l.id === state.selected)) state.selected = null;

  // Dates the data covers. Default to the newest day with data.
  const first = state.seasons[0]?.start;
  const last = state.seasons.at(-1)?.end;
  const wanted = params.get("date");
  state.asOf = /^\d{4}-\d{2}-\d{2}$/.test(wanted || "") ? wanted : last && last < today ? last : today;
  if (last && state.asOf > last) state.asOf = last;
  if (first && state.asOf < first) state.asOf = first;
  state.dates = dateRangeBack(state.asOf, WINDOW_DAYS);
  state.mapDate = addDays(state.asOf, -1);

  const asofInput = $("#asof");
  asofInput.value = state.asOf;
  if (first) asofInput.min = first;
  if (last) asofInput.max = last;
  asofInput.addEventListener("change", () => {
    if (!asofInput.value) return;
    const p = new URLSearchParams(location.search);
    p.set("date", asofInput.value);
    location.search = p.toString();
  });

  renderList();
  initMap();
  renderScanStatus();

  // Files for the season of the as-of date, plus the previous season when
  // the 45-day window reaches back into it.
  const current = seasonOf(state.asOf);
  const previous = seasonOf(state.dates.at(-1));
  await Promise.all(
    state.lakes.map(async (lake) => {
      const [cur, prev] = await Promise.all([
        loadLakeSeason(current, lake.id),
        previous !== current ? loadLakeSeason(previous, lake.id) : null,
      ]);
      state.files.set(lake.id, { current: cur, previous: prev });
      const entries = [...(prev?.satellite || []), ...(cur?.satellite || [])];
      state.timelines.set(lake.id, timelineFromEntries(entries, state.dates, lake.runs.length > 0));
    }),
  );
  state.loaded = true;

  const seen = state.dates.find((d) => state.lakes.some((l) => hasView(state.timelines.get(l.id)?.find((x) => x.date === d))));
  if (seen) setMapDate(seen);
  renderAll();
  if (state.selected) selectLake(state.selected);
}

function renderAll() {
  renderScanStatus();
  renderList();
  if (state.selected) renderDetail();
  updateMapStatus();
}

function renderScanStatus() {
  const season = state.seasons.find((s) => s.season === seasonOf(state.asOf || today));
  if (!state.loaded) {
    $("#scan-status").textContent = "Loading lake data…";
    return;
  }
  if (!season) {
    $("#scan-status").textContent = `No data for ${formatDate(state.asOf)}.`;
    return;
  }
  const updated = new Date(season.generated);
  const updatedText = updated.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const span = `${formatShortDate(state.dates.at(-1))} – ${formatShortDate(state.dates[0])}`;
  $("#scan-status").textContent = `Satellite days ${span}. Data updated ${updatedText}, covers up to ${formatDate(season.end)}.`;
}

// ---------------------------------------------------------------- lake list

function lakeSummary(lake) {
  if (!lake.runs.length) return { status: "unsupported", text: "Too small for the satellite product" };
  if (!state.loaded) return { status: "loading", text: "Loading…" };
  const tl = state.timelines.get(lake.id) || [];
  const view = latestView(tl);
  if (!view) {
    const files = state.files.get(lake.id);
    const r = describeRadar([...(files?.previous?.radar || []), ...(files?.current?.radar || [])], state.asOf, today);
    const radar = r.latest?.signal ? ` · radar ice signal ${formatShortDate(r.latest.date)}` : "";
    return { status: "nodata", text: `No satellite view since at least ${formatShortDate(state.dates.at(-1))}${radar}` };
  }
  const label = view.status === "partly" ? `${Math.round(view.iceShare * 100)}% ice` : STATUS_TEXT[view.status];
  return { status: view.status, text: `${label}, seen ${formatShortDate(view.date)} (${ageText(view.date, state.asOf, today)})`, view };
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
  updateMapStatus();
}

function renderDetail() {
  const lake = state.lakes.find((l) => l.id === state.selected);
  const el = $("#lake-detail");
  if (!lake) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const files = state.files.get(lake.id);
  el.innerHTML = `
    <header>
      <h2>${esc(lake.name)}</h2>
      <p>Pilot lake: ${esc(lake.why)}</p>
    </header>
    ${satelliteCard(lake, files)}
    ${radarCard(lake, files)}
    ${freezeCard(lake, files)}
    ${stationCard(lake, files)}
    ${estimateCard(lake, files)}
    ${communityCard(lake)}
    ${safetyCard()}
  `;
}

const sourceAge = (src) => (src?.fetched ? ` Fetched ${formatShortDate(src.fetched.slice(0, 10))}.` : "");

function satelliteCard(lake, files) {
  const tl = state.timelines.get(lake.id) || [];
  const satSrc = files?.current?.sources?.satellite;
  const src = `<p class="src">Source: SYKE, VIIRS lake ice extent (EO_MR_VIIRS_LIE), daily, published the next day.${sourceAge(satSrc)} ${
    lake.runs.length ? `Lake area seen by the satellite: ${lake.maskAreaKm2} km² (${lake.pixelCount} pixels).` : ""
  }</p>`;

  if (!lake.runs.length) {
    return `<div class="card"><h3>Satellite ice</h3>
      <p class="lead">Not supported: this lake is too small for the satellite ice product.</p>
      <p class="note">The product's lake mask has no pixels here. Week 4 tests Sentinel-2 (10 m) for lakes like this.</p>${src}</div>`;
  }
  if (!state.loaded) return `<div class="card"><h3>Satellite ice</h3><p class="note">Loading…</p>${src}</div>`;

  const view = latestView(tl);
  const lead = describeSatellite(tl, state.asOf, today);
  const latest = tl[0];
  let dl = "";
  if (view) {
    dl = `<dl>
      <dt>Last view</dt><dd>${formatDate(view.date)} (${ageText(view.date, state.asOf, today)})</dd>
      <dt>Ice cover</dt><dd>${Math.round(view.iceShare * 100)}% of the visible lake</dd>
      <dt>Visible that day</dt><dd>${Math.round(view.clearShare * 100)}% of the lake (cloud ${Math.round(view.cloudShare * 100)}%)</dd>
    </dl>`;
  }
  const notes = [];
  if (view && daysBetween(view.date, state.asOf) > 3) notes.push(`No satellite view for ${daysBetween(view.date, state.asOf)} days.`);
  if (!view) notes.push("November–January: optical satellites see nothing in the low winter light. See the radar below, which works in the dark.");
  if (latest && latest.status === "nodata" && latest.cloudShare > 0.5) notes.push(`Latest day (${formatShortDate(latest.date)}) was ${Math.round(latest.cloudShare * 100)}% cloud.`);
  const failed = tl.filter((d) => d.error).length;
  if (failed) notes.push(`${failed} day(s) failed to download and count as no view.`);
  if (lake.maskNote) notes.push(lake.maskNote);

  return `<div class="card"><h3>Satellite ice</h3>
    <p class="lead">${esc(lead)}</p>
    ${dl}
    ${timelineStrip(tl)}
    ${notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}
    ${src}</div>`;
}

function timelineStrip(tl) {
  const oldestFirst = [...tl].reverse();
  const cells = oldestFirst
    .map((d) => {
      const title = `${formatDate(d.date)}: ${STATUS_TEXT[d.status] || d.status}${hasView(d) ? `, ${Math.round(d.iceShare * 100)}% ice` : ""}${
        d.cloudShare ? `, cloud ${Math.round(d.cloudShare * 100)}%` : ""
      }`;
      return `<span class="${d.status}" title="${esc(title)}"></span>`;
    })
    .join("");
  return `<div class="timeline" style="--days:${oldestFirst.length}" role="img" aria-label="Satellite status for the last ${oldestFirst.length} days">${cells}</div>
    <div class="timeline-axis"><span>${formatShortDate(oldestFirst[0].date)}</span><span>
      <span class="chip frozen">frozen</span> <span class="chip partly">partly</span> <span class="chip open">open</span> <span class="chip nodata">no view</span>
    </span><span>${formatShortDate(oldestFirst.at(-1).date)}</span></div>`;
}

function radarCard(lake, files) {
  const head = `<div class="card"><h3>Radar (Sentinel-1)</h3>`;
  const rSrc = files?.current?.sources?.radar;
  const src = `<p class="src">Source: Copernicus Sentinel-1 via the Copernicus Data Space. Sees through cloud and darkness, every 1–6 days.${sourceAge(rSrc)} <a href="https://github.com/tharna/rannalle/blob/main/docs/week2-radar.md">How the ice signal works</a></p></div>`;
  if (!state.loaded) return `${head}<p class="note">Loading…</p>${src}`;
  if (!lake.runs.length) return `${head}<p class="lead">Not supported: the lake is too small for the radar method.</p>${src}`;
  const passes = [...(files?.previous?.radar || []), ...(files?.current?.radar || [])];
  if (!passes.length) {
    const why = rSrc?.error ? ` (${rSrc.error})` : "";
    return `${head}<p class="note">No radar data for this season${esc(why)}.</p>${src}`;
  }
  const r = describeRadar(passes, state.asOf, today);
  const notes = [];
  if (r.lastSignal && r.lastSignal.date !== r.latest.date) notes.push(`Last ice signal: ${formatShortDate(r.lastSignal.date)} (${ageText(r.lastSignal.date, state.asOf, today)}).`);
  notes.push("Radar can confirm ice but not open water. It picks up settled ice from about 1–3 weeks after freeze-up and is weak on small lakes.");
  if (rSrc?.error) notes.push(`Last update failed: ${rSrc.error}`);

  const byDate = new Map();
  for (const p of passes) if (!byDate.has(p.date) || p.signal) byDate.set(p.date, p);
  const cells = [...state.dates]
    .reverse()
    .map((d) => {
      const p = byDate.get(d);
      const cls = p ? (p.signal ? "signal" : "pass") : "none";
      const title = p ? `${formatDate(d)}: ${p.signal ? "ice signal" : "no clear ice signal"} (orbit ${p.orbit})` : `${formatDate(d)}: no radar pass`;
      return `<span class="${cls}" title="${esc(title)}"></span>`;
    })
    .join("");
  return `${head}<p class="lead">${esc(r.lead)}</p>
    <div class="timeline radar" style="--days:${state.dates.length}" role="img" aria-label="Radar passes for the last ${state.dates.length} days">${cells}</div>
    <div class="timeline-axis"><span>${formatShortDate(state.dates.at(-1))}</span><span>
      <span class="chip signal">ice signal</span> <span class="chip nodata">no clear signal</span>
    </span><span>${formatShortDate(state.dates[0])}</span></div>
    ${notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}${src}`;
}

function freezeCard(lake, files) {
  const head = `<div class="card"><h3>Freeze-over (air-temperature model)</h3>`;
  const src = `<p class="src">Calibrated on SYKE observer records 1990–2024 and FMI temperatures. <a href="https://github.com/tharna/rannalle/blob/main/docs/freezeup-model.md">How the model works</a></p></div>`;
  if (!state.loaded) return `${head}<p class="note">Loading…</p>${src}`;
  const params = state.freezeModel?.lakes?.[lake.id];
  if (!params) return `${head}<p class="note">Not calibrated for this lake. Small, shallow lakes freeze much earlier than the observed lakes the model learned from.</p>${src}`;
  const daily = (files?.current?.weather?.daily || []).filter((d) => d.date <= state.asOf);
  const est = freezeUpEstimate(daily, params);
  if (!est) return `${head}<p class="note">No temperature data for this date.</p>${src}`;
  const e = params.error;
  const notes = [
    "An estimate from air temperatures, not an observation. It says nothing about whether the ice holds.",
    `${params.note} Mean error ${e.mae} days; within a week in ${Math.round(e.within7 * 100)}% of past winters.`,
  ];
  let lead;
  if (est.date) {
    // error = model - observed, so observed lies in [model - p90, model - p10]
    const lo = addDays(est.date, -e.p90);
    const hi = addDays(est.date, -e.p10);
    lead = `The model puts freeze-over at ${formatShortDate(est.date)}.`;
    notes.unshift(`Judging by past winters, the real date is most likely between ${formatShortDate(lo)} and ${formatShortDate(hi)} (8 in 10 winters).`);
    if (state.asOf < hi) notes.unshift("The lake may not be frozen over yet.");
  } else {
    lead = `Not frozen over yet by the model: ${Math.round(est.progress * 100)}% of the cooling it needs (temperatures to ${formatShortDate(est.lastDate)}).`;
  }
  return `${head}<p class="lead">${esc(lead)}</p>${notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}${src}`;
}

function stationCard(lake, files) {
  const head = `<div class="card"><h3>Measured ice thickness (nearest SYKE station)</h3>`;
  const srcInfo = files?.current?.sources?.stations;
  const src = `<p class="src">Source: SYKE hydrology API, ice thickness stations, measured about every 10 days near shore.${sourceAge(srcInfo)}</p></div>`;
  if (!state.loaded) return `${head}<p class="note">Loading…</p>${src}`;
  if (!files?.current) return `${head}<p class="note">No station data for this season.</p>${src}`;
  if (srcInfo?.error) return `${head}<p class="error">Station data unavailable in the last update: ${esc(srcInfo.error)}</p>${src}`;

  const asOf = state.asOf;
  const rows = files.current.stations.map((s, i) => {
    const sameLake = s.lake && lake.name.toLowerCase().startsWith(s.lake.toLowerCase());
    const where = `${esc(s.name)} · ${Math.round(s.distanceKm)} km from the lake centre${sameLake ? "" : `, on ${esc(s.lake || "another lake")}`}`;
    if (!s.readings) return `<p class="note">${where}: readings failed to download.</p>`;
    const latest = s.readings.find((r) => r.date <= asOf && (r.total != null || r.weak));
    if (!latest) return `<p class="${i === 0 ? "lead" : "note"}">No readings yet this season</p><p class="note">${where}</p>`;
    const age = ageText(latest.date, asOf, today);
    let lead;
    if (latest.weak && !(latest.total > 0)) lead = `Ice in sight but too weak to measure, ${formatShortDate(latest.date)} (${age})`;
    else if (latest.total === 0) lead = `No ice at the station, ${formatShortDate(latest.date)} (${age})`;
    else lead = `${latest.total} cm near shore, ${formatShortDate(latest.date)} (${age})`;
    const parts = [];
    if (latest.clearIce != null) parts.push(`clear ice ${latest.clearIce} cm`);
    if (latest.slush != null) parts.push(`slush ice ${latest.slush} cm`);
    if (latest.snow != null) parts.push(`snow ${latest.snow} cm`);
    return `<p class="${i === 0 ? "lead" : "note"}">${esc(lead)}</p>
      <p class="note">${where}${parts.length ? ` · ${esc(parts.join(", "))}` : ""}</p>`;
  });
  return `${head}${rows.join("")}<p class="note">A shore reading says little about open basins, bays, inflows or currents.</p>${src}`;
}

function estimateCard(lake, files) {
  const head = `<div class="card"><h3>Air-temperature estimate (not a measurement)</h3>`;
  const wSrc = files?.current?.sources?.weather;
  const src = `<p class="src">Source: FMI open data, daily mean air temperature (CC BY 4.0).${sourceAge(wSrc)} Stefan's law, ${STEFAN_ALPHA_LOW}–${STEFAN_ALPHA_HIGH} cm per √(°C·day): low end for snow-covered ice, high end for clear ice.</p></div>`;
  if (!state.loaded) return `${head}<p class="note">Loading…</p>${src}`;
  const weather = files?.current?.weather;
  if (!weather) return `${head}<p class="error">No temperature data${wSrc?.error ? `: ${esc(wSrc.error)}` : ""}.</p>${src}`;
  const daily = weather.daily.filter((d) => d.date <= state.asOf);

  const est = thicknessEstimate(state.timelines.get(lake.id) || [], daily, state.asOf);
  if (est.kind === "open") {
    return `${head}<p class="lead">No estimate: the satellite saw open water ${ageText(est.view.date, state.asOf, today)}.</p>${src}`;
  }
  if (est.kind === "none") return `${head}<p class="error">No temperature data for this date.</p>${src}`;
  const { fdd, range } = est;
  const why = {
    "satellite-ice": `since the satellite first saw continuous ice (${formatShortDate(est.from)})`,
    "last-open": `since the last satellite view of open water (${formatShortDate(addDays(est.from, -1))})`,
    air: `since the air started staying below 0 °C (${formatShortDate(est.from)})`,
  }[est.basis];
  const station = `FMI station ${Math.round(weather.distanceKm)} km from the lake centre, data to ${formatShortDate(fdd?.lastDate || state.asOf)}.`;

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
    <p class="note">Ice reports by people on the lake live in SYKE's Järvi-meriwiki. The app does not read them yet: the access route is being confirmed with SYKE.</p>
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
  if (date > state.asOf) date = state.asOf;
  state.mapDate = date;
  $("#map-date-label").textContent = formatDate(date);
  $("#map-next").disabled = date >= state.asOf;
  const src = map?.getSource?.("ice");
  if (src) src.setTiles([iceWmsTileUrl(date)]);
}

function updateMapStatus() {
  if (!map || !map.getSource("lakes")) return;
  for (const l of state.lakes) {
    if (l.outline) map.setFeatureState({ source: "lakes", id: l.id }, { selected: l.id === state.selected });
  }
}
