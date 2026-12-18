#!/usr/bin/env python3
"""Download Oregon dispersed-camping land polygons and write them as
newline-delimited GeoJSON (GeoJSONSeq), ready for tippecanoe.

Sources (both ArcGIS REST, queried as GeoJSON page by page):
  - BLM and USFS land from BLM Oregon's ownership layer
  - ODF state forests from ODF's managed-lands layer

Every feature gets the same three properties, decoded for display in land.js:
  agency  BLM | USFS | ODF
  origin  BLM: FEDERAL_STATUS code; ODF: land type (BOF, CSL)
  place   BLM: JURIS_NAME; ODF: district name

Standard library only. Usage: python3 fetch.py OUT.geojsonseq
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


def fetch(src, out):
    """Write every feature of one source to `out`. Returns how many were written."""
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
            out.write(json.dumps(feat, separators=(",", ":")) + "\n")
            written += 1
        print(f"  {min(offset + PAGE, total)}/{total}", file=sys.stderr)

    if written < src["min_expected"]:
        sys.exit(f"{src['name']}: only {written} features, expected at least {src['min_expected']}")
    return written


def main(out_path):
    with open(out_path, "w") as out:
        counts = [fetch(src, out) for src in SOURCES]
    print(f"wrote {sum(counts)} features to {out_path}", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
