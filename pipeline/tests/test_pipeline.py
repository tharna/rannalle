from datetime import date, timedelta

from PIL import Image

from pipeline import fmi, syke_hydro
from pipeline.common import date_range, parse_dms, season_bounds, season_of
from pipeline.syke_ice import classify, count_classes


def test_classify_palette():
    assert classify(57, 184, 163, 255) == "ice"
    assert classify(171, 217, 233, 255) == "ice"
    assert classify(69, 117, 180, 255) == "open"
    assert classify(254, 224, 144, 255) == "cloud"
    assert classify(0, 0, 0, 0) == "missing"
    assert classify(255, 0, 0, 255) == "missing"


def test_count_classes_reads_only_runs():
    im = Image.new("RGBA", (3, 2), (0, 0, 0, 0))
    px = im.load()
    px[0, 0], px[1, 0], px[2, 0] = (171, 217, 233, 255), (69, 117, 180, 255), (254, 224, 144, 255)
    px[1, 1], px[2, 1] = (57, 184, 163, 255), (69, 117, 180, 255)
    counts = count_classes(px, [[0, 0, 3], [1, 0, 2]])
    assert counts == {"ice": 2, "open": 1, "cloud": 1, "missing": 1, "total": 5}


def test_seasons():
    assert season_of(date(2026, 11, 28)) == "2026-27"
    assert season_of(date(2027, 3, 1)) == "2026-27"
    assert season_of(date(2026, 8, 31)) == "2025-26"
    assert season_bounds("2025-26") == (date(2025, 9, 1), date(2026, 8, 31))
    assert len(date_range(date(2026, 2, 27), date(2026, 3, 2))) == 4


def test_parse_dms():
    assert abs(parse_dms("613034") - 61.50944) < 1e-4
    assert parse_dms("") != parse_dms("")  # NaN


FMI_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2"
  xmlns:BsWfs="http://xml.fmi.fi/schema/wfs/2.0">
 <wfs:member><BsWfs:BsWfsElement gml:id="a"><BsWfs:Location><gml:Point gml:id="p"><gml:pos>61.41940 23.62256 </gml:pos></gml:Point></BsWfs:Location>
  <BsWfs:Time>2026-11-01T00:00:00Z</BsWfs:Time><BsWfs:ParameterName>tday</BsWfs:ParameterName><BsWfs:ParameterValue>6.0</BsWfs:ParameterValue></BsWfs:BsWfsElement></wfs:member>
 <wfs:member><BsWfs:BsWfsElement gml:id="b"><BsWfs:Location><gml:Point gml:id="q"><gml:pos>61.41940 23.62256 </gml:pos></gml:Point></BsWfs:Location>
  <BsWfs:Time>2026-11-02T00:00:00Z</BsWfs:Time><BsWfs:ParameterName>tday</BsWfs:ParameterName><BsWfs:ParameterValue>NaN</BsWfs:ParameterValue></BsWfs:BsWfsElement></wfs:member>
</wfs:FeatureCollection>"""


def test_fmi_parse():
    out = fmi.parse(FMI_XML)
    series = out[(61.4194, 23.62256)]
    assert series["2026-11-01"] == 6.0
    assert series["2026-11-02"] != series["2026-11-02"]  # NaN


def test_fmi_daily_temps_picks_nearest_complete(monkeypatch):
    def fake_fetch(lat, lon, start, end, scale=1):
        days = [d.isoformat() for d in date_range(start, end)]
        return {
            (61.0, 24.0): {d: -1.0 for d in days},  # near, complete
            (61.01, 24.0): {d: float("nan") for d in days},  # nearer, empty
            (62.0, 24.0): {d: -2.0 for d in days},  # far
        }

    monkeypatch.setattr(fmi, "_fetch", fake_fetch)
    r = fmi.daily_temps(61.0, 24.0, date(2026, 11, 1), date(2026, 11, 10))
    assert (r["lat"], r["lon"]) == (61.0, 24.0)
    assert len(r["daily"]) == 10 and r["daily"][0] == {"date": "2026-11-01", "t": -1.0}


def test_station_readings_grouped_by_date(monkeypatch):
    rows = [
        {"Paikka_Id": 473, "Aika": "2026-01-30T00:00:00", "Arvo": 31, "Lippu_Id": 41},
        {"Paikka_Id": 473, "Aika": "2026-01-30T00:00:00", "Arvo": 3, "Lippu_Id": 37},
        {"Paikka_Id": 473, "Aika": "2026-01-20T00:00:00", "Arvo": 23, "Lippu_Id": 41},
        {"Paikka_Id": 473, "Aika": "2026-03-30T00:00:00", "Arvo": 0, "Lippu_Id": 43},
    ]
    monkeypatch.setattr(syke_hydro, "_odata", lambda path, params: rows)
    r = syke_hydro.readings(473, date(2025, 9, 1), date(2026, 8, 31))
    assert [x["date"] for x in r] == ["2026-03-30", "2026-01-30", "2026-01-20"]
    assert r[0] == {"date": "2026-03-30", "weak": True}
    assert r[1] == {"date": "2026-01-30", "total": 31, "snow": 3}


def test_fmi_daily_temps_widens_search(monkeypatch):
    calls = []

    def fake_fetch(lat, lon, start, end, scale=1):
        calls.append(scale)
        days = [d.isoformat() for d in date_range(start, end)]
        return {} if scale < 2 else {(61.5, 25.0): {d: -1.0 for d in days}}

    monkeypatch.setattr(fmi, "_fetch", fake_fetch)
    r = fmi.daily_temps(61.2, 25.5, date(2026, 11, 1), date(2026, 11, 5))
    assert r is not None and calls == [1, 2]


def test_fmi_daily_snow_from_november_and_no_negative_depths(monkeypatch):
    calls = []

    def fake_fetch(lat, lon, start, end, scale=1, parameter="tday"):
        calls.append((start, parameter))
        days = [(start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1)]
        return {(61.1, 24.1): {d: -1.0 if i == 0 else 12.0 for i, d in enumerate(days)}}

    monkeypatch.setattr(fmi, "_fetch", fake_fetch)
    r = fmi.daily_snow(61.0, 24.0, date(2026, 9, 1), date(2026, 11, 10))
    assert calls[0] == (date(2026, 11, 1), "snow")
    assert r["daily"][0] == {"date": "2026-11-01", "cm": 0.0}
    assert r["daily"][1]["cm"] == 12.0
    assert fmi.daily_snow(61.0, 24.0, date(2026, 9, 1), date(2026, 10, 20)) is None
