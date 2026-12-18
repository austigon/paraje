// Base maps: four looks in one style, switched by turning layer groups on and
// off, so switching is instant and the map never moves or reloads.
//
//   1 Satellite     USGS imagery (the default)
//   2 Topographic   Protomaps light + soft hillshade
//   3 Dark gray     Protomaps dark
//   4 Shaded relief hillshade, with roads and labels on top
//
// The Protomaps looks come from basemap.pmtiles (Oregon, OpenStreetMap data,
// built by data/build.sh). Hillshade is drawn by MapLibre from open elevation
// tiles; USGS's own shaded-relief tiles are missing zooms 9-11 over Oregon.
// Land colors sit above the base fills and below roads, water and labels, so
// those stay readable.
//
// Switching: a layers button on the map (with live thumbnails of the current
// spot), keys 1-4, switches for land, roads and water, and hold to see the
// satellite image alone (the eye button, or hold Space).

import * as maplibregl from "./vendor/maplibre-gl.mjs";
import { AGENCIES } from "./land.js";
import { getHashParam, setHashParam } from "./hash.js";
import { COLORS, SWITCHES, landFilter, roadLabels, roadLines, saveSwitches, waterLayers } from "./roads.js";

// In key order; the first is the default for new visitors.
export const BASES = [
  { id: "sat", name: "Satellite", groups: ["sat"], vector: false },
  { id: "topo", name: "Topographic", groups: ["light-base", "hill-soft", "light-top"], vector: true },
  { id: "dark", name: "Dark gray", groups: ["dark-base", "dark-top"], vector: true },
  { id: "relief", name: "Shaded relief", groups: ["hill-full", "light-top"], vector: false },
];
const FLAVORS = { light: "light", dark: "dark" };
// Base map layers that would compete with the land colors or add clutter.
const HIDDEN = new Set(["landcover", "landuse_park", "landuse_urban_green", "pois", "address_label"]);
// Protomaps layers below this one are base fills; the land colors go above them.
const FIRST_TOP_LAYER = "roads_runway";
// From this one up, Protomaps layers are labels; the road overlays go below them.
const FIRST_LABEL_LAYER = "water_waterway_label";
// The base map's car roads, which the "roads" switch turns on and off: every
// roads_* layer except runways, piers, rail and paths/tracks ("other").
const isRoadLayer = (id) => /^roads_/.test(id) && !/runway|taxiway|pier|rail|other/.test(id);
// Road lines (not their casings) take the road layer's color, so roads read
// the same on every base map.
const isRoadFill = (layer) => layer.type === "line" && isRoadLayer(layer.id.split(":").pop()) && !/casing/.test(layer.id);

const ASSETS = "https://protomaps.github.io/basemaps-assets";
const usgs = (service) => ({
  type: "raster",
  tiles: [`https://basemap.nationalmap.gov/arcgis/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`],
  tileSize: 256,
  maxzoom: 16,
  attribution: '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS The National Map</a>',
});
// Open elevation tiles (AWS Open Data, mostly USGS 3DEP in the US).
const ELEVATION = {
  type: "raster-dem",
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  encoding: "terrarium",
  tileSize: 256,
  maxzoom: 15,
  attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Elevation: Mapzen, USGS</a>',
};

/** ["match", ["get", "agency"], "BLM", c1, "USFS", c2, ..., fallback] */
const byAgency = (key) => [
  "match", ["get", "agency"],
  ...Object.entries(AGENCIES).flatMap(([code, a]) => [code, a[key]]),
  "#888888",
];

/** Point a layer's icon at one sprite sheet among several ("dark:US:I-2char"). */
function prefixIcons(layer, sprite) {
  const icon = layer.layout?.["icon-image"];
  if (icon != null) layer.layout["icon-image"] = prefixIcon(icon, `${sprite}:`);
}

/**
 * Prefix every icon name an expression can produce. Zoom-based "step" and
 * "interpolate" must stay at the top of the expression, so prefix their
 * outputs instead of wrapping them; same for match/case outputs.
 */
function prefixIcon(expr, prefix) {
  if (typeof expr === "string") return expr ? prefix + expr : expr;
  if (!Array.isArray(expr)) return expr;
  const [op, ...args] = expr;
  const outputsAt = {
    step: (i) => i >= 1 && i % 2 === 1, // input, out0, stop1, out1, ...
    match: (i) => i >= 2 && (i % 2 === 0 || i === args.length - 1), // input, label, out, ..., fallback
    case: (i) => i % 2 === 1 || i === args.length - 1, // cond, out, ..., fallback
  }[op];
  if (outputsAt) return [op, ...args.map((a, i) => (outputsAt(i) ? prefixIcon(a, prefix) : a))];
  return ["concat", prefix, expr];
}

function landLayers(switches) {
  return [
    {
      id: "land-fill",
      type: "fill",
      source: "land",
      "source-layer": "land",
      filter: landFilter(switches),
      paint: {
        "fill-antialias": false, // otherwise seams show between adjacent parcels
        "fill-color": byAgency("color"),
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.55, 12, 0.4],
      },
    },
    {
      // Invisible and unfiltered: taps and GPS look land up here, so the answer
      // is right even with a land layer switched off.
      id: "land-query",
      type: "fill",
      source: "land",
      "source-layer": "land",
      paint: { "fill-opacity": 0 },
    },
    {
      // Outlines only where the agency changes, from the merged "edges" layer.
      id: "land-edge",
      type: "line",
      source: "land",
      "source-layer": "edges",
      minzoom: 8,
      filter: landFilter(switches),
      paint: {
        "line-color": byAgency("line"),
        "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 14, 1.5],
      },
    },
  ];
}

/**
 * Whether a layer shows, given its group (base map) and switch (road and water
 * layers). A switch of "!water" means "only while the water switch is off".
 */
const switchAllows = (sw, switches) => !sw || (sw.startsWith("!") ? !switches[sw.slice(1)] : Boolean(switches[sw]));
const isVisible = (meta, groups, switches) =>
  (!meta?.group || groups.has(meta.group)) && switchAllows(meta?.switch, switches);
// The base map's own water, which the water layer (roads.js) replaces while
// it's on; otherwise the base map's water would cover it.
const BASE_WATER = new Set(["water", "water_stream", "water_river"]);

/**
 * The full style, with `baseId` visible. `basemapUrl` null means no Protomaps
 * file. `switches` says which road layers are on; `forests` is the national
 * forest boundary GeoJSON (forests.json), or null.
 */
export function buildStyle({ landUrl, basemapUrl, baseId, switches = {}, forests = null }) {
  const groups = new Set(BASES.find((b) => b.id === baseId).groups);
  const tag = (layer, group) => {
    const metadata = { ...layer.metadata, group };
    const baseId = layer.id.split(":").pop();
    if (isRoadLayer(baseId)) metadata.switch = "roads";
    if (layer.id.includes(":") && BASE_WATER.has(baseId)) metadata.switch = "!water";
    return { ...layer, metadata, layout: { ...layer.layout, visibility: isVisible(metadata, groups, switches) ? "visible" : "none" } };
  };
  const show = (layer) => ({ ...layer, layout: { ...layer.layout, visibility: isVisible(layer.metadata, groups, switches) ? "visible" : "none" } });

  const bottom = [
    tag({
      id: "hill-full", type: "hillshade", source: "elevation",
      paint: {
        "hillshade-exaggeration": 0.6,
        "hillshade-shadow-color": "#5c5c5c",
        "hillshade-highlight-color": "#ffffff",
        "hillshade-accent-color": "#7a7a7a",
      },
    }, "hill-full"),
    tag({ id: "sat", type: "raster", source: "sat" }, "sat"),
  ];
  const middle = [];
  const topLines = [];
  const labels = [];
  if (basemapUrl) {
    for (const [group, flavor] of Object.entries(FLAVORS)) {
      const layers = basemaps.layers("protomaps", basemaps.namedFlavor(flavor), { lang: "en" });
      const split = layers.findIndex((l) => l.id === FIRST_TOP_LAYER);
      const labelsFrom = layers.findIndex((l) => l.id === FIRST_LABEL_LAYER);
      layers.forEach((l, i) => {
        if (HIDDEN.has(l.id)) return;
        const layer = structuredClone(l);
        layer.id = `${group}:${l.id}`;
        prefixIcons(layer, flavor);
        // Dirt tracks are drawn by the rough-roads layer instead (roads.js), and
        // only outside forests whose road map says which are open.
        if (/_other/.test(l.id) && Array.isArray(layer.filter) && layer.filter[0] === "all") {
          layer.filter = [...layer.filter, ["!=", "kind_detail", "track"]];
        }
        // Roads are plain magenta: no casings (the thin dark or light edges).
        if (isRoadLayer(l.id) && /casing/.test(l.id)) return;
        if (isRoadFill(layer)) layer.paint = { ...layer.paint, "line-color": COLORS.road };
        // Water names: white with a dark blue edge, readable on the water layer's blue.
        if (/^water_(label|waterway_label)/.test(l.id)) {
          layer.paint = { ...layer.paint, "text-color": "#ffffff", "text-halo-color": "#174a87", "text-halo-width": 1.5 };
        }
        const tagged = tag(layer, `${group}-${i < split ? "base" : "top"}`);
        (i < split ? middle : i < labelsFrom ? topLines : labels).push(tagged);
        // Satellite has no roads of its own: it borrows the light map's roads
        // (and their names and shields) while the roads switch is on.
        if (flavor === "light" && i >= split && isRoadLayer(l.id)) {
          const sat = tag({ ...structuredClone(layer), id: `sat:${l.id}` }, "sat");
          (i < labelsFrom ? topLines : labels).push(sat);
        }
      });
    }
  }
  middle.push(tag({
    id: "hill-soft", type: "hillshade", source: "elevation",
    paint: {
      "hillshade-exaggeration": 0.35,
      "hillshade-shadow-color": "rgba(0, 0, 0, 0.35)",
      "hillshade-highlight-color": "rgba(255, 255, 255, 0.25)",
      "hillshade-accent-color": "rgba(0, 0, 0, 0.15)",
    },
  }, "hill-soft"));

  const sources = {
    elevation: ELEVATION,
    sat: usgs("USGSImageryOnly"),
    land: { type: "vector", url: "pmtiles://" + landUrl },
  };
  if (basemapUrl) {
    sources.protomaps = {
      type: "vector",
      url: "pmtiles://" + basemapUrl,
      attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
    };
  }

  return {
    version: 8,
    glyphs: `${ASSETS}/fonts/{fontstack}/{range}.pbf`,
    sprite: Object.values(FLAVORS).map((f) => ({ id: f, url: `${ASSETS}/sprites/v4/${f}` })),
    sources,
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#ffffff" } },
      ...bottom, ...middle, ...landLayers(switches), ...waterLayers({ basemap: Boolean(basemapUrl) }).map(show), ...topLines,
      ...roadLines({ forests, basemap: Boolean(basemapUrl) }).map(show),
      ...labels, ...roadLabels().map(show),
    ],
  };
}

/**
 * Show one base map and the switched-on layers, and suit the land colors to the
 * base. Every layer is set, so this also undoes a satellite peek.
 */
export function applyBase(map, baseId, switches = {}) {
  const groups = new Set(BASES.find((b) => b.id === baseId).groups);
  for (const layer of map.getStyle().layers) {
    map.setLayoutProperty(layer.id, "visibility", isVisible(layer.metadata, groups, switches) ? "visible" : "none");
  }
  map.setFilter("land-fill", landFilter(switches));
  map.setFilter("land-edge", landFilter(switches));
  const onDark = baseId === "dark" || baseId === "sat";
  map.setPaintProperty("land-edge", "line-color", onDark ? byAgency("color") : byAgency("line"));
  map.setPaintProperty("land-fill", "fill-opacity", baseId === "sat"
    ? ["interpolate", ["linear"], ["zoom"], 5, 0.5, 12, 0.3]
    : ["interpolate", ["linear"], ["zoom"], 5, 0.55, 12, 0.4]);
}

/**
 * Wire up base map switching on `map`: the layers control, keys 1-4 and
 * hold-to-peek. `available` lists the base ids that can be shown.
 */
export function setupBaseSwitching(map, { styleOptions, available, initial }) {
  let current = initial;
  let peeking = null; // true while holding to see the satellite image alone
  const switches = styleOptions.switches; // shared with the thumbnails' styles

  function show(id, { remember = true } = {}) {
    if (!available.includes(id)) return;
    if (!peeking) applyBase(map, id, switches); // a peek shows it when it ends
    if (remember) {
      current = id;
      setHashParam("base", id === BASES[0].id ? null : id);
    }
    control.update(remember ? id : current, peeking);
  }

  // ---- Peek: hold to see the satellite image alone, with nothing on top ----
  function peekStart() {
    if (peeking) return;
    peeking = true;
    for (const layer of map.getStyle().layers) {
      map.setLayoutProperty(layer.id, "visibility", layer.id === "sat" || layer.id === "background" ? "visible" : "none");
    }
    document.body.classList.add("peeking"); // hides the tapped pin too
    control.update(current, peeking);
  }
  function peekEnd() {
    if (!peeking) return;
    peeking = null;
    document.body.classList.remove("peeking");
    show(current);
  }

  // ---- Road layer switches ----------------------------------------------------
  function flip(id, on = !switches[id]) {
    switches[id] = on;
    saveSwitches(switches);
    if (!peeking) applyBase(map, current, switches); // a peek shows the change when it ends
    control.update(current, peeking);
  }

  // ---- The control: a layers button and a peek button --------------------
  const control = new BaseControl({ map, styleOptions, available, onPick: (id) => show(id), onFlip: flip, peekStart, peekEnd });
  map.addControl(control, "top-right");

  // ---- Keyboard: 1-4 switch, hold Space to peek -----------------------------
  const typing = (e) => e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  document.addEventListener("keydown", (e) => {
    if (typing(e)) return;
    const n = Number(e.key);
    const sw = SWITCHES.find((s) => s.key === e.key.toLowerCase());
    if (n >= 1 && n <= BASES.length) show(BASES[n - 1].id);
    else if (sw) flip(sw.id);
    else if (e.key === " " && !e.repeat) { e.preventDefault(); peekStart(); }
    else if (e.key === "Escape") control.close();
  });
  document.addEventListener("keyup", (e) => { if (e.key === " ") peekEnd(); });
  window.addEventListener("blur", peekEnd);

  show(current);
  return { show, flip, get current() { return current; } };
}

/** Pick the starting base: the URL's, else the first available. */
export function initialBase(available) {
  const fromUrl = getHashParam("base");
  return available.includes(fromUrl) ? fromUrl : available[0];
}

// ---- Layers control ---------------------------------------------------------

const ICON_LAYERS = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M10 3 2 7l8 4 8-4-8-4Zm-6.2 7.1L2 11l8 4 8-4-1.8-.9L10 13.2 3.8 10.1Zm0 4L2 15l8 4 8-4-1.8-.9L10 17.2 3.8 14.1Z" fill="currentColor"/></svg>';
const ICON_PEEK = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M10 5C5.5 5 2.3 8.1 1 10c1.3 1.9 4.5 5 9 5s7.7-3.1 9-5c-1.3-1.9-4.5-5-9-5Zm0 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6Z" fill="currentColor"/></svg>';

class BaseControl {
  constructor({ map, styleOptions, available, onPick, onFlip, peekStart, peekEnd }) {
    Object.assign(this, { map, styleOptions, available, onPick, onFlip, peekStart, peekEnd });
    this.minis = [];
  }

  onAdd() {
    const group = document.createElement("div");
    group.className = "maplibregl-ctrl maplibregl-ctrl-group base-ctrl";

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.title = `Base maps and roads (keys 1–${BASES.length}, ${SWITCHES.map((s) => s.key.toUpperCase()).join(" ")})`;
    this.button.setAttribute("aria-label", "Base maps and roads");
    this.button.setAttribute("aria-expanded", "false");
    this.button.innerHTML = ICON_LAYERS;
    this.button.addEventListener("click", () => (this.panel ? this.close() : this.open()));

    const peek = document.createElement("button");
    peek.type = "button";
    peek.title = "Hold to see the satellite image alone (or hold Space)";
    peek.setAttribute("aria-label", "Hold to see the satellite image alone");
    peek.innerHTML = ICON_PEEK;
    peek.addEventListener("pointerdown", (e) => { e.preventDefault(); peek.setPointerCapture(e.pointerId); this.peekStart(); });
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) peek.addEventListener(ev, () => this.peekEnd());
    peek.addEventListener("contextmenu", (e) => e.preventDefault()); // long-press on phones
    this.peekButton = peek;

    group.append(this.button, peek);
    this.container = group;
    return group;
  }

  onRemove() {
    this.close();
    this.container.remove();
  }

  update(shownId, peeking) {
    this.shown = shownId;
    this.peekButton?.setAttribute("aria-pressed", peeking ? "true" : "false");
    this.panel?.querySelectorAll("[data-base]").forEach((row) =>
      row.setAttribute("aria-pressed", row.dataset.base === shownId ? "true" : "false"));
    this.panel?.querySelectorAll("[data-switch]").forEach((box) =>
      (box.checked = Boolean(this.styleOptions.switches[box.dataset.switch])));
  }

  open() {
    const panel = document.createElement("div");
    panel.className = "base-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Base maps");

    BASES.forEach((base, i) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "base-row";
      row.dataset.base = base.id;
      const ok = this.available.includes(base.id);
      row.disabled = !ok;
      const thumb = document.createElement("div");
      thumb.className = "base-thumb";
      const label = document.createElement("span");
      label.textContent = base.name + (ok ? "" : " (not built)");
      const key = document.createElement("kbd");
      key.textContent = String(i + 1);
      row.append(thumb, label, key);
      row.addEventListener("click", () => this.onPick(base.id));
      panel.append(row);
      if (ok) this.minis.push(this.miniMap(thumb, base.id));
    });

    // Road layers: checkboxes with their keys.
    const roads = document.createElement("div");
    roads.className = "switch-rows";
    for (const sw of SWITCHES) {
      const row = document.createElement("label");
      row.className = "switch-row";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.switch = sw.id;
      box.addEventListener("change", () => this.onFlip(sw.id, box.checked));
      const name = document.createElement("span");
      name.textContent = sw.name;
      if (sw.agency) {
        const swatch = document.createElement("i");
        swatch.className = "swatch";
        swatch.style.background = AGENCIES[sw.agency].color;
        name.prepend(swatch);
      }
      const key = document.createElement("kbd");
      key.textContent = sw.key.toUpperCase();
      row.append(box, name, key);
      roads.append(row);
    }
    panel.append(roads);

    this.map.getContainer().append(panel);
    this.panel = panel;
    this.button.setAttribute("aria-expanded", "true");
    this.update(this.shown, false);

    // Keep thumbnails on the same spot as the main map.
    this.sync = () => {
      const view = { center: this.map.getCenter(), zoom: Math.max(this.map.getZoom() - 1, 0) };
      for (const m of this.minis) m.jumpTo(view);
    };
    this.map.on("move", this.sync);
    this.outside = (e) => { if (!panel.contains(e.target) && !this.container.contains(e.target)) this.close(); };
    document.addEventListener("pointerdown", this.outside);
  }

  close() {
    if (!this.panel) return;
    this.map.off("move", this.sync);
    document.removeEventListener("pointerdown", this.outside);
    for (const m of this.minis) m.remove();
    this.minis = [];
    this.panel.remove();
    this.panel = null;
    this.button.setAttribute("aria-expanded", "false");
  }

  miniMap(container, baseId) {
    const mini = new maplibregl.Map({
      container,
      style: buildStyle({ ...this.styleOptions, baseId }),
      center: this.map.getCenter(),
      zoom: Math.max(this.map.getZoom() - 1, 0),
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
    });
    mini.once("load", () => applyBase(mini, baseId));
    return mini;
  }
}
