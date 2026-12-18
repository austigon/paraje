# Paraje: camp for free in Oregon

A simple, fast web map of the land in Oregon where you can dispersed camp for free: land managed by the **Bureau of Land Management** (yellow), the **U.S. Forest Service** (green) and the **Oregon Department of Forestry** (lavender). Pan and zoom like any web map. Tap a spot to see who manages it and the camping rules that apply, or use the location button to check where you're standing, which is what it's built for on a phone in the field.

Paraje (Spanish for a spot, often a remote one) is the second version of Rumbo. The [first](https://github.com/austigon/Rumbo) was a Rust/Axum server written by hand for CS 523. It proxied a whole new map image from BLM for every pan or zoom. This one has no server at all.

## How it works

```
BLM ArcGIS REST ──(monthly GitHub Action)──> data/fetch.py ──> GeoJSONSeq ──> tippecanoe ──> oregon.pmtiles
                                                                                           │
Browser: index.html + MapLibre GL + pmtiles ── HTTP range requests ────────────────────────┘
         base tiles straight from the USGS National Map (topo / imagery)
```

- **Data.** `data/fetch.py` pages through BLM's [Oregon ownership layer](https://gis.blm.gov/orarcgis/rest/services/Land_Status/BLM_OR_Ownership/MapServer/0) for BLM and USFS polygons (about 92,800) and ODF's [state forest layer](https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/StateForests_OwnershipManagedLands_View/FeatureServer/0) (about 660), and the Forest Service's [MVUM roads](https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer) (about 29,500) plus simplified national forest boundaries. Every land feature keeps three attributes: agency, land origin, and place (ODF: district). [tippecanoe](https://github.com/felt/tippecanoe) turns them into vector tiles in a single [PMTiles](https://docs.protomaps.com/pmtiles/) file.
- **Map.** [MapLibre GL JS](https://maplibre.org) draws the tiles on the GPU. The pmtiles library reads only the bytes for the tiles on screen, using HTTP range requests against a plain static file, so a tile server or database isn't needed.
- **Lookups.** A tap reads the feature under it from the tiles already loaded, so the answer is instant and works without calling BLM. With GPS on, the panel follows your position and warns when you're too close to a boundary for GPS to be sure. Below zoom 10, small parcels are simplified away and the panel says so.
- **Layout.** In landscape, a narrow scrollable column on the left holds the title, a "light off" toggle (dark mode), the legend, the lookup panel and About, and the map fills the rest. Portrait phones get a full-screen map with a bottom sheet.
- **Share links.** The URL holds the map view and a pin (`#map=13/43.0/-117.5&pin=43.0,-117.5`).
- **Base maps.** Four, switched from the layers button on the map, keys 1–4, or by holding the eye button or Space to peek at satellite: Satellite from the USGS National Map (the default), Topographic and Dark gray from [Protomaps](https://protomaps.com) (OpenStreetMap data, cut to Oregon as `basemap.pmtiles` by `data/build.sh`), and Shaded relief drawn by MapLibre from open elevation tiles. "light off" switches the map to Dark gray and "light on" to Topographic, unless it's on Satellite. All four live in one style and switch by toggling layer groups, so switching is instant. Land colors are drawn under roads, water and labels so those stay readable, and outlines are drawn only where the land manager changes.
- **Roads and water.** Three layers you can switch on and off: roads in magenta (OpenStreetMap plus Forest Service passenger-car roads), rough roads in orange (Forest Service high-clearance roads, plus OpenStreetMap dirt tracks outside national forests), and water in blue (lakes, rivers and creeks from OpenStreetMap). Forest Service roads come from the [Motor Vehicle Use Map](https://www.fs.usda.gov/visit/maps/mvum) data; seasonal ones are dotted and turn grey when closed today. Tapping a road says who may drive it and when.
- **Offline.** A service worker (`sw.js`) keeps the site itself available with no signal. "save for offline" (`offline.js`) stores `oregon.pmtiles` and `basemap.pmtiles` (about 335 MB) in the browser in 4 MB pieces, and the service worker answers the map's range requests from them. A cut-off save resumes. Satellite and hillshade tiles you've viewed are kept too. New land data downloads quietly and is used from the next launch; a new base map offers an "update" link. It also installs as a home-screen app (`manifest.webmanifest`).
- **Hosting.** GitHub Pages. `.github/workflows/deploy.yml` rebuilds the tiles from BLM's live data and deploys. Until launch it runs only by hand; after, on every push and on the 1st of each month. The tile file is never committed.

There's no framework and no build step. The page is `index.html`, `style.css`, `map.js`, `basemaps.js`, `hash.js`, `land.js`, `roads.js`, `offline.js` and `sw.js`, plus pinned copies of MapLibre GL 6.22.0, pmtiles 4.5.0 and @protomaps/basemaps 5.7.2 in `vendor/`. MapLibre has to be served from the same site because it starts a web worker.

## Running it locally

You need Python 3 and tippecanoe, and for the vector base maps the [pmtiles CLI](https://github.com/protomaps/go-pmtiles/releases) (a single binary). tippecanoe isn't packaged for Fedora; build it from source:

```bash
git clone --depth 1 --branch 2.79.0 https://github.com/felt/tippecanoe.git
cd tippecanoe && make -j tippecanoe   # needs sqlite and zlib headers (sqlite-devel, zlib-ng-compat-devel)
```

Build the data (about 5 minutes, mostly waiting on BLM's server):

```bash
TIPPECANOE=/path/to/tippecanoe PMTILES=/path/to/pmtiles ./data/build.sh
```

Without the pmtiles CLI (or with `SKIP_BASEMAP=1`) the base map step is skipped, and the page offers only the two USGS base maps.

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
| `map.js` | MapLibre setup, click and GPS lookups, the panel, share links |
| `basemaps.js` | the four base maps, the layers control, keys 1–4 and peek |
| `hash.js` | reading and writing values in the URL hash |
| `roads.js` | the road layers: styles, switches, open-today logic, the tapped-road text |
| `offline.js` | "save for offline": downloads, resumes, quiet updates, the Offline section |
| `sw.js` | service worker: app files, saved maps (answers range requests), tile cache |
| `manifest.webmanifest`, `icons/` | home-screen app name and icon |
| `land.js` | agency colors, code-to-name tables, and the BLM/USFS/ODF camping rules text |
| `data/fetch.py` | downloads polygons from BLM (standard library only) |
| `data/build.sh` | fetch and tile into `oregon.pmtiles`, cut `basemap.pmtiles` from Protomaps, write `data.json` |
| `tests/smoke.js` | headless smoke test |
| `docs/DESIGN.md` | design decisions and the milestone plan |

## Sources

- Land status: BLM Oregon, [BLM_OR_Ownership](https://gis.blm.gov/orarcgis/rest/services/Land_Status/BLM_OR_Ownership/MapServer); Oregon Department of Forestry, [state forest managed lands](https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/StateForests_OwnershipManagedLands_View/FeatureServer)
- Base maps: [Protomaps](https://protomaps.com) with [OpenStreetMap](https://openstreetmap.org/copyright) data, [USGS The National Map](https://www.usgs.gov/programs/national-geospatial-program/national-map) imagery, and [elevation tiles](https://registry.opendata.aws/terrain-tiles/) from AWS Open Data (Mapzen, USGS 3DEP) for hillshade
- Camping rules: [BLM camping](https://www.blm.gov/camping), the 2005 Oregon/Washington supplementary rules [70 FR 48584](https://www.govinfo.gov/content/pkg/FR-2005-08-18/pdf/05-16162.pdf), [USFS dispersed camping](https://www.fs.usda.gov/visit/know-before-you-go), and ODF's [camping page](https://www.oregon.gov/odf/recreation/Pages/camp.aspx) and [OAR 629-025](https://secure.sos.state.or.us/oard/displayDivisionRules.action?selectedDivision=2830)

**Paraje shows who manages land, not whether a spot is open.** Check posted closures, [fire restrictions](https://www.blm.gov/orwafire) and legal access before you head out.

## AI assistance

This version was written mostly by Claude (Anthropic) through Claude Code, from my design and the Rust version's logic.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT) at your option.
