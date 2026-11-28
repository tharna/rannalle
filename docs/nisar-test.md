# NISAR (L-band radar) test, autumn 2025 – January 2026

Script: `validation/nisar_test.py`. Data: NISAR L2 GCOV **beta** files from NASA's
Alaska Satellite Facility, read with HTTP range requests (6–65 MB per pass
instead of 0.3–2 GB). Lakes: Näsijärvi, Pyhäjärvi, Vanajavesi, Mallasvesi
and Päijänne, the pilot lakes whose freeze-over falls inside the beta period.

## Coverage

Checked on 28 Nov 2026 in NASA's catalog (CMR), at each lake's centre:

| Period | Product | Tampere lakes | Saimaa, Puruvesi | Päijänne, Kallavesi, Pielinen |
| --- | --- | --- | --- | --- |
| 27 Oct 2025 – 19 Jan 2026 | Beta | 15 days | none | Päijänne 7 days, others none |
| 20 Jan – 16 Jun 2026 | none | — | — | — |
| 17 Jun – 19 Oct 2026 | Provisional | 22–32 days | 38–39 days | 19–20 days |
| from 22 Oct 2026 | Validated | 10–11 days (7 in Nov) | 12–13 days | 6 days |

Two tracks pass the Tampere lakes, each every 12 days: one single-channel
(VV), one dual-channel (HH and HV). The catalog lists new passes 3–6 days
after they are taken.

## Result

The table shows the median backscatter over the lake, in dB.

| Lake | Observed frozen | Open water, Nov–Dec | First passes on ice |
| --- | --- | --- | --- |
| Näsijärvi | 31 Dec | VV −13.2 to −13.8, HH −12.7 to −13.7 | 7 Jan VV −23.5; 12 Jan HH −14.6; 19 Jan VV −14.5 |
| Pyhäjärvi | 5 Jan (Näsijärvi site) | VV −13.4 to −16.3, HH −11.8 to −13.7 | 7 Jan VV −23.3; 12 Jan HH −14.3; 19 Jan VV −15.9 |
| Vanajavesi | 23 Dec (Längelmävesi site) | VV ≈ −13.7, HH −12.8 to −14.1 | 26 Dec VV −13.8; 7 Jan VV −24.0; 12 Jan HH −14.6 |
| Mallasvesi | 23 Dec (Längelmävesi site) | VV −13.2 to −14.1, HH −13.1 to −14.4 | 26 Dec VV −14.2; 7 Jan VV −24.4; 12 Jan HH −14.8 |
| Päijänne | 7 Jan | HH −13.7 to −14.8 | 12 Jan HH −16.4 |

- **No usable ice signal yet.**
  - Over open water and over new ice alike, the lakes sit near −13 to −14 dB.
  - On 12 Jan, a week or more after freeze-over, HH is only 1–2 dB lower than over open water.
  - On 7 Jan, every lake drops to about −24 dB VV. That is probably fresh, smooth ice, but it happened on one pass only, and on 19 Jan VV was back near −15 dB.
- **Pattern correlation**, the test that works for Sentinel-1, gives no separation. Between same-track passes 12 days apart it is −0.16 to 0.52 on open water and 0.05 to 0.34 on ice. Twelve days is too long a gap for the pattern to persist. Sentinel-1 compares passes 1–6 days apart.
- Sentinel-1 also showed no ice signal on these lakes until mid or late January, so NISAR is no worse here. It just gives no extra freeze-up evidence.
- The open-water level of about −13 dB is high for calm L-band water. The beta files may not be fully calibrated, so these numbers need re-checking with the validated product.

## Next

Do not add NISAR to the daily pipeline yet. This winter is the first with
validated NISAR data on all pilot lakes. Re-run this test in January 2027 on
the validated product (from 22 Oct 2026), and again after break-up, against
this winter's observer records.
