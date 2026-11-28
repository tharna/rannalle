# Radar ice signal (Sentinel-1)

Optical satellites see nothing over the pilot lakes from November to about
mid-February. Sentinel-1 radar sees through cloud and darkness, so the
pipeline uses it to flag ice. Tested on 28 Nov 2026.

## Result

Radar gives a reliable **ice signal** on three of the four satellite-covered
lakes from about 1–3 weeks after freeze-up until break-up. It never raised a
false ice signal on open water. It cannot say "open water": no signal only
means no clear ice signal.

| Lake | First signal, winter 2025–26 | Last | Passes with signal, 20 Jan – 25 Feb | False signals on open water |
| --- | --- | --- | --- | --- |
| Vanajavesi | 15 Jan | 4 Apr | 10 / 12 | 0 / 99 |
| Mallasvesi | 22 Jan | 4 Apr | 12 / 12 | 0 / 99 |
| Näsijärvi | 22 Jan | 4 Apr | 13 / 15 | 0 / 123 |
| Pyhäjärvi (Tampere) | 8 Feb | 4 Apr | 3 / 15 | 0 / 123 |

The SYKE stations measured ice from 6 Jan 2026. Open water = passes before
10 Dec 2025 or from 8 Apr 2026. Autumn 2026, which the thresholds were not
tuned on, gave no false signals in 246 pass pairs.

Pyhäjärvi is weak because its satellite lake mask is a narrow 8 km² strip.

## Method

For every Sentinel-1 IW dual-polarisation pass over a lake, the pipeline
fetches VV and VH backscatter (sigma0, orthorectified) on a ~40 m grid from
CDSE Sentinel Hub. It averages 3×3 blocks (~120 m), keeps only blocks fully
inside the lake mask, and computes two numbers:

1. **Pattern correlation (`corr`)**: Pearson correlation of VV (dB) with the
   previous pass on the same relative orbit, 6–13 days earlier. Settled ice
   keeps its surface pattern of cracks, ridges and snow drifts between passes;
   wind patterns on open water do not. Dry midwinter ice: 0.6–0.9.
   Open water: mostly below 0.4, single passes up to 0.70.
2. **VH rise (`fracVh3`)**: share of lake blocks whose VH is at least 3 dB
   above that orbit's open-water baseline (median of the season's
   September–October passes). Wet snow on ice from late February brightens
   VH; open water never reached a share of 0.45.

A pass has an **ice signal** if `corr >= 0.45` on it **and** on the previous
pass that has a correlation (any orbit), or if `fracVh3 >= 0.6`. Requiring
two correlated passes in a row removes the occasional calm-water pass that
looks like ice.

## What did not work

Whole-lake averages were tried first. VV level, VV spread and VV change
overlap between ice and water. A whole-lake VH rise works only from late
February. Larger blocks (200–320 m) raised correlation for water as much as
for ice.

## Caveats

- Thresholds were fitted on winter 2025–26 and checked on autumn 2026 only.
  Winter 2026–27 is the real test (week 4 validation).
- Freeze-up shows 1–3 weeks late: the rule needs settled ice and two passes.
  The optical satellite and stations stay the better freeze-up evidence.
- Lake masks come from the VIIRS product until the SYKE lake register
  replaces them. Shore blocks are excluded.

## Operations

- `pipeline/sentinel1.py`; credentials from the `CDSE_CLIENT_ID` and
  `CDSE_CLIENT_SECRET` repository secrets. Without them radar is skipped and
  the data says so.
- Incremental: each run reads the season's radar file from the published site
  (`data/seasons/<season>/radar/<lake>.json`, with per-orbit baselines), fetches
  only new passes plus each one's previous same-orbit pass, and publishes the
  file again. If that file is missing, the run rebuilds the season once.
- Cost: about 5–10 images a day across the lakes, well within the CDSE free
  tier. A rebuild of a season is a few hundred images.
- Radar runs 1 Sept – 31 May. 1 Sept – 31 Oct is the open-water baseline.
