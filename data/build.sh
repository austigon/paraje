#!/usr/bin/env bash
# Build the site's data files in the repo root:
#   oregon.pmtiles   land parcels (layer "land"), agency outlines ("edges"), and
#                    Forest Service MVUM roads ("roads") and motorized trails
#                    ("trails"), from BLM's, ODF's and the Forest Service's services
#   forests.json     simplified national forest boundaries, for the road layer
#   basemap.pmtiles  Oregon cut out of the latest Protomaps daily build
#                    (OpenStreetMap data), for the vector base maps
#   data.json        the build date, shown on the page
#
# Needs python3 and tippecanoe (or TIPPECANOE=/path), and for the base map the
# pmtiles CLI from https://github.com/protomaps/go-pmtiles (or PMTILES=/path).
# SKIP_BASEMAP=1 skips the base map; BASEMAP_MAXZOOM sets its detail (default 14:
# about 290 MB, with forest road numbers; 13 is ~130 MB without them, 15 ~610 MB).
set -euo pipefail

cd "$(dirname "$0")"
TIPPECANOE="${TIPPECANOE:-tippecanoe}"
PMTILES="${PMTILES:-pmtiles}"

# ---- Land and roads ----
python3 fetch.py .
cp forests.json ../forests.json

"$TIPPECANOE" \
  -o ../oregon.pmtiles --force \
  -n "Paraje: BLM, USFS and ODF land in Oregon" \
  -A 'Land status: <a href="https://gis.blm.gov/orarcgis/rest/services/Land_Status">BLM Oregon</a>, <a href="https://www.oregon.gov/odf/aboutodf/pages/mapsdata.aspx">ODF</a>; roads: <a href="https://www.fs.usda.gov/visit/maps/mvum">USFS MVUM</a>' \
  -L land:land.geojsonseq \
  -L edges:edges.geojsonseq \
  -L roads:roads.geojsonseq \
  -L trails:trails.geojsonseq \
  -Z4 -z14 \
  --read-parallel --quiet \
  --detect-shared-borders \
  --coalesce-densest-as-needed \
  --simplify-only-low-zooms

# ---- Base map ----
if [[ "${SKIP_BASEMAP:-}" == 1 ]]; then
  echo "skipping base map (SKIP_BASEMAP=1)"
elif ! command -v "$PMTILES" >/dev/null; then
  echo "skipping base map: pmtiles CLI not found (see header of this script)" >&2
else
  # Daily builds are named YYYYMMDD; use the newest one that exists.
  for days_ago in 0 1 2 3 4 5 6; do
    day=$(date -u -d "-$days_ago day" +%Y%m%d)
    if curl -sfI "https://build.protomaps.com/$day.pmtiles" >/dev/null; then break; fi
  done
  echo "extracting Oregon from Protomaps build $day"
  "$PMTILES" extract "https://build.protomaps.com/$day.pmtiles" ../basemap.pmtiles \
    --bbox=-125.2,41.6,-116.0,46.6 \
    --maxzoom="${BASEMAP_MAXZOOM:-14}"
fi

# data.json tells the page:
#   built    the land data date, shown as "land data from …"
#   version  when oregon.pmtiles was made, to the second: the version of a saved
#            offline copy, so any rebuild (even two in one day) updates it
#   basemap  the base map file's date (its version), or false if there's none
#   sizes    bytes of each file, for the "save for offline" button
size() { stat -c %s "$1"; }
basemap=false; basemap_size=0
if [[ -f ../basemap.pmtiles ]]; then
  basemap="\"$(date -u -r ../basemap.pmtiles +%Y-%m-%d)\""; basemap_size=$(size ../basemap.pmtiles)
fi
printf '{"built":"%s","version":"%s","basemap":%s,"sizes":{"land":%s,"basemap":%s}}\n' \
  "$(date -u +%Y-%m-%d)" "$(date -u -r ../oregon.pmtiles +%Y-%m-%dT%H%M%S)" \
  "$basemap" "$(size ../oregon.pmtiles)" "$basemap_size" > ../data.json

ls -lh ../*.pmtiles
cat ../data.json
