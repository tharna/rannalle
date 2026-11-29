import numpy as np

from pipeline import sentinel2 as s2


def test_status_rules():
    p = lambda date, clear, ice, water, green: {"date": date, "clear": clear, "ice": ice, "water": water, "green": green}  # noqa: E731
    assert s2.status(p("2026-01-10", 0.3, 1.0, 0.0, 0.3)) == "cloud"
    assert s2.status(p("2026-01-10", 0.9, 0.8, 0.1, 0.3)) == "frozen"
    assert s2.status(p("2025-11-10", 0.9, 0.0, 1.0, 0.05)) == "open"  # autumn: brightness not used
    assert s2.status(p("2026-03-24", 1.0, 0.0, 1.0, 0.046)) == "frozen"  # spring: bright "water" is melting ice
    assert s2.status(p("2026-04-01", 1.0, 0.0, 1.0, 0.014)) == "unsure"
    assert s2.status(p("2026-04-20", 1.0, 0.0, 1.0, 0.004)) == "open"
    assert s2.status(p("2026-01-10", 0.9, 0.3, 0.3, 0.1)) == "partly"


def test_classify_counts_lake_pixels_only():
    a = np.zeros((4, 4, 4), np.uint16)
    a[..., 3] = 1  # data mask
    a[..., 0] = 11  # snow/ice everywhere
    a[0, :, 0] = 9  # first row cloud
    a[3, :, 0] = 6  # last row water
    a[..., 1] = 500
    mask = np.zeros((4, 4), bool)
    mask[:, :2] = True  # left half is lake
    c = s2.classify(a, mask)
    assert c["clear"] == 0.75
    assert c["ice"] == round(4 / 6, 3) and c["water"] == round(2 / 6, 3)
    assert c["green"] == 0.05
