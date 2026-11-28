# Week 1 data spike: findings so far

Checked on 28 Nov 2026 while building the v0 client-only map. These answer
part of the plan's week 1 exit check (formats, latency, browser access).

## Browser access (CORS)

All three v0 sources answer browsers directly, so v0 needs no proxy or server:

| Source | Endpoint | CORS | Typical latency |
| --- | --- | --- | --- |
| SYKE EO WMS | `geoserver2.ymparisto.fi/geoserver/eo/wms` | `Access-Control-Allow-Origin: *` | ~1 s per GetMap; GetCapabilities (750 KB) and GetFeatureInfo can take over 60 s |
| SYKE hydrology OData | `rajapinnat.ymparisto.fi/api/Hydrologiarajapinta/1.1/odata` | `*` | < 1 s |
| FMI open data WFS | `opendata.fmi.fi/wfs` | `*` | ~1 s for 8 months of daily data |

## Satellite ice layer

- **The live layer is `EO_MR_VIIRS_LIE`** (VIIRS, Continental Europe), daily,
  latest date 27 Nov 2026 (published the next day).
- `EO_MR_SLSTR_LIE-NH` (Sentinel-3 SLSTR, the plan's "500 m" product on this
  server) **stops at 31 Aug 2025**, and `EO_LIE` (MODIS) at 30 Jun 2024.
  The Copernicus Land Global 500 m product still needs checking separately.
- Pixel classes (from GetLegendGraphic): 1 snow-covered ice, 2 ice (partly
  snow-covered or snow-free), 3 open water, 5 cloud. Everything else is transparent.
- The product only labels **lake pixels**, and the same 9,943 pixels every day
  in the pilot area, so the product carries its own fixed lake mask. v0 uses
  that mask as the lake outline (see `tools/build_lake_masks.py`).
- Native grid is 0.0025° (≈ 280 m N–S, 135 m E–W at 61° N). Fetching the
  region at native size gives exact pixels that the browser can count.
- **No pixels at all over the pilot area since early November 2026** (last on 30 Oct): low winter
  light. From November to about mid-February the optical product says
  nothing, so Sentinel-1 radar (week 2) is essential, not optional. In winter
  2025–26 the first views came back around 13 Feb.
- Dates without a product return an empty PNG, not an error, so "not processed
  yet" and "too dark" look the same.
- **False ice on partly cloudy days**: on 28 Oct 2026 Vanajavesi was 73% cloud
  and the visible 27% was all "ice", along the cloud edge. v0 now needs at least
  half the lake visible before a day gets a status. Week 4 validation should
  check this threshold.
- The product's palette shows snow-covered ice in teal-green (#39B8A3). Restyle
  before testers see it (week 5), so nothing reads as a green "go" signal.

## Lake masks per pilot lake

| Lake | Satellite pixels | Area seen | Note |
| --- | --- | --- | --- |
| Näsijärvi | 2,614 | 97 km² | Southern and central basins |
| Pyhäjärvi (Tampere) | 209 | 8 km² | **Only the northern strip by the city.** Most of the lake is missing from the mask |
| Vanajavesi | 1,296 | 48 km² | Main basin |
| Mallasvesi | 636 | 24 km² | Whole lake |
| Iidesjärvi (small lake, placeholder) | 0 | — | Not in the product at all, as expected |

The areas undercount: shoreline pixels are excluded from the product's mask.
Week 2 replaces these masks with SYKE lake register polygons.

## Ice-thickness stations (SYKE OData)

- 51 active ("Jatkuva") ice-thickness stations nationwide (`Paikka`, `Suure_Id
  eq 9 and Tila_Id eq 1`). Coordinates are DDMMSS strings.
- Readings are in `Jaanpaksuus` with `Lippu_Id` saying what the value is:
  41 total thickness, 113 clear ice, 112 slush ice, 37 snow on the ice,
  114 water layer, 38 water level from ice bottom, 43 "ice in sight but too
  weak to measure".
- Active stations near the pilots: Näsijärvi Naistenlahti (473), Palovesi
  Murole (474), Längelmävesi Kaivanto (486). **No active station on
  Pyhäjärvi (Pyynikki 471 is closed), Vanajavesi or Mallasvesi**, so those
  lakes show the nearest station on another lake, labelled as such.
- First check of the thickness estimate: on 20 Jan 2026 Naistenlahti measured
  23 cm and the freezing-degree-day range for Näsijärvi was 18–32 cm.
- `JaatJaanlahto` (freeze-up / break-up dates) exists but has no `Aika` field;
  its schema still needs a look for week 4 validation.

## Still open from week 1

- Järvi-meriwiki access route (API or export): not checked yet; v0 links out.
- Copernicus Land Global 500 m product and Sentinel-1 / Sentinel-2 via CDSE.
- Licences: FMI is CC BY 4.0; SYKE EO and hydrology terms to confirm.
- Choose and confirm the small pilot lake (Iidesjärvi is a placeholder).
