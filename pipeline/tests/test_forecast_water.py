from pipeline import fmi

XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:BsWfs="http://xml.fmi.fi/schema/wfs/2.0">
""" + b"".join(
    f'<wfs:member><BsWfs:BsWfsElement gml:id="e{i}"><BsWfs:Time>2026-12-0{1 + i // 24}T{i % 24:02d}:00:00Z</BsWfs:Time><BsWfs:ParameterName>Temperature</BsWfs:ParameterName><BsWfs:ParameterValue>{-1.0 if i < 24 else "NaN"}</BsWfs:ParameterValue></BsWfs:BsWfsElement></wfs:member>'.encode()
    for i in range(30)
) + b"</wfs:FeatureCollection>"


def test_parse_hourly_drops_nan():
    h = fmi.parse_hourly(XML)
    assert len(h) == 24 and h[0] == ("2026-12-01T00:00:00Z", -1.0)


def test_daily_means_needs_enough_hours():
    hourly = [(f"2026-12-01T{h:02d}:00:00Z", float(h)) for h in range(24)] + [("2026-12-02T00:00:00Z", 5.0)]
    assert fmi.daily_means(hourly) == [{"date": "2026-12-01", "t": 11.5}]
