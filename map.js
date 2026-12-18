// Rumbo: the map. Land polygons come from one static PMTiles file that the
// browser reads in small pieces (HTTP range requests), so panning and zooming
// never wait on a server, and lookups are answered from the tiles already
// loaded. See docs/DESIGN.md for the behaviour this implements.

import * as maplibregl from "./vendor/maplibre-gl.mjs";
import { AGENCIES, agencyName, landOrigin, placeName, RULES } from "./land.js";

const OREGON = [[-124.7, 41.9], [-116.4, 46.3]];
const PRECISE_ZOOM = 10; // below this, small parcels are simplified away
const SHARE_ZOOM = 13; // shared links open at least this close in
const phone = window.matchMedia("(max-width: 600px)");

// ---- Map -------------------------------------------------------------------

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

const usgs = (service) => ({
  type: "raster",
  tiles: [`https://basemap.nationalmap.gov/arcgis/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`],
  tileSize: 256,
  maxzoom: 16,
  attribution: '<a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS The National Map</a>',
});

/** ["match", ["get", "agency"], "BLM", c1, "USFS", c2, ..., fallback] */
const byAgency = (key) => [
  "match", ["get", "agency"],
  ...Object.entries(AGENCIES).flatMap(([code, a]) => [code, a[key]]),
  "#888888",
];

const map = new maplibregl.Map({
  container: "map",
  bounds: OREGON,
  maxBounds: [[-130, 39], [-110, 49]],
  hash: "map",
  attributionControl: { compact: true },
  style: {
    version: 8,
    sources: {
      topo: usgs("USGSTopo"),
      sat: usgs("USGSImageryOnly"),
      land: { type: "vector", url: "pmtiles://" + new URL("oregon.pmtiles", location.href).href },
    },
    layers: [
      { id: "topo", type: "raster", source: "topo" },
      { id: "sat", type: "raster", source: "sat", layout: { visibility: "none" } },
      {
        id: "land-fill",
        type: "fill",
        source: "land",
        "source-layer": "land",
        paint: {
          "fill-antialias": false, // otherwise seams show between adjacent parcels
          "fill-color": byAgency("color"),
          "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 12, 0.35],
        },
      },
      {
        id: "land-line",
        type: "line",
        source: "land",
        "source-layer": "land",
        minzoom: PRECISE_ZOOM,
        paint: { "line-color": byAgency("line"), "line-width": 1 },
      },
    ],
  },
});
window.__map = map; // handy from the devtools console, and used by tests

map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: true,
});
map.addControl(geolocate, "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-left");

// Phones: the map sits between the top bar and the collapsed sheet.
const root = document.documentElement;
const topbar = document.getElementById("topbar");
const sheet = document.getElementById("sheet");
function layout() {
  root.style.setProperty("--topbar-h", topbar.offsetHeight + "px");
  if (!sheet.classList.contains("open")) root.style.setProperty("--sheet-h", sheet.offsetHeight + "px");
}
new ResizeObserver(() => map.resize()).observe(document.getElementById("map"));
new ResizeObserver(layout).observe(sheet);
window.addEventListener("resize", layout);

/** Run fn once the map has finished moving and loading tiles. */
function whenIdle(fn) {
  if (!map.isMoving() && map.loaded() && map.areTilesLoaded()) fn();
  else map.once("idle", fn);
}

// ---- Header: base map, locate, about ----------------------------------------

function setBase(which) {
  map.setLayoutProperty("topo", "visibility", which === "topo" ? "visible" : "none");
  map.setLayoutProperty("sat", "visibility", which === "sat" ? "visible" : "none");
  document.getElementById("base-topo").setAttribute("aria-pressed", which === "topo");
  document.getElementById("base-sat").setAttribute("aria-pressed", which === "sat");
}
document.getElementById("base-topo").addEventListener("click", () => setBase("topo"));
document.getElementById("base-sat").addEventListener("click", () => setBase("sat"));
document.getElementById("locate").addEventListener("click", () => geolocate.trigger());

document.getElementById("about-link").addEventListener("click", (e) => {
  e.preventDefault(); // keep the map position in the URL hash
  if (phone.matches) document.body.classList.add("about-open");
  else document.getElementById("about").scrollIntoView({ behavior: "smooth" });
});
document.getElementById("about-close").addEventListener("click", () =>
  document.body.classList.remove("about-open"));

fetch("data.json").then((r) => r.json()).then(({ built }) => {
  const date = new Date(built + "T12:00:00Z").toLocaleDateString("en-US",
    { month: "short", day: "numeric", year: "numeric" });
  document.getElementById("data-date").textContent = `Land data from ${date}.`;
}).catch(() => {});

// ---- Lookups -----------------------------------------------------------------

/** Land under a point, from the rendered tiles. undefined if the point is off screen. */
function landAt(lngLat) {
  if (!map.getBounds().contains(lngLat)) return undefined;
  const hit = map.queryRenderedFeatures(map.project(lngLat), { layers: ["land-fill"] })[0];
  return hit ? hit.properties : null;
}

/** True if land within `meters` of the point differs from the land at the point. */
function nearBoundary(lngLat, meters, here) {
  const dLat = meters / 111320;
  const dLng = dLat / Math.cos((lngLat.lat * Math.PI) / 180);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * 2 * Math.PI;
    const there = landAt({ lng: lngLat.lng + dLng * Math.cos(a), lat: lngLat.lat + dLat * Math.sin(a) });
    if (there !== undefined && (there?.agency ?? null) !== (here?.agency ?? null)) return true;
  }
  return false;
}

// ---- State: following GPS, or looking at a tapped/shared spot ------------------

let following = false; // the sheet tracks GPS
let lastGps = null; // { lng, lat, accuracy }
const marker = new maplibregl.Marker({ color: "red" });

function showTapped(lngLat) {
  following = false;
  marker.setLngLat(lngLat).addTo(map);
  setPin(lngLat);
  render({ kind: "tap", lngLat, props: landAt(lngLat) });
}

function showGps() {
  if (!lastGps) return;
  const lngLat = { lng: lastGps.lng, lat: lastGps.lat };
  const props = landAt(lngLat);
  if (props === undefined) return render({ kind: "gps", lngLat, offscreen: true });
  render({
    kind: "gps", lngLat, props,
    accuracy: lastGps.accuracy,
    boundary: nearBoundary(lngLat, Math.max(lastGps.accuracy, 10), props),
  });
}

map.on("click", (e) => showTapped(e.lngLat));
map.on("mouseenter", "land-fill", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "land-fill", () => (map.getCanvas().style.cursor = ""));

geolocate.on("trackuserlocationstart", () => {
  following = true;
  marker.remove();
  setPin(null);
});
geolocate.on("geolocate", (e) => {
  lastGps = { lng: e.coords.longitude, lat: e.coords.latitude, accuracy: e.coords.accuracy };
  if (following) whenIdle(showGps);
});
geolocate.on("error", (e) => {
  following = false;
  render({ kind: "error", message: e.code === 1
    ? "Location permission was denied. Allow it in your browser settings to check where you are."
    : "Couldn't get your location. Try again in the open, away from tall trees and canyon walls." });
});

function backToMe() {
  following = true;
  marker.remove();
  setPin(null);
  if (!lastGps) return geolocate.trigger();
  map.easeTo({ center: [lastGps.lng, lastGps.lat], zoom: Math.max(map.getZoom(), 13) });
  whenIdle(showGps);
}

// ---- Share links: the URL hash carries the pin ---------------------------------

function hashParams() {
  return new URLSearchParams(location.hash.slice(1));
}
function setPin(lngLat) {
  const params = hashParams();
  shownPin = lngLat ? `${lngLat.lat.toFixed(5)},${lngLat.lng.toFixed(5)}` : null;
  if (shownPin) params.set("pin", shownPin);
  else params.delete("pin");
  history.replaceState(history.state, "", "#" + decodeURIComponent(params.toString()));
}
function shareUrl(lngLat) {
  const lat = lngLat.lat.toFixed(5), lng = lngLat.lng.toFixed(5);
  const z = Math.max(SHARE_ZOOM, Math.round(map.getZoom()));
  return `${location.origin}${location.pathname}#map=${z}/${lat}/${lng}&pin=${lat},${lng}`;
}

// A shared link opens on its pin, whether it loads fresh or is pasted into an
// open tab (which only changes the hash).
let shownPin = null;
function openPin() {
  const raw = hashParams().get("pin");
  const pin = raw?.split(",").map(Number);
  if (!pin || pin.length !== 2 || pin.some(isNaN) || raw === shownPin) return;
  shownPin = raw;
  const lngLat = { lat: pin[0], lng: pin[1] };
  if (!map.getBounds().contains(lngLat)) map.jumpTo({ center: lngLat, zoom: SHARE_ZOOM });
  whenIdle(() => showTapped(lngLat));
}
map.once("load", openPin);
window.addEventListener("hashchange", () => whenIdle(openPin));

// ---- The panel ------------------------------------------------------------------

/** Tiny DOM builder: el("p", {class: "x"}, "text", childNode, ...). Text is never parsed as HTML. */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) if (c != null && c !== false) node.append(c);
  return node;
}
const link = (text, href) => el("a", { href, target: "_blank", rel: "noopener" }, text);
const pieces = (list) => list.map((p) => (Array.isArray(p) ? link(...p) : p));
function action(text, onClick) {
  const b = el("button", { type: "button", class: "link" }, text);
  b.addEventListener("click", onClick);
  return b;
}

function legend() {
  return Object.values(AGENCIES).flatMap((a) =>
    [el("span", { class: "swatch", style: `background:${a.color}` }), a.short, " "]);
}
document.querySelector(".legend").append(...legend());

const panel = document.getElementById("panel");

function render(spot) {
  const summary = [], details = [];

  if (spot.kind === "idle") {
    summary.push(el("p", {}, phone.matches
      ? "Tap the map to look up a spot, or ⌖ to check where you are."
      : "Click the map to look up a spot."));
    if (phone.matches) summary.push(el("p", { class: "small" }, ...legend()));
  } else if (spot.kind === "error") {
    summary.push(el("p", { class: "warn" }, spot.message));
  } else if (spot.offscreen) {
    summary.push(el("h2", {}, "Your location is off screen"),
      el("p", {}, action("↩ back to my location", backToMe)));
  } else {
    const { lngLat, props } = spot;
    const gps = spot.kind === "gps";
    const short = props ? AGENCIES[props.agency]?.short ?? agencyName(props.agency) : null;
    const title = props
      ? (gps ? `You're on ${short.toLowerCase().replace("blm", "BLM")}` : agencyName(props.agency))
      : (gps ? "You're not on public camping land" : "Not BLM, national forest or state forest land");
    const coords = `${lngLat.lat.toFixed(5)}, ${lngLat.lng.toFixed(5)}`;
    const toggle = action(sheet.classList.contains("open") ? "less ▴" : "more ▾", () => {
      sheet.classList.toggle("open");
      toggle.textContent = sheet.classList.contains("open") ? "less ▴" : "more ▾";
    });
    toggle.classList.add("toggle", "small", "arial");

    summary.push(
      el("div", { class: "summary" }, el("h2", {}, title), toggle),
      el("p", { class: "small" },
        el("span", { class: "coords" }, coords),
        gps ? ` ±${Math.round(spot.accuracy)} m` : null,
        props ? ` · ${placeName(props.agency, props.place)}` : null),
    );
    if (spot.boundary) {
      summary.push(el("p", { class: "warn small" },
        "You're close to a land boundary. GPS can't be sure which side you're on, so check for signs."));
    }
    if (!gps && lastGps) summary.push(el("p", { class: "small" }, action("↩ back to my location", backToMe)));
    if (map.getZoom() < PRECISE_ZOOM) {
      summary.push(el("p", { class: "small gray" },
        "Zoomed out, small parcels are simplified. Zoom in for an exact answer."));
    }

    const copy = action("copy coords", () =>
      navigator.clipboard?.writeText(coords).then(() => (copy.textContent = "copied")));
    const share = action("share link", () => {
      const url = shareUrl(lngLat);
      if (navigator.share && phone.matches) navigator.share({ title: "Rumbo", url }).catch(() => {});
      else navigator.clipboard?.writeText(url).then(() => (share.textContent = "link copied"));
    });
    const tools = el("p", { class: "small arial" },
      link("open in Google Maps", `https://www.google.com/maps/search/?api=1&query=${lngLat.lat},${lngLat.lng}`),
      " · ", copy, " · ", share);

    if (props) {
      details.push(el("p", {}, el("b", {}, "Land origin: "), landOrigin(props.agency, props.origin)), tools);
      const rules = RULES[props.agency];
      if (rules) {
        details.push(
          el("h3", {}, rules.title),
          el("ul", {}, ...rules.items.map((item) => el("li", {}, ...pieces(item)))),
          rules.note && el("p", { class: "small" }, ...pieces(rules.note)),
          el("p", { class: "caveat small" }, rules.caveat),
        );
      }
    } else {
      details.push(
        el("p", {}, "Probably private, tribal, or another agency's land. Don't camp here without permission."),
        tools);
    }
  }

  panel.replaceChildren(...summary, el("div", { class: "details" }, ...details));
  layout();
}

render({ kind: "idle" });
