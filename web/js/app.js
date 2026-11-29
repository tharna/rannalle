import {
  ICE_CLASSES,
  statusText,
  describeSentinel2,
  haversineKm,
  latestView,
  thicknessEstimate,
  freezeUpEstimate,
  lakeOverview,
  recentReports,
  freezeUpProjection,
  latestWaterTemp,
  combinedEstimate,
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
import { t, tOr, setLang, getLang, LANGS, fmtDateTime } from "./i18n.js";
import { iceWmsTileUrl, loadSeasonIndex, loadLakeSeason } from "./sources.js";

// How many days back the satellite timeline looks.
const WINDOW_DAYS = 45;
const REPORT_DAYS = 30;
const JARVIWIKI_SEARCH = "https://www.jarviwiki.fi/index.php?search=";
const jarviwikiUrl = (title) => `https://www.jarviwiki.fi/wiki/${encodeURIComponent(title.replace(/ /g, "_")).replace(/%2F/g, "/")}`;
// Järvi-meriwiki's observation tool (works on phones, no install).
const JARVIWIKI_REPORT = "https://www.jarviwiki.fi/havaintolahetti/";
const DOCS = "https://github.com/tharna/rannalle/blob/main/docs/";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const params = new URLSearchParams(location.search);
const today = todayLocal();

// Map layers: the app's own estimate per lake, SYKE's VIIRS lake ice, NASA's
// daily true-colour satellite image, or the base map only.
const MAP_LAYERS = ["estimate", "ice", "truecolor", "none"];
const LEVEL_COLORS = {
  "observed-frozen": "#cfe3f6",
  "very-likely-frozen": "#cfe3f6",
  "likely-frozen": "#9fc0e0",
  uncertain: "#b9c0c9",
  "likely-open": "#4f7cab",
  "observed-open": "#2c5a88",
};
// NASA GIBS: daily VIIRS true-colour mosaic, public, no key.
const gibsUrl = (date) =>
  `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`;


const state = {
  asOf: null,
  dates: [],
  seasons: [], // from data/seasons/index.json
  lakes: [],
  files: new Map(), // lakeId -> {current, previous} season files (or null)
  timelines: new Map(), // lakeId -> [{date, status, ...}] newest first
  freezeModel: null,
  loaded: false,
  selected: params.get("lake"),
  mapDate: null,
  mapLayer: "estimate",
  userPos: null, // {lat, lon} from the device, only in this browser
  showAll: false, // lake list: all lakes instead of the nearest three
  filter: "",
  openCards: new Set(), // folded detail cards the person opened
  autoSelect: !params.get("lake"),
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (x) => Math.round(x * 100);
const km = (x) => Math.round(x);

// ---------------------------------------------------------------- language

function chooseLanguage() {
  let lang = params.get("lang");
  if (!LANGS.includes(lang)) {
    try {
      lang = localStorage.getItem("rannalle.lang");
    } catch {
      lang = null;
    }
  }
  setLang(LANGS.includes(lang) ? lang : "fi");
  try {
    localStorage.setItem("rannalle.lang", getLang());
  } catch {
    /* private mode: fine */
  }
  document.documentElement.lang = getLang();
  document.title = t("app.title");
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll("[data-i18n-aria]")) el.setAttribute("aria-label", t(el.dataset.i18nAria));
  const sw = $("#lang-switch");
  sw.textContent = t("app.lang");
  sw.lang = getLang() === "fi" ? "en" : "fi";
  sw.addEventListener("click", () => {
    const p = new URLSearchParams(location.search);
    p.set("lang", getLang() === "fi" ? "en" : "fi");
    location.search = p.toString();
  });
}

// ---------------------------------------------------------------- boot

chooseLanguage();
init().catch((err) => {
  console.error(err);
  $("#scan-status").innerHTML = `<span class="error">${esc(t("app.loadFailed", { msg: err.message }))}</span>`;
});

async function init() {
  initLayerPicker();
  initListControls();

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
  renderLegend();

  const asofInput = $("#asof");
  asofInput.value = state.asOf;
  const todayBtn = $("#asof-today");
  const latest = last && last < today ? last : today;
  todayBtn.disabled = state.asOf === latest;
  todayBtn.addEventListener("click", () => {
    const p = new URLSearchParams(location.search);
    p.delete("date");
    location.search = p.toString();
  });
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
  initLocation();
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
    $("#scan-status").textContent = t("app.loading");
    return;
  }
  if (!season) {
    $("#scan-status").textContent = t("app.noData", { date: formatDate(state.asOf) });
    return;
  }
  $("#scan-status").textContent = t("app.dataStatus", {
    span: `${formatShortDate(state.dates.at(-1))} – ${formatShortDate(state.dates[0])}`,
    updated: fmtDateTime(season.generated),
    end: formatDate(season.end),
  });
}

// ---------------------------------------------------------------- per-lake data

const radarPasses = (files) => [...(files?.previous?.radar || []), ...(files?.current?.radar || [])];
const s2Passes = (files) => [...(files?.previous?.sentinel2 || []), ...(files?.current?.sentinel2 || [])];
const dailyTemps = (files) => (files?.current?.weather?.daily || []).filter((d) => d.date <= state.asOf);

function freezeFor(lake, files) {
  const params = state.freezeModel?.lakes?.[lake.id];
  if (!params) return null;
  const est = freezeUpEstimate(dailyTemps(files), params);
  return est ? { est, params } : null;
}

/** Forecast run of the freeze-over model, only when viewing current conditions. */
function projectionFor(lake, files) {
  const params = state.freezeModel?.lakes?.[lake.id];
  const fc = files?.current?.forecast;
  if (!params || !fc?.daily?.length || state.asOf < addDays(fc.issued.slice(0, 10), -1)) return null;
  return freezeUpProjection(dailyTemps(files), fc.daily, params);
}

function projectionText(p) {
  return p.date
    ? t("sum.fact.forecast", { date: formatShortDate(p.date) })
    : t("sum.fact.forecastNot", { until: formatShortDate(p.until), pct: pct(p.progress) });
}

function overviewFor(lake) {
  const files = state.files.get(lake.id);
  return lakeOverview({
    timeline: state.timelines.get(lake.id) || [],
    radarPasses: radarPasses(files),
    sentinel2: s2Passes(files),
    supported: lake.runs.length > 0,
    freeze: freezeFor(lake, files),
    stations: files?.current?.stations || [],
    asOf: state.asOf,
    realToday: today,
  });
}

const age = (date) => ageText(date, state.asOf, today);

function estimateFor(lake) {
  const files = state.files.get(lake.id);
  return combinedEstimate({
    overview: overviewFor(lake),
    observers: files?.current?.observers || [],
    reports: allReports(lake),
    asOf: state.asOf,
    lakeName: lake.name,
  });
}

/** One evidence line. */
function evidenceText(e) {
  const p = { date: formatShortDate(e.date), age: age(e.date) };
  switch (e.source) {
    case "satellite":
      return t("ev.satellite", { ...p, status: statusText(e.status) });
    case "sentinel2":
      return t("ev.sentinel2", { ...p, status: t(`s2.status.${e.status}`) });
    case "observer":
      return t("ev.observer", { ...p, event: t(`event.${e.event}`), site: e.site });
    case "radar":
      return t("ev.radar", p);
    case "station":
      return t("ev.station", { ...p, value: stationValue(e.reading), name: e.name });
    case "report":
      return t("ev.report", { ...p, what: t(`cat.${e.category}`), lake: e.onLake ? t("community.thisLake") : e.lake });
    case "model":
      return e.phase === "frozen" || e.phase === "now"
        ? t(`ev.model.${e.phase}`, { date: formatShortDate(e.date) })
        : t("ev.model.notYet", { pct: pct(e.progress) });
    default:
      return e.source;
  }
}

/** Headline sentence for an overview. */
function headline(o) {
  switch (o.basis) {
    case "satellite":
      if (o.status === "partly") return t("sum.satellite.partly", { pct: pct(o.view.iceShare), age: age(o.view.date) });
      return t(`sum.satellite.${o.status}`, { age: age(o.view.date) });
    case "sentinel2":
      return t(`sum.s2.${o.status}`, { age: age(o.s2.date) });
    case "radar":
      return t("sum.radar", { age: age(o.radar.latest.date) });
    case "model":
      if (!o.model.date) return t("sum.model.notYet", { pct: pct(o.model.progress) });
      return t(o.model.phase === "now" ? "sum.model.now" : "sum.model.frozen", { date: formatShortDate(o.model.date) });
    default:
      return o.status === "unsupported" ? t("sum.unsupported") : t("sum.unknown");
  }
}

function stationValue(r) {
  if (r.weak && !(r.total > 0)) return t("station.weakShort");
  if (r.total === 0) return t("station.noIceShort");
  return `${r.total} cm`;
}

/** One line per source, newest information first within each. */
function facts(o, lake) {
  const out = [];
  if (lake.runs.length) {
    out.push(
      o.view
        ? t("sum.fact.satellite", { status: statusText(o.view.status), date: formatShortDate(o.view.date), age: age(o.view.date) })
        : t("sum.fact.satelliteNone", { date: formatShortDate(state.dates.at(-1)) }),
    );
    if (o.s2) out.push(t("sum.fact.s2", { status: t(`s2.status.${o.s2.status}`), date: formatShortDate(o.s2.date), age: age(o.s2.date) }));
    if (o.radar.latest) {
      out.push(
        t("sum.fact.radar", {
          what: t(o.radar.latest.signal ? "radar.cell.signal" : "radar.cell.none"),
          date: formatShortDate(o.radar.latest.date),
          age: age(o.radar.latest.date),
        }),
      );
    }
  }
  if (o.model && !o.model.contradicted) {
    out.push(
      o.model.date
        ? t("sum.fact.model", { date: formatShortDate(o.model.date), lo: formatShortDate(o.model.window[0]), hi: formatShortDate(o.model.window[1]) })
        : t("sum.fact.modelNotYet", { pct: pct(o.model.progress) }),
    );
  }
  const files = state.files.get(lake.id);
  const proj = !o.model?.contradicted ? projectionFor(lake, files) : null;
  if (proj) out.push(projectionText(proj));
  const w = latestWaterTemp(files?.current?.water, state.asOf);
  if (w) out.push(t("sum.fact.water", { t: w.t, date: formatShortDate(w.date), age: age(w.date), site: w.site, km: km(w.distanceKm) }));
  const lastObs = (files?.current?.observers || []).filter((e) => e.date <= state.asOf).at(-1);
  if (lastObs) out.push(t("sum.fact.observer", { event: t(`event.${lastObs.event}`), site: lastObs.site, km: km(lastObs.distanceKm), date: formatShortDate(lastObs.date), age: age(lastObs.date) }));
  const report = recentReports(allReports(lake), state.asOf, { days: REPORT_DAYS, limit: 1 })[0];
  if (report) out.push(t("sum.fact.report", reportParams(report)));
  const first = (state.files.get(lake.id)?.current?.stations || [])[0];
  if (o.station) {
    const r = o.station.reading;
    out.push(t("sum.fact.station", { value: stationValue(r), date: formatShortDate(r.date), age: age(r.date), name: o.station.name, km: km(o.station.distanceKm) }));
  } else if (first) {
    out.push(t("sum.fact.stationNone", { name: first.name }));
  }
  return out;
}

// ---------------------------------------------------------------- lake list

// ---------------------------------------------------------------- location

/** Distance from a point to a lake: nearest outline vertex, else its centre. */
function lakeDistanceKm(lake, pos) {
  const pts = [];
  const walk = (c) => (typeof c[0] === "number" ? pts.push(c) : c.forEach(walk));
  if (lake.outline) walk(lake.outline.coordinates);
  if (!pts.length) pts.push([lake.center[1], lake.center[0]]);
  return Math.min(...pts.map(([lon, lat]) => haversineKm(pos.lat, pos.lon, lat, lon)));
}

function sortedLakes(ref = state.userPos) {
  if (!ref) return state.lakes;
  return [...state.lakes].map((l) => ({ l, d: lakeDistanceKm(l, ref) })).sort((a, b) => a.d - b.d).map((x) => x.l);
}

const NEAREST_SHOWN = 3;
const fold = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** The lakes the list shows: matches of the name filter; or, with a lake
 * selected, the three nearest (to the device, else to that lake); or all. */
function visibleLakes() {
  const q = fold(state.filter.trim());
  if (q) return { shown: sortedLakes().filter((l) => fold(l.name).includes(q)), hidden: 0 };
  const sel = state.lakes.find((l) => l.id === state.selected);
  if (!sel || state.showAll) return { shown: sortedLakes(), hidden: 0 };
  const ref = state.userPos || { lat: sel.center[0], lon: sel.center[1] };
  let near = sortedLakes(ref).slice(0, NEAREST_SHOWN);
  if (!near.includes(sel)) near = [sel, ...near.slice(0, NEAREST_SHOWN - 1)];
  return { shown: near, hidden: state.lakes.length - near.length };
}

function setUserPos(lat, lon) {
  state.userPos = { lat, lon };
  const status = $("#geo-status");
  status.hidden = false;
  status.textContent = t("geo.sorted");
  // Select the nearest lake, unless the person already picked one.
  if (state.autoSelect) {
    state.autoSelect = false;
    const nearest = sortedLakes()[0];
    if (nearest) selectLake(nearest.id, { fly: !!map });
    return;
  }
  renderList();
}

function locate() {
  const status = $("#geo-status");
  if (!navigator.geolocation) {
    status.hidden = false;
    status.textContent = t("geo.unsupported");
    return;
  }
  status.hidden = false;
  status.textContent = t("geo.asking");
  navigator.geolocation.getCurrentPosition(
    (p) => setUserPos(p.coords.latitude, p.coords.longitude),
    (err) => (status.textContent = t(err.code === 1 ? "geo.denied" : "geo.failed")),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 },
  );
}

function initLocation() {
  $("#locate").addEventListener("click", locate);
  // Read the location at once only when the person has already allowed it;
  // otherwise wait for the button, so the page does not open with a prompt.
  navigator.permissions
    ?.query({ name: "geolocation" })
    .then((p) => p.state === "granted" && locate())
    .catch(() => {});
}

function initListControls() {
  const input = $("#lake-filter");
  input.placeholder = t("list.filter");
  input.addEventListener("input", () => {
    state.filter = input.value;
    renderList();
  });
  $("#list-more").addEventListener("click", () => {
    state.showAll = !state.showAll;
    renderList();
  });
}

function renderList() {
  const { shown, hidden } = visibleLakes();
  const more = $("#list-more");
  const canShrink = state.showAll && state.selected && !state.filter.trim();
  more.hidden = !(hidden > 0 || canShrink);
  more.textContent = hidden > 0 ? t("list.more", { n: state.lakes.length }) : t("list.less", { n: NEAREST_SHOWN });
  $("#lake-list").innerHTML = (shown.length ? shown : [])
    .map((lake) => {
      let status = "loading";
      let line = t("loading");
      if (state.loaded) {
        const o = overviewFor(lake);
        status = lake.runs.length || o.station ? estimateFor(lake).level : "unsupported";
        line = headline(o);
      }
      const dist = state.userPos ? `<span class="dist">${esc(t("geo.km", { km: Math.round(lakeDistanceKm(lake, state.userPos)) }))}</span>` : "";
      return `<li><button type="button" class="lake-btn" data-lake="${esc(lake.id)}" aria-pressed="${lake.id === state.selected}">
        <span class="name">${esc(lake.name)}${dist}</span>
        <span class="chip ${status}">${esc(status === "loading" || status === "unsupported" ? statusText(status) : t(`level.${status}`))}</span>
        <span class="line">${esc(line)}</span>
      </button></li>`;
    })
    .join("") || `<li class="note">${esc(t("list.none"))}</li>`;
  for (const btn of document.querySelectorAll(".lake-btn")) {
    btn.addEventListener("click", () => selectLake(btn.dataset.lake, { fly: true }));
  }
}

// ---------------------------------------------------------------- lake detail

function selectLake(id, { fly = false } = {}) {
  state.selected = id;
  state.autoSelect = false;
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
      <p>${esc(t("app.pilot", { why: tOr(`lake.${lake.id}.why`, lake.why) }))}${
        lake.jarviwiki ? ` · <a href="${esc(jarviwikiUrl(lake.jarviwiki))}" target="_blank" rel="noopener">${esc(t("lake.jarviwiki"))}</a>` : ""
      }</p>
    </header>
    ${summaryCard(lake)}
    ${sentinel2Card(lake, files)}
    ${stationCard(lake, files)}
    ${communityCard(lake)}
    ${folded("satellite", satelliteCard(lake, files))}
    ${folded("radar", radarCard(lake, files))}
    ${folded("freeze", freezeCard(lake, files))}
    ${folded("estimate", estimateCard(lake, files))}
    ${safetyCard()}
  `;
  for (const d of el.querySelectorAll("details.fold")) {
    d.addEventListener("toggle", () => (d.open ? state.openCards.add(d.dataset.card) : state.openCards.delete(d.dataset.card)));
  }
}

/** A card that starts folded under its title (the less-used sources). */
function folded(id, html) {
  return html
    .replace(/^<div class="card([^"]*)">/, `<details class="card fold$1" data-card="${id}"${state.openCards.has(id) ? " open" : ""}>`)
    .replace(/<h3>(.*?)<\/h3>/, "<summary><h3>$1</h3></summary>")
    .replace(/<\/div>$/, "</details>");
}

const notes = (list) => list.map((n) => `<p class="note">${esc(n)}</p>`).join("");
const sourceAge = (src) => (src?.fetched ? ` ${t("source.fetched", { date: formatShortDate(src.fetched.slice(0, 10)) })}` : "");
const card = (title, body, extra = "") => `<div class="card${extra}"><h3>${esc(title)}</h3>${body}</div>`;
const loadingCard = (title, src = "") => card(title, `<p class="note">${esc(t("loading"))}</p>${src}`);

function summaryCard(lake) {
  if (!state.loaded) return loadingCard(t("sum.title"));
  const o = overviewFor(lake);
  const c = estimateFor(lake);
  const list = (items) => `<ul class="facts">${items.map((e) => `<li>${esc(evidenceText(e))}</li>`).join("")}</ul>`;
  const pro = c.evidence.filter((e) => e.weight > 0);
  const con = c.evidence.filter((e) => e.weight < 0);
  const evidence = c.evidence.length
    ? `${pro.length ? `<p class="ev-head">${esc(t("sum.for"))}</p>${list(pro)}` : ""}${con.length ? `<p class="ev-head">${esc(t("sum.against"))}</p>${list(con)}` : ""}`
    : `<p class="note">${esc(t("sum.noEvidence"))}</p>`;
  return card(
    t("sum.title"),
    `<p class="lead"><span class="chip ${c.level}">${esc(t(`level.${c.level}`))}</span></p>
    ${evidence}
    <details class="all-data"><summary>${esc(t("sum.allData"))}</summary>
      <p class="note">${esc(headline(o))}</p>
      <ul class="facts">${facts(o, lake).map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
    </details>
    <p class="never">${esc(t("sum.never"))}</p>`,
    " summary",
  );
}

function satelliteCard(lake, files) {
  const title = t("sat.title");
  const tl = state.timelines.get(lake.id) || [];
  const satSrc = files?.current?.sources?.satellite;
  const src = `<p class="src">${esc(t("sat.src"))}${esc(sourceAge(satSrc))} ${
    lake.runs.length ? esc(t("sat.area", { km2: lake.maskAreaKm2, px: lake.pixelCount })) : ""
  }</p>`;

  if (!lake.runs.length) return card(title, `<p class="lead">${esc(t("sat.unsupported"))}</p>${notes([t("sat.unsupportedNote")])}${src}`);
  if (!state.loaded) return loadingCard(title, src);

  const view = latestView(tl);
  const latest = tl[0];
  let dl = "";
  if (view) {
    dl = `<dl>
      <dt>${esc(t("sat.lastView"))}</dt><dd>${esc(formatDate(view.date))} (${esc(age(view.date))})</dd>
      <dt>${esc(t("sat.iceCover"))}</dt><dd>${esc(t("sat.iceCoverValue", { pct: pct(view.iceShare) }))}</dd>
      <dt>${esc(t("sat.visible"))}</dt><dd>${esc(t("sat.visibleValue", { pct: pct(view.clearShare), cloud: pct(view.cloudShare) }))}</dd>
    </dl>`;
  }
  const n = [];
  if (view && daysBetween(view.date, state.asOf) > 3) n.push(t("sat.noViewFor", { n: daysBetween(view.date, state.asOf) }));
  if (!view) n.push(t("sat.dark"));
  if (latest && latest.status === "nodata" && latest.cloudShare > 0.5) n.push(t("sat.cloudy", { date: formatShortDate(latest.date), pct: pct(latest.cloudShare) }));
  const failed = tl.filter((d) => d.error).length;
  if (failed) n.push(t("sat.failed", { n: failed }));
  if (lake.maskNote) n.push(tOr(`lake.${lake.id}.mask`, lake.maskNote));

  return card(title, `<p class="lead">${esc(describeSatellite(tl, state.asOf, today))}</p>${dl}${timelineStrip(tl)}${notes(n)}${src}`);
}

function timelineStrip(tl) {
  const oldestFirst = [...tl].reverse();
  const cells = oldestFirst
    .map((d) => {
      const parts = [`${formatDate(d.date)}: ${statusText(d.status)}`];
      if (hasView(d)) parts.push(t("sat.iceShare", { pct: pct(d.iceShare) }));
      if (d.cloudShare) parts.push(t("sat.cloudShare", { pct: pct(d.cloudShare) }));
      return `<span class="${d.status}" title="${esc(parts.join(", "))}"></span>`;
    })
    .join("");
  return `<div class="timeline" style="--days:${oldestFirst.length}" role="img" aria-label="${esc(t("sat.timeline", { n: oldestFirst.length }))}">${cells}</div>
    <div class="timeline-axis"><span>${formatShortDate(oldestFirst[0].date)}</span><span>
      <span class="chip frozen">${esc(t("legend.frozen"))}</span> <span class="chip partly">${esc(t("legend.partly"))}</span> <span class="chip open">${esc(t("legend.open"))}</span> <span class="chip nodata">${esc(t("legend.noview"))}</span>
    </span><span>${formatShortDate(oldestFirst.at(-1).date)}</span></div>`;
}

/** Copernicus Browser, true colour, on that day over the lake (for checking by eye). */
const browserUrl = (lake, date) =>
  `https://browser.dataspace.copernicus.eu/?zoom=11&lat=${lake.center[0]}&lng=${lake.center[1]}&themeId=DEFAULT-THEME` +
  `&datasetId=S2_L2A_CDAS&fromTime=${date}T00%3A00%3A00.000Z&toTime=${date}T23%3A59%3A59.999Z&layerId=1_TRUE_COLOR`;

function sentinel2Card(lake, files) {
  const title = t("s2.title");
  const sSrc = files?.current?.sources?.sentinel2;
  const src = `<p class="src">${esc(t("s2.src"))}${esc(sourceAge(sSrc))} <a href="${DOCS}sentinel2-test-2025-26.md">${esc(t("s2.how"))}</a></p>`;
  if (!state.loaded) return loadingCard(title, src);
  if (!lake.runs.length) return card(title, `<p class="lead">${esc(t("s2.unsupported"))}</p>${src}`);
  const passes = s2Passes(files);
  if (!passes.length) return card(title, `<p class="note">${esc(t("s2.none", { why: sSrc?.error ? ` (${sSrc.error})` : "" }))}</p>${src}`);
  const d = describeSentinel2(passes, state.asOf);
  const v = d.view;
  const lead = v
    ? t(`s2.lead.${v.status}`, { date: formatShortDate(v.date), age: age(v.date), ice: pct(v.ice ?? 0), clear: pct(v.clear) })
    : t("s2.noView", { date: formatShortDate(state.dates.at(-1)) });
  const n = [];
  if (d.latest && v && d.latest.date !== v.date) n.push(t("s2.cloudSince", { date: formatShortDate(d.latest.date) }));
  n.push(t("s2.limits"));
  if (sSrc?.error) n.push(t("s2.failed", { msg: sSrc.error }));
  const byDate = new Map(passes.map((p) => [p.date, p]));
  const cls = { frozen: "frozen", open: "open", partly: "partly", unsure: "partly", cloud: "nodata" };
  const cells = [...state.dates]
    .reverse()
    .map((day) => {
      const p = byDate.get(day);
      const what = p ? t(`s2.status.${p.status}`) : t("s2.cell.noPass");
      return `<span class="${p ? cls[p.status] : "none"}" title="${esc(`${formatDate(day)}: ${what}`)}"></span>`;
    })
    .join("");
  const link = v ? `<a class="btn" href="${esc(browserUrl(lake, v.date))}" target="_blank" rel="noopener">${esc(t("s2.browser", { date: formatShortDate(v.date) }))}</a>` : "";
  return card(
    title,
    `<p class="lead">${esc(lead)}</p>
    <div class="timeline radar" style="--days:${state.dates.length}" role="img" aria-label="${esc(t("s2.timeline", { n: state.dates.length }))}">${cells}</div>
    <div class="timeline-axis"><span>${formatShortDate(state.dates.at(-1))}</span><span>${formatShortDate(state.dates[0])}</span></div>
    ${link}${notes(n)}${src}`,
  );
}

function radarCard(lake, files) {
  const title = t("radar.title");
  const rSrc = files?.current?.sources?.radar;
  const src = `<p class="src">${esc(t("radar.src"))}${esc(sourceAge(rSrc))} <a href="${DOCS}week2-radar.md">${esc(t("radar.how"))}</a></p>`;
  if (!state.loaded) return loadingCard(title, src);
  if (!lake.runs.length) return card(title, `<p class="lead">${esc(t("radar.unsupported"))}</p>${src}`);
  const passes = radarPasses(files);
  if (!passes.length) return card(title, `<p class="note">${esc(t("radar.none", { why: rSrc?.error ? ` (${rSrc.error})` : "" }))}</p>${src}`);
  const r = describeRadar(passes, state.asOf, today);
  const n = [];
  if (r.lastSignal && r.lastSignal.date !== r.latest.date) n.push(t("radar.lastSignal", { date: formatShortDate(r.lastSignal.date), age: age(r.lastSignal.date) }));
  n.push(t("radar.limits"));
  if (rSrc?.error) n.push(t("radar.failed", { msg: rSrc.error }));

  const byDate = new Map();
  for (const p of passes) if (!byDate.has(p.date) || p.signal) byDate.set(p.date, p);
  const cells = [...state.dates]
    .reverse()
    .map((d) => {
      const p = byDate.get(d);
      const cls = p ? (p.signal ? "signal" : "pass") : "none";
      const what = p ? `${t(p.signal ? "radar.cell.signal" : "radar.cell.none")} (${t("radar.orbit", { orbit: p.orbit })})` : t("radar.cell.noPass");
      return `<span class="${cls}" title="${esc(`${formatDate(d)}: ${what}`)}"></span>`;
    })
    .join("");
  return card(
    title,
    `<p class="lead">${esc(r.lead)}</p>
    <div class="timeline radar" style="--days:${state.dates.length}" role="img" aria-label="${esc(t("radar.timeline", { n: state.dates.length }))}">${cells}</div>
    <div class="timeline-axis"><span>${formatShortDate(state.dates.at(-1))}</span><span>
      <span class="chip signal">${esc(t("legend.signal"))}</span> <span class="chip nodata">${esc(t("legend.noSignal"))}</span>
    </span><span>${formatShortDate(state.dates[0])}</span></div>
    ${notes(n)}${src}`,
  );
}

function freezeCard(lake, files) {
  const title = t("freeze.title");
  const src = `<p class="src">${esc(t("freeze.src"))} <a href="${DOCS}freezeup-model.md">${esc(t("freeze.how"))}</a></p>`;
  if (!state.loaded) return loadingCard(title, src);
  const f = freezeFor(lake, files);
  if (!state.freezeModel?.lakes?.[lake.id]) return card(title, `<p class="note">${esc(t("freeze.notCalibrated"))}</p>${src}`);
  if (!f) return card(title, `<p class="note">${esc(t("freeze.noTemps"))}</p>${src}`);
  const { est, params } = f;
  const e = params.error;
  const n = [
    t("freeze.estimate"),
    `${
      params.calibration === "site"
        ? t("freeze.calSite", { site: params.siteName || siteName(params.site) })
        : params.calibration === "depth"
          ? t("freeze.calDepth", { depth: params.meanDepthM })
          : t("freeze.calGeneral")
    } ${t("freeze.error", { mae: e.mae, pct: pct(e.within7) })}`,
  ];
  let lead;
  if (est.date) {
    // error = model - observed, so observed lies in [model - p90, model - p10]
    const lo = addDays(est.date, -e.p90);
    const hi = addDays(est.date, -e.p10);
    lead = t("freeze.date", { date: formatShortDate(est.date) });
    n.unshift(t("freeze.window", { lo: formatShortDate(lo), hi: formatShortDate(hi) }));
    if (state.asOf < hi) n.unshift(t("freeze.mayNotYet"));
  } else {
    lead = t("freeze.notYet", { pct: pct(est.progress), date: formatShortDate(est.lastDate) });
    const proj = projectionFor(lake, files);
    if (proj) n.unshift(projectionText(proj));
  }
  const w = latestWaterTemp(files?.current?.water, state.asOf);
  if (w) n.push(t("sum.fact.water", { t: w.t, date: formatShortDate(w.date), age: age(w.date), site: w.site, km: km(w.distanceKm) }));
  const fc = files?.current?.forecast;
  const fcSrc = fc?.issued && !est.date ? `<p class="src">${esc(t("freeze.forecastSrc", { date: fmtDateTime(fc.issued) }))}</p>` : "";
  return card(title, `<p class="lead">${esc(lead)}</p>${notes(n)}${fcSrc}${src}`);
}

const SITE_NAMES = { 322: "Näsijärvi, Tampere", 321: "Palovesi, Murole", 306: "Längelmävesi, Kaivanto", 308: "Kukkia, Puutikkala" };
const siteName = (id) => SITE_NAMES[id] || String(id);

function stationCard(lake, files) {
  const title = t("station.title");
  const srcInfo = files?.current?.sources?.stations;
  const src = `<p class="src">${esc(t("station.src"))}${esc(sourceAge(srcInfo))}</p>`;
  if (!state.loaded) return loadingCard(title, src);
  if (!files?.current) return card(title, `<p class="note">${esc(t("station.noSeason"))}</p>${src}`);
  if (srcInfo?.error) return card(title, `<p class="error">${esc(t("station.failed", { msg: srcInfo.error }))}</p>${src}`);

  const rows = files.current.stations.map((s, i) => {
    const sameLake = s.lake && lake.name.toLowerCase().startsWith(s.lake.toLowerCase());
    const where = t("station.where", { name: s.name, km: km(s.distanceKm) }) + (sameLake ? "" : t("station.onLake", { lake: s.lake || t("station.otherLake") }));
    if (!s.readings) return `<p class="note">${esc(where)}: ${esc(t("station.readingsFailed"))}</p>`;
    const latest = s.readings.find((r) => r.date <= state.asOf && (r.total != null || r.weak));
    const cls = i === 0 ? "lead" : "note";
    if (!latest) return `<p class="${cls}">${esc(t("station.noReadings"))}</p><p class="note">${esc(where)}</p>`;
    const p = { date: formatShortDate(latest.date), age: age(latest.date) };
    let lead;
    if (latest.weak && !(latest.total > 0)) lead = t("station.weak", p);
    else if (latest.total === 0) lead = t("station.noIce", p);
    else lead = t("station.total", { ...p, cm: latest.total });
    const parts = [];
    if (latest.clearIce != null) parts.push(t("station.clear", { cm: latest.clearIce }));
    if (latest.slush != null) parts.push(t("station.slush", { cm: latest.slush }));
    if (latest.snow != null) parts.push(t("station.snow", { cm: latest.snow }));
    return `<p class="${cls}">${esc(lead)}</p><p class="note">${esc(where)}${parts.length ? ` · ${esc(parts.join(", "))}` : ""}</p>`;
  });
  return card(title, `${rows.join("")}${notes([t("station.shore")])}${src}`);
}

function estimateCard(lake, files) {
  const title = t("est.title");
  const wSrc = files?.current?.sources?.weather;
  const src = `<p class="src">${esc(t("est.src", { lo: STEFAN_ALPHA_LOW, hi: STEFAN_ALPHA_HIGH }))}${esc(sourceAge(wSrc))}</p>`;
  if (!state.loaded) return loadingCard(title, src);
  const weather = files?.current?.weather;
  if (!weather) return card(title, `<p class="error">${esc(t("est.noTemps"))}${wSrc?.error ? ` (${esc(wSrc.error)})` : ""}</p>${src}`);

  const est = thicknessEstimate(state.timelines.get(lake.id) || [], dailyTemps(files), state.asOf, files?.current?.observers || []);
  if (est.kind === "open") return card(title, `<p class="lead">${esc(t("est.open", { age: age(est.view.date) }))}</p>${src}`);
  if (est.kind === "none") return card(title, `<p class="error">${esc(t("est.noTemps"))}</p>${src}`);
  const { fdd, range } = est;
  const whyDate = est.basis === "last-open" ? addDays(est.from, -1) : est.from;
  const why = t(`est.why.${est.basis}`, { date: formatShortDate(whyDate), site: est.observer?.site });
  const station = t("est.station", { km: km(weather.distanceKm), date: formatShortDate(fdd?.lastDate || state.asOf) });
  const sn = latestSnow(files?.current?.snow, state.asOf);
  const snowNote = sn ? [t("est.snow", { cm: Math.round(sn.cm), km: km(files.current.snow.distanceKm), date: formatShortDate(sn.date) })] : [];
  if (!range) return card(title, `<p class="lead">${esc(t("est.early", { fdd: Math.round(fdd?.fdd || 0), why }))}</p>${notes([station, ...snowNote])}${src}`);
  return card(
    title,
    `<p class="lead">${esc(t("est.range", { lo: range.low, hi: range.high, why }))}</p>
    <dl><dt>${esc(t("est.fdd"))}</dt><dd>${esc(t("est.fddValue", { n: Math.round(fdd.fdd) }))}</dd></dl>
    ${notes([`${station} ${t("est.caveat")}`, ...snowNote])}${src}`,
  );
}

/** Latest snow depth on land at most 3 days old on the as-of date. */
function latestSnow(snow, asOf) {
  const r = [...(snow?.daily || [])].reverse().find((d) => d.date <= asOf && Number.isFinite(d.cm));
  return r && daysBetween(r.date, asOf) <= 3 ? r : null;
}

function allReports(lake) {
  const files = state.files.get(lake.id);
  return [...(files?.previous?.reports || []), ...(files?.current?.reports || [])];
}

function reportParams(r) {
  const text = (getLang() === "fi" ? r.text_fi : r.text_en) || r.text_fi || r.text_en || r.category;
  const where = r.onLake ? t("community.thisLake") : t("community.km", { km: Math.round(r.distanceKm) });
  return { text, lake: r.lake, where, date: formatShortDate(r.date), age: age(r.date) };
}

function communityCard(lake) {
  const files = state.files.get(lake.id);
  const src = files?.current?.sources?.reports;
  const radius = src?.radiusKm ?? 30;
  const list = state.loaded ? recentReports(allReports(lake), state.asOf, { days: REPORT_DAYS }) : [];
  const items = list.length
    ? `<ul class="reports">${list
        .map((r) => {
          const p = reportParams(r);
          const label = esc(t("community.item", p));
          return `<li${r.onLake ? ' class="on-lake"' : ""}>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${label}</a>` : label}</li>`;
        })
        .join("")}</ul>`
    : `<p class="note">${esc(t("community.none", { km: radius, days: REPORT_DAYS }))}</p>`;
  const failed = src?.error ? `<p class="error">${esc(t("community.failed", { msg: src.error }))}</p>` : "";
  return card(
    t("community.title"),
    `${notes([t("community.note", { km: radius, days: REPORT_DAYS })])}${failed}${items}
    <a class="btn" href="${lake.jarviwiki ? esc(jarviwikiUrl(lake.jarviwiki)) : `${JARVIWIKI_SEARCH}${encodeURIComponent(lake.name.replace(/\s*\(.*\)/, ""))}`}" target="_blank" rel="noopener">${esc(t("community.see"))}</a>
    <a class="btn primary" href="${JARVIWIKI_REPORT}" target="_blank" rel="noopener">${esc(t("community.report"))}</a>
    <p class="src">${esc(t("community.src"))}</p>`,
  );
}

function safetyCard() {
  return card(t("safety.title"), `<ul>${[1, 2, 3, 4].map((i) => `<li>${esc(t(`safety.${i}`))}</li>`).join("")}</ul>`, " safety");
}

// ---------------------------------------------------------------- map

let map = null;

function storedLayer() {
  try {
    return localStorage.getItem("rannalle.layer");
  } catch {
    return null;
  }
}

function initLayerPicker() {
  // On a phone the legend starts folded, so it does not cover the map.
  if (window.matchMedia?.("(max-width: 820px)").matches) document.querySelector(".legend")?.removeAttribute("open");
  const wanted = params.get("layer") || storedLayer();
  state.mapLayer = MAP_LAYERS.includes(wanted) ? wanted : "estimate";
  const sel = $("#map-layer");
  sel.innerHTML = MAP_LAYERS.map((l) => `<option value="${l}"${l === state.mapLayer ? " selected" : ""}>${esc(t(`map.layer.${l}`))}</option>`).join("");
  sel.addEventListener("change", () => {
    state.mapLayer = sel.value;
    try {
      localStorage.setItem("rannalle.layer", sel.value);
    } catch {
      /* private mode */
    }
    applyMapLayer();
  });
  renderLegend();
}

function renderLegend() {
  const l = state.mapLayer;
  $("#legend-title").textContent = t(`map.layer.${l}`);
  let items = [];
  if (l === "estimate") items = Object.entries(LEVEL_COLORS).filter(([k]) => k !== "very-likely-frozen").map(([k, c]) => [c, t(`level.${k}`)]);
  if (l === "ice") items = ICE_CLASSES.map((c) => [`rgb(${c.rgb.join(",")})`, t(c.labelKey)]);
  $("#legend-items").innerHTML = items.map(([c, label]) => `<li><span class="swatch" style="background:${c}"></span>${esc(label)}</li>`).join("");
  $("#legend-note").textContent = t(`map.note.${l}`, { date: formatDate(state.asOf || today) });
  $("#map-date").hidden = !(l === "ice" || l === "truecolor");
}

function applyMapLayer() {
  renderLegend();
  if (!map?.getLayer?.("ice")) return;
  map.setLayoutProperty("ice", "visibility", state.mapLayer === "ice" ? "visible" : "none");
  map.setLayoutProperty("truecolor", "visibility", state.mapLayer === "truecolor" ? "visible" : "none");
  map.setPaintProperty("lakes-fill", "fill-opacity", state.mapLayer === "estimate" ? 0.75 : 0);
  updateMapStatus();
  setMapDate(state.mapDate);
}

function initMap() {
  if (!window.maplibregl) {
    $("#map").innerHTML = `<p class="error" style="margin:1rem">${esc(t("map.failed"))}</p>`;
    return;
  }
  map = new maplibregl.Map({
    container: "map",
    center: [26.5, 62.2],
    zoom: 5.6,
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
  // "Go to my location": the same device location sorts the lake list.
  const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false }, trackUserLocation: false, fitBoundsOptions: { maxZoom: 10 } });
  map.addControl(geo, "top-right");
  geo.on("geolocate", (p) => setUserPos(p.coords.latitude, p.coords.longitude));

  map.on("load", () => {
    map.addSource("ice", { type: "raster", tiles: [iceWmsTileUrl(state.mapDate)], tileSize: 256, attribution: "Lake ice: SYKE" });
    map.addLayer({ id: "ice", type: "raster", source: "ice", paint: { "raster-opacity": 0.85, "raster-fade-duration": 0 } });
    map.addSource("truecolor", {
      type: "raster",
      tiles: [gibsUrl(state.mapDate)],
      tileSize: 256,
      maxzoom: 9,
      attribution: "Imagery: NASA EOSDIS GIBS (VIIRS true colour)",
    });
    map.addLayer({ id: "truecolor", type: "raster", source: "truecolor", layout: { visibility: "none" }, paint: { "raster-fade-duration": 0 } }, "ice");

    const outlines = {
      type: "FeatureCollection",
      features: state.lakes.filter((l) => l.outline).map((l) => ({ type: "Feature", id: l.id, properties: { id: l.id, name: l.name }, geometry: l.outline })),
    };
    const points = {
      type: "FeatureCollection",
      features: state.lakes
        .filter((l) => !l.outline)
        .map((l) => ({ type: "Feature", properties: { id: l.id, name: l.name }, geometry: { type: "Point", coordinates: [l.center[1], l.center[0]] } })),
    };
    map.addSource("lakes", { type: "geojson", data: outlines, promoteId: "id" });
    map.addSource("small-lakes", { type: "geojson", data: points });
    const levelColor = ["match", ["coalesce", ["feature-state", "level"], "unknown"], ...Object.entries(LEVEL_COLORS).flat(), "rgba(0,0,0,0)"];
    map.addLayer({ id: "lakes-fill", type: "fill", source: "lakes", paint: { "fill-color": levelColor, "fill-opacity": 0 } });
    map.addLayer({
      id: "lakes-line",
      type: "line",
      source: "lakes",
      paint: { "line-color": "#1f5d99", "line-width": ["case", ["boolean", ["feature-state", "selected"], false], 3, 1.2] },
    });
    map.addLayer({
      id: "small-lakes",
      type: "circle",
      source: "small-lakes",
      paint: { "circle-radius": 7, "circle-color": ["coalesce", ["get", "color"], "#ece7f3"], "circle-stroke-color": "#1f5d99", "circle-stroke-width": 2 },
    });

    for (const layer of ["lakes-fill", "small-lakes"]) {
      map.on("click", layer, (e) => {
        const id = e.features[0].properties.id;
        selectLake(id);
        showLakePopup(id, e.lngLat);
      });
      map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    }
    // Frame every lake (unless a lake is selected, then frame that one).
    const sel = state.lakes.find((l) => l.id === state.selected);
    if (sel) map.jumpTo({ center: [sel.center[1], sel.center[0]], zoom: sel.runs.length ? 9.5 : 13 });
    else {
      const lons = state.lakes.map((l) => l.center[1]);
      const lats = state.lakes.map((l) => l.center[0]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 60, duration: 0 });
    }
    updateMapStatus();
    applyMapLayer();
  });

  $("#map-prev").addEventListener("click", () => setMapDate(addDays(state.mapDate, -1)));
  $("#map-next").addEventListener("click", () => setMapDate(addDays(state.mapDate, 1)));
}

let popup = null;

/** Small card at the clicked point: estimate, freshest fact, link to details. */
function popupHtml(lake) {
  let chip = "";
  let line = t("loading");
  if (state.loaded) {
    const o = overviewFor(lake);
    const level = lake.runs.length || o.station ? estimateFor(lake).level : "unsupported";
    chip = `<span class="chip ${level}">${esc(level === "unsupported" ? statusText(level) : t(`level.${level}`))}</span>`;
    line = headline(o);
  }
  const dist = state.userPos ? `<span class="dist">${esc(t("geo.km", { km: Math.round(lakeDistanceKm(lake, state.userPos)) }))}</span>` : "";
  return `<div class="popup">
    <p class="popup-name">${esc(lake.name)}${dist}</p>
    ${chip}
    <p class="popup-line">${esc(line)}</p>
    <p class="popup-date">${esc(t("popup.asOf", { date: formatDate(state.asOf) }))}</p>
    <button type="button" class="lang" id="popup-details">${esc(t("popup.details"))}</button>
  </div>`;
}

function showLakePopup(id, lngLat) {
  const lake = state.lakes.find((l) => l.id === id);
  if (!lake || !map) return;
  popup?.remove();
  // On a narrow map, centre the clicked point and open the card above it, so
  // it is never cut off at the edge.
  const narrow = map.getContainer().clientWidth < 520;
  if (narrow) map.easeTo({ center: lngLat, offset: [0, 100], duration: 300 });
  popup = new maplibregl.Popup({ closeButton: true, maxWidth: narrow ? "230px" : "260px", offset: 8, ...(narrow ? { anchor: "bottom" } : {}) })
    .setLngLat(lngLat)
    .setHTML(popupHtml(lake))
    .addTo(map);
  popup.getElement().querySelector("#popup-details")?.addEventListener("click", () => {
    popup.remove();
    $("#lake-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function setMapDate(date) {
  if (date > state.asOf) date = state.asOf;
  state.mapDate = date;
  $("#map-date-label").textContent = formatDate(date);
  $("#map-next").disabled = date >= state.asOf;
  const src = map?.getSource?.("ice");
  if (src) src.setTiles([iceWmsTileUrl(date)]);
  const tc = map?.getSource?.("truecolor");
  if (tc) tc.setTiles([gibsUrl(date)]);
}

function updateMapStatus() {
  if (!map || !map.getSource("lakes")) return;
  const points = [];
  for (const l of state.lakes) {
    const level = state.loaded ? estimateFor(l).level : "unknown";
    if (l.outline) map.setFeatureState({ source: "lakes", id: l.id }, { selected: l.id === state.selected, level });
    else
      points.push({
        type: "Feature",
        properties: { id: l.id, name: l.name, ...(state.mapLayer === "estimate" && LEVEL_COLORS[level] ? { color: LEVEL_COLORS[level] } : {}) },
        geometry: { type: "Point", coordinates: [l.center[1], l.center[0]] },
      });
  }
  map.getSource("small-lakes")?.setData({ type: "FeatureCollection", features: points });
}
