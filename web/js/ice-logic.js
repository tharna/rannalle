// Pure functions: no DOM, no network. Unit-tested in test/ice-logic.test.js.
// User-facing text comes from i18n.js (English unless the app sets another language).
import { t, fmtDate, fmtShortDate } from "./i18n.js";

// SYKE EO_MR_VIIRS_LIE palette (from the layer's GetLegendGraphic).
export const ICE_CLASSES = [
  { code: 1, kind: "ice", labelKey: "class.snowIce", rgb: [57, 184, 163] },
  { code: 2, kind: "ice", labelKey: "class.ice", rgb: [171, 217, 233] },
  { code: 3, kind: "open", labelKey: "class.open", rgb: [69, 117, 180] },
  { code: 5, kind: "cloud", labelKey: "class.cloud", rgb: [254, 224, 144] },
];

// A day only gets a status if at least this share of the lake is visible.
// Partly cloudy days produce false "ice" along cloud edges (seen on
// Vanajavesi 28 Oct 2026: 27% visible, all of it "ice"), so require half.
export const MIN_CLEAR_SHARE = 0.5;
// Ice share of the visible lake needed to call it frozen / open.
export const FROZEN_ICE_SHARE = 0.9;
export const OPEN_ICE_SHARE = 0.1;

// Stefan's law coefficients, cm per sqrt(°C·day). Snow-covered lake ice grows
// slowly (low end); clear, snow-free ice fastest that is realistic on lakes.
// Fitted on SYKE station readings, winters 2023-24 to 2025-26 (82% of readings
// inside the range, 6% below it): see docs/thickness-model.md.
export const STEFAN_ALPHA_LOW = 1.1;
export const STEFAN_ALPHA_HIGH = 2.3;
// Below this many freezing degree-days the estimate is not shown.
export const MIN_FDD_FOR_ESTIMATE = 15;

/** Map an RGBA pixel to an ice-class kind, or "missing" for transparent/unknown. */
export function classifyPixel(r, g, b, a) {
  if (a === 0) return "missing";
  let best = null;
  let bestDist = Infinity;
  for (const c of ICE_CLASSES) {
    const d = (r - c.rgb[0]) ** 2 + (g - c.rgb[1]) ** 2 + (b - c.rgb[2]) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return bestDist <= 30 * 30 ? best.kind : "missing";
}

/**
 * Count pixel classes of one lake on an RGBA image of the region grid.
 * runs: [[row, colStart, colEndExclusive], ...]
 */
export function countLakeClasses(rgba, width, runs) {
  const counts = { ice: 0, open: 0, cloud: 0, missing: 0, total: 0 };
  for (const [row, c0, c1] of runs) {
    for (let col = c0; col < c1; col++) {
      const i = (row * width + col) * 4;
      counts[classifyPixel(rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3])]++;
      counts.total++;
    }
  }
  return counts;
}

/**
 * Turn one day's pixel counts into a status.
 * status: "frozen" | "partly" | "open" | "nodata" | "unsupported"
 */
export function dayStatus(counts) {
  if (!counts || counts.total === 0) {
    return { status: "unsupported", iceShare: null, cloudShare: null, clearShare: 0 };
  }
  const clear = counts.ice + counts.open;
  const clearShare = clear / counts.total;
  const cloudShare = counts.cloud / counts.total;
  const missingShare = counts.missing / counts.total;
  if (clear === 0 || clearShare < MIN_CLEAR_SHARE) {
    return { status: "nodata", iceShare: null, cloudShare, missingShare, clearShare };
  }
  const iceShare = counts.ice / clear;
  let status = "partly";
  if (iceShare >= FROZEN_ICE_SHARE) status = "frozen";
  else if (iceShare <= OPEN_ICE_SHARE) status = "open";
  return { status, iceShare, cloudShare, missingShare, clearShare };
}

export const hasView = (day) => day && ["frozen", "partly", "open"].includes(day.status);

/** Latest day with a real view. timeline: [{date, status, ...}] in any order. */
export function latestView(timeline) {
  return sortDesc(timeline).find(hasView) ?? null;
}

/**
 * Start of the current continuous ice cover: the earliest "frozen" day in the
 * run of frozen views that reaches the latest view. Days without a view do not
 * break the run. Returns null if the latest view is not frozen.
 * atLeast = true when the run reaches the start of the scanned window, so the
 * real start may be earlier.
 */
export function continuousIceSince(timeline) {
  const views = sortDesc(timeline).filter(hasView);
  if (!views.length || views[0].status !== "frozen") return null;
  let since = views[0].date;
  let broken = false;
  for (const v of views) {
    if (v.status !== "frozen") {
      broken = true;
      break;
    }
    since = v.date;
  }
  return { since, atLeast: !broken };
}

/** Date of the last view before `date` showing open water (or null). */
export function lastOpenBefore(timeline, date) {
  return sortDesc(timeline).find((d) => d.date < date && d.status === "open")?.date ?? null;
}

/**
 * Freezing degree-days since freezing began.
 * daily: [{date: "YYYY-MM-DD", t: mean air temp °C}] covering the season.
 * Start = the day the cumulative temperature sum peaks (after it, the sum only
 * falls: air is on balance below 0 °C). fdd = drop of the sum since then.
 * If `from` is given (e.g. satellite freeze-up date), sum only from that day.
 */
export function freezingDegreeDays(daily, from = null) {
  const days = [...daily].filter((d) => Number.isFinite(d.t)).sort((a, b) => cmp(a.date, b.date));
  if (!days.length) return null;
  let start;
  if (from) {
    start = from;
  } else {
    let sum = 0;
    let peak = 0;
    start = days[0].date;
    for (const d of days) {
      sum += d.t;
      if (sum >= peak) {
        peak = sum;
        start = d.date;
      }
    }
  }
  let fdd = 0;
  for (const d of days) if (d.date > start || (from && d.date === start)) fdd -= d.t;
  return { start, fdd: Math.max(0, fdd), lastDate: days[days.length - 1].date, days: days.length };
}

// A recent open-water view this fresh suppresses the thickness estimate.
export const OPEN_VIEW_BLOCKS_ESTIMATE_DAYS = 3;

/**
 * The app's ice-thickness estimate for `asOf`.
 * timeline: satellite day statuses for the window ending at asOf.
 * daily: [{date, t}] air temperatures up to asOf.
 * Returns {kind: "open" | "early" | "range" | "none", range, fdd, basis, from}.
 * basis: "satellite-ice" (counting from the satellite's continuous ice),
 * "last-open" (from the day after the last open-water view) or "air"
 * (from when the air started staying below 0 °C). Ice cannot be older than
 * the last open-water view or the satellite freeze-up.
 */
/**
 * The freeze-over date SYKE observers recorded this season, up to asOf:
 * the earliest "frozen" record on this lake, else at a site nearby, unless an
 * "ice gone" record follows it. {date, site, onLake} or null.
 */
export function observedFreezeDate(observers, asOf) {
  const season = seasonStart(asOf);
  const inSeason = (observers || []).filter((o) => o.date >= season && o.date <= asOf);
  const pick = (list) => {
    const frozen = list.filter((o) => o.event === "frozen" || o.event === "frozen-permanent").sort((a, b) => cmp(a.date, b.date))[0];
    if (!frozen) return null;
    const gone = list.some((o) => o.site === frozen.site && o.event.startsWith("ice-gone") && o.date >= frozen.date);
    return gone ? null : { date: frozen.date, site: frozen.site, onLake: !!frozen.onLake };
  };
  return pick(inSeason.filter((o) => o.onLake)) || pick(inSeason);
}

export function thicknessEstimate(timeline, daily, asOf, observers = []) {
  const view = latestView(timeline);
  if (view && view.status === "open" && daysBetween(view.date, asOf) <= OPEN_VIEW_BLOCKS_ESTIMATE_DAYS) {
    return { kind: "open", view };
  }
  const run = continuousIceSince(timeline);
  const lastOpen = lastOpenBefore(timeline, addDays(asOf, 1));
  const air = freezingDegreeDays(daily);
  const observed = observedFreezeDate(observers, asOf);
  let from = null;
  let basis = null;
  let observer = null;
  if (observed && !(lastOpen && lastOpen >= observed.date)) {
    from = observed.date;
    basis = observed.onLake ? "observer" : "observer-near";
    observer = observed;
  } else if (run && !run.atLeast) {
    from = run.since;
    basis = "satellite-ice";
  } else if (lastOpen && air && lastOpen > air.start) {
    from = addDays(lastOpen, 1);
    basis = "last-open";
  }
  const fdd = from ? freezingDegreeDays(daily, from) : air;
  if (!fdd) return { kind: "none" };
  if (!from) {
    basis = "air";
    from = fdd.start;
  }
  const range = stefanRange(fdd.fdd);
  return { kind: range ? "range" : "early", range, fdd, basis, from, observer };
}

/**
 * Air-temperature freeze-up model, calibrated in validation/freezeup_calibration.py
 * (keep the two in step: test/fixtures/freezeup-vectors.json checks parity).
 * From 15 Sept, run = running sum of (T - b); once run stops making new peaks
 * the lake loses heat, and when it has lost K degree-days since the last peak
 * (on or after 15 Oct) the lake is modelled frozen over.
 * daily: [{date, t}] up to the as-of date. params: {b, K}.
 * Returns {date: first modelled freeze-over day or null, progress: share of K
 * reached on the last day (0-1), lastDate}.
 */
export function freezeUpEstimate(daily, params) {
  const { b, K } = params;
  const days = [...daily].filter((d) => Number.isFinite(d.t)).sort((x, y) => (x.date < y.date ? -1 : 1));
  if (!days.length) return null;
  const season = seasonStart(days.at(-1).date).slice(0, 4);
  const from = `${season}-09-15`;
  const earliest = `${season}-10-15`;
  let run = 0;
  let peak = 0;
  let lost = 0;
  for (const d of days) {
    if (d.date < from) continue;
    run += d.t - b;
    if (run >= peak) {
      peak = run;
      lost = 0;
    } else {
      lost = peak - run;
      if (lost >= K && d.date >= earliest) return { date: d.date, progress: 1, lastDate: days.at(-1).date };
    }
  }
  return { date: null, progress: K > 0 ? Math.min(1, lost / K) : 1, lastDate: days.at(-1).date };
}

/**
 * Freeze-over model run past the observations on a weather forecast.
 * Only when the observations alone have not reached freeze-over.
 * observed: [{date, t}] up to the as-of date; forecast: [{date, t}].
 * Returns null, or {date (projected freeze-over) | null, progress, until}.
 */
export function freezeUpProjection(observed, forecast, params) {
  const now = freezeUpEstimate(observed, params);
  if (!now || now.date || !forecast?.length) return null;
  const last = now.lastDate;
  const ahead = forecast.filter((d) => d.date > last && Number.isFinite(d.t));
  if (!ahead.length) return null;
  const est = freezeUpEstimate([...observed, ...ahead], params);
  return { date: est.date, progress: est.progress, until: ahead.at(-1).date };
}

/** The latest water temperature at most maxAgeDays old on the as-of date. */
export function latestWaterTemp(water, asOf, maxAgeDays = 10) {
  const r = [...(water?.daily || [])].reverse().find((d) => d.date <= asOf && Number.isFinite(d.t));
  if (!r || daysBetween(r.date, asOf) > maxAgeDays) return null;
  return { ...r, site: water.name, lake: water.lake, distanceKm: water.distanceKm };
}

/** Stefan's-law ice thickness range in cm, or null when too early. */
export function stefanRange(fdd) {
  if (!Number.isFinite(fdd) || fdd < MIN_FDD_FOR_ESTIMATE) return null;
  const s = Math.sqrt(fdd);
  return { low: Math.round(STEFAN_ALPHA_LOW * s), high: Math.round(STEFAN_ALPHA_HIGH * s) };
}

/** SYKE coordinates "613034" (DDMMSS) -> 61.50944 */
export function parseDms(s) {
  const str = String(s ?? "").trim();
  const m = str.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (!m) return NaN;
  return Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---- dates (all "YYYY-MM-DD", UTC) ----

export function addDays(date, n) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
}

/** Dates from `end` back `count` days, newest first. */
export function dateRangeBack(end, count) {
  return Array.from({ length: count }, (_, i) => addDays(end, -i));
}

/** 1 Sept of the ice season that `date` belongs to. */
export function seasonStart(date) {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  return `${m >= 9 ? y : y - 1}-09-01`;
}

/** Ice season label, 1 Sept – 31 Aug: "2026-11-28" -> "2026-27". Matches pipeline/common.py. */
export function seasonOf(date) {
  const start = Number(seasonStart(date).slice(0, 4));
  return `${start}-${String(start + 1).slice(2)}`;
}

/**
 * Turn the pipeline's per-day satellite entries into day statuses for the
 * given dates (newest first). Days missing from the files, or that failed to
 * fetch, count as no view.
 * entries: [{date, ice, open, cloud, missing, total} | {date, error}]
 */
export function timelineFromEntries(entries, dates, supported = true) {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  return dates.map((date) => {
    if (!supported) return { date, status: "unsupported" };
    const e = byDate.get(date);
    if (!e || e.error) return { date, status: "nodata", missingFile: !e, error: e?.error };
    return { date, ...dayStatus(e), counts: e };
  });
}

/** Age of a value relative to `ref`. Says "today" only when ref is the real
 * today; in a replay it says "same day". */
export function ageText(fromDate, ref, realToday = null) {
  const n = daysBetween(fromDate, ref);
  if (n <= 0) return realToday && ref !== realToday ? t("age.sameDay") : t("age.today");
  return t("age.days", { n });
}

export const formatDate = fmtDate;
export const formatShortDate = fmtShortDate;

/** Status label: frozen, partly, open, nodata, unsupported, signal, model-frozen, ... */
export const statusText = (status) => t(`status.${status}`);

/** One-line description in the plan's wording style. */
export function describeSatellite(timeline, today, realToday = null) {
  const view = latestView(timeline);
  if (!timeline.length || timeline.every((d) => d.status === "unsupported")) {
    return t("sat.unsupported");
  }
  if (!view) {
    const oldest = sortDesc(timeline).at(-1)?.date;
    return t("sat.noViewSince", { date: formatDate(oldest) });
  }
  const age = ageText(view.date, today, realToday);
  if (view.status === "frozen") {
    const run = continuousIceSince(timeline);
    return run
      ? t("sat.frozenSince", { atLeast: run.atLeast, date: formatShortDate(run.since), age })
      : t("sat.frozen", { age });
  }
  if (view.status === "open") return t("sat.open", { age });
  return t("sat.partly", { pct: Math.round(view.iceShare * 100), age });
}

/**
 * Radar (Sentinel-1) summary up to `asOf`. passes: [{date, orbit, signal, ...}]
 * from the pipeline. Radar can confirm ice but never open water, so a pass
 * without a signal reads "no clear ice signal".
 */
export function describeRadar(passes, asOf, realToday = null) {
  // One entry per day: a day has an ice signal if any of its passes did.
  const days = new Map();
  for (const p of passes) {
    if (p.date > asOf) continue;
    const d = days.get(p.date);
    if (!d || (p.signal && !d.signal)) days.set(p.date, p);
  }
  const upTo = [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  const latest = upTo[0] ?? null;
  const lastSignal = upTo.find((p) => p.signal) ?? null;
  if (!latest) return { latest, lastSignal, lead: t("radar.noPasses") };
  const age = ageText(latest.date, asOf, realToday);
  const lead = t(latest.signal ? "radar.signal" : "radar.noSignal", { date: formatShortDate(latest.date), age });
  return { latest, lastSignal, lead };
}

/**
 * Sentinel-2 passes up to the as-of date: the latest pass and the latest view
 * (a pass that is not cloud). passes: [{date, clear, ice, water, green, status}].
 */
export function describeSentinel2(passes, asOf) {
  const upTo = (passes || []).filter((p) => p.date <= asOf).sort((a, b) => (a.date < b.date ? 1 : -1));
  return { latest: upTo[0] ?? null, view: upTo.find((p) => p.status !== "cloud") ?? null, count: upTo.length };
}

// A satellite view or radar pass counts as current for this many days.
export const OPTICAL_FRESH_DAYS = 3;
export const RADAR_FRESH_DAYS = 6;

/**
 * The "right now" summary for one lake: which evidence leads, and the latest
 * fact from every source. Freshest direct evidence wins:
 *   1. a satellite view at most OPTICAL_FRESH_DAYS old
 *   2. a radar ice signal at most RADAR_FRESH_DAYS old
 *   3. the freeze-over model, unless a satellite view of open water came after
 *      the model's freeze-over date (the model knows nothing about break-up)
 * Returns data only; the app turns it into text.
 *
 * input: {timeline, radarPasses, supported, freeze: {est, params} | null,
 *         stations: [{name, distanceKm, readings}], asOf, realToday}
 */
export function lakeOverview({ timeline = [], radarPasses = [], sentinel2 = [], supported = true, freeze = null, stations = [], asOf, realToday = null }) {
  const view = latestView(timeline);
  const radar = describeRadar(radarPasses, asOf, realToday);
  const s2 = describeSentinel2(sentinel2, asOf).view;
  const age = (d) => daysBetween(d, asOf);

  let model = null;
  if (freeze?.est && freeze?.params) {
    const { est, params } = freeze;
    if (est.date) {
      const lo = addDays(est.date, -params.error.p90);
      const hi = addDays(est.date, -params.error.p10);
      const contradicted = view && view.status === "open" && view.date > est.date;
      model = { date: est.date, window: [lo, hi], phase: asOf < hi ? "now" : "frozen", contradicted };
    } else {
      model = { date: null, progress: est.progress, phase: "notYet", contradicted: false };
    }
  }

  let station = null;
  for (const s of stations) {
    const reading = (s.readings || []).find((r) => r.date <= asOf && (r.total != null || r.weak));
    if (reading) {
      station = { ...s, reading };
      break;
    }
  }

  let status = "unknown";
  let basis = "none";
  const s2Fresh = s2 && ["frozen", "open"].includes(s2.status) && age(s2.date) <= OPTICAL_FRESH_DAYS;
  if (s2Fresh && !(view && age(view.date) <= OPTICAL_FRESH_DAYS && view.date > s2.date)) {
    status = s2.status;
    basis = "sentinel2";
  } else if (view && age(view.date) <= OPTICAL_FRESH_DAYS) {
    status = view.status;
    basis = "satellite";
  } else if (radar.latest?.signal && age(radar.latest.date) <= RADAR_FRESH_DAYS) {
    status = "signal";
    basis = "radar";
  } else if (model && !model.contradicted) {
    status = !model.date ? "model-open" : model.phase === "now" ? "model-now" : "model-frozen";
    basis = "model";
  } else if (!supported) {
    status = "unsupported";
  }
  return { status, basis, view, s2, radar, model, station, supported };
}

/**
 * Recent Järvi-meriwiki reports for the as-of date: residents' reports only
 * (official observer sites repeat the station readings shown elsewhere),
 * from the last `days` days, reports on the lake itself first, then newest.
 */
export function recentReports(reports, asOf, { days = 30, limit = 6 } = {}) {
  const from = addDays(asOf, -days);
  return reports
    .filter((r) => r.observer === "public" && r.date <= asOf && r.date > from)
    .sort((a, b) => (a.onLake !== b.onLake ? (a.onLake ? -1 : 1) : a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, limit);
}

/**
 * Weights of the combined estimate, in log-odds per unit of evidence. Fitted
 * by validation/estimate_calibration.mjs on winters 2023-24 to 2025-26
 * against SYKE observer records (see docs/estimate-calibration.md). Set by
 * hand: station readings of open water (too rare to fit), satellite ice views
 * (always right, but nearly always seen together with other evidence, so the
 * fit cannot weigh them alone), Sentinel-2 open-water views (so that a
 * station reading two weeks old cannot outweigh them after break-up) and
 * observers (the reference itself). An older Sentinel-2 ice view adds nothing
 * once the rest is known (fitted weight about zero).
 */
export const ESTIMATE_MODEL = {
  intercept: -1.59,
  weights: {
    satelliteFreshIce: 5.5,
    satelliteFreshOpen: -1.36,
    satelliteOlderIce: 3,
    satelliteOlderOpen: -0.97,
    radarIce: 1.53,
    stationSameIce: 4.65,
    stationSameOpen: -0.5,
    stationOtherIce: 2.28,
    stationOtherOpen: -0.5,
    reportIce: 0.93,
    reportOpen: -0.49,
    modelFrozen: 2.32,
    modelNow: 0.79,
    modelNotYet: -3.36,
    sentinel2FreshIce: 5.5,
    sentinel2FreshOpen: -2.5,
    sentinel2OlderIce: 0,
    sentinel2OlderOpen: -0.62,
    observerFrozen: 6,
    observerGone: -6,
  },
  thresholds: { veryLikely: 0.97, likely: 0.85, likelyOpen: 0.15, observedOpen: 0.03 },
};

/** Level for a probability of "frozen" and the evidence behind it. */
export function estimateLevel(p, evidence, model = ESTIMATE_MODEL) {
  const th = model.thresholds;
  if (!evidence.length) return "unknown";
  const direct = evidence.filter((e) => e.direct);
  if (p >= th.veryLikely) return direct.length && direct.every((e) => e.weight > 0) ? "observed-frozen" : "very-likely-frozen";
  if (p >= th.likely) return "likely-frozen";
  if (p <= th.observedOpen && direct.length && direct.every((e) => e.weight < 0)) return "observed-open";
  if (p <= th.likelyOpen) return "likely-open";
  return "uncertain";
}

/**
 * Combined estimate: is the lake frozen over now? Every piece of evidence
 * counts for (+) or against (-); the weights (ESTIMATE_MODEL) are fitted on
 * past winters and add up to a probability. Transparent on purpose: the app
 * lists the evidence.
 *
 * input: {overview (from lakeOverview), observers: [{date, event, onLake}],
 *         reports: [{date, category, onLake, observer}], asOf}
 * Returns {level, probability, score (log-odds), evidence: [{source, key,
 * unit, weight, date, direct, ...}]}.
 * Levels: observed-frozen, very-likely-frozen, likely-frozen, uncertain,
 * likely-open, observed-open, unknown.
 */
export function combinedEstimate({ overview, observers = [], reports = [], asOf, lakeName = "", model = ESTIMATE_MODEL }) {
  const ev = [];
  const W = model.weights;
  const age = (d) => daysBetween(d, asOf);
  const add = (source, key, unit, date, extra = {}, direct = false) =>
    ev.push({ source, key, unit, weight: Math.round(W[key] * unit * 100) / 100, date, direct, ...extra });

  const v = overview.view;
  if (v && v.status !== "partly") {
    const ice = v.status === "frozen";
    if (age(v.date) <= OPTICAL_FRESH_DAYS) add("satellite", ice ? "satelliteFreshIce" : "satelliteFreshOpen", 1, v.date, { status: v.status }, true);
    else if (age(v.date) <= 14) add("satellite", ice ? "satelliteOlderIce" : "satelliteOlderOpen", 1, v.date, { status: v.status });
  }

  const s = overview.s2;
  if (s && (s.status === "frozen" || s.status === "open")) {
    const ice = s.status === "frozen";
    if (age(s.date) <= OPTICAL_FRESH_DAYS) add("sentinel2", ice ? "sentinel2FreshIce" : "sentinel2FreshOpen", 1, s.date, { status: s.status }, true);
    else if (age(s.date) <= 14) add("sentinel2", ice ? "sentinel2OlderIce" : "sentinel2OlderOpen", 1, s.date, { status: s.status });
  }

  // Observers on this lake: the latest event this season decides.
  const obs = observers.filter((o) => o.onLake && o.date <= asOf).sort((a, b) => (a.date < b.date ? -1 : 1));
  const lastObs = obs.at(-1);
  if (lastObs) {
    const frozen = lastObs.event.startsWith("frozen");
    add("observer", frozen ? "observerFrozen" : "observerGone", 1, lastObs.date, { event: lastObs.event, site: lastObs.site }, true);
  }

  const r = overview.radar?.latest;
  if (r?.signal && age(r.date) <= RADAR_FRESH_DAYS) add("radar", "radarIce", 1, r.date);

  const st = overview.station;
  if (st && age(st.reading.date) <= 14) {
    const ice = st.reading.total > 0 || st.reading.weak;
    const sameLake = !!st.lake && lakeName.toLowerCase().startsWith(st.lake.toLowerCase());
    const key = `station${sameLake ? "Same" : "Other"}${ice ? "Ice" : "Open"}`;
    add("station", key, 1, st.reading.date, { reading: st.reading, name: st.name, sameLake });
  }

  const iceWords = { "solid-ice": 1, "ice-cover-begins": 1, freezing: 0.5, "no-ice": -1, "ice-free": -1, "break-up": -0.5 };
  // Residents' reports: only the latest per lake, and at most three lakes,
  // so one busy group of observers cannot outvote everything else.
  const latestPerLake = new Map();
  for (const rep of reports) {
    if (rep.observer !== "public" || rep.date > asOf || age(rep.date) > 10 || !(rep.category in iceWords)) continue;
    const key = rep.onLake ? "\u0000this" : rep.lake;
    const prev = latestPerLake.get(key);
    if (!prev || rep.date > prev.date) latestPerLake.set(key, rep);
  }
  [...latestPerLake.values()]
    .sort((a, b) => (a.onLake !== b.onLake ? (a.onLake ? -1 : 1) : a.date < b.date ? 1 : -1))
    .slice(0, 3)
    .forEach((rep) => {
      const u = iceWords[rep.category] * (rep.onLake ? 1 : 0.5);
      add("report", u > 0 ? "reportIce" : "reportOpen", Math.abs(u), rep.date, { category: rep.category, lake: rep.lake, onLake: rep.onLake });
    });

  const m = overview.model;
  if (m && !m.contradicted) {
    if (m.date) add("model", m.phase === "frozen" ? "modelFrozen" : "modelNow", 1, m.date, { phase: m.phase });
    else add("model", "modelNotYet", m.progress < 0.5 ? 1 : 0.5, asOf, { progress: m.progress });
  }

  const logit = model.intercept + ev.reduce((s, e) => s + W[e.key] * e.unit, 0);
  const probability = 1 / (1 + Math.exp(-logit));
  const level = estimateLevel(probability, ev, model);
  ev.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || (a.date < b.date ? 1 : -1));
  return { level, probability, score: Math.round(logit * 10) / 10, evidence: ev };
}

function sortDesc(timeline) {
  return [...timeline].sort((a, b) => cmp(b.date, a.date));
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
