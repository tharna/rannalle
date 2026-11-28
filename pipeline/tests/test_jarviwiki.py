from pipeline import jarviwiki as jw


def test_parse_smw_date():
    assert jw.parse_smw_date("1/2026/1/3/19/26/0/0") == ("2026-01-03", "2026-01-03T19:26")
    assert jw.parse_smw_date("1/2026/4/16") == ("2026-04-16", None)


def test_lake_of():
    assert jw.lake_of("Näsijärvi (yhd.)/Tampella") == "Näsijärvi"
    assert jw.lake_of("Juojärvi (04.711.1.004)/Varislahden pohjukka") == "Juojärvi"
    assert jw.lake_of("Pyhäjärvi (Tampere)") == "Pyhäjärvi"


def test_parse_observation():
    v = {
        "printouts": {
            "Päivämäärä": [{"raw": "1/2026/3/8/12/3/0/0"}],
            "SiteID": ["169035"],
            "SiteName": [{"fulltext": "Juojärvi (04.711.1.004)/Varislahden pohjukka", "fullurl": "https://x/y"}],
            "DataJSON": ['{ "cat": "3", "val": 51, "unit": "cm" }'],
            "Display fi": ["Yhtenäinen jääpeite (51&nbsp;cm)"],
            "Display en": ["Solid ice cover (51&nbsp;cm)"],
            "Source": [],
        }
    }
    r = jw.parse_observation("k", v)
    assert r["date"] == "2026-03-08" and r["category"] == "solid-ice" and r["thicknessCm"] == 51
    assert r["text_en"] == "Solid ice cover (51 cm)" and r["observer"] == "public" and r["lake"] == "Juojärvi"
    v["printouts"]["DataJSON"] = ['{ "cat": "5", "val": 0, "unit": "cm" }']
    v["printouts"]["Source"] = [{"fulltext": "HL"}]  # sent with the public reporting app
    r = jw.parse_observation("k", v)
    assert r["category"] == "ice-free" and r["thicknessCm"] is None and r["observer"] == "public"
    v["printouts"]["SiteName"] = [{"fulltext": "Näsijärvi (yhd.)/Ympäristöhallinnon havaintopaikka (Naistenlahti)"}]
    assert jw.parse_observation("k", v)["observer"] == "official"


def test_reports_near_marks_on_lake_and_filters_distance():
    lake = {"name": "Pyhäjärvi (Tampere)", "center": [61.45, 23.62]}
    base = {"datetime": None, "category": "solid-ice"}
    reports = [
        {**base, "date": "2026-01-10", "lake": "Pyhäjärvi", "lat": 61.47, "lon": 23.65},  # same lake, close
        {**base, "date": "2026-01-12", "lake": "Kaukajärvi", "lat": 61.48, "lon": 23.88},  # other lake, 14 km
        {**base, "date": "2026-01-11", "lake": "Pyhäjärvi", "lat": 61.07, "lon": 22.20},  # Säkylä's Pyhäjärvi, far
    ]
    out = jw.reports_near(reports, lake)
    assert [r["lake"] for r in out] == ["Kaukajärvi", "Pyhäjärvi"]
    assert [r["onLake"] for r in out] == [False, True]
