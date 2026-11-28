// Pure functions: no DOM, no network. Unit-tested in test/ice-logic.test.js.

// SYKE EO_MR_VIIRS_LIE palette (from the layer's GetLegendGraphic).
export const ICE_CLASSES = [
  { code: 1, kind: "ice", label: "Snow-covered ice", rgb: [57, 184, 163] },
  { code: 2, kind: "ice", label: "Ice (partly snow-covered or snow-free)", rgb: [171, 217, 233] },
  { code: 3, kind: "open", label: "Open water", rgb: [69, 117, 180] },
  { code: 5, kind: "cloud", label: "Cloud", rgb: [254, 224, 144] },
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
export const STEFAN_ALPHA_LOW = 1.4;
export const STEFAN_ALPHA_HIGH = 2.4;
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
export function thicknessEstimate(timeline, daily, asOf) {
  const view = latestView(timeline);
  if (view && view.status === "open" && daysBetween(view.date, asOf) <= OPEN_VIEW_BLOCKS_ESTIMATE_DAYS) {
    return { kind: "open", view };
  }
  const run = continuousIceSince(timeline);
  const lastOpen = lastOpenBefore(timeline, addDays(asOf, 1));
  const air = freezingDegreeDays(daily);
  let from = null;
  let basis = null;
  if (run && !run.atLeast) {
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
  return { kind: range ? "range" : "early", range, fdd, basis, from };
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
  if (n <= 0) return realToday && ref !== realToday ? "same day" : "today";
  if (n === 1) return "1 day ago";
  return `${n} days ago`;
}

export function formatDate(date) {
  const d = new Date(date + "T00:00:00Z");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function formatShortDate(date) {
  const d = new Date(date + "T00:00:00Z");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

export const STATUS_TEXT = {
  frozen: "Frozen",
  partly: "Partly frozen",
  open: "Open water",
  nodata: "No satellite view",
  unsupported: "Too small for satellite",
};

/** One-line description in the plan's wording style. */
export function describeSatellite(timeline, today, realToday = null) {
  const view = latestView(timeline);
  if (!timeline.length || timeline.every((d) => d.status === "unsupported")) {
    return "Not supported: the lake is too small for the satellite ice product.";
  }
  if (!view) {
    const oldest = sortDesc(timeline).at(-1)?.date;
    return `No satellite view since at least ${formatDate(oldest)}.`;
  }
  const age = ageText(view.date, today, realToday);
  if (view.status === "frozen") {
    const run = continuousIceSince(timeline);
    const since = run ? `${run.atLeast ? "at least " : ""}since ${formatShortDate(run.since)}` : "";
    return `Frozen ${since} (satellite, ${age}).`.replace("  ", " ");
  }
  if (view.status === "open") return `Open water (satellite, ${age}).`;
  return `Partly frozen, about ${Math.round(view.iceShare * 100)}% ice (satellite, ${age}).`;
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
  if (!latest) return { latest, lastSignal, lead: "No radar passes yet this season." };
  const age = ageText(latest.date, asOf, realToday);
  const lead = latest.signal
    ? `Ice signal on ${formatShortDate(latest.date)} (radar, ${age}).`
    : `No clear ice signal on ${formatShortDate(latest.date)} (radar, ${age}).`;
  return { latest, lastSignal, lead };
}

function sortDesc(timeline) {
  return [...timeline].sort((a, b) => cmp(b.date, a.date));
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
