# Rumbo: camp for free in Oregon

A simple, fast web map of the land in Oregon where you can dispersed camp for free: land managed by the **Bureau of Land Management** (yellow), the **U.S. Forest Service** (green) and the **Oregon Department of Forestry** (light blue). Pan and zoom like any web map. Tap a spot to see who manages it and the camping rules that apply, or use the location button to check where you're standing, which is what it's built for on a phone in the field.

This is the second version of Rumbo. The [first](https://github.com/austigon/Rumbo) was a Rust/Axum server written by hand for CS 523. It proxied a whole new map image from BLM for every pan or zoom. This one has no server at all.

## How it works

```
BLM ArcGIS REST ──(monthly GitHub Action)──> data/fetch.py ──> GeoJSONSeq ──> tippecanoe ──> oregon.pmtiles
                                                                                           │
Browser: index.html + MapLibre GL + pmtiles ── HTTP range requests ────────────────────────┘
         base tiles straight from the USGS National Map (topo / imagery)
```

- **Data.** `data/fetch.py` pages through BLM's [Oregon ownership layer](https://gis.blm.gov/orarcgis/rest/services/Land_Status/BLM_OR_Ownership/MapServer/0) for BLM and USFS polygons (about 92,800) and ODF's [state forest layer](https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/StateForests_OwnershipManagedLands_View/FeatureServer/0) (about 660). Every feature keeps three attributes: agency, land origin, and place (ODF: district). [tippecanoe](https://github.com/felt/tippecanoe) turns them into vector tiles in a single [PMTiles](https://docs.protomaps.com/pmtiles/) file.
- **Map.** [MapLibre GL JS](https://maplibre.org) draws the tiles on the GPU. The pmtiles library reads only the bytes for the tiles on screen, using HTTP range requests against a plain static file, so a tile server or database isn't needed.
- **Lookups.** A tap reads the feature under it from the tiles already loaded, so the answer is instant and works without calling BLM. With GPS on, the panel follows your position and warns when you're too close to a boundary for GPS to be sure. Below zoom 10, small parcels are simplified away and the panel says so.
- **Share links.** The URL holds the map view and a pin (`#map=13/43.0/-117.5&pin=43.0,-117.5`).
- **Base maps.** USGS Topo and USGS Imagery tiles. They're public domain and don't need an API key.
- **Hosting.** GitHub Pages. `.github/workflows/deploy.yml` rebuilds the tiles from BLM's live data on every push and on the 1st of each month, then deploys. The tile file is never committed.

There's no framework and no build step. The page is `index.html`, `style.css`, `map.js` and `land.js`, plus pinned copies of MapLibre GL 6.22.0 and pmtiles 4.5.0 in `vendor/`. MapLibre has to be served from the same site because it starts a web worker.

## Running it locally

You need Python 3 and tippecanoe. tippecanoe isn't packaged for Fedora; build it from source:

```bash
git clone --depth 1 --branch 2.79.0 https://github.com/felt/tippecanoe.git
cd tippecanoe && make -j tippecanoe   # needs sqlite and zlib headers (sqlite-devel, zlib-ng-compat-devel)
```

Build the tiles (about 5 minutes, mostly waiting on BLM's server):

```bash
TIPPECANOE=/path/to/tippecanoe ./data/build.sh
```

Then serve the folder with a server that supports range requests. Python's `http.server` doesn't, so use:

```bash
npx http-server -c-1 .
```

Open <http://127.0.0.1:8080>. Opening `index.html` straight from disk won't work. Testing from a phone over the LAN shows the layout, but GPS needs HTTPS, so test GPS on the deployed site.

## Tests

`tests/smoke.js` loads the page in headless Chromium and checks known spots (BLM in the Owyhee, USFS near Bend, ODF in the Tillamook, private land in Portland), share links, the phone layout, and GPS lookups. The deploy workflow runs it before every deploy.

```bash
cd tests && npm ci && npx playwright install chromium
npm run smoke          # needs ../oregon.pmtiles from data/build.sh
```

## Files

| File | What's in it |
|---|---|
| `index.html` | the page: header, map box, lookup panel, about |
| `style.css` | the early-web look: Times, white, web-safe colors, square edges |
| `map.js` | MapLibre setup, layers, base map toggle, click lookup and panel |
| `land.js` | agency colors, code-to-name tables, and the BLM/USFS/ODF camping rules text |
| `data/fetch.py` | downloads polygons from BLM (standard library only) |
| `data/build.sh` | fetch, then tile into `oregon.pmtiles`, and write the data date to `data.json` |
| `tests/smoke.js` | headless smoke test |
| `docs/DESIGN.md` | design decisions and the milestone plan |

## Sources

- Land status: BLM Oregon, [BLM_OR_Ownership](https://gis.blm.gov/orarcgis/rest/services/Land_Status/BLM_OR_Ownership/MapServer); Oregon Department of Forestry, [state forest managed lands](https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/StateForests_OwnershipManagedLands_View/FeatureServer)
- Base maps: [USGS The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map)
- Camping rules: [BLM camping](https://www.blm.gov/camping), the 2005 Oregon/Washington supplementary rules [70 FR 48584](https://www.govinfo.gov/content/pkg/FR-2005-08-18/pdf/05-16162.pdf), [USFS dispersed camping](https://www.fs.usda.gov/visit/know-before-you-go), and ODF's [camping page](https://www.oregon.gov/odf/recreation/Pages/camp.aspx) and [OAR 629-025](https://secure.sos.state.or.us/oard/displayDivisionRules.action?selectedDivision=2830)

**Rumbo shows who manages land, not whether a spot is open.** Check posted closures, [fire restrictions](https://www.blm.gov/orwafire) and legal access before you head out.

## AI assistance

This version was written mostly by Claude (Anthropic) through Claude Code, from my design and the Rust version's logic.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
