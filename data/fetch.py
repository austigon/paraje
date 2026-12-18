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

Also, for the road layer (docs/DESIGN.md, "Road layer"):

  ROADS   Forest Service roads designated for motor vehicles (the Motor Vehicle
          Use Map, MVUM). Properties, decoded in land.js:
            num, name   road number and name
            car         1 if suitable for a passenger car, else 0 (high clearance)
            access      all (any vehicle, OHVs too) | hwy (highway-legal only) | special
            seasonal    1 if only open part of the year
            dates       open dates as written on the MVUM ("04/01-11/30")
            a1 b1 a2 b2 the first two open ranges as days of the year (1-365),
                        so the map can grey out roads closed today
            surface     paved | gravel | improved dirt | dirt
          (Yearlong roads open 01/01-12/31 carry no dates. The panel takes the
          forest name from the land layer.)
  TRAILS  MVUM motorized trails: num, name, seasonal, dates, a1..b2, and
          vehicles ("motorcycles, ATVs").
  FORESTS national forest boundaries (simplified), except the two Oregon forests
          with no MVUM roads. The map hides OpenStreetMap tracks inside these,
          where the MVUM says which roads are open.

Standard library only. Usage: python3 fetch.py OUTDIR
writes OUTDIR/{land,edges,roads,trails}.geojsonseq and OUTDIR/forests.json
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
MVUM = "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer"
FOREST_BOUNDARIES = (
    "https://apps.fs.usda.gov/arcx/rest/services/"
    "EDW/EDW_ForestSystemBoundaries_01/MapServer/0/query"
)
OREGON_BOX = "-124.7,41.9,-116.4,46.3"
# Oregon forests that never published MVUM roads: OpenStreetMap tracks stay
# visible in them, and the panel says to check with the ranger district.
NO_MVUM = ("Wallowa-Whitman National Forest", "Malheur National Forest")
PAGE = 2000  # maxRecordCount of every layer used here

# ---- MVUM decoding -------------------------------------------------------------

MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]  # non-leap year


def day_of_year(mmdd):
    """'04/01' -> 91. Feb 29 counts as Feb 28, so every year has 365 days."""
    month, day = (int(x) for x in mmdd.split("/"))
    return MONTH_START[month - 1] + min(day, 28 if month == 2 else 31)


def open_ranges(dates):
    """'01/01-10/11    10/22-12/31' -> (normalized text, [(1, 284), (295, 365)])."""
    if not dates or not dates.strip():
        return None, []
    ranges = []
    for part in dates.split():
        try:
            start, end = part.split("-")
            ranges.append((day_of_year(start), day_of_year(end)))
        except ValueError:
            continue  # an odd value: keep the text, skip the range
    return ", ".join(dates.split()), ranges


def range_props(dates, seasonal):
    text, ranges = open_ranges(dates)
    if not seasonal and ranges == [(1, 365)]:
        return {"seasonal": 0}  # open all year: nothing more to say
    props = {"seasonal": 1 if seasonal else 0, "dates": text}
    for i, (a, b) in enumerate(ranges[:2], start=1):
        props[f"a{i}"], props[f"b{i}"] = a, b
    return props


SURFACE = {"AC": "paved", "BST": "paved", "P": "paved", "PCC": "paved",
           "AGG": "gravel", "IMP": "improved dirt", "NAT": "dirt"}


def surface(code):
    return SURFACE.get((code or "").split(" ")[0])


def road_props(p):
    symbol = str(p.get("symbol") or "")
    level = (p.get("operationalmaintlevel") or "")[:1]
    sbs = p.get("sbs_symbol_name") or ""
    car = level in ("3", "4", "5") or "Suitable for Passenger Car" in sbs or sbs == "Paved Road"
    props = {
        "num": p.get("id"),
        "name": (p.get("name") or "").title() or None,
        "car": 1 if car else 0,
        "access": {"1": "all", "2": "all", "3": "hwy", "4": "hwy"}.get(symbol, "special"),
        "surface": surface(p.get("surfacetype")),
        "_minzoom": 11,
    }
    dates = p.get("passengervehicle_datesopen") or p.get("highclearancevehicle_datesopen")
    props.update(range_props(dates, symbol in ("2", "4", "12") or p.get("seasonal") == "seasonal"))
    return props


TRAIL_VEHICLES = [  # MVUM field: what to call it
    ("motorcycle", "motorcycles"),
    ("atv", "ATVs"),
    ("other_ohv_gt50inches", "side-by-sides over 50 inches"),
    ("other_ohv_lt50inches", "OHVs under 50 inches"),
    ("otherwheeled_ohv", "other wheeled OHVs"),
    ("tracked_ohv_lt50inches", "tracked OHVs"),
    ("fourwd_gt50inches", "4x4s over 50 inches"),
    ("highclearancevehicle", "high-clearance vehicles"),
]


def trail_props(p):
    allowed = [name for field, name in TRAIL_VEHICLES if (p.get(field) or "").strip().lower() == "open"]
    dates = next((p.get(f) for f in ("motorcycle_datesopen", "atv_datesopen", "other_ohv_lt50_datesopen",
                                     "highclearancevehicle_datesopen") if p.get(f)), None)
    props = {
        "num": p.get("id"),
        "name": (p.get("name") or "").title() or None,
        "vehicles": ", ".join(allowed) or None,
        "_minzoom": 12,
    }
    props.update(range_props(dates, p.get("seasonal") == "seasonal"))
    return props


MVUM_IN_OREGON = {"geometry": OREGON_BOX, "geometryType": "esriGeometryEnvelope",
                  "inSR": "4326", "spatialRel": "esriSpatialRelIntersects"}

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
    {
        "name": "MVUM roads",
        "url": MVUM + "/1/query",
        "where": "1=1",
        "filter": MVUM_IN_OREGON,
        "fields": "id,name,symbol,operationalmaintlevel,sbs_symbol_name,surfacetype,seasonal,"
                  "passengervehicle_datesopen,highclearancevehicle_datesopen",
        "props": road_props,
        "min_expected": 25_000,  # about 29.5k in Dec 2026
        "outputs": ["roads"],
    },
    {
        "name": "MVUM trails",
        "url": MVUM + "/2/query",
        "where": "1=1",
        "filter": MVUM_IN_OREGON,
        "fields": ",".join(["id", "name", "seasonal"]
                           + [f for f, _ in TRAIL_VEHICLES]
                           + ["motorcycle_datesopen", "atv_datesopen", "other_ohv_lt50_datesopen",
                              "highclearancevehicle_datesopen"]),
        "props": trail_props,
        "min_expected": 2_000,  # about 2.5k in Dec 2026
        "outputs": ["trails"],
    },
]


def get(url, params, tries=8):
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
            wait = min(2 ** (attempt + 1), 60)  # 2, 4, 8 ... 60 s: about 3 minutes in all
            print(f"  retry in {wait}s after: {e}", file=sys.stderr)
            time.sleep(wait)


def fetch(src, outs):
    """Write every feature of one source to each file in `outs`. Returns the count."""
    extra = src.get("filter", {})
    total = get(src["url"], {"where": src["where"], **extra, "returnCountOnly": "true", "f": "json"})["count"]
    print(f"{src['name']}: {total} features to fetch", file=sys.stderr)

    written = 0
    for offset in range(0, total, PAGE):
        page = get(src["url"], {
            "where": src["where"],
            **extra,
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
            props = src["props"](feat.get("properties") or {})
            minzoom = props.pop("_minzoom", None)
            feat["properties"] = {k: v for k, v in props.items() if v is not None}
            if minzoom:
                feat["tippecanoe"] = {"minzoom": minzoom}
            feat.pop("id", None)
            line = json.dumps(feat, separators=(",", ":")) + "\n"
            for out in outs:
                out.write(line)
            written += 1
        print(f"  {min(offset + PAGE, total)}/{total}", file=sys.stderr)

    if written < src["min_expected"]:
        sys.exit(f"{src['name']}: only {written} features, expected at least {src['min_expected']}")
    return written


def fetch_forests(path):
    """National forest boundaries, simplified to ~200 m, minus the NO_MVUM forests."""
    data = get(FOREST_BOUNDARIES, {
        "where": "forestname NOT IN (%s)" % ",".join(f"'{f}'" for f in NO_MVUM),
        **MVUM_IN_OREGON,
        "outFields": "forestname",
        "outSR": "4326",
        "maxAllowableOffset": "0.002",
        "geometryPrecision": "4",
        "f": "geojson",
    })
    if len(data["features"]) < 10:
        sys.exit(f"forest boundaries: only {len(data['features'])} forests")
    for feat in data["features"]:
        feat.pop("id", None)
    with open(path, "w") as out:
        json.dump(data, out, separators=(",", ":"))
    print(f"forest boundaries: {len(data['features'])} forests", file=sys.stderr)


def main(outdir):
    names = ["land", "edges", "roads", "trails"]
    files = {n: open(f"{outdir}/{n}.geojsonseq", "w") for n in names}
    try:
        for src in SOURCES:
            fetch(src, [files[o] for o in src["outputs"]])
    finally:
        for f in files.values():
            f.close()
    fetch_forests(f"{outdir}/forests.json")
    print(f"wrote {', '.join(names)} and forests.json in {outdir}", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
