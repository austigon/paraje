#!/usr/bin/env python3
"""Download Oregon dispersed-camping land polygons and write them as
newline-delimited GeoJSON (GeoJSONSeq), ready for tippecanoe. Two outputs:

  LAND   parcels, for fills and lookups. Every feature gets three properties,
         decoded for display in land.js:
           agency  BLM | USFS | ODF
           origin  BLM: FEDERAL_STATUS code; ODF: land type (BOF, CSL)
           place   BLM: JURIS_NAME; ODF: district name
  EDGES  the same land merged by agency, for drawing outlines only where the
         agency changes (not around every square-mile parcel). Property: agency.

Sources (ArcGIS REST, queried as GeoJSON page by page):
  - BLM and USFS parcels from BLM Oregon's ownership layer
  - BLM and USFS merged by agency from BLM's dissolved ownership layer
  - ODF state forests from ODF's managed-lands layer (used for both outputs)

Standard library only. Usage: python3 fetch.py LAND.geojsonseq EDGES.geojsonseq
"""

import json
import sys
import time
import urllib.parse
import urllib.request

BLM_LAYER = (
    "https://gis.blm.gov/orarcgis/rest/services/"
    "Land_Status/BLM_OR_Ownership/MapServer/0/query"
)
BLM_DISSOLVED = (
    "https://gis.blm.gov/orarcgis/rest/services/"
    "Land_Status/BLM_OR_Management_Ownership_Dissolve/MapServer/0/query"
)
ODF_LAYER = (
    "https://services.arcgis.com/uUvqNMGPm7axC2dD/arcgis/rest/services/"
    "StateForests_OwnershipManagedLands_View/FeatureServer/0/query"
)
PAGE = 2000  # maxRecordCount of both layers

SOURCES = [
    {
        "name": "BLM + USFS",
        "url": BLM_LAYER,
        "where": "PROPERTY_STATUS IN ('BLM','USFS')",
        "fields": "PROPERTY_STATUS,FEDERAL_STATUS,JURIS_NAME",
        "props": lambda p: {
            "agency": p.get("PROPERTY_STATUS"),
            "origin": p.get("FEDERAL_STATUS"),
            "place": p.get("JURIS_NAME"),
        },
        "min_expected": 85_000,  # about 92.8k in Dec 2026
        "outputs": ["land"],
    },
    {
        "name": "BLM + USFS merged",
        "url": BLM_DISSOLVED,
        "where": "PROPERTY_STATUS IN ('BLM','USFS')",
        "fields": "PROPERTY_STATUS",
        "props": lambda p: {"agency": p.get("PROPERTY_STATUS")},
        "min_expected": 8_000,  # about 9.3k in Dec 2026
        "outputs": ["edges"],
    },
    {
        "name": "ODF state forests",
        "url": ODF_LAYER,
        "where": "TYPE <> 'Admin Site'",
        "fields": "DISTRICT,TYPE",
        "props": lambda p: {
            "agency": "ODF",
            "origin": p.get("TYPE"),
            "place": p.get("DISTRICT"),
        },
        "min_expected": 500,  # 660 in Dec 2026
        "outputs": ["land", "edges"],
    },
]


def get(url, params, tries=5):
    full = url + "?" + urllib.parse.urlencode(params)
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(full, timeout=120) as resp:
                data = json.load(resp)
            if "error" in data:
                raise RuntimeError(data["error"])
            return data
        except Exception as e:  # network blips and ArcGIS hiccups: retry
            if attempt == tries - 1:
                raise
            wait = 2 ** attempt
            print(f"  retry in {wait}s after: {e}", file=sys.stderr)
            time.sleep(wait)


def fetch(src, outs):
    """Write every feature of one source to each file in `outs`. Returns the count."""
    total = get(src["url"], {"where": src["where"], "returnCountOnly": "true", "f": "json"})["count"]
    print(f"{src['name']}: {total} features to fetch", file=sys.stderr)

    written = 0
    for offset in range(0, total, PAGE):
        page = get(src["url"], {
            "where": src["where"],
            "outFields": src["fields"],
            "outSR": "4326",
            "geometryPrecision": "6",  # ~10 cm, plenty for a camping map
            "orderByFields": "OBJECTID",
            "resultOffset": offset,
            "resultRecordCount": PAGE,
            "f": "geojson",
        })
        for feat in page["features"]:
            if not feat.get("geometry"):
                continue
            feat["properties"] = src["props"](feat.get("properties") or {})
            feat.pop("id", None)
            line = json.dumps(feat, separators=(",", ":")) + "\n"
            for out in outs:
                out.write(line)
            written += 1
        print(f"  {min(offset + PAGE, total)}/{total}", file=sys.stderr)

    if written < src["min_expected"]:
        sys.exit(f"{src['name']}: only {written} features, expected at least {src['min_expected']}")
    return written


def main(land_path, edges_path):
    with open(land_path, "w") as land, open(edges_path, "w") as edges:
        files = {"land": land, "edges": edges}
        for src in SOURCES:
            fetch(src, [files[o] for o in src["outputs"]])
    print(f"wrote {land_path} and {edges_path}", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
