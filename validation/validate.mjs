// Validate winter 2025-26 against the PoC success criteria by replaying every
// day through the app's own logic (web/js/ice-logic.js).
//
//   node validation/validate.mjs            # prints the report
//   node validation/validate.mjs --write    # also writes docs/validation-2025-26.md
import { readFileSync, writeFileSync } from "node:fs";
import {
  timelineFromEntries,
  latestView,
  describeRadar,
  thicknessEstimate,
  freezingDegreeDays,
  freezeUpEstimate,
  STEFAN_ALPHA_LOW,
  STEFAN_ALPHA_HIGH,
  dateRangeBack,
  addDays,
  daysBetween,
  formatShortDate,
} from "../web/js/ice-logic.js";

const SEASON = "2025-26";
const START = "2025-11-01";
const END = "2026-04-30";
const DARK = ["2025-12-01", "2026-02-15"];
const FRESH_DAYS = 3;
const WINDOW = 45;
const root = new URL("..", import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, root), "utf8"));

const masks = read("web/data/lakes.json");
const ref = read("validation/reference-2025-26.json");
const freezeModel = read("web/data/freezeup-model.json");
const lakes = masks.lakes.map((l) => ({ ...l, file: read(`web/data/seasons/${SEASON}/${l.id}.json`) }));

const days = [];
for (let d = START; d <= END; d = addDays(d, 1)) days.push(d);

function dayState(lake, d) {
  const tl = timelineFromEntries(lake.file.satellite, dateRangeBack(d, WINDOW), lake.runs.length > 0);
  const view = latestView(tl);
  const radar = describeRadar(lake.file.radar || [], d);
  const opticalFresh = view && daysBetween(view.date, d) <= FRESH_DAYS ? view : null;
  const radarIceFresh = radar.latest?.signal && daysBetween(radar.latest.date, d) <= FRESH_DAYS ? radar.latest : null;
  return { tl, view, radar, opticalFresh, radarIceFresh };
}

// ---------------------------------------------------------------- 1. dates

function iceEvents(lake) {
  // Evidence per day: optical view (frozen/partly/open) and radar ice signal.
  const optical = new Map();
  for (const e of lake.file.satellite) {
    const [s] = timelineFromEntries([e], [e.date]);
    if (["frozen", "partly", "open"].includes(s.status)) optical.set(e.date, s.status);
  }
  const radarIce = new Set((lake.file.radar || []).filter((p) => p.signal).map((p) => p.date));
  // Search the whole season up to END, not just the validation window: the
  // last open-water view before freeze-up is usually in October.
  const all = [...new Set([...optical.keys(), ...radarIce])].filter((d) => d <= END).sort();
  const iceDays = all.filter((d) => radarIce.has(d) || optical.get(d) === "frozen");
  const firstIce = iceDays[0] ?? null;
  const lastIce = iceDays.at(-1) ?? null;
  const openBefore = all.filter((d) => optical.get(d) === "open" && (!firstIce || d < firstIce)).at(-1) ?? null;
  const openAfter = all.filter((d) => optical.get(d) === "open" && lastIce && d > lastIce)[0] ?? null;
  const firstIceBy = firstIce ? (radarIce.has(firstIce) ? "radar" : "optical") : null;
  const lastIceBy = lastIce ? (radarIce.has(lastIce) ? "radar" : "optical") : null;
  return { firstIce, firstIceBy, lastIce, lastIceBy, openBefore, openAfter };
}

/** Reference sites: SYKE observer sites on the lake itself (from the season
 * file), else the static proxy list for lakes without one. */
function referenceSites(lake) {
  const bySite = new Map();
  for (const o of (lake.file.observers || []).filter((o) => o.onLake)) {
    const s = bySite.get(o.site) || { name: o.site, lake: lake.id, frozen: null, iceGone: null };
    if (o.event === "frozen" && (!s.frozen || o.date < s.frozen)) s.frozen = o.date;
    if (o.event === "ice-gone" && (!s.iceGone || o.date > s.iceGone)) s.iceGone = o.date;
    bySite.set(o.site, s);
  }
  const own = [...bySite.values()].filter((s) => s.frozen || s.iceGone);
  if (own.length) return own;
  return ref.sites.filter((s) => (ref.proxy[lake.id] || []).includes(s.id));
}

function compareDates(lake, ev) {
  const sites = referenceSites(lake);
  const params = freezeModel.lakes[lake.id];
  const model = params ? freezeUpEstimate((lake.file.weather?.daily || []).filter((d) => d.date <= "2026-02-28"), params)?.date : null;
  return sites.map((s) => ({
    modelApp: model,
    modelErr: model && s.frozen ? daysBetween(s.frozen, model) : null,
    site: s.name,
    proxy: s.lake !== lake.id,
    freezeRef: s.frozen,
    freezeApp: ev.firstIce,
    freezeErr: ev.firstIce && s.frozen ? daysBetween(s.frozen, ev.firstIce) : null,
    breakRef: s.iceGone,
    breakApp: ev.openAfter,
    breakErr: ev.openAfter && s.iceGone ? daysBetween(s.iceGone, ev.openAfter) : null,
  }));
}

// ---------------------------------------------------------------- 2. coverage

function coverage(lake) {
  const count = (from, to) => {
    const ds = days.filter((d) => d >= from && d <= to);
    let opt = 0, rad = 0, any = 0;
    for (const d of ds) {
      const s = dayState(lake, d);
      opt += !!s.opticalFresh;
      rad += !!s.radarIceFresh;
      any += !!(s.opticalFresh || s.radarIceFresh);
    }
    return { n: ds.length, optical: opt / ds.length, radar: rad / ds.length, combined: any / ds.length };
  };
  return { season: count(START, END), dark: count(DARK[0], DARK[1]) };
}

// ---------------------------------------------------------------- 3. thickness

function thicknessChecks(lake) {
  const st = lake.file.stations[0];
  const daily = lake.file.weather?.daily || [];
  const out = [];
  for (const r of [...(st?.readings || [])].reverse()) {
    if (!(r.total > 0)) continue;
    const s = dayState(lake, r.date);
    const est = thicknessEstimate(s.tl, daily.filter((x) => x.date <= r.date), r.date, lake.file.observers || []);
    const inRange = est.kind === "range" ? r.total >= est.range.low && r.total <= est.range.high : null;
    out.push({ date: r.date, measured: r.total, snow: r.snow, est, inRange });
  }
  return { station: st, checks: out };
}

// ---------------------------------------------------------------- report

const pct = (x) => `${Math.round(x * 100)}%`;
const sign = (n) => (n == null ? "—" : n > 0 ? `+${n}` : `${n}`);
const results = lakes.map((lake) => {
  const ev = iceEvents(lake);
  return { lake, ev, dates: compareDates(lake, ev), cov: coverage(lake), thick: thicknessChecks(lake) };
});

const L = [];
L.push(`# Validation, winter 2025–26`);
L.push("");
L.push(
  `Generated by \`node validation/validate.mjs --write\` on ${new Date().toISOString().slice(0, 10)}. Every day from ${formatShortDate(START)} 2025 to ${formatShortDate(END)} 2026 is replayed through the app's own logic (\`web/js/ice-logic.js\`) on the committed season files, so the numbers describe what users would have seen.`,
);
L.push("");

// Summary against criteria
const dateRows = results.flatMap((r) => r.dates.map((d) => ({ ...d, lake: r.lake.name })));
const direct = dateRows.filter((d) => !d.proxy);
const within = (rows, k) => rows.filter((d) => d[k] != null && Math.abs(d[k]) <= 3).length;
const withinN = (rows, k, n) => rows.filter((d) => d[k] != null && Math.abs(d[k]) <= n).length;
const counted = (rows, k) => rows.filter((d) => d[k] != null).length;
const verdict = (rows, k) => (counted(rows, k) && within(rows, k) / counted(rows, k) >= 0.8 ? "Pass" : "Fail");
const supported = results.filter((r) => r.lake.runs.length);
const dark90 = supported.filter((r) => r.cov.dark.combined >= 0.9).length;
const season90 = supported.filter((r) => r.cov.season.combined >= 0.9).length;
const allChecks = results.flatMap((r) => r.thick.checks.filter((c) => c.inRange != null));
const inside = allChecks.filter((c) => c.inRange).length;

L.push("## Summary against the success criteria");
L.push("");
L.push("| Check | Target | Result | Verdict |");
L.push("| --- | --- | --- | --- |");
L.push(
  `| Freeze-up dates | ±3 days on 80% of comparisons (plan: 4 of 5 lakes) | ${within(dateRows, "freezeErr")} of ${counted(dateRows, "freezeErr")} within ±3 days, ${withinN(dateRows, "freezeErr", 7)} within ±7 (direct: ${within(direct, "freezeErr")} of ${counted(direct, "freezeErr")}) | ${verdict(dateRows, "freezeErr")} |`,
);
L.push(
  `| Freeze-up, air-temperature model | ±3 days on 80% of comparisons (plan: 4 of 5 lakes) | ${within(dateRows, "modelErr")} of ${counted(dateRows, "modelErr")} within ±3 days, ${withinN(dateRows, "modelErr", 7)} within ±7 (direct: ${within(direct, "modelErr")} of ${counted(direct, "modelErr")}). Winter 2025–26 was held out of the calibration | ${verdict(dateRows, "modelErr")} |`,
);
L.push(
  `| Break-up dates | ±3 days on 80% of comparisons (plan: 4 of 5 lakes) | ${within(dateRows, "breakErr")} of ${counted(dateRows, "breakErr")} within ±3 days, ${withinN(dateRows, "breakErr", 7)} within ±7 (direct: ${within(direct, "breakErr")} of ${counted(direct, "breakErr")}) | ${verdict(dateRows, "breakErr")} |`,
);
L.push(
  `| Coverage | Status ≤ 3 days old on 90% of days | Season: ${season90} of ${supported.length} satellite-covered lakes reach 90%; darkest period: ${dark90} of ${supported.length} | ${season90 === supported.length ? "Pass" : "Fail"} |`,
);
L.push(
  `| Thickness estimate | Station value inside the range at most visits | ${inside} of ${allChecks.length} station readings inside the range (${pct(inside / Math.max(allChecks.length, 1))}) | ${inside / Math.max(allChecks.length, 1) > 0.5 ? "Pass" : "Fail"} |`,
);
L.push(
  `| Small-lake limit | A documented minimum lake size | Not measured yet: needs the SYKE lake register and Sentinel-2. Iidesjärvi (< 1 km²) has no pixels in the satellite product | Open |`,
);
L.push("");

L.push("## 1. Freeze-up and break-up dates");
L.push("");
L.push(
  "App freeze-up = first day the app showed ice evidence (optical frozen view or radar ice signal). Model frozen = the air-temperature model's date (docs/freezeup-model.md), calibrated on 1990–2024 only. App break-up = first optical open-water view after the last ice evidence. Error = app date minus observed date (positive = app late).",
);
L.push("");
L.push("| Lake | Compared with | Observed frozen | App ice from | Error (days) | Model frozen | Error (days) | Observed ice gone | App open from | Error (days) |");
L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) {
  if (!r.dates.length) {
    L.push(`| ${r.lake.name} | no reference site | — | ${r.ev.firstIce ?? "—"} | — | — | — | — | ${r.ev.openAfter ?? "—"} | — |`);
    continue;
  }
  for (const d of r.dates) {
    L.push(
      `| ${r.lake.name} | ${d.site}${d.proxy ? " *(proxy)*" : ""} | ${d.freezeRef ?? "—"} | ${d.freezeApp ?? "—"} (${r.ev.firstIceBy ?? "—"}) | ${sign(d.freezeErr)} | ${d.modelApp ?? "—"} | ${sign(d.modelErr)} | ${d.breakRef ?? "—"} | ${d.breakApp ?? "—"} | ${sign(d.breakErr)} |`,
    );
  }
}
L.push("");
L.push(
  `Reference: ${ref.source}. ${ref.notes}`,
);
L.push("");
L.push("Ice-evidence window per lake (last open view before ice, first and last ice evidence, first open view after):");
L.push("");
L.push("| Lake | Last open before | First ice (by) | Last ice (by) | First open after |");
L.push("| --- | --- | --- | --- | --- |");
for (const r of results) {
  const e = r.ev;
  L.push(`| ${r.lake.name} | ${e.openBefore ?? "—"} | ${e.firstIce ?? "—"} (${e.firstIceBy ?? "—"}) | ${e.lastIce ?? "—"} (${e.lastIceBy ?? "—"}) | ${e.openAfter ?? "—"} |`);
}
L.push("");

L.push("## 2. Coverage: days with a status at most 3 days old");
L.push("");
L.push("A status is an optical satellite view (frozen, partly frozen or open) or a radar ice signal. Radar's \"no clear ice signal\" is not a status.");
L.push("");
L.push(`| Lake | Season: optical | Season: radar ice | Season: combined | ${formatShortDate(DARK[0])} – ${formatShortDate(DARK[1])}: optical | radar ice | combined |`);
L.push("| --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) {
  if (!r.lake.runs.length) {
    L.push(`| ${r.lake.name} | not supported | | | | | |`);
    continue;
  }
  const s = r.cov.season, d = r.cov.dark;
  L.push(`| ${r.lake.name} | ${pct(s.optical)} | ${pct(s.radar)} | ${pct(s.combined)} | ${pct(d.optical)} | ${pct(d.radar)} | ${pct(d.combined)} |`);
}
L.push("");

L.push("## 3. Thickness estimate against station readings");
L.push("");
L.push("Each row is a station reading with ice. The estimate is the range the app would have shown that day.");
L.push("");
L.push("| Lake | Station | Date | Measured (cm) | App range (cm) | Counted from | Inside? |");
L.push("| --- | --- | --- | --- | --- | --- | --- |");
for (const r of results) {
  for (const c of r.thick.checks) {
    const range = c.est.kind === "range" ? `${c.est.range.low}–${c.est.range.high}` : c.est.kind;
    const from = c.est.from ? `${c.est.basis}, ${c.est.from}` : "—";
    L.push(`| ${r.lake.name} | ${r.thick.station.name} | ${c.date} | ${c.measured} | ${range} | ${from} | ${c.inRange == null ? "—" : c.inRange ? "yes" : c.measured < c.est.range.low ? "no, below" : "no, above"} |`);
  }
}
L.push("");
const distinct = new Map(allChecks.map((c, i) => [c.date + "|" + c.measured, c]));
L.push(
  `The ${allChecks.length} rows come from ${distinct.size} distinct station readings, because lakes share their nearest station. The ranges are wide: the high end is ${(STEFAN_ALPHA_HIGH / STEFAN_ALPHA_LOW).toFixed(1)}× the low end, so "inside" is a loose test. Stations are near shore and often on another lake than the pilot (see the station names), so a miss can be the station's site as much as the estimate.`,
);
L.push("");

// ---------------------------------------------------------------- 4. exploratory
L.push("## 4. Exploratory: freeze-up from air temperature");
L.push("");
L.push(
  "Satellites cannot date freeze-up in the dark, so this tests a candidate: the lake freezes over once K freezing degree-days have built up since the air started staying below 0 °C. **One season and three reference sites only: a lead for next winter, not a result.**",
);
L.push("");
const Ks = [0, 10, 20, 30, 40];
L.push(`| Lake | Compared with | Observed frozen | Air below 0 °C from | ${Ks.map((k) => `K=${k}`).join(" | ")} |`);
L.push(`| --- | --- | --- | --- | ${Ks.map(() => "---").join(" | ")} |`);
const kErr = Object.fromEntries(Ks.map((k) => [k, []]));
for (const r of results) {
  const daily = (r.lake.file.weather?.daily || []).filter((x) => x.date <= "2026-01-31");
  const air = freezingDegreeDays(daily);
  if (!air) continue;
  const dateAt = (k) => {
    let sum = 0;
    for (const x of daily) {
      if (x.date <= air.start || !Number.isFinite(x.t)) continue;
      sum -= x.t;
      if (sum >= k) return x.date;
    }
    return null;
  };
  for (const d of r.dates.filter((d) => d.freezeRef)) {
    const cells = Ks.map((k) => {
      const at = dateAt(k);
      const err = at ? daysBetween(d.freezeRef, at) : null;
      if (err != null && !d.proxy) kErr[k].push(err);
      return at ? `${at.slice(5)} (${sign(err)})` : "—";
    });
    L.push(`| ${r.lake.name} | ${d.site}${d.proxy ? " *(proxy)*" : ""} | ${d.freezeRef} | ${air.start} | ${cells.join(" | ")} |`);
  }
}
L.push("");
L.push(
  `Errors on the two direct Näsijärvi comparisons: ${Ks.map((k) => `K=${k}: ${kErr[k].map(sign).join(", ")}`).join("; ")}.`,
);
L.push("");

const text = L.join("\n") + "\n";
console.log(text);
if (process.argv.includes("--write")) {
  writeFileSync(new URL("docs/validation-2025-26.md", root), text);
  console.error("wrote docs/validation-2025-26.md");
}
