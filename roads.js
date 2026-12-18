// The road and water layers (docs/DESIGN.md, "Road layer", "Water layer"):
// overlays you can switch on and off.
//
//   roads             car-friendly: the base map's own roads (OpenStreetMap) and
//                     Forest Service roads suitable for a passenger car
//   rough roads       Forest Service high-clearance roads, plus OpenStreetMap
//                     dirt tracks outside national forests that have an MVUM
//   water             lakes, rivers and creeks from the base map (OpenStreetMap),
//                     drawn above the land colors
//
// Forest Service roads come from the Motor Vehicle Use Map (MVUM),
// in oregon.pmtiles (data/fetch.py). Seasonal ones are dotted, and drawn grey
// when today's date is outside their open dates.

// Land layers first (one per agency), then the overlays.
export const SWITCHES = [
  { id: "blm", name: "BLM land", key: "b", agency: "BLM" },
  { id: "usfs", name: "national forest", key: "f", agency: "USFS" },
  { id: "odf", name: "state forest", key: "s", agency: "ODF" },
  { id: "roads", name: "roads", key: "r" },
  { id: "rough", name: "rough roads", key: "h" },
  { id: "water", name: "water", key: "w" },
];
const DEFAULTS = { blm: true, usfs: true, odf: true, roads: true, rough: true, water: true };

/** Style filter: only the agencies whose land switch is on. */
export const landFilter = (on) =>
  ["in", ["get", "agency"], ["literal", SWITCHES.filter((s) => s.agency && on[s.id]).map((s) => s.agency)]];
const STORE = "paraje-layers";

export function loadSwitches() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}
export function saveSwitches(on) {
  try { localStorage.setItem(STORE, JSON.stringify(on)); } catch {}
}

// Bright enough to read on every base map, satellite included.
export const COLORS = {
  road: "#ff3eff", rough: "#cc6600", closed: "#aaaaaa",
  water: "#4da6ff", waterLine: "#1a75ff",
};

/** Day of the year, 1-365, with Feb 29 counted as Feb 28 (as data/fetch.py does). */
export function dayOfYear(date = new Date()) {
  const start = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const m = date.getMonth(), d = date.getDate();
  return start[m] + (m === 1 ? Math.min(d, 28) : d);
}

// ---- Open today -----------------------------------------------------------------

/** Style expression: today is within the open range a..b (which may wrap past New Year). */
const inRange = (a, b, today) => ["all", ["has", a], ["case",
  ["<=", ["get", a], ["get", b]],
  ["all", [">=", today, ["get", a]], ["<=", today, ["get", b]]],
  ["any", [">=", today, ["get", a]], ["<=", today, ["get", b]]],
]];
/** Style expression: a seasonal road that is closed today. */
const closedToday = (today) => ["all",
  ["==", ["get", "seasonal"], 1], ["has", "a1"],
  ["!", ["any", inRange("a1", "b1", today), inRange("a2", "b2", today)]],
];

/** The same test in JavaScript, for the panel. null when the dates are unknown. */
export function openToday(p, today = dayOfYear()) {
  if (!p.seasonal) return true;
  if (p.a1 == null) return null;
  const within = (a, b) => a != null && (a <= b ? today >= a && today <= b : today >= a || today <= b);
  return within(p.a1, p.b1) || within(p.a2, p.b2);
}

// ---- Style layers ---------------------------------------------------------------

const width = (z11, z14) => ["interpolate", ["linear"], ["zoom"], 11, z11, 14, z14, 17, z14 * 2];
const DOTS = [0.2, 2]; // with round caps, a row of dots
const ROUND = { "line-cap": "round", "line-join": "round" };

/** Lines, drawn above the base map's roads and below its labels. */
export function roadLines({ forests, basemap }) {
  const today = dayOfYear();
  const closed = closedToday(today);
  const isCar = ["==", ["get", "car"], 1];
  const seasonal = ["==", ["get", "seasonal"], 1];
  const mvum = (id, layer, filter, sw, paint, layout = {}, minzoom = 11) => ({
    id, type: "line", source: "land", "source-layer": layer, minzoom, filter,
    metadata: { switch: sw }, layout: { ...ROUND, ...layout }, paint,
  });
  const layers = [];

  // OpenStreetMap tracks outside the MVUM forests: the only rough roads on BLM land.
  if (basemap && forests) {
    layers.push({
      id: "osm-tracks", type: "line", source: "protomaps", "source-layer": "roads", minzoom: 11,
      filter: ["all", ["==", ["get", "kind_detail"], "track"], ["!", ["within", forests]]],
      metadata: { switch: "rough" }, layout: ROUND,
      paint: { "line-color": COLORS.rough, "line-width": width(0.8, 1.6), "line-opacity": 0.8 },
    });
  }

  layers.push(
    // Rough (high-clearance) Forest Service roads.
    mvum("mvum-rough", "roads", ["all", ["!", isCar], ["!", seasonal]], "rough",
      { "line-color": COLORS.rough, "line-width": width(1, 2.5) }),
    mvum("mvum-rough-seasonal", "roads", ["all", ["!", isCar], seasonal], "rough",
      { "line-color": ["case", closed, COLORS.closed, COLORS.rough], "line-width": width(1.6, 3.5), "line-dasharray": DOTS }),
    // Passenger-car Forest Service roads: plain road color, like the base map's roads.
    mvum("mvum-car", "roads", ["all", isCar, ["!", seasonal]], "roads",
      { "line-color": COLORS.road, "line-width": width(1.4, 3) }),
    mvum("mvum-car-seasonal", "roads", ["all", isCar, seasonal], "roads",
      { "line-color": ["case", closed, COLORS.closed, COLORS.road], "line-width": width(1.8, 3.5), "line-dasharray": DOTS }),
  );
  return layers;
}

/**
 * Water from the base map, above the land colors so lakes and creeks show
 * through them: lakes and reservoirs, rivers, and creeks (from about zoom 12;
 * OpenStreetMap doesn't say which creeks dry up in summer). Canals and ditches
 * are left out. Needs the Protomaps file.
 */
export function waterLayers({ basemap }) {
  if (!basemap) return [];
  const sw = { switch: "water" };
  return [
    {
      id: "water-fill", type: "fill", source: "protomaps", "source-layer": "water", metadata: sw,
      filter: ["all", ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]], ["==", ["get", "kind"], "water"],
        ["!", ["in", ["get", "kind_detail"], ["literal", ["canal", "ditch", "drain", "swimming_pool"]]]]],
      paint: { "fill-color": COLORS.water, "fill-opacity": 0.85, "fill-outline-color": COLORS.waterLine },
    },
    {
      id: "water-rivers", type: "line", source: "protomaps", "source-layer": "water", metadata: sw,
      filter: ["==", ["get", "kind"], "river"], layout: ROUND,
      paint: { "line-color": COLORS.waterLine, "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.8, 12, 2, 16, 4] },
    },
    {
      id: "water-creeks", type: "line", source: "protomaps", "source-layer": "water", metadata: sw,
      filter: ["==", ["get", "kind"], "stream"], layout: ROUND,
      paint: { "line-color": COLORS.waterLine, "line-width": ["interpolate", ["linear"], ["zoom"], 11, 0.6, 14, 1.4, 17, 2.5] },
    },
  ];
}

/** Road numbers along Forest Service roads, from zoom 13. */
export function roadLabels() {
  const label = (id, layer, filter, sw, color) => ({
    id, type: "symbol", source: "land", "source-layer": layer, minzoom: 13, filter,
    metadata: { switch: sw },
    layout: {
      "symbol-placement": "line", "text-field": ["get", "num"], "text-font": ["Noto Sans Regular"],
      "text-size": 10, "symbol-spacing": 300,
    },
    paint: { "text-color": color, "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
  });
  return [
    label("mvum-car-label", "roads", ["==", ["get", "car"], 1], "roads", "#333333"),
    label("mvum-rough-label", "roads", ["!=", ["get", "car"], 1], "rough", "#663300"),
  ];
}

/** Layers a tap can land on, topmost first. */
export const TAPPABLE = ["mvum-car-seasonal", "mvum-car",
  "mvum-rough-seasonal", "mvum-rough", "osm-tracks"];

// ---- The panel's road block -------------------------------------------------------

const ACCESS = {
  all: "Open to all vehicles, including ATVs, dirt bikes and other unlicensed off-highway vehicles.",
  hwy: "Highway-legal vehicles only: licensed and plated cars, trucks and motorcycles. No unlicensed ATVs or dirt bikes.",
  special: "Special designation: check the forest's motor vehicle use map for who may drive it.",
};

/**
 * What to say about a tapped road: { title, lines: [text], note }.
 * `feature` is a rendered feature from one of the TAPPABLE layers.
 */
export function describeRoad(feature) {
  const p = feature.properties;
  const named = (kind) => [kind, p.num, p.name && `· ${p.name}`].filter(Boolean).join(" ");
  if (feature.layer.id === "osm-tracks") {
    return {
      title: p.name ? `Track · ${p.name}` : "Dirt track",
      lines: ["A rough road from OpenStreetMap. Likely high clearance or 4WD."],
      note: "Not an official BLM route. It may cross private land or be closed.",
    };
  }
  const lines = [
    p.car ? "Suitable for a passenger car." : "High-clearance vehicles: not maintained for passenger cars.",
    ACCESS[p.access] ?? ACCESS.special,
  ];
  const open = openToday(p);
  if (!p.seasonal) lines.push("Open all year.");
  else lines.push(`Open ${p.dates ?? "part of the year"}${open === true ? " (open today)" : open === false ? " (closed today)" : ""}.`);
  if (p.surface) lines.push(`Surface: ${p.surface}.`);
  return {
    title: named("Road"),
    lines,
    note: "From the Forest Service's motor vehicle use map. Driving off designated roads isn't allowed, " +
      "though some forests let you drive a short way off the road to a campsite; their map says where.",
    closed: open === false,
  };
}

/** Forests with no motor vehicle use map online (see data/fetch.py, NO_MVUM). */
export const NO_MVUM_PLACES = /wallowa|malheur/i;
