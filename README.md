# Paraje: camp for free in Oregon

A fast web map of the Oregon land where you can dispersed camp for free: **Bureau of Land Management** (yellow), **national forest** (green) and **state forest** (lavender). Tap a spot, or turn on GPS, to see who manages it and the camping rules, with links to the official ones. Built for a phone in the field, and it works with no signal.

Paraje (Spanish for a spot, often a remote one) is the second version of [Rumbo](https://github.com/austigon/Rumbo), a Rust/Axum server written for CS 523. This one has no server at all.

## Features

- **Four base maps:** Satellite (the default), Topographic, Dark gray and Shaded relief, from the layers button or keys 1–4. "light off" switches to Dark gray, "light on" to Topographic.
- **Six layers to switch on and off,** in the layers panel or by key:
  - BLM land (B), national forest (F) and state forest (S)
  - roads in magenta (R)
  - rough roads in orange (H): Forest Service high-clearance roads, plus dirt tracks outside national forests
  - water in blue (W): lakes, rivers and creeks
- **Forest Service roads:** these come from the [Motor Vehicle Use Map](https://www.fs.usda.gov/visit/maps/mvum). Seasonal roads are dotted and turn grey on days they're closed. Tap one to see who may drive it and when.
- **Clear view:** hold the eye button, or Space, to see the satellite image alone.
- **Offline:** "save for offline" stores the land data and the Topographic and Dark gray maps (about 350 MB). On an iPhone, add Paraje to the Home Screen first, then save it from there.
- **Share links:** the URL keeps the view and a pin.

## How it works

```
BLM, ODF, USFS ArcGIS services ─> data/fetch.py ─> tippecanoe ─> oregon.pmtiles ─┐
Protomaps planet (OpenStreetMap) ─> pmtiles extract ─────────────> basemap.pmtiles ├─ static files
Browser: MapLibre GL + pmtiles, reading tiles with HTTP range requests <───────────┘
```

- **Data:** `data/fetch.py` downloads about 93,000 land polygons, 29,500 Forest Service roads and the national forest boundaries.
- **Tiles:** [tippecanoe](https://github.com/felt/tippecanoe) turns them into one [PMTiles](https://docs.protomaps.com/pmtiles/) file. The base maps are an Oregon cut of [Protomaps](https://protomaps.com).
- **Map:** [MapLibre GL JS](https://maplibre.org) reads only the tiles on screen, straight from those static files. Taps are answered from tiles already loaded, so they're instant and work offline.
- **Offline:** the service worker (`sw.js`) stores the files in 4 MB pieces and answers range requests from them.
- **Code:** no framework and no build step. MapLibre, pmtiles and the Protomaps styles are pinned copies in `vendor/`.
- **Hosting:** GitHub Pages at <https://austigon.github.io/paraje/>. `.github/workflows/deploy.yml` rebuilds the data, runs the tests and deploys on every push to `main` and on the 1st of each month.

Design decisions are in [`docs/DESIGN.md`](docs/DESIGN.md).

## Running it locally

You need:
- Python 3
- [tippecanoe](https://github.com/felt/tippecanoe), built from source: `make -j tippecanoe` needs `sqlite-devel` and `zlib-ng-compat-devel` on Fedora
- optionally the [pmtiles CLI](https://github.com/protomaps/go-pmtiles/releases), for the vector base maps

```bash
TIPPECANOE=/path/to/tippecanoe PMTILES=/path/to/pmtiles ./data/build.sh   # about 10 minutes
npx http-server -c-1 .                                                     # needs range requests
```

Then open <http://127.0.0.1:8080>.
- Python's `http.server` won't work, because it doesn't support range requests. Opening `index.html` from disk won't work either.
- With `SKIP_BASEMAP=1`, or without pmtiles, the base map step is skipped, which leaves only Satellite and Shaded relief.
- GPS needs HTTPS.

## Tests

`tests/smoke.js` drives the page in headless Chromium. It checks known spots, the layer switches, road and water layers, GPS, share links, the phone layout and offline saving.

```bash
cd tests && npm ci && npx playwright install chromium && npm run smoke
```

## Sources

- **Land:** BLM Oregon [land status](https://gis.blm.gov/orarcgis/rest/services/Land_Status/BLM_OR_Ownership/MapServer) and ODF [state forest lands](https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/StateForests_OwnershipManagedLands_View/FeatureServer)
- **Roads:** USFS [MVUM](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer) and [forest boundaries](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_ForestSystemBoundaries_01/MapServer)
- **Base maps:** [Protomaps](https://protomaps.com) with [OpenStreetMap](https://openstreetmap.org/copyright) data, [USGS National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map) imagery, and [elevation tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen, USGS 3DEP)
- **Camping rules:**
  - [BLM camping](https://www.blm.gov/programs/recreation/camping) and [43 CFR 8365](https://www.ecfr.gov/current/title-43/subtitle-B/chapter-II/subchapter-H/part-8360/subpart-8365)
  - [36 CFR 261](https://www.ecfr.gov/current/title-36/chapter-II/part-261)
  - ODF's [camping page](https://www.oregon.gov/odf/recreation/Pages/camp.aspx) and [OAR 629-025](https://secure.sos.state.or.us/oard/displayDivisionRules.action?selectedDivision=2830)

**Paraje shows who manages land, not whether a spot is open.** Check posted closures, fire restrictions and legal access before you go.

## AI assistance

This version was written mostly by Claude (Anthropic) through Claude Code, from my design and the Rust version's logic.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
