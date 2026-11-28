// User-facing text in Finnish and English. No DOM access: ice-logic.js and
// the tests import it too. The default language is English so tests read
// naturally; the app switches to Finnish (or the viewer's choice) at boot.

export const LANGS = ["fi", "en"];
let current = "en";

export const setLang = (l) => {
  current = LANGS.includes(l) ? l : "en";
};
export const getLang = () => current;

const plural = (n, one, many) => (n === 1 ? one : many);

const M = {
  en: {
    "app.title": "Rannalle? Lake ice",
    "app.tag": "pilot",
    "app.asof": "Conditions as of",
    "app.lang": "Suomeksi",
    "app.safetyBanner": "This app describes conditions and how old the data is. It never tells you the ice is safe.",
    "app.lakes": "Pilot lakes",
    "app.loading": "Loading lake data…",
    "app.loadFailed": ({ msg }) => `Could not load lake data: ${msg}`,
    "app.noData": ({ date }) => `No data for ${date}.`,
    "app.dataStatus": ({ span, updated, end }) => `Satellite days ${span}. Data updated ${updated}, covers up to ${end}.`,
    "app.sources": "Data: SYKE EO web map services, SYKE hydrology API, FMI open data (CC BY 4.0), Copernicus Sentinel-1. Map © OpenStreetMap contributors.",
    "app.pilot": ({ why }) => `Pilot lake: ${why}`,
    "map.layer": "Satellite ice layer",
    "map.prev": "Previous day",
    "map.next": "Next day",
    "map.legendNote": "SYKE VIIRS lake ice extent. Blank lakes = no view that day (darkness or not yet processed).",
    "map.failed": "Map library failed to load.",
    loading: "Loading…",

    "class.snowIce": "Snow-covered ice",
    "class.ice": "Ice (partly snow-covered or snow-free)",
    "class.open": "Open water",
    "class.cloud": "Cloud",

    "status.frozen": "Frozen",
    "status.partly": "Partly frozen",
    "status.open": "Open water",
    "status.nodata": "No satellite view",
    "status.unsupported": "Too small for satellite",
    "status.signal": "Radar: ice",
    "status.model-frozen": "Probably frozen (model)",
    "status.model-now": "Freezing over (model)",
    "status.model-open": "Probably not frozen (model)",
    "status.unknown": "No recent data",
    "status.loading": "…",

    "age.today": "today",
    "age.sameDay": "same day",
    "age.days": ({ n }) => (n === 1 ? "1 day ago" : `${n} days ago`),

    // Summary card
    "sum.title": "Right now",
    "sum.satellite.frozen": ({ age }) => `Frozen (satellite, ${age}).`,
    "sum.satellite.open": ({ age }) => `Open water (satellite, ${age}).`,
    "sum.satellite.partly": ({ pct, age }) => `Partly frozen, about ${pct}% ice (satellite, ${age}).`,
    "sum.radar": ({ age }) => `Radar shows an ice signal (${age}).`,
    "sum.model.frozen": ({ date }) => `Probably frozen over: an air-temperature model puts freeze-over at about ${date}.`,
    "sum.model.now": ({ date }) => `Freezing over is likely around now: the model's date is ${date}.`,
    "sum.model.notYet": ({ pct }) => `Probably not frozen over yet: an air-temperature model has ${pct}% of the cooling it needs.`,
    "sum.unknown": "No recent information about the ice.",
    "sum.unsupported": "Satellites cannot see this lake. Only the nearest station reading is available.",
    "sum.fact.satellite": ({ status, date, age }) => `Satellite: ${status.toLowerCase()} ${date} (${age}).`,
    "sum.fact.satelliteNone": ({ date }) => `Satellite: no view since at least ${date}.`,
    "sum.fact.radar": ({ what, date, age }) => `Radar: ${what} ${date} (${age}).`,
    "sum.fact.model": ({ date, lo, hi }) => `Freeze-over model: ${date}, most likely between ${lo} and ${hi}.`,
    "sum.fact.modelNotYet": ({ pct }) => `Freeze-over model: not yet, ${pct}% of the cooling it needs.`,
    "sum.fact.station": ({ value, date, age, name, km }) => `Station: ${value} near shore, ${date} (${age}), ${name}, ${km} km away.`,
    "sum.fact.stationNone": ({ name }) => `Station: no readings yet this season (${name}).`,
    "sum.never": "None of this tells you whether the ice will hold you.",
    "sum.fact.forecast": ({ date }) => `Forecast: if it holds, the model reaches freeze-over around ${date}.`,
    "sum.fact.forecastNot": ({ until, pct }) => `Forecast: no freeze-over by ${until}; ${pct}% of the cooling it needs by then.`,
    "sum.fact.water": ({ t, date, age, site, km }) => `Water temperature: ${t} °C, ${date} (${age}), ${site}, ${km} km away.`,
    "freeze.forecastSrc": ({ date }) => `Forecast: FMI open data, about 9 days ahead, issued ${date}. A forecast run of the model, not an observation.`,

    // Satellite card
    "sat.title": "Satellite ice",
    "sat.src": "Source: SYKE, VIIRS lake ice extent (EO_MR_VIIRS_LIE), daily, published the next day.",
    "sat.area": ({ km2, px }) => `Lake area seen by the satellite: ${km2} km² (${px} pixels).`,
    "sat.unsupported": "Not supported: this lake is too small for the satellite ice product.",
    "sat.unsupportedNote": "The product's lake mask has no pixels here.",
    "sat.noViewSince": ({ date }) => `No satellite view since at least ${date}.`,
    "sat.frozenSince": ({ atLeast, date, age }) => `Frozen ${atLeast ? "at least " : ""}since ${date} (satellite, ${age}).`,
    "sat.frozen": ({ age }) => `Frozen (satellite, ${age}).`,
    "sat.open": ({ age }) => `Open water (satellite, ${age}).`,
    "sat.partly": ({ pct, age }) => `Partly frozen, about ${pct}% ice (satellite, ${age}).`,
    "sat.lastView": "Last view",
    "sat.iceCover": "Ice cover",
    "sat.iceCoverValue": ({ pct }) => `${pct}% of the visible lake`,
    "sat.visible": "Visible that day",
    "sat.visibleValue": ({ pct, cloud }) => `${pct}% of the lake (cloud ${cloud}%)`,
    "sat.noViewFor": ({ n }) => `No satellite view for ${n} days.`,
    "sat.dark": "November–January: optical satellites see nothing in the low winter light. See the radar below, which works in the dark.",
    "sat.cloudy": ({ date, pct }) => `Latest day (${date}) was ${pct}% cloud.`,
    "sat.failed": ({ n }) => `${n} ${plural(n, "day", "days")} failed to download and count as no view.`,
    "sat.timeline": ({ n }) => `Satellite status for the last ${n} days`,
    "sat.iceShare": ({ pct }) => `${pct}% ice`,
    "sat.cloudShare": ({ pct }) => `cloud ${pct}%`,
    "legend.frozen": "frozen",
    "legend.partly": "partly",
    "legend.open": "open",
    "legend.noview": "no view",

    // Radar card
    "radar.title": "Radar (Sentinel-1)",
    "radar.src": "Source: Copernicus Sentinel-1 via the Copernicus Data Space. Sees through cloud and darkness, every 1–6 days.",
    "radar.how": "How the ice signal works",
    "radar.unsupported": "Not supported: the lake is too small for the radar method.",
    "radar.none": ({ why }) => `No radar data for this season${why}.`,
    "radar.noPasses": "No radar passes yet this season.",
    "radar.signal": ({ date, age }) => `Ice signal on ${date} (radar, ${age}).`,
    "radar.noSignal": ({ date, age }) => `No clear ice signal on ${date} (radar, ${age}).`,
    "radar.lastSignal": ({ date, age }) => `Last ice signal: ${date} (${age}).`,
    "radar.limits": "Radar can confirm ice but not open water. It picks up settled ice from about 1–3 weeks after freeze-up and is weak on small lakes.",
    "radar.failed": ({ msg }) => `Last update failed: ${msg}`,
    "radar.cell.signal": "ice signal",
    "radar.cell.none": "no clear ice signal",
    "radar.cell.noPass": "no radar pass",
    "radar.orbit": ({ orbit }) => `orbit ${orbit}`,
    "radar.timeline": ({ n }) => `Radar passes for the last ${n} days`,
    "legend.signal": "ice signal",
    "legend.noSignal": "no clear signal",

    // Freeze-over card
    "freeze.title": "Freeze-over (air-temperature model)",
    "freeze.src": "Calibrated on SYKE observer records 1990–2024 and FMI temperatures.",
    "freeze.how": "How the model works",
    "freeze.notCalibrated": "Not calibrated for this lake. Small, shallow lakes freeze much earlier than the observed lakes the model learned from.",
    "freeze.noTemps": "No temperature data for this date.",
    "freeze.date": ({ date }) => `The model puts freeze-over at ${date}.`,
    "freeze.notYet": ({ pct, date }) => `Not frozen over yet by the model: ${pct}% of the cooling it needs (temperatures to ${date}).`,
    "freeze.window": ({ lo, hi }) => `Judging by past winters, the real date is most likely between ${lo} and ${hi} (8 in 10 winters).`,
    "freeze.mayNotYet": "The lake may not be frozen over yet.",
    "freeze.estimate": "An estimate from air temperatures, not an observation. It says nothing about whether the ice holds.",
    "freeze.calSite": ({ site }) => `Calibrated on the ${site} observer site.`,
    "freeze.calGeneral": "General calibration from the observed lakes nearby; this lake has no long observer record.",
    "freeze.error": ({ mae, pct }) => `Mean error ${mae} days; within a week in ${pct}% of past winters.`,

    // Station card
    "station.title": "Measured ice thickness (nearest SYKE station)",
    "station.src": "Source: SYKE hydrology API, ice thickness stations, measured about every 10 days near shore.",
    "station.noSeason": "No station data for this season.",
    "station.failed": ({ msg }) => `Station data unavailable in the last update: ${msg}`,
    "station.where": ({ name, km }) => `${name} · ${km} km from the lake centre`,
    "station.onLake": ({ lake }) => `, on ${lake}`,
    "station.otherLake": "another lake",
    "station.readingsFailed": "readings failed to download.",
    "station.noReadings": "No readings yet this season",
    "station.weak": ({ date, age }) => `Ice in sight but too weak to measure, ${date} (${age})`,
    "station.noIce": ({ date, age }) => `No ice at the station, ${date} (${age})`,
    "station.total": ({ cm, date, age }) => `${cm} cm near shore, ${date} (${age})`,
    "station.weakShort": "ice too weak to measure",
    "station.noIceShort": "no ice",
    "station.clear": ({ cm }) => `clear ice ${cm} cm`,
    "station.slush": ({ cm }) => `slush ice ${cm} cm`,
    "station.snow": ({ cm }) => `snow ${cm} cm`,
    "station.shore": "A shore reading says little about open basins, bays, inflows or currents.",

    // Thickness estimate card
    "est.title": "Air-temperature estimate (not a measurement)",
    "est.src": ({ lo, hi }) => `Source: FMI open data, daily mean air temperature (CC BY 4.0). Stefan's law, ${lo}–${hi} cm per √(°C·day): low end for snow-covered ice, high end for clear ice.`,
    "est.noTemps": "No temperature data for this date.",
    "est.open": ({ age }) => `No estimate: the satellite saw open water ${age}.`,
    "est.why.satellite-ice": ({ date }) => `since the satellite first saw continuous ice (${date})`,
    "est.why.last-open": ({ date }) => `since the last satellite view of open water (${date})`,
    "est.why.air": ({ date }) => `since the air started staying below 0 °C (${date})`,
    "est.station": ({ km, date }) => `FMI station ${km} km from the lake centre, data to ${date}.`,
    "est.early": ({ fdd, why }) => `Too early to estimate: ${fdd} freezing degree-days ${why}.`,
    "est.range": ({ lo, hi, why }) => `${lo}–${hi} cm if ice grew undisturbed ${why}`,
    "est.fdd": "Freezing degree-days",
    "est.fddValue": ({ n }) => `${n} °C·days`,
    "est.caveat": "Snow, slush, currents and inflows make real ice thinner and uneven. Real ice may also have formed later than the air froze.",

    // Community and safety
    "community.title": "Reports from residents",
    "community.note": ({ km, days }) => `Ice reports by residents in SYKE's Järvi-meriwiki within ${km} km, last ${days} days. Each describes one spot at one moment.`,
    "community.none": ({ km, days }) => `No resident reports within ${km} km in the last ${days} days.`,
    "community.thisLake": "this lake",
    "community.item": ({ date, lake, where, text }) => `${date} · ${lake} (${where}): ${text}`,
    "community.km": ({ km }) => `${km} km`,
    "community.src": "Source: Järvi-meriwiki (SYKE), CC BY 4.0. Reports by residents; not checked.",
    "community.failed": ({ msg }) => `Reports unavailable in the last update: ${msg}`,
    "sum.fact.report": ({ text, lake, where, date, age }) => `Resident report: ${text}, ${lake} (${where}), ${date} (${age}).`,
    "community.see": "See reports on Järvi-meriwiki",
    "community.report": "Report what you see",
    "safety.title": "Before you go on the ice",
    "safety.1": "This page cannot tell you whether the ice will hold you. Satellites cannot measure ice strength.",
    "safety.2": "Ice is thinner near inflows, outlets, narrows, reeds, piers and under snow.",
    "safety.3": "Test the ice with an ice pick as you go, wear ice claws, and do not go alone.",
    "safety.4": "Carry a phone in a waterproof bag. In an emergency call 112.",

    "source.fetched": ({ date }) => `Fetched ${date}.`,

    // Lake descriptions
    "lake.nasijarvi.why": "Large open basin, known for big cracks",
    "lake.pyhajarvi-tampere.why": "Urban, heavy winter use",
    "lake.pyhajarvi-tampere.mask": "The satellite lake mask covers only the northern basin by the city.",
    "lake.vanajavesi.why": "Large, regulated, river inflows: uneven ice",
    "lake.mallasvesi.why": "Mid-size, popular for skating",
    "lake.iidesjarvi.why": "Small lake (< 1 km², to confirm): where the satellite product stops working",
  },

  fi: {
    "app.title": "Rannalle? – järvien jäätilanne",
    "app.tag": "kokeilu",
    "app.asof": "Tilanne päivältä",
    "app.lang": "In English",
    "app.safetyBanner": "Sovellus kertoo jäätilanteesta ja tietojen iästä. Se ei koskaan kerro, että jää on turvallinen.",
    "app.lakes": "Kokeilujärvet",
    "app.loading": "Ladataan järvien tietoja…",
    "app.loadFailed": ({ msg }) => `Järvien tietoja ei voitu ladata: ${msg}`,
    "app.noData": ({ date }) => `Ei tietoja päivälle ${date}.`,
    "app.dataStatus": ({ span, updated, end }) => `Satelliittipäivät ${span}. Tiedot päivitetty ${updated}, ulottuvat ${end} asti.`,
    "app.sources": "Tiedot: SYKE (satelliittikuvapalvelut ja hydrologiarajapinta), Ilmatieteen laitoksen avoin data (CC BY 4.0), Copernicus Sentinel-1. Kartta © OpenStreetMapin tekijät.",
    "app.pilot": ({ why }) => `Kokeilujärvi: ${why}`,
    "map.layer": "Satelliitin jääkerros",
    "map.prev": "Edellinen päivä",
    "map.next": "Seuraava päivä",
    "map.legendNote": "SYKEn VIIRS-jäätilannetuote. Tyhjä järvi = ei satelliittihavaintoa sinä päivänä (pimeää tai ei vielä käsitelty).",
    "map.failed": "Karttaa ei voitu ladata.",
    loading: "Ladataan…",

    "class.snowIce": "Lumen peittämää jäätä",
    "class.ice": "Jäätä (osin lumetonta)",
    "class.open": "Avovettä",
    "class.cloud": "Pilveä",

    "status.frozen": "Jäässä",
    "status.partly": "Osittain jäässä",
    "status.open": "Avovettä",
    "status.nodata": "Ei satelliittihavaintoa",
    "status.unsupported": "Liian pieni satelliitille",
    "status.signal": "Tutka: jäätä",
    "status.model-frozen": "Todennäköisesti jäässä (malli)",
    "status.model-now": "Jäätymässä (malli)",
    "status.model-open": "Todennäköisesti sula (malli)",
    "status.unknown": "Ei tuoreita tietoja",
    "status.loading": "…",

    "age.today": "tänään",
    "age.sameDay": "samana päivänä",
    "age.days": ({ n }) => (n === 1 ? "1 päivä sitten" : `${n} päivää sitten`),

    "sum.title": "Tilanne nyt",
    "sum.satellite.frozen": ({ age }) => `Jäässä (satelliitti, ${age}).`,
    "sum.satellite.open": ({ age }) => `Avovettä (satelliitti, ${age}).`,
    "sum.satellite.partly": ({ pct, age }) => `Osittain jäässä, noin ${pct} % jäätä (satelliitti, ${age}).`,
    "sum.radar": ({ age }) => `Tutka näyttää merkkejä jäästä (${age}).`,
    "sum.model.frozen": ({ date }) => `Todennäköisesti jäätynyt: ilman lämpötilaan perustuvan mallin mukaan järvi jäätyi noin ${date}.`,
    "sum.model.now": ({ date }) => `Järvi jäätyy todennäköisesti näihin aikoihin: mallin arvio on ${date}.`,
    "sum.model.notYet": ({ pct }) => `Todennäköisesti ei vielä jäässä: ilman lämpötilaan perustuvan mallin mukaan jäätymiseen tarvittavasta jäähtymisestä on kertynyt ${pct} %.`,
    "sum.unknown": "Jäästä ei ole tuoreita tietoja.",
    "sum.unsupported": "Satelliitit eivät näe tätä järveä. Saatavilla on vain lähimmän mittauspaikan lukema.",
    "sum.fact.satellite": ({ status, date, age }) => `Satelliitti: ${status.toLowerCase()} ${date} (${age}).`,
    "sum.fact.satelliteNone": ({ date }) => `Satelliitti: ei havaintoa ainakaan ${date} jälkeen.`,
    "sum.fact.radar": ({ what, date, age }) => `Tutka: ${what} ${date} (${age}).`,
    "sum.fact.model": ({ date, lo, hi }) => `Jäätymismalli: ${date}, todennäköisimmin ${lo}–${hi}.`,
    "sum.fact.modelNotYet": ({ pct }) => `Jäätymismalli: ei vielä, jäähtymisestä kertynyt ${pct} %.`,
    "sum.fact.station": ({ value, date, age, name, km }) => `Mittauspaikka: ${value} rannan lähellä, ${date} (${age}), ${name}, ${km} km päässä.`,
    "sum.fact.stationNone": ({ name }) => `Mittauspaikka: ei vielä lukemia tällä kaudella (${name}).`,
    "sum.never": "Mikään näistä ei kerro, kantaako jää.",
    "sum.fact.forecast": ({ date }) => `Ennuste: jos sääennuste pitää, malli saavuttaa jäätymisen noin ${date}.`,
    "sum.fact.forecastNot": ({ until, pct }) => `Ennuste: ei jäätymistä ${until} mennessä; jäähtymisestä kertyisi ${pct} %.`,
    "sum.fact.water": ({ t, date, age, site, km }) => `Veden lämpötila: ${String(t).replace(".", ",")} °C, ${date} (${age}), ${site}, ${km} km päässä.`,
    "freeze.forecastSrc": ({ date }) => `Ennuste: Ilmatieteen laitoksen avoin data, noin 9 päivää eteenpäin, julkaistu ${date}. Mallin ajo sääennusteella, ei havainto.`,

    "sat.title": "Satelliitin jäähavainto",
    "sat.src": "Lähde: SYKE, VIIRS-jäätilannetuote (EO_MR_VIIRS_LIE), päivittäin, julkaistaan seuraavana päivänä.",
    "sat.area": ({ km2, px }) => `Satelliitin näkemä järven pinta-ala: ${String(km2).replace(".", ",")} km² (${px} kuvapistettä).`,
    "sat.unsupported": "Ei tuettu: järvi on liian pieni satelliitin jäätilannetuotteelle.",
    "sat.unsupportedNote": "Tuotteen järvimaskissa ei ole tällä kohdalla kuvapisteitä.",
    "sat.noViewSince": ({ date }) => `Ei satelliittihavaintoa ainakaan ${date} jälkeen.`,
    "sat.frozenSince": ({ atLeast, date, age }) => `Jäässä ${atLeast ? "ainakin " : ""}${date} alkaen (satelliitti, ${age}).`,
    "sat.frozen": ({ age }) => `Jäässä (satelliitti, ${age}).`,
    "sat.open": ({ age }) => `Avovettä (satelliitti, ${age}).`,
    "sat.partly": ({ pct, age }) => `Osittain jäässä, noin ${pct} % jäätä (satelliitti, ${age}).`,
    "sat.lastView": "Viimeisin havainto",
    "sat.iceCover": "Jääpeite",
    "sat.iceCoverValue": ({ pct }) => `${pct} % näkyvästä järvestä`,
    "sat.visible": "Näkyvissä sinä päivänä",
    "sat.visibleValue": ({ pct, cloud }) => `${pct} % järvestä (pilveä ${cloud} %)`,
    "sat.noViewFor": ({ n }) => `Ei satelliittihavaintoa ${n} päivään.`,
    "sat.dark": "Marras–tammikuussa optiset satelliitit eivät näe mitään talven hämärässä. Katso alta tutka, joka toimii pimeässäkin.",
    "sat.cloudy": ({ date, pct }) => `Viimeisin päivä (${date}) oli ${pct} % pilvessä.`,
    "sat.failed": ({ n }) => `${n} päivän lataus epäonnistui; ne lasketaan päiviksi ilman havaintoa.`,
    "sat.timeline": ({ n }) => `Satelliittihavainnot viimeiset ${n} päivää`,
    "sat.iceShare": ({ pct }) => `${pct} % jäätä`,
    "sat.cloudShare": ({ pct }) => `pilveä ${pct} %`,
    "legend.frozen": "jäässä",
    "legend.partly": "osittain",
    "legend.open": "sula",
    "legend.noview": "ei havaintoa",

    "radar.title": "Tutka (Sentinel-1)",
    "radar.src": "Lähde: Copernicus Sentinel-1, Copernicus Data Space. Näkee pilvien ja pimeän läpi 1–6 päivän välein.",
    "radar.how": "Miten jäämerkki tunnistetaan",
    "radar.unsupported": "Ei tuettu: järvi on liian pieni tutkamenetelmälle.",
    "radar.none": ({ why }) => `Ei tutkatietoja tältä kaudelta${why}.`,
    "radar.noPasses": "Ei vielä tutkaylilentoja tällä kaudella.",
    "radar.signal": ({ date, age }) => `Merkkejä jäästä ${date} (tutka, ${age}).`,
    "radar.noSignal": ({ date, age }) => `Ei selviä merkkejä jäästä ${date} (tutka, ${age}).`,
    "radar.lastSignal": ({ date, age }) => `Viimeisin jäämerkki: ${date} (${age}).`,
    "radar.limits": "Tutka voi vahvistaa jään mutta ei avovettä. Se havaitsee vakiintuneen jään noin 1–3 viikkoa jäätymisen jälkeen ja toimii heikosti pienillä järvillä.",
    "radar.failed": ({ msg }) => `Viimeisin päivitys epäonnistui: ${msg}`,
    "radar.cell.signal": "merkkejä jäästä",
    "radar.cell.none": "ei selviä merkkejä jäästä",
    "radar.cell.noPass": "ei tutkaylilentoa",
    "radar.orbit": ({ orbit }) => `rata ${orbit}`,
    "radar.timeline": ({ n }) => `Tutkaylilennot viimeiset ${n} päivää`,
    "legend.signal": "jäämerkki",
    "legend.noSignal": "ei selvää merkkiä",

    "freeze.title": "Jäätyminen (ilman lämpötilaan perustuva malli)",
    "freeze.src": "Kalibroitu SYKEn havaitsijoiden jäätymistiedoilla 1990–2024 ja Ilmatieteen laitoksen lämpötiloilla.",
    "freeze.how": "Miten malli toimii",
    "freeze.notCalibrated": "Mallia ei ole kalibroitu tälle järvelle. Pienet, matalat järvet jäätyvät paljon aiemmin kuin järvet, joista malli on opittu.",
    "freeze.noTemps": "Ei lämpötilatietoja tälle päivälle.",
    "freeze.date": ({ date }) => `Mallin mukaan järvi jäätyi ${date}.`,
    "freeze.notYet": ({ pct, date }) => `Mallin mukaan järvi ei ole vielä jäätynyt: tarvittavasta jäähtymisestä on kertynyt ${pct} % (lämpötilat ${date} asti).`,
    "freeze.window": ({ lo, hi }) => `Aiempien talvien perusteella todellinen päivä on todennäköisimmin ${lo}–${hi} (8 talvea 10:stä).`,
    "freeze.mayNotYet": "Järvi ei ehkä ole vielä jäätynyt.",
    "freeze.estimate": "Arvio ilman lämpötilasta, ei havainto. Se ei kerro mitään siitä, kantaako jää.",
    "freeze.calSite": ({ site }) => `Kalibroitu havaintopaikan ${site} tiedoilla.`,
    "freeze.calGeneral": "Yleinen kalibrointi lähijärvien havainnoista; tällä järvellä ei ole pitkää havaintosarjaa.",
    "freeze.error": ({ mae, pct }) => `Keskivirhe ${String(mae).replace(".", ",")} päivää; viikon sisällä ${pct} %:ssa aiemmista talvista.`,

    "station.title": "Mitattu jään paksuus (lähin SYKEn mittauspaikka)",
    "station.src": "Lähde: SYKEn hydrologiarajapinta, jäänpaksuuden mittauspaikat, mitataan noin 10 päivän välein rannan lähellä.",
    "station.noSeason": "Ei mittaustietoja tältä kaudelta.",
    "station.failed": ({ msg }) => `Mittaustietoja ei saatu viimeisimmässä päivityksessä: ${msg}`,
    "station.where": ({ name, km }) => `${name} · ${km} km järven keskeltä`,
    "station.onLake": ({ lake }) => `, järvellä ${lake}`,
    "station.otherLake": "toisella järvellä",
    "station.readingsFailed": "lukemien lataus epäonnistui.",
    "station.noReadings": "Ei vielä lukemia tällä kaudella",
    "station.weak": ({ date, age }) => `Jäätä näkyvissä, mutta liian heikkoa mitattavaksi, ${date} (${age})`,
    "station.noIce": ({ date, age }) => `Mittauspaikalla ei jäätä, ${date} (${age})`,
    "station.total": ({ cm, date, age }) => `${cm} cm rannan lähellä, ${date} (${age})`,
    "station.weakShort": "jää liian heikkoa mitattavaksi",
    "station.noIceShort": "ei jäätä",
    "station.clear": ({ cm }) => `teräsjäätä ${cm} cm`,
    "station.slush": ({ cm }) => `kohvajäätä ${cm} cm`,
    "station.snow": ({ cm }) => `lunta ${cm} cm`,
    "station.shore": "Rannan lähellä mitattu lukema kertoo vähän selkävesistä, lahdista, virtapaikoista tai laskujokien suista.",

    "est.title": "Arvio ilman lämpötilasta (ei mittaus)",
    "est.src": ({ lo, hi }) => `Lähde: Ilmatieteen laitoksen avoin data, vuorokauden keskilämpötila (CC BY 4.0). Stefanin laki, ${String(lo).replace(".", ",")}–${String(hi).replace(".", ",")} cm / √(°C·vrk): pienempi arvo lumen peittämälle jäälle, suurempi teräsjäälle.`,
    "est.noTemps": "Ei lämpötilatietoja tälle päivälle.",
    "est.open": ({ age }) => `Ei arviota: satelliitti näki avovettä ${age}.`,
    "est.why.satellite-ice": ({ date }) => `siitä, kun satelliitti näki yhtenäisen jään (${date})`,
    "est.why.last-open": ({ date }) => `viimeisimmästä satelliitin avovesihavainnosta (${date})`,
    "est.why.air": ({ date }) => `siitä, kun ilma alkoi pysyä pakkasella (${date})`,
    "est.station": ({ km, date }) => `Sääasema ${km} km järven keskeltä, tiedot ${date} asti.`,
    "est.early": ({ fdd, why }) => `Liian aikaista arvioida: ${fdd} pakkasastevuorokautta ${why}.`,
    "est.range": ({ lo, hi, why }) => `${lo}–${hi} cm, jos jää on kasvanut häiriöttä ${why}`,
    "est.fdd": "Pakkasastevuorokaudet",
    "est.fddValue": ({ n }) => `${n} °C·vrk`,
    "est.caveat": "Lumi, kohva, virtaukset ja laskujoet tekevät todellisesta jäästä ohuempaa ja epätasaisempaa. Jää on myös voinut muodostua vasta myöhemmin kuin ilma kylmeni.",

    "community.title": "Asukkaiden havainnot",
    "community.note": ({ km, days }) => `Asukkaiden jäähavainnot SYKEn Järvi-meriwikistä ${km} km:n säteellä, viimeiset ${days} päivää. Kukin kertoo yhdestä paikasta yhtenä hetkenä.`,
    "community.none": ({ km, days }) => `Ei asukkaiden havaintoja ${km} km:n säteellä viimeisen ${days} päivän aikana.`,
    "community.thisLake": "tämä järvi",
    "community.item": ({ date, lake, where, text }) => `${date} · ${lake} (${where}): ${text}`,
    "community.km": ({ km }) => `${km} km`,
    "community.src": "Lähde: Järvi-meriwiki (SYKE), CC BY 4.0. Asukkaiden ilmoittamia, ei tarkistettu.",
    "community.failed": ({ msg }) => `Havaintoja ei saatu viimeisimmässä päivityksessä: ${msg}`,
    "sum.fact.report": ({ text, lake, where, date, age }) => `Asukkaan havainto: ${text}, ${lake} (${where}), ${date} (${age}).`,
    "community.see": "Katso havainnot Järvi-meriwikistä",
    "community.report": "Ilmoita oma havaintosi",
    "safety.title": "Ennen kuin menet jäälle",
    "safety.1": "Tämä sivu ei voi kertoa, kantaako jää. Satelliitit eivät näe jään lujuutta.",
    "safety.2": "Jää on ohuempaa virtapaikoissa, laskujokien ja lähteiden kohdalla, salmissa, kaislikoissa, laitureiden lähellä ja lumen alla.",
    "safety.3": "Koettele jäätä tuuralla kulkiessasi, pidä jäänaskalit mukana äläkä mene yksin.",
    "safety.4": "Pidä puhelin vesitiiviissä pussissa. Hätätilanteessa soita 112.",

    "source.fetched": ({ date }) => `Haettu ${date}.`,

    "lake.nasijarvi.why": "Suuri avoin selkä, tunnettu suurista railoista",
    "lake.pyhajarvi-tampere.why": "Kaupunkijärvi, paljon talvikäyttöä",
    "lake.pyhajarvi-tampere.mask": "Satelliitin järvimaski kattaa vain kaupungin puoleisen pohjoisosan.",
    "lake.vanajavesi.why": "Suuri, säännöstelty, jokien virtaukset: epätasainen jää",
    "lake.mallasvesi.why": "Keskikokoinen, suosittu retkiluistelussa",
    "lake.iidesjarvi.why": "Pieni järvi (alle 1 km², vahvistettava): satelliittituotteen raja",
  },
};

/** Translate `key` with params. Falls back to English, then to the key. */
export function t(key, params = {}) {
  const v = M[current][key] ?? M.en[key];
  if (v === undefined) return key;
  const out = typeof v === "function" ? v(params) : v;
  // Finnish short dates end in a full stop ("9.1."), so a sentence ending
  // with one would get two.
  return current === "fi" ? out.replace(/\.\.(?=\s|$|\))/g, ".") : out;
}

/** Translation if the key exists, else `fallback`. */
export const tOr = (key, fallback, params) => (M[current][key] ?? M.en[key] ? t(key, params) : fallback);

const locale = () => (current === "fi" ? "fi-FI" : "en-GB");

export function fmtDate(date) {
  const d = new Date(date + "T00:00:00Z");
  return current === "fi"
    ? `${d.getUTCDate()}.${d.getUTCMonth() + 1}.${d.getUTCFullYear()}`
    : d.toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function fmtShortDate(date) {
  const d = new Date(date + "T00:00:00Z");
  return current === "fi"
    ? `${d.getUTCDate()}.${d.getUTCMonth() + 1}.`
    : d.toLocaleDateString(locale(), { day: "numeric", month: "short", timeZone: "UTC" });
}

export function fmtDateTime(iso) {
  return new Date(iso).toLocaleString(locale(), { day: "numeric", month: current === "fi" ? "numeric" : "short", hour: "2-digit", minute: "2-digit" });
}

/** Catalogue keys per language, for the completeness test. */
export const catalogueKeys = (l) => Object.keys(M[l]);
