import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyPixel,
  countLakeClasses,
  dayStatus,
  latestView,
  continuousIceSince,
  freezingDegreeDays,
  stefanRange,
  parseDms,
  haversineKm,
  addDays,
  daysBetween,
  dateRangeBack,
  seasonStart,
  describeSatellite,
  seasonOf,
  timelineFromEntries,
  ageText,
  describeRadar,
  thicknessEstimate,
  freezeUpEstimate,
  lakeOverview,
  recentReports,
  freezeUpProjection,
  latestWaterTemp,
  combinedEstimate,
} from "../web/js/ice-logic.js";

test("describeRadar: latest pass up to as-of, never says open water", () => {
  const passes = [
    { date: "2026-02-01", datetime: "2026-02-01T04:41:00Z", signal: true },
    { date: "2026-02-03", datetime: "2026-02-03T15:56:00Z", signal: false },
    { date: "2026-02-09", datetime: "2026-02-09T04:41:00Z", signal: true },
  ];
  const r = describeRadar(passes, "2026-02-05", "2026-11-28");
  assert.equal(r.latest.date, "2026-02-03");
  assert.equal(r.lastSignal.date, "2026-02-01");
  assert.equal(r.lead, "No clear ice signal on 3 Feb (radar, 2 days ago).");
  assert.equal(describeRadar(passes, "2026-02-09", "2026-11-28").lead, "Ice signal on 9 Feb (radar, same day).");
  assert.match(describeRadar([], "2026-02-09").lead, /No radar passes/);
  // two passes on one day, only one with a signal: the day counts as a signal
  const sameDay = [
    { date: "2026-02-27", datetime: "2026-02-27T04:41:00Z", signal: true },
    { date: "2026-02-27", datetime: "2026-02-27T15:56:00Z", signal: false },
  ];
  assert.equal(describeRadar(sameDay, "2026-03-01", "2026-11-28").lead, "Ice signal on 27 Feb (radar, 2 days ago).");
});

test("seasonOf matches the pipeline's season labels", () => {
  assert.equal(seasonOf("2026-11-28"), "2026-27");
  assert.equal(seasonOf("2027-03-01"), "2026-27");
  assert.equal(seasonOf("2026-08-31"), "2025-26");
});

test("timelineFromEntries maps file entries to statuses", () => {
  const entries = [
    { date: "2026-03-01", ice: 90, open: 0, cloud: 10, missing: 0, total: 100 },
    { date: "2026-02-28", error: "HTTP 500" },
  ];
  const tl = timelineFromEntries(entries, ["2026-03-02", "2026-03-01", "2026-02-28"]);
  assert.deepEqual(tl.map((d) => d.status), ["nodata", "frozen", "nodata"]);
  assert.equal(tl[0].missingFile, true);
  assert.equal(tl[2].error, "HTTP 500");
  assert.equal(timelineFromEntries([], ["2026-03-01"], false)[0].status, "unsupported");
});

test("classifyPixel maps the SYKE palette", () => {
  assert.equal(classifyPixel(57, 184, 163, 255), "ice");
  assert.equal(classifyPixel(171, 217, 233, 255), "ice");
  assert.equal(classifyPixel(69, 117, 180, 255), "open");
  assert.equal(classifyPixel(254, 224, 144, 255), "cloud");
  assert.equal(classifyPixel(0, 0, 0, 0), "missing");
  assert.equal(classifyPixel(255, 0, 0, 255), "missing");
});

test("countLakeClasses reads only the lake's runs", () => {
  const width = 3;
  const px = (rgb, a = 255) => [...rgb, a];
  // row 0: ice, open, cloud; row 1: transparent, ice, (outside lake) open
  const rgba = new Uint8ClampedArray([
    ...px([171, 217, 233]), ...px([69, 117, 180]), ...px([254, 224, 144]),
    ...px([0, 0, 0], 0), ...px([57, 184, 163]), ...px([69, 117, 180]),
  ]);
  const c = countLakeClasses(rgba, width, [[0, 0, 3], [1, 0, 2]]);
  assert.deepEqual(c, { ice: 2, open: 1, cloud: 1, missing: 1, total: 5 });
});

test("dayStatus thresholds", () => {
  assert.equal(dayStatus({ ice: 95, open: 5, cloud: 0, missing: 0, total: 100 }).status, "frozen");
  assert.equal(dayStatus({ ice: 5, open: 95, cloud: 0, missing: 0, total: 100 }).status, "open");
  const p = dayStatus({ ice: 50, open: 50, cloud: 0, missing: 0, total: 100 });
  assert.equal(p.status, "partly");
  assert.equal(p.iceShare, 0.5);
  // mostly cloud: no status
  assert.equal(dayStatus({ ice: 10, open: 0, cloud: 90, missing: 0, total: 100 }).status, "nodata");
  // partly cloudy with "ice" only along the cloud edge: not trusted
  assert.equal(dayStatus({ ice: 27, open: 0, cloud: 73, missing: 0, total: 100 }).status, "nodata");
  assert.equal(dayStatus({ ice: 0, open: 55, cloud: 45, missing: 0, total: 100 }).status, "open");
  // darkness: all transparent
  assert.equal(dayStatus({ ice: 0, open: 0, cloud: 0, missing: 100, total: 100 }).status, "nodata");
  // lake not in the product's mask
  assert.equal(dayStatus({ ice: 0, open: 0, cloud: 0, missing: 0, total: 0 }).status, "unsupported");
});

const tl = (pairs) => pairs.map(([date, status]) => ({ date, status, iceShare: status === "partly" ? 0.4 : null }));

test("latestView skips days without a view", () => {
  const t = tl([["2026-01-03", "nodata"], ["2026-01-02", "frozen"], ["2026-01-01", "open"]]);
  assert.equal(latestView(t).date, "2026-01-02");
});

test("continuousIceSince finds the start of the latest frozen run", () => {
  const t = tl([
    ["2026-01-10", "nodata"],
    ["2026-01-09", "frozen"],
    ["2026-01-07", "frozen"],
    ["2026-01-06", "nodata"],
    ["2026-01-05", "frozen"],
    ["2026-01-04", "partly"],
    ["2026-01-02", "frozen"],
  ]);
  assert.deepEqual(continuousIceSince(t), { since: "2026-01-05", atLeast: false });
  assert.deepEqual(continuousIceSince(tl([["2026-01-02", "frozen"], ["2026-01-01", "frozen"]])), {
    since: "2026-01-01",
    atLeast: true,
  });
  assert.equal(continuousIceSince(tl([["2026-01-02", "open"]])), null);
});

test("freezingDegreeDays starts where the cumulative sum peaks", () => {
  const daily = [
    { date: "2026-11-01", t: 3 },
    { date: "2026-11-02", t: 2 },
    { date: "2026-11-03", t: -1 },
    { date: "2026-11-04", t: 1 }, // brief thaw: sum peaks again here (3+2-1+1=5)
    { date: "2026-11-05", t: -4 },
    { date: "2026-11-06", t: -6 },
  ];
  const r = freezingDegreeDays(daily);
  // sum 5 is reached on 11-02 and again on 11-04; the later peak wins
  assert.equal(r.start, "2026-11-04");
  assert.equal(r.fdd, 10);
  const fromSat = freezingDegreeDays(daily, "2026-11-05");
  assert.equal(fromSat.fdd, 10);
});

test("freezingDegreeDays picks the latest peak", () => {
  const daily = [
    { date: "2026-11-01", t: 2 },
    { date: "2026-11-02", t: -2 },
    { date: "2026-11-03", t: 2 },
    { date: "2026-11-04", t: -5 },
  ];
  const r = freezingDegreeDays(daily);
  assert.equal(r.start, "2026-11-03");
  assert.equal(r.fdd, 5);
});

test("stefanRange", () => {
  assert.equal(stefanRange(10), null);
  assert.deepEqual(stefanRange(100), { low: 11, high: 23 });
});

test("parseDms", () => {
  assert.ok(Math.abs(parseDms("613034") - 61.50944) < 1e-4);
  assert.ok(Number.isNaN(parseDms("")));
});

test("haversineKm Tampere-Hämeenlinna about 66 km", () => {
  const d = haversineKm(61.4978, 23.761, 60.9959, 24.4643);
  assert.ok(d > 60 && d < 70, String(d));
});

test("date helpers", () => {
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(daysBetween("2026-11-01", "2026-11-28"), 27);
  assert.deepEqual(dateRangeBack("2026-01-02", 3), ["2026-01-02", "2026-01-01", "2025-12-31"]);
  assert.equal(seasonStart("2026-11-28"), "2026-09-01");
  assert.equal(seasonStart("2027-03-01"), "2026-09-01");
  assert.equal(seasonStart("2026-08-31"), "2025-09-01");
  assert.equal(ageText("2026-01-20", "2026-01-20", "2026-11-28"), "same day");
  assert.equal(ageText("2026-11-28", "2026-11-28", "2026-11-28"), "today");
});

test("describeSatellite uses honest wording", () => {
  const today = "2026-11-28";
  assert.match(describeSatellite(tl([["2026-11-27", "nodata"], ["2026-11-26", "nodata"]]), today), /No satellite view since at least 26 Nov 2026/);
  assert.match(describeSatellite(tl([["2026-11-27", "nodata"], ["2026-11-26", "frozen"], ["2026-11-20", "open"]]), today), /Frozen since 26 Nov \(satellite, 2 days ago\)/);
  assert.match(describeSatellite(tl([["2026-11-27", "unsupported"]]), today), /too small/);
  assert.match(describeSatellite(tl([["2026-11-28", "partly"]]), today), /about 40% ice \(satellite, today\)/);
});

test("thicknessEstimate: basis and suppression", () => {
  const daily = [
    { date: "2026-01-01", t: 1 },
    ...Array.from({ length: 30 }, (_, i) => ({ date: addDays("2026-01-02", i), t: -5 })),
  ];
  // no satellite views: counts from when the air froze (1 Jan peak), 30 days x 5
  const air = thicknessEstimate([], daily, "2026-01-31");
  assert.equal(air.basis, "air");
  assert.equal(air.fdd.fdd, 150);
  assert.deepEqual(air.range, stefanRange(150));
  // an open view 10 days before as-of: count from the day after it
  const tl = [{ date: "2026-01-21", status: "open", iceShare: 0 }];
  const lo = thicknessEstimate(tl, daily, "2026-01-31");
  assert.equal(lo.basis, "last-open");
  assert.equal(lo.from, "2026-01-22");
  assert.equal(lo.fdd.fdd, 50);
  // an open view 2 days ago: no estimate
  assert.equal(thicknessEstimate([{ date: "2026-01-29", status: "open", iceShare: 0 }], daily, "2026-01-31").kind, "open");
});

test("thicknessEstimate: counts from the observer's freeze-over date", () => {
  const daily = [
    { date: "2026-01-01", t: 1 },
    ...Array.from({ length: 30 }, (_, i) => ({ date: addDays("2026-01-02", i), t: -5 })),
  ];
  const observers = [
    { date: "2026-01-11", event: "frozen", site: "Near", onLake: false },
    { date: "2026-01-16", event: "frozen", site: "Here", onLake: true },
  ];
  const est = thicknessEstimate([], daily, "2026-01-31", observers);
  assert.equal(est.basis, "observer");
  assert.equal(est.from, "2026-01-16");
  assert.equal(est.fdd.fdd, 80);
  // only a nearby site: use it
  assert.equal(thicknessEstimate([], daily, "2026-01-31", observers.slice(0, 1)).basis, "observer-near");
  // records after the as-of date are not known yet
  assert.equal(thicknessEstimate([], daily, "2026-01-12", observers).basis, "observer-near");
  // ice gone after the record: back to the air-temperature start
  assert.equal(thicknessEstimate([], daily, "2026-01-31", [...observers, { date: "2026-01-20", event: "ice-gone", site: "Here", onLake: true }]).basis, "observer-near");
  // an open satellite view after the record wins
  const tl = [{ date: "2026-01-21", status: "open", iceShare: 0 }];
  assert.equal(thicknessEstimate(tl, daily, "2026-01-31", observers).basis, "last-open");
});

test("freezeUpEstimate matches the Python calibration on real winters", () => {
  const vectors = JSON.parse(readFileSync(new URL("./fixtures/freezeup-vectors.json", import.meta.url), "utf8"));
  assert.ok(vectors.length >= 3);
  for (const v of vectors) {
    assert.equal(freezeUpEstimate(v.daily, { b: v.b, K: v.K }).date, v.expected);
  }
});

test("freezeUpEstimate: progress before freeze-over, nothing before 15 Oct", () => {
  const daily = [
    ...Array.from({ length: 16 }, (_, i) => ({ date: addDays("2026-09-15", i), t: 10 })),
    ...Array.from({ length: 10 }, (_, i) => ({ date: addDays("2026-10-01", i), t: -3 })),
  ];
  // b=0, K=20: 20 degree-days lost by 7 Oct, but the earliest allowed day is 15 Oct
  const r = freezeUpEstimate(daily, { b: 0, K: 20 });
  assert.equal(r.date, null);
  assert.equal(r.progress, 1);
  const r2 = freezeUpEstimate(daily, { b: 0, K: 60 });
  assert.equal(r2.date, null);
  assert.equal(r2.progress, 0.5);
});

test("lakeOverview: freshest direct evidence leads", () => {
  const params = { error: { p10: -10, p90: 5 } };
  const freezeAt = (date) => ({ est: { date, progress: 1 }, params });
  const tl = (pairs) => pairs.map(([date, status]) => ({ date, status, iceShare: status === "frozen" ? 1 : 0 }));

  // 1. a 2-day-old satellite view wins over everything
  let o = lakeOverview({ timeline: tl([["2026-03-01", "frozen"]]), radarPasses: [{ date: "2026-03-02", datetime: "x", signal: true }], freeze: freezeAt("2026-01-05"), asOf: "2026-03-03" });
  assert.equal(o.status, "frozen");
  assert.equal(o.basis, "satellite");

  // 2. no recent view: a 3-day-old radar ice signal
  o = lakeOverview({ timeline: tl([["2025-10-20", "open"]]), radarPasses: [{ date: "2026-01-29", datetime: "x", signal: true }], freeze: freezeAt("2026-01-05"), asOf: "2026-02-01" });
  assert.equal(o.status, "signal");

  // 3. no view, no recent signal: the model; window = [date - p90, date - p10]
  o = lakeOverview({ timeline: tl([["2025-10-20", "open"]]), freeze: freezeAt("2026-01-05"), asOf: "2026-01-08" });
  assert.equal(o.status, "model-now");
  assert.deepEqual(o.model.window, ["2025-12-31", "2026-01-15"]);
  assert.equal(o.model.phase, "now");
  o = lakeOverview({ timeline: [], freeze: freezeAt("2026-01-05"), asOf: "2026-01-20" });
  assert.equal(o.model.phase, "frozen");
  assert.equal(o.status, "model-frozen");

  // model before freeze-over
  o = lakeOverview({ timeline: [], freeze: { est: { date: null, progress: 0.4 }, params }, asOf: "2025-12-01" });
  assert.equal(o.status, "model-open");
  assert.equal(o.model.progress, 0.4);

  // spring: open water seen after the model's date contradicts the model
  o = lakeOverview({ timeline: tl([["2026-04-10", "open"]]), freeze: freezeAt("2026-01-05"), asOf: "2026-04-20" });
  assert.equal(o.status, "unknown");
  assert.equal(o.model.contradicted, true);

  // small lake: no satellite, no model
  o = lakeOverview({ supported: false, asOf: "2026-01-20", stations: [{ name: "X", distanceKm: 3, readings: [{ date: "2026-01-10", total: 16 }] }] });
  assert.equal(o.status, "unsupported");
  assert.equal(o.station.reading.total, 16);
});

test("i18n: Finnish catalogue covers every English key", async () => {
  const { catalogueKeys } = await import("../web/js/i18n.js");
  const fi = new Set(catalogueKeys("fi"));
  const missing = catalogueKeys("en").filter((k) => !fi.has(k));
  assert.deepEqual(missing, []);
});

test("i18n: Finnish dates and ages", async () => {
  const { setLang, fmtDate, fmtShortDate } = await import("../web/js/i18n.js");
  setLang("fi");
  try {
    assert.equal(fmtDate("2026-01-09"), "9.1.2026");
    assert.equal(fmtShortDate("2026-01-09"), "9.1.");
    const { t } = await import("../web/js/i18n.js");
    assert.equal(t("freeze.date", { date: "9.1." }), "Mallin mukaan järvi jäätyi 9.1.");
    assert.equal(ageText("2026-01-07", "2026-01-09", "2026-01-09"), "2 päivää sitten");
    assert.equal(ageText("2026-01-08", "2026-01-09", "2026-01-09"), "1 päivä sitten");
    assert.equal(describeRadar([{ date: "2026-02-09", datetime: "x", signal: true }], "2026-02-09", "2026-11-28").lead, "Merkkejä jäästä 9.2. (tutka, samana päivänä).");
  } finally {
    setLang("en");
  }
});

test("recentReports: residents only, last 30 days, own lake first", () => {
  const r = (date, onLake, observer = "public") => ({ date, onLake, observer });
  const reports = [
    r("2026-01-20", false),
    r("2026-01-18", true),
    r("2026-01-21", true, "official"),
    r("2025-12-01", true),
    r("2026-01-25", false), // after as-of
  ];
  assert.deepEqual(recentReports(reports, "2026-01-22").map((x) => x.date), ["2026-01-18", "2026-01-20"]);
});

test("freezeUpProjection runs the model on into the forecast", () => {
  const obs = [
    ...Array.from({ length: 20 }, (_, i) => ({ date: addDays("2026-09-15", i), t: 5 })),
    ...Array.from({ length: 50 }, (_, i) => ({ date: addDays("2026-10-05", i), t: -1 })),
  ];
  // b=0, K=80: 50 lost by 23 Nov; forecast -10/day adds 30 more by the 3rd day
  const fc = Array.from({ length: 5 }, (_, i) => ({ date: addDays("2026-11-24", i), t: -10 }));
  const p = freezeUpProjection(obs, fc, { b: 0, K: 80 });
  assert.equal(p.date, "2026-11-26");
  assert.equal(p.until, "2026-11-28");
  // warm forecast: not reached, progress stays at 50/80
  const warm = fc.map((d) => ({ ...d, t: 3 }));
  const q = freezeUpProjection(obs, warm, { b: 0, K: 80 });
  assert.equal(q.date, null);
  assert.ok(q.progress < 0.63);
  // already frozen over by observations: no projection
  assert.equal(freezeUpProjection(obs, fc, { b: 0, K: 20 }), null);
});

test("latestWaterTemp: recent reading only", () => {
  const water = { name: "Näsijärvi, Kyrönlahti", lake: "Näsijärvi", distanceKm: 13.4, daily: [{ date: "2026-11-20", t: 1.9 }, { date: "2026-11-27", t: 0.7 }] };
  assert.equal(latestWaterTemp(water, "2026-11-28").t, 0.7);
  assert.equal(latestWaterTemp(water, "2026-11-25").t, 1.9);
  assert.equal(latestWaterTemp(water, "2026-12-20"), null);
});

test("combinedEstimate weighs evidence for and against", () => {
  const base = { view: null, radar: { latest: null }, station: null, model: null };
  const asOf = "2026-01-20";
  const frozenModel = { date: "2026-01-05", phase: "frozen", contradicted: false };
  // nothing known
  assert.equal(combinedEstimate({ overview: base, asOf }).level, "unknown");
  // observer saw the lake frozen over: observed
  let c = combinedEstimate({ overview: base, observers: [{ date: "2026-01-05", event: "frozen", onLake: true }], asOf });
  assert.equal(c.level, "observed-frozen");
  // a fresh satellite view of ice: observed
  assert.equal(combinedEstimate({ overview: { ...base, view: { date: "2026-01-19", status: "frozen" } }, asOf }).level, "observed-frozen");
  // radar ice signal + model past its window: likely
  c = combinedEstimate({ overview: { ...base, radar: { latest: { date: "2026-01-18", signal: true } }, model: frozenModel }, asOf });
  assert.equal(c.level, "likely-frozen");
  assert.ok(c.probability > 0.85 && c.probability < 0.97);
  // model only: uncertain
  assert.equal(combinedEstimate({ overview: { ...base, model: frozenModel }, asOf }).level, "uncertain");
  // model not far along: likely open
  assert.equal(combinedEstimate({ overview: { ...base, model: { date: null, progress: 0.2, contradicted: false } }, asOf }).level, "likely-open");
  // a fresh open view against a frozen model: uncertain (open views are wrong in spring melt)
  c = combinedEstimate({ overview: { ...base, view: { date: "2026-01-19", status: "open" }, model: frozenModel }, asOf });
  assert.equal(c.level, "uncertain");
  // ice gone recorded by the observer: observed open
  c = combinedEstimate({ overview: base, observers: [{ date: "2026-01-02", event: "frozen", onLake: true }, { date: "2026-01-15", event: "ice-gone", onLake: true }], asOf });
  assert.equal(c.level, "observed-open");
  // station on the lake with ice + model: very likely
  const st = { name: "Itkonniemi", lake: "Kallavesi", reading: { date: "2026-01-15", total: 20 } };
  assert.equal(combinedEstimate({ overview: { ...base, station: st, model: frozenModel }, asOf, lakeName: "Kallavesi (Kuopio)" }).level, "very-likely-frozen");
});

test("combinedEstimate: one report per lake, at most three lakes; other-lake station counts less", () => {
  const base = { view: null, radar: { latest: null }, station: null, model: null };
  const r = (date, lake, category) => ({ date, lake, category, onLake: false, observer: "public" });
  const reports = [r("2026-01-18", "A", "solid-ice"), r("2026-01-19", "A", "no-ice"), r("2026-01-19", "B", "solid-ice"), r("2026-01-17", "C", "solid-ice"), r("2026-01-16", "D", "solid-ice")];
  const c = combinedEstimate({ overview: base, reports, asOf: "2026-01-20" });
  assert.equal(c.evidence.length, 3);
  assert.deepEqual(c.evidence.map((e) => e.lake).sort(), ["A", "B", "C"]);
  // A: no-ice on another lake (half), B and C: solid ice on other lakes (half each)
  assert.deepEqual(c.evidence.map((e) => [e.key, e.unit]).sort(), [["reportIce", 0.5], ["reportIce", 0.5], ["reportOpen", 0.5]]);
  const st = { name: "Iisvesi, Suonenjoki", lake: "Iisvesi", reading: { date: "2026-01-10", total: 15 } };
  const other = combinedEstimate({ overview: { ...base, station: st }, asOf: "2026-01-15", lakeName: "Kallavesi (Kuopio)" });
  const same = combinedEstimate({ overview: { ...base, station: { ...st, lake: "Kallavesi" } }, asOf: "2026-01-15", lakeName: "Kallavesi (Kuopio)" });
  assert.equal(other.evidence[0].key, "stationOtherIce");
  assert.equal(same.evidence[0].key, "stationSameIce");
  assert.ok(same.probability > other.probability);
});

test("Sentinel-2: a fresh clear view leads and counts as direct evidence", () => {
  const passes = [
    { date: "2026-01-29", status: "cloud", clear: 0.1 },
    { date: "2026-01-31", status: "frozen", clear: 0.98, ice: 0.97, water: 0, green: 0.3 },
    { date: "2026-02-02", status: "cloud", clear: 0.2 },
  ];
  const o = lakeOverview({ sentinel2: passes, asOf: "2026-02-02" });
  assert.equal(o.basis, "sentinel2");
  assert.equal(o.s2.date, "2026-01-31");
  const c = combinedEstimate({ overview: o, asOf: "2026-02-02" });
  assert.equal(c.level, "observed-frozen");
  // ten days later the view is older: still evidence, no longer "observed"
  const later = lakeOverview({ sentinel2: passes, asOf: "2026-02-10" });
  assert.notEqual(later.basis, "sentinel2");
  assert.equal(combinedEstimate({ overview: later, asOf: "2026-02-10" }).evidence[0].key, "sentinel2OlderIce");
  // a newer VIIRS view of open water wins over an older Sentinel-2 view
  const tl = [{ date: "2026-02-02", status: "open", iceShare: 0 }];
  assert.equal(lakeOverview({ timeline: tl, sentinel2: passes, asOf: "2026-02-02" }).basis, "satellite");
});
