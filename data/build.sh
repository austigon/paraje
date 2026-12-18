#!/usr/bin/env bash
# Build oregon.pmtiles and data.json (in the repo root) from BLM's and ODF's
# live services.
# Needs python3 and tippecanoe on PATH (or TIPPECANOE=/path/to/tippecanoe).
set -euo pipefail

cd "$(dirname "$0")"
TIPPECANOE="${TIPPECANOE:-tippecanoe}"

python3 fetch.py land.geojsonseq

"$TIPPECANOE" \
  -o ../oregon.pmtiles --force \
  -l land \
  -n "Rumbo: BLM, USFS and ODF land in Oregon" \
  -A 'Land status: <a href="https://gis.blm.gov/orarcgis/rest/services/Land_Status">BLM Oregon</a>, <a href="https://www.oregon.gov/odf/aboutodf/pages/mapsdata.aspx">ODF</a>' \
  -Z4 -z14 \
  --read-parallel --quiet \
  --detect-shared-borders \
  --coalesce-densest-as-needed \
  --simplify-only-low-zooms \
  land.geojsonseq

# The page shows this date as "land data from …".
printf '{"built":"%s"}\n' "$(date -u +%Y-%m-%d)" > ../data.json

ls -lh ../oregon.pmtiles
cat ../data.json
