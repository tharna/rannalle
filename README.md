# Rannalle?

Lake conditions PoC: one per-lake view that fuses satellite, station and
weather data to answer "what is this lake like right now, and how sure are we?"
It starts with ice, for thirteen lakes: eight around Tampere and Hämeenlinna
(including Roine, Pälkänevesi and the small Lotilanjärvi), plus Saimaa (Lappeenranta), Puruvesi,
southern Päijänne, Kallavesi and Pielinen (Nurmes). "Nearest to me" (or the
map's location button) sorts the lakes by distance from the device's location
and opens the nearest one; the location never leaves the browser.

There is no server to run. A daily GitHub Action (`.github/workflows/pages.yml`)
runs the Python pipeline in `pipeline/`, which fetches SYKE and FMI data, clips
it to each pilot lake and writes one JSON file per lake per ice season. The
workflow publishes those files with the web map on GitHub Pages, and the app
reads them. Only the map's satellite imagery still comes from SYKE directly.

## What it shows per lake

- **Right now**: a combined estimate of whether the lake is frozen
  (observed frozen, very likely / likely frozen, uncertain, likely open,
  observed open), weighing every recent source by age and distance: satellite,
  SYKE observers on the lake, radar, ice stations, resident reports and the
  freeze-over model. The weights are fitted on three winters of SYKE observer
  records (`validation/estimate_calibration.mjs`, `docs/estimate-calibration.md`).
  The evidence for ice and for open water is listed under it, and all latest
  facts sit behind "All latest data".

- **Satellite ice status** (open / partly frozen / frozen / no satellite view)
  from SYKE's daily VIIRS lake ice layer, with ice share, cloud share and data
  age, plus a 45-day timeline and "frozen since" when the satellite saw it.
- **Detailed satellite image** from Sentinel-2: the scene classification at
  20 m over the lake, every 2–5 days when not cloudy, with a spring brightness
  check for melting ice and a link to the true-colour image in Copernicus
  Browser. Nothing from late November to early January (sun too low).
- **Radar ice signal** from Sentinel-1, which works in cloud and darkness:
  "ice signal" or "no clear ice signal", never "open water".
- **Freeze-over estimate** from air temperatures, calibrated per lake on SYKE
  observer records since 1990 (or, for lakes without a long record, from
  their mean depth) and shown as a likely date window.
  Before freeze-over it is also run on FMI's 9-day forecast. The latest
  water temperature nearby is shown while it is measured (until late autumn).
- **SYKE observer records**: "frozen" and "ice gone" dates from SYKE's
  freeze-up / break-up observers within 30 km, own lake first.
- **Measured ice thickness** at the nearest SYKE station, with its date,
  distance and "near shore" label.
- **Air-temperature estimate**: freezing degree-days from FMI turned into a
  thickness range with Stefan's law, counted from the SYKE observer's
  freeze-over record when there is one. Always shown as a range, never as a
  fact. Snow depth on land from FMI is shown next to it as context.
- **Reports from residents** within 30 km from Järvi-meriwiki, own lake first,
  with links to read more and to file a report.
- **Safety guidance** on every lake. The app never says ice is safe.

Pick any past date in "Conditions as of" to replay it, for example
`?date=2026-03-01` for last winter. Right now (late November) optical
satellites see nothing in the low light, so the live view mostly says
"No satellite view". That is expected; see `docs/week1-findings.md`.

The interface is in Finnish by default, with English one click away
(`?lang=en`). All text lives in `web/js/i18n.js`; a test checks that every
English message has a Finnish one.

## Run locally

```sh
pip install -r pipeline/requirements.txt
npm run data       # build the current season's lake files (about 30 s)
npm start          # serves web/ at http://localhost:8000
npm test           # JS unit tests: status and estimate logic (Node 22+)
npm run test:pipeline   # Python unit tests for the pipeline
```

The web app has no build step: MapLibre GL is loaded from unpkg and the
basemap is OpenStreetMap raster tiles.

## Data pipeline

`python -m pipeline.build` builds the season containing today, from 1 Sept up
to today. `--season 2025-26` builds a whole past season. Output:

- `web/data/seasons/<season>/<lake id>.json`: for one lake and season, raw
  dated values, each source with its name, URL and fetch time:
  - `satellite`: per day, counts of ice, open water, cloud and missing pixels
    inside the lake mask, or the download error for that day
  - `stations`: the two nearest active SYKE ice stations with their season
    readings (total, clear ice, slush, snow, "too weak to measure")
  - `weather`: daily mean air temperature from the nearest complete FMI station
  - `sentinel2`: every Sentinel-2 L2A pass with the lake's clear, snow/ice
    and water shares, green reflectance and status (see
    `docs/sentinel2-test-2025-26.md`)
  - `radar`: every Sentinel-1 pass with its ice signal (see `docs/week2-radar.md`)
  - `snow`: daily snow depth on land from the nearest FMI station measuring it
  - `forecast`: FMI's point forecast as daily mean air temperatures, about
    9 days ahead (current season only)
  - `water`: daily surface water temperature from the nearest active SYKE
    site within 40 km
  - `reports`: Järvi-meriwiki ice reports within 30 km (date, site, lake,
    category, thickness, text in Finnish and English, resident or official
    observer, distance, whether it is on this lake)
  - `observers`: SYKE observer freeze-up and break-up events within 30 km
    (date, event, site, lake, distance, whether it is on this lake)
- `web/data/seasons/index.json`: the seasons available and when each was built.

The app derives status, timeline, "frozen since" and the thickness estimate
from these files with `web/js/ice-logic.js`. Any "as of" date can therefore be
replayed from the same files.

The closed 2025–26 season is committed as a backfill for validation. The
current season is built fresh on every run and not committed. The run stops
without publishing if more than half the satellite days fail, so the
previous site stays up. Each run writes a per-lake summary to the job page.

Radar and Sentinel-2 need the repository secrets `CDSE_CLIENT_ID` and `CDSE_CLIENT_SECRET`
(a Copernicus Data Space OAuth client). Without them the run skips radar and
records why. Locally, set the same environment variables.

The freeze-over model's parameters (`web/data/freezeup-model.json`) come from
`validation/freezeup_calibration.py`; results, and the inputs tested and
rejected (water temperature, lake area, wind), are in `docs/freezeup-model.md`.
The thickness range's coefficients come from `validation/thickness_calibration.mjs`
(three winters of SYKE station readings; snow depth was tested and did not
help), see `docs/thickness-model.md`.
`npm run validate` compares winter 2025–26 with the observer records and
writes `docs/validation-2025-26.md`.

Scheduled workflows on GitHub pause after 60 days without repository activity.

## Layout

```
web/                  static site (GitHub Pages serves this folder)
  index.html
  css/style.css
  js/ice-logic.js     pure logic: pixel classes, status, timeline, FDD, overview
  js/i18n.js          Finnish and English text, dates and ages
  js/sources.js       loads season files; SYKE WMS tile URL for the map
  js/app.js           map and lake panel
  data/lakes.json     pilot lake masks on the satellite grid (generated)
  data/seasons/       per-lake season files (built by the pipeline)
pipeline/             daily pipeline: SYKE ice, SYKE stations, FMI -> season files
tools/
  build_lake_masks.py regenerates data/lakes.json from the SYKE ice layer
test/                 node --test unit tests
docs/
  week1-findings.md   what the data spike found so far
  week2-radar.md      radar ice signal: method, results, caveats
  validation-2025-26.md  winter 2025-26 against the success criteria (generated)
  freezeup-model.md   air-temperature freeze-up model: method and accuracy (generated)
validation/           replays a season through the app logic: npm run validate
                      freezeup_calibration.py refits the freeze-up model (yearly)
```

To regenerate the lake masks (needs Python with `pillow` and `shapely`):

```sh
python3 tools/build_lake_masks.py
```

## Deploy

`.github/workflows/pages.yml` runs daily at 05:41 UTC, on every push to `main`
and on demand (Actions → "Daily lake data and web map" → Run workflow). It
tests, builds the current season and publishes `web/` to GitHub Pages.

## Data sources

- SYKE EO web map services, `EO_MR_VIIRS_LIE` lake ice extent
- SYKE hydrology API (Hydrologiarajapinta): ice thickness stations, water
  temperature, freeze-up and break-up observers
- SYKE lake register API (Järvirajapinta): lake depth and area (CC BY 4.0)
- Copernicus Sentinel-1 GRD and Sentinel-2 L2A via the Copernicus Data Space Ecosystem
- Järvi-meriwiki (SYKE) ice observations, CC BY 4.0
- FMI open data: air temperature, snow depth and forecast (CC BY 4.0)
- NASA EOSDIS GIBS: daily VIIRS true-colour map layer
- Map © OpenStreetMap contributors (ODbL), drawn with MapLibre GL JS (BSD-3)

Copernicus data use requires the notice "Contains modified Copernicus Sentinel
data [years]"; SYKE and FMI open data are CC BY 4.0 and need attribution. The
app's footer carries all of these.
