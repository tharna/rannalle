# Rannalle

Lake conditions PoC: one per-lake view that fuses satellite, station and
weather data to answer "what is this lake like right now, and how sure are we?"
It starts with ice, for five pilot lakes around Tampere and Hämeenlinna.

This is **v0, the week 1 data spike** from the PoC plan: a client-only web map
with no server or pipeline. The browser calls SYKE and FMI directly to prove the
data. From week 2 a daily GitHub Action takes over and publishes one JSON file
per lake.

## What v0 shows per lake

- **Satellite ice status** (open / partly frozen / frozen / no satellite view)
  from SYKE's daily VIIRS lake ice layer, with ice share, cloud share and data
  age, plus a 45-day timeline and "frozen since" when the satellite saw it.
- **Measured ice thickness** at the nearest SYKE station, with its date,
  distance and "near shore" label.
- **Air-temperature estimate**: freezing degree-days from FMI turned into a
  thickness range with Stefan's law. Always shown as a range, never as a fact.
- **Community reports**: links out to Järvi-meriwiki to read and file reports.
- **Safety guidance** on every lake. The app never says ice is safe.

Pick any past date in "Conditions as of" to replay it, for example
`?date=2026-03-01` for last winter. Right now (late November) optical
satellites see nothing in the low light, so the live view mostly says
"No satellite view". That is expected; see `docs/week1-findings.md`.

## Run locally

```sh
npm start          # serves web/ at http://localhost:8000
npm test           # unit tests for the status and estimate logic (Node 22+)
```

No build step and no dependencies: MapLibre GL is loaded from unpkg and the
basemap is OpenStreetMap raster tiles.

## Layout

```
web/                  static site (GitHub Pages serves this folder)
  index.html
  css/style.css
  js/ice-logic.js     pure logic: pixel classes, status, timeline, FDD, wording
  js/sources.js       SYKE WMS, SYKE hydrology OData, FMI WFS clients
  js/app.js           map and lake panel
  data/lakes.json     pilot lake masks on the satellite grid (generated)
tools/
  build_lake_masks.py regenerates data/lakes.json from the SYKE ice layer
test/                 node --test unit tests
docs/
  week1-findings.md   what the data spike found so far
```

To regenerate the lake masks (needs Python with `pillow` and `shapely`):

```sh
python3 tools/build_lake_masks.py
```

## Deploy

`.github/workflows/pages.yml` publishes `web/` to GitHub Pages on every push to
`main`. Enable it once under Settings → Pages → Source: GitHub Actions.

## Data sources

- SYKE EO web map services, `EO_MR_VIIRS_LIE` lake ice extent
- SYKE hydrology API (Hydrologiarajapinta), ice thickness stations
- FMI open data, daily mean air temperature (CC BY 4.0)
- Map © OpenStreetMap contributors
