// Verify and calibrate the combined "is the lake frozen?" estimate.
//
// Replays every day 1 Nov - 30 Apr through the app's own logic and compares
// with SYKE observer records (frozen from the first "frozen" record to the
// last "ice gone" record; days within 3 days of either are left out). The
// observer evidence itself is left out of the replay: it is the truth here.
//
//   node validation/estimate_calibration.mjs [extra season dirs...]
//
// Uses winter 2025-26 from web/data and the earlier winters in
// validation/seasons/ (from `python -m pipeline.build --season YYYY-YY --out
// DIR`, copied from DIR/seasons/YYYY-YY). Writes docs/estimate-calibration.md.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import {
  timelineFromEntries,
  lakeOverview,
  combinedEstimate,
  freezeUpEstimate,
  dateRangeBack,
  estimateLevel,
  ESTIMATE_MODEL,
  addDays,
  daysBetween,
} from "../web/js/ice-logic.js";

const root = new URL("..", import.meta.url);
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const masks = read(new URL("web/data/lakes.json", root));
const freezeModel = read(new URL("web/data/freezeup-model.json", root));
const MARGIN = 3;
const WINDOW = 45;
// Lakes without their own observer site: the site whose record stands in.
const PROXY_SITE = { "pyhajarvi-tampere": "Näsijärvi, Tampere" };

// Earlier winters live in validation/seasons/ (built with the same pipeline,
// not published with the app).
const past = new URL("validation/seasons/", root).pathname;
const dirs = [new URL("web/data/seasons/2025-26/", root).pathname, ...(existsSync(past) ? readdirSync(past).sort().map((d) => past + d) : []), ...process.argv.slice(2)];

function truthFor(lakeId, observers) {
  let obs = (observers || []).filter((o) => o.onLake);
  if (!obs.length && PROXY_SITE[lakeId]) obs = (observers || []).filter((o) => o.site === PROXY_SITE[lakeId]);
  const frozen = obs.filter((o) => o.event.startsWith("frozen")).map((o) => o.date).sort()[0];
  const gone = obs.filter((o) => o.event.startsWith("ice-gone")).map((o) => o.date).sort().at(-1);
  if (!frozen || !gone || gone <= frozen) return null;
  return { frozen, gone, site: obs.find((o) => o.date === frozen)?.site };
}

// ---------------------------------------------------------------- replay
const samples = [];
const coverage = [];
for (const dir of dirs) {
  if (!existsSync(dir)) continue;
  const season = dir.replace(/\/$/, "").split("/").at(-1);
  const y = Number(season.slice(0, 4));
  for (const lake of masks.lakes) {
    const p = `${dir}/${lake.id}.json`;
    if (!existsSync(p)) continue;
    const f = read(p);
    const truth = truthFor(lake.id, f.observers);
    coverage.push({ season, lake: lake.name, truth });
    if (!truth) continue;
    const params = freezeModel.lakes[lake.id];
    const daily = (f.weather?.daily || []).filter((d) => Number.isFinite(d.t));
    for (let d = `${y}-11-01`; d <= `${y + 1}-04-30`; d = addDays(d, 1)) {
      const nearTransition = Math.abs(daysBetween(truth.frozen, d)) <= MARGIN || Math.abs(daysBetween(truth.gone, d)) <= MARGIN;
      if (nearTransition) continue;
      const frozen = d >= truth.frozen && d < truth.gone;
      const tl = timelineFromEntries(f.satellite || [], dateRangeBack(d, WINDOW), lake.runs.length > 0);
      const upto = daily.filter((x) => x.date <= d);
      const est = params ? freezeUpEstimate(upto, params) : null;
      const overview = lakeOverview({
        timeline: tl,
        radarPasses: f.radar || [],
        sentinel2: f.sentinel2 || [],
        supported: lake.runs.length > 0,
        freeze: est ? { est, params } : null,
        stations: f.stations || [],
        asOf: d,
      });
      const ce = combinedEstimate({ overview, observers: [], reports: f.reports || [], asOf: d, lakeName: lake.name });
      samples.push({ season, lake: lake.id, date: d, frozen, level: ce.level, score: ce.score, evidence: ce.evidence });
    }
  }
}

// ---------------------------------------------------------------- features
// One feature per kind of evidence: the app's evidence key and its unit
// (reports carry their category and distance factors). Observer evidence is
// the reference here and never part of the replay.
function features(s) {
  const x = {};
  for (const e of s.evidence) if (!e.key.startsWith("observer")) x[e.key] = (x[e.key] || 0) + e.unit;
  return x;
}
const ALL_KEYS = ["satelliteFreshIce", "satelliteFreshOpen", "satelliteOlderIce", "satelliteOlderOpen", "sentinel2FreshIce", "sentinel2FreshOpen", "sentinel2OlderIce", "sentinel2OlderOpen", "radarIce", "stationSameIce", "stationSameOpen", "stationOtherIce", "stationOtherOpen", "reportIce", "reportOpen", "modelFrozen", "modelNow", "modelNotYet"];
// Fixed by hand, not fitted:
// - station readings of open water: too rare (about a dozen days each)
// - satellite ice views (VIIRS and Sentinel-2): right on all lake-days they
//   occur, but nearly always together with station and model evidence, so the
//   fit cannot tell how much they are worth alone; on their own they must
//   still say "frozen"
// - Sentinel-2 open-water views: fitted freely, their weight drops so low in
//   some winters that a station reading two weeks old outweighs fresh
//   open-water images after break-up
const FIXED = { stationSameOpen: -0.5, stationOtherOpen: -0.5, satelliteFreshIce: 5.5, satelliteOlderIce: 3, sentinel2FreshIce: 5.5, sentinel2FreshOpen: -2.5 };
const KEYS = ALL_KEYS.filter((k) => !(k in FIXED));
for (const s of samples) s.x = features(s);

const sigmoid = (z) => 1 / (1 + Math.exp(-z));
function fit(train, l2 = 0.5) {
  // logistic regression by gradient descent; weights in log-odds per unit
  const w = Object.fromEntries(KEYS.map((k) => [k, 0]));
  let b = 0;
  const lr = 0.5;
  for (let it = 0; it < 3000; it++) {
    const g = Object.fromEntries(KEYS.map((k) => [k, 0]));
    let gb = 0;
    for (const s of train) {
      const z = b + KEYS.reduce((acc, k) => acc + w[k] * (s.x[k] || 0), 0);
      const err = sigmoid(z) - (s.frozen ? 1 : 0);
      gb += err;
      for (const k of KEYS) if (s.x[k]) g[k] += err * s.x[k];
    }
    b -= (lr * gb) / train.length;
    for (const k of KEYS) w[k] -= lr * (g[k] / train.length + (l2 * w[k]) / train.length);
  }
  return { w, b };
}
const logit = (m, s) => m.b + KEYS.reduce((acc, k) => acc + m.w[k] * (s.x[k] || 0), 0) + Object.entries(FIXED).reduce((acc, [k, v]) => acc + v * (s.x[k] || 0), 0);
const prob = (m, s) => sigmoid(logit(m, s));
const THRESHOLDS = ESTIMATE_MODEL.thresholds;
const newLevel = (p, s) => estimateLevel(p, s.evidence);

// ---------------------------------------------------------------- report
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");
const seasons = [...new Set(samples.map((s) => s.season))].sort();
const L = ["# Combined estimate: verification and calibration", "",
  "Generated by `validation/estimate_calibration.mjs`. Every day from 1 Nov to",
  "30 Apr is replayed through the app's logic and compared with SYKE observer",
  `records on the lake (Pyhäjärvi: ${PROXY_SITE["pyhajarvi-tampere"]}). Days within ${MARGIN} days of`,
  "the observed freeze-over or ice-gone date are left out. The observer evidence",
  "is left out of the replay, because it is the reference here.", "",
  `Winters: ${seasons.join(", ")}. Lake-days compared: ${samples.length}.`, "",
  "| Winter | Lake | Observed frozen | Observed ice gone | Site |", "| --- | --- | --- | --- | --- |",
  ...coverage.map((c) => `| ${c.season} | ${c.lake} | ${c.truth?.frozen ?? "—"} | ${c.truth?.gone ?? "—"} | ${c.truth ? c.truth.site : "no observer record (not compared)"} |`),
  "", "## How often each level was right (the app's weights)", "",
  "| Level shown | Lake-days | Actually frozen | Actually open |", "| --- | --- | --- | --- |"];
const LEVELS = ["observed-frozen", "very-likely-frozen", "likely-frozen", "uncertain", "likely-open", "observed-open", "unknown"];
for (const lv of LEVELS) {
  const sub = samples.filter((s) => s.level === lv);
  if (!sub.length) continue;
  const fz = sub.filter((s) => s.frozen).length / sub.length;
  L.push(`| ${lv} | ${sub.length} | ${pct(fz)} | ${pct(1 - fz)} |`);
}
const sayFrozen = (lv) => ["observed-frozen", "very-likely-frozen", "likely-frozen"].includes(lv);
const sayOpen = (lv) => ["observed-open", "likely-open"].includes(lv);
const dangerous = samples.filter((s) => sayFrozen(s.level) && !s.frozen).length;
L.push("", `Says frozen while the lake was open: ${dangerous} of ${samples.filter((s) => !s.frozen).length} open lake-days.`,
  `Says open while frozen: ${samples.filter((s) => sayOpen(s.level) && s.frozen).length} of ${samples.filter((s) => s.frozen).length} frozen lake-days.`);

L.push("", "## Each source on its own", "", "When the source pointed one way, how often the lake really was that way:", "",
  "| Evidence | Lake-days | Right |", "| --- | --- | --- |");
for (const k of KEYS) {
  const sub = samples.filter((s) => s.x[k]);
  if (!sub.length) continue;
  const icey = /Ice$|Frozen$|Now$/.test(k);
  L.push(`| ${k} | ${sub.length} | ${pct(sub.filter((s) => s.frozen === icey).length / sub.length)} |`);
}

// Leave-one-winter-out logistic fit (only meaningful with 2+ winters)
const scoreModel = (rows, p) => {
  let brier = 0, right = 0, n = 0, danger = 0;
  for (const s of rows) {
    const q = p(s);
    brier += (q - (s.frozen ? 1 : 0)) ** 2;
    if ((q >= 0.5) === s.frozen) right++;
    if (q >= 0.7 && !s.frozen) danger++;
    n++;
  }
  return { brier: brier / n, acc: right / n, danger, n };
};
// The current levels as probabilities: each level's hit rate on the other winters.
const levelProb = (train) => {
  const m = {};
  for (const lv of LEVELS) {
    const sub = train.filter((s) => s.level === lv);
    m[lv] = sub.length ? sub.filter((s) => s.frozen).length / sub.length : 0.5;
  }
  return (s) => m[s.level];
};
L.push("", "## Fitted weights", "");
if (seasons.length >= 2) {
  L.push("Logistic regression on the same evidence, fitted leaving one winter out and",
    "scored on that winter. *Too sure*: says ≥ 70% frozen on an open lake-day.",
    "*App levels* use the app's weights, which are fitted on all three winters, so",
    "they are in-sample; the held-out columns are the honest estimate.", "",
    "| Left-out winter | App levels: Brier | App levels: right | App levels: too sure | Held-out fit: Brier | Held-out fit: right | Held-out fit: too sure |",
    "| --- | --- | --- | --- | --- | --- | --- |");
  for (const out of seasons) {
    const train = samples.filter((s) => s.season !== out), test = samples.filter((s) => s.season === out);
    const model = fit(train);
    const cur = scoreModel(test, levelProb(train)), fitted = scoreModel(test, (s) => prob(model, s));
    L.push(`| ${out} | ${cur.brier.toFixed(3)} | ${pct(cur.acc)} | ${cur.danger} | ${fitted.brier.toFixed(3)} | ${pct(fitted.acc)} | ${fitted.danger} |`);
    for (const s of test) s.heldOutLevel = newLevel(prob(model, s), s);
  }
  L.push("", `Levels from the fitted probability (very likely ≥ ${THRESHOLDS.veryLikely * 100}%, likely ≥ ${THRESHOLDS.likely * 100}%,`,
    `likely open ≤ ${THRESHOLDS.likelyOpen * 100}%), each winter scored with weights fitted on the other two:`, "",
    "| Level shown | Lake-days | Actually frozen | Actually open |", "| --- | --- | --- | --- |");
  for (const lv of LEVELS) {
    const sub = samples.filter((s) => s.heldOutLevel === lv);
    if (!sub.length) continue;
    const fz = sub.filter((s) => s.frozen).length / sub.length;
    L.push(`| ${lv} | ${sub.length} | ${pct(fz)} | ${pct(1 - fz)} |`);
  }
  const d2 = samples.filter((s) => sayFrozen(s.heldOutLevel) && !s.frozen).length;
  const o2 = samples.filter((s) => sayOpen(s.heldOutLevel) && s.frozen).length;
  L.push("", `Says frozen while open: ${d2} of ${samples.filter((s) => !s.frozen).length} open lake-days (app, in-sample: ${dangerous}).`,
    `Says open while frozen: ${o2} of ${samples.filter((s) => s.frozen).length} frozen lake-days (app, in-sample: ${samples.filter((s) => sayOpen(s.level) && s.frozen).length}).`,
    `Uncertain: ${samples.filter((s) => s.heldOutLevel === "uncertain").length} lake-days (app, in-sample: ${samples.filter((s) => s.level === "uncertain").length}).`);
}
const all = fit(samples);
L.push("", "Weights fitted on all winters (log-odds per unit, positive = frozen). *App* is",
  "what web/js/ice-logic.js uses now:", "", "| Evidence | Fitted | App | Lake-days with it |", "| --- | --- | --- | --- |");
const APP = ESTIMATE_MODEL.weights;
for (const k of ALL_KEYS) L.push(`| ${k} | ${k in FIXED ? `${FIXED[k]} (fixed)` : all.w[k].toFixed(2)} | ${APP[k]} | ${samples.filter((s) => s.x[k]).length} |`);
L.push(`| (no evidence: intercept) | ${all.b.toFixed(2)} | ${ESTIMATE_MODEL.intercept} | |`, "",
  "## Before the fitted weights (hand-set, until Nov 2026)", "",
  "Same replay with the earlier hand-set weights and score thresholds: says frozen",
  "while open on 71 of 844 open lake-days, says open while frozen on 18 of 2033",
  "frozen lake-days. With fitted weights, scored on winters left out of the fit:",
  "36 and 11. Adding Sentinel-2 (Nov 2026): 30 and 12.", "");

writeFileSync(new URL("docs/estimate-calibration.md", root), L.join("\n"));
writeFileSync(new URL("validation/.cache/estimate-weights.json", root), JSON.stringify({ intercept: all.b, weights: { ...all.w, ...FIXED }, thresholds: THRESHOLDS }, null, 1));
console.log(L.join("\n"));
