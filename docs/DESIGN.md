# Paraje: design decisions

Paraje is the second version of Rumbo, renamed on 2026-12-17 because another GIS tool is already called Rumbo.

Agreed with Austin in a design interview on 2026-12-17. This is the source of truth for scope; update it when a decision changes.

## Who and when
- Public but low-key: no accounts, no analytics, no ads. Launches at `austigon.github.io/paraje`; a custom domain only if people use it.
- Phone-first, for the field ("am I on BLM land right now?"). Still works for planning on a laptop.
- Repo `austigon/paraje` is private until launch, and the deploy workflow runs only by hand until then. At launch: make it public, turn on Pages (source: GitHub Actions), and uncomment the push and monthly triggers in `.github/workflows/deploy.yml`.
- Separate repo from the Rust class project (`austigon/Rumbo`), which stays frozen.

## Land
| Agency | Color | Source |
|---|---|---|
| BLM | yellow `#ffcc00` | BLM `BLM_OR_Ownership/MapServer/0`, `PROPERTY_STATUS='BLM'` |
| USFS | green `#008000` | same layer, `PROPERTY_STATUS='USFS'` |
| ODF state forests | lavender `#cc99ff` (was light blue) | ODF `StateForests_OwnershipManagedLands_View/FeatureServer/0`, admin sites excluded |

- BLM's own layer does not reliably mark ODF land, so ODF comes from ODF's layer.
- ODF names come from `DISTRICT`: Astoria → Clatsop SF, Tillamook / Forest Grove → Tillamook SF, North Cascade → Santiam SF, Klamath-Lake → "Klamath-Lake state forests (Sun Pass, Gilchrist)", others → "State forest land (X district)". Sun Pass and Gilchrist aren't split apart.
- ODF rules (OAR 629-025): 14 days in any 35, 42 days a year, no camping within 25 ft of water, no campfires at dispersed sites during regulated fire season, no fee. Hedged line: Clatsop and Tillamook may limit dispersed camping to designated areas. **TODO: confirm this from the district pages.**
- Not included yet: DSL rangelands (rules and access unconfirmed), Elliott State Research Forest.

## Base maps
Decided 2026-12-17 after comparing USGS topo, USGS relief, Esri canvases, OpenFreeMap and Protomaps. The USGS topo plus parcel grid lines was too busy.

| Key | Base map | Source |
|---|---|---|
| 1 | Satellite (default) | USGS imagery |
| 2 | Topographic | Protomaps light + soft hillshade |
| 3 | Dark gray | Protomaps dark |
| 4 | Shaded relief | hillshade, with Protomaps light roads and labels |

Light gray (Protomaps grayscale) was dropped on 2026-12-17: too close to Topographic to earn a slot. Old `&base=gray` links fall back to the default. Satellite became key 1 and the default for new visitors at the same time.

- **Protomaps, not Esri.** The National Map viewer's Topographic, Light Gray and Dark Gray are Esri base maps. They need an ArcGIS key and Esri's terms restrict offline caching. Protomaps is OpenStreetMap data that we cut to Oregon (`basemap.pmtiles`) and host ourselves, so it needs no key and can be saved offline. One file gives two of the looks.
- Hillshade is drawn by MapLibre from open elevation tiles (AWS Terrarium, mostly USGS 3DEP). USGS's own shaded-relief tiles are missing zooms 9–11 over Oregon.
- Land colors sit above the base fills and below roads, water and labels. Landcover, parks and POIs are hidden because they compete with the land colors.
- Outlines are drawn only where the agency changes (BLM's dissolved layer, plus ODF parcels), not around each parcel.
- Switching: a layers button on the map with live thumbnails of the current spot; keys 1–4; hold the eye button or Space to see the satellite image alone: land, roads, water, labels and the tapped pin are all hidden until you let go (changed 2026-12-17; it used to swap only the base map). The URL keeps `&base=`. Share links carry it.
- `basemap.pmtiles` is cut at **z14 (~290 MB)**. That's the lowest zoom that still carries forest road numbers (NFD …); z13 is ~130 MB without them, and z15 ~610 MB. MapLibre overzooms past z14. GitHub Pages allows 1 GB per site; if it outgrows that, move the file to Cloudflare R2.

## Layout and light/dark
Decided 2026-12-17, modelled on online-ceramics.com's intro column.
- **Landscape (≥700px wide, including phones held sideways):** a narrow column on the left (260–340px) with the title, "light off · about", a one-line tagline, the legend, the lookup panel, the disclaimer and About. The column scrolls on its own, and the map fills the rest of the screen.
- **Portrait phones (≤600px):** full-screen map with a bottom sheet (see below).
- **Narrow windows otherwise:** stacked header, map, panel, About.
- **"light off" / "light on"** text toggle: white-on-black page and controls, remembered in `localStorage` and restored before first paint. Turning the light off switches the map to Dark gray, and turning it on switches to Topographic, from whichever base map is showing, except Satellite, which is left as it is. New visitors start on Satellite whatever the light setting.

## Phone experience
- Narrow screens: full-screen map, a thin top line `Paraje · light off · about`, and a plain square bottom sheet. The legend goes in the sheet's collapsed state. Desktop keeps the page layout: header, map box, panel below.
- GPS answers on its own: when located, the sheet shows the land under you, updates as you move, and warns when GPS accuracy is too poor near a boundary.
- Tapping the map switches the sheet to the spot you tapped and stops following GPS. "↩ back to my location" resumes it.
- Share links: the URL carries a pin (`&pin=lat,lon`).
- One permanent disclaimer line, no pop-up. Show the land data date.

## Offline (milestone 2)
- A service worker caches the app shell automatically.
- A **save for offline** button stores `oregon.pmtiles` and `basemap.pmtiles` (this replaced the plan to save USGS topo tiles up to z10). The service worker serves range requests from the cached file.
- Base map tiles you've viewed are cached, up to about 200 MB with cleanup of old tiles.
- New land data downloads quietly and swaps in on the next launch, and the old copy stays until the new one is complete. Show "Offline land data from {date}".
- iPhone: a one-time "Add to Home Screen" tip, plus `navigator.storage.persist()`.
- GPS and service workers need HTTPS, so test on the deployed site, not over the LAN.

Built 2026-12-17:
- **Where:** an "offline" link in the top line opens the Offline section, at the top of About (its own page on phones). It shows the size, progress with cancel, "Saved for offline: land data from …" with remove, and the iPhone Home Screen tip (Safari may clear site storage after 7 days without use unless the site is a home-screen app).
- **Packs:** each file is saved to a cache `paraje-pack-<land|basemap>-<version>` as 4 MB pieces plus an `info` entry; versions come from `data.json` (`built`, and `basemap` is now the base map file's date). Pieces make saves resumable and keep Safari from reading a 290 MB file into memory. The map asks for `oregon.pmtiles?pack=<cache>` and `sw.js` answers the range requests; plain `oregon.pmtiles` always goes to the network.
- **Updates:** a newer pack only takes over when the page next opens (the old one is deleted then), so a session never mixes versions. Land (~50 MB) updates quietly; the base map (~290 MB) shows an "update" link, so it's never downloaded over cell data without asking.
- Fonts and icon sprites from protomaps.github.io are saved with the packs. Satellite and elevation tiles are cached as viewed, up to 4,000 tiles.
- `navigator.storage.persist()` is requested on save; a save that won't fit says so before starting.
- **Checked on an iPhone (2026-12-17):** the Home Screen app keeps its own storage, so a map saved in Safari isn't there. It has to be saved from inside the Home Screen app, so the Safari view leads with that instruction. Saved that way, the map works in airplane mode. When land is missing offline, the date line says why (not saved in this app, or the saved copy couldn't be read).

## Road layer (milestone 4)
Decided 2026-12-17 in its own design interview.
- **Two switchable layers** (checkboxes in the layers panel, keys R / H, a key under the land legend, remembered per device in `localStorage`, not in share links):
  - **roads**: car-friendly. The base map's own OpenStreetMap roads, plus Forest Service roads suitable for a passenger car, all drawn magenta `#FF3EFF` so they read on every base map. Satellite borrows the light map's roads, names and shields. Highways from z5, major roads z8, minor and forest car roads z11.
  - **rough roads**: Forest Service high-clearance roads (orange `#cc6600`; briefly red `#F13333`, changed back), plus OpenStreetMap dirt tracks outside the national forests that have an MVUM (thinner, mainly BLM land). From z11.
  - Both are on at first visit.
  - **Motorized trails** were built as a third layer and removed the same day: there were too few in Oregon (about 2,500 segments) to be worth a switch.
- **Seasonal** roads are dotted, and grey when today's date (the phone's) is outside their open dates. Up to two open ranges per road are stored as days of the year; ranges can wrap past New Year.
- **"All vehicles" vs "highway-legal only"** is shown in the tap panel, not as a line style: all vehicles includes unlicensed OHVs; highway-legal means licensed and plated only.
- **Tapping a road** (within about a finger's width) puts a Road block above the land answer: number and name, passenger car or high clearance, who may drive it, open dates and whether it's open today, surface. OpenStreetMap tracks say they aren't official BLM routes and may cross private land or be closed.
- **Wallowa-Whitman and Malheur** have no MVUM roads online; taps there say to check with the ranger district, and OpenStreetMap tracks stay visible in them.
- **Data:** MVUM roads are the layer `roads` in `oregon.pmtiles` (so they're saved offline and update monthly). Forest boundaries (`forests.json`, ~190 KB) hide OpenStreetMap tracks inside MVUM forests via a `within` filter. The base map's own track drawing is removed so tracks only come from the rough-roads layer. Roads added ~21 MB to `oregon.pmtiles` (now ~67 MB; a full offline save ~355 MB). Most of that is geometry repeated across zooms 11–14; coarser z14 detail saved almost nothing.
- Offline land packs are now versioned by `data.json` `version` (build time to the second), so two builds on one day still update saved copies.
- BLM's own roads data (1.8 M segments, OHV designations mostly "Unknown", legal access only filled in around Medford) was left for later.

## Layer switches and rules links
Added 2026-12-17.
- The layers panel has six switches: **BLM land (B), national forest (F), state forest (S)**, then roads (R), rough roads (H) and water (W). All on at first visit; remembered in `localStorage` `paraje-layers`.
- A land switch filters the drawn fill and outline by agency. Taps and GPS read an invisible, unfiltered copy (`land-query`), so the panel still names the land manager when its color is off.
- Roads are plain magenta: the base map's road casings (thin dark or light edges) are dropped, and Forest Service car roads have no edge.
- Each rules box links to the official rules after its first bullet: BLM's camping page and 43 CFR 8365; 36 CFR 261 and the Pacific Northwest Region's recreation pages; ODF's camping page and OAR 629-025 (Secretary of State).

## Water layer
Added 2026-12-17.
- A third switch, **water** (key W, on at first visit): lakes and reservoirs (blue fill `#4da6ff`), rivers and creeks (lines `#1a75ff`) from the base map's OpenStreetMap water, drawn above the land colors so they show through them. Rivers from about z7, creeks from about z12. Canals and ditches are left out. No new data: it reads `basemap.pmtiles`, so it works offline once saved.
- OpenStreetMap doesn't record which creeks are intermittent, and creek coverage is thin in the high desert (the Owyhee has almost none mapped). USGS NHD would be complete but is a large new download; left for later.
- While the water switch is on, the base map's own water layers are hidden (they sat above the overlay, so lakes showed cyan on Topographic and dark on Dark gray). Water names are white with a dark blue edge on every base map.
- **State forest** changed from light blue `#99ccff` to lavender `#cc99ff` (outline `#7a3db8`) so blue only means water.

## Delivery
1. **Base:** everything above except offline. Deploy unannounced, then check on Austin's phone.
2. **Offline:** deploy, then check on Austin's phone.
3. **Launch check:** Owyhee (BLM), Bend (USFS), Portland (none) and one ODF spot are correct; it works in airplane mode after saving; the monthly workflow has run once; one real field use. Then share the link.
4. **Road layer (USFS MVUM):** its own design interview, then the build.

- After each milestone, stop with a phone checklist; start the next only after Austin confirms.
- Commit straight to `main` until launch; use branches after.
- `tests/smoke.js` (its own `tests/package.json`; the site itself has no build step) runs before deploys. A larger suite comes after the baseline works.

## Later
Larger test suite, BLM roads and legal access, place search, saved spots, DSL rangelands, custom domain.

## Left column: type scale and the pin panel
Added 2026-12-17.
- **Three sizes, two faces.** Large 32px for the title; medium 16px for body text, headings, the top links and the coordinate field (smaller makes iPhones zoom in when it's tapped); small 13px for everything secondary and for the map's own controls (layers panel, key hints, scale, attribution). Arial for headings and controls, including the coordinates; Times for reading text. No monospace. The phone top bar shrinks the title to 20px to stay one line. A smoke check keeps the left column, coordinate box and layers panel to 13/16/32.
- **Coordinates** sit in the map's top-left corner: an editable field, updated on every tap and GPS fix (not while you're typing in it), with a copy button beside it. Enter or paste jumps there (zoom 12 or closer) and drops a pin. Both lat, long and long, lat work, as do degree signs and N/S/E/W. Bad input shows a short error under the field and leaves the map where it was: "Not a lat, long. Try 44.05, -121.31" or "That's outside Oregon, which is all this map covers." (A place-name line under the field was tried and dropped as not useful; "copy coords" left the links row for the button.)
- **Everything else about the pin is in the box:** a tapped road, then the land manager title, land origin, links and rules. On phones the title stays visible when the sheet is folded.
- **About, then Offline,** below the box. Both start open, with content right under the heading; a click on the heading folds one (▾/▸), and the nav links reopen theirs. (Folded by default was tried and dropped.)
- **The tapped spot** is marked with black cross hairs with a white edge and an open center (a small red square at the exact point), centered on the spot. Chosen over a survey flag, boxed dot, square pin, flat teardrop, ring, target, X and tent, all drawn side by side on the three base maps; it replaced MapLibre's default red teardrop.

## Security review before launch
Done 2026-12-17, before the repo goes public.
- **Nothing private in the repo or its history:** no keys, tokens or passwords (none are needed: every data source is public), no local paths, machine names or tailnet addresses. Commits carry the author's name and email, which become public with the repo.
- **No HTML from data:** the page builds the panel with `textContent`-style DOM calls; map data, the URL and typed coordinates are never parsed as HTML. The only `innerHTML` uses are fixed SVG icons in the code. Outside links open with `rel="noopener"`.
- **Content Security Policy** in a `<meta>` tag (GitHub Pages can't send headers): scripts only from the site itself plus the two inline scripts by hash; network only to the site, the USGS and AWS tile hosts and protomaps.github.io (fonts, icons). The smoke test fails on any blocked request.
- **URL inputs:** the `?basemap=` development override was removed, so a link can't point the map at someone else's tiles. `#pin=` goes through the same Oregon check as the coordinate field. `#base=` must be a known base map.
- **Service worker** handles only this site and the allowlisted tile hosts, and answers `?pack=` only for Paraje's own saved packs.
- **Deploy workflow:** no permissions by default; the build job (which runs npm packages, tippecanoe and Chromium) can only read the repo, and only the deploy job can publish. Checkout doesn't keep the token. Every action is pinned to a commit, tippecanoe to a commit, and the pmtiles CLI to a SHA-256. It never runs on pull requests.
- **Licenses:** `vendor/LICENSES.md` carries the BSD notices for MapLibre, pmtiles and the Protomaps basemaps.
