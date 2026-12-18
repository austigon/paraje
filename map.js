// Paraje: the map. Land polygons come from one static PMTiles file that the
// browser reads in small pieces (HTTP range requests), so panning and zooming
// never wait on a server, and lookups are answered from the tiles already
// loaded. See docs/DESIGN.md for the behaviour this implements.

import * as maplibregl from "./vendor/maplibre-gl.mjs";
import { AGENCIES, agencyName, landOrigin, RULES } from "./land.js";
import { BASES, buildStyle, initialBase, setupBaseSwitching } from "./basemaps.js";
import { getHashParam, setHashParam } from "./hash.js";
import { prepareOffline, setupOfflineUI } from "./offline.js";
import { COLORS, NO_MVUM_PLACES, TAPPABLE, describeRoad, loadSwitches } from "./roads.js";

const OREGON = [[-124.7, 41.9], [-116.4, 46.3]];
const PRECISE_ZOOM = 10; // below this, small parcels are simplified away
const SHARE_ZOOM = 13; // shared links open at least this close in
const phone = window.matchMedia("(max-width: 600px)");

// ---- Map -------------------------------------------------------------------

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

// Base map: our Oregon cut of Protomaps, unless ?basemap=URL overrides it.
// Without the file, only the USGS base maps (relief, satellite) are offered.
// data.json (written by data/build.sh) says when the data was built, whether
// the base map file exists, and how big the files are.
// forests.json: national forest boundaries, for hiding OpenStreetMap tracks
// where the Forest Service's own road map applies (roads.js).
const [meta, offline, forests] = await Promise.all([
  fetch("data.json").then((r) => r.json()).catch(() => ({})),
  prepareOffline(),
  fetch("forests.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
]);
// Offline with no saved data.json: fall back on what the saved packs say.
meta.built ??= offline.packs.land.saved?.version.slice(0, 10);
meta.basemap ??= offline.packs.basemap.saved?.version ?? false;
// Saved for offline: read the map from the saved copies (see offline.js).
const landUrl = offline.landUrl ?? new URL("oregon.pmtiles", location.href).href;
const override = new URLSearchParams(location.search).get("basemap");
const basemapUrl = override ? new URL(override, location.href).href
  : offline.basemapUrl ?? new URL("basemap.pmtiles", location.href).href;
const haveBasemap = Boolean(override || meta.basemap || offline.basemapUrl);
const styleOptions = { landUrl, basemapUrl: haveBasemap ? basemapUrl : null, forests, switches: loadSwitches() };
const available = BASES.filter((b) => haveBasemap || !b.vector).map((b) => b.id);
// Start on the URL's base map, else satellite (the first).
const startBase = initialBase(available);
const lightOff = () => document.documentElement.dataset.light === "off";

const map = new maplibregl.Map({
  container: "map",
  bounds: OREGON,
  maxBounds: [[-130, 39], [-110, 49]],
  hash: "map",
  attributionControl: { compact: true },
  style: buildStyle({ ...styleOptions, baseId: startBase }),
});
window.__map = map; // handy from the devtools console, and used by tests

map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: true,
});
map.addControl(geolocate, "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-left");
let bases = null; // base map switcher, once the map has loaded
map.once("load", () => { bases = setupBaseSwitching(map, { styleOptions, available, initial: startBase }); });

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

// ---- Header: light on/off, about ---------------------------------------------

// "light off" darkens the page and switches the map to dark gray; "light on"
// switches it to topographic. Satellite is left as it is either way.
const lightToggle = document.getElementById("light-toggle");
const labelLight = () => (lightToggle.textContent = lightOff() ? "light on" : "light off");
labelLight();
lightToggle.addEventListener("click", () => {
  root.dataset.light = lightOff() ? "" : "off";
  try { localStorage.setItem("paraje-light", root.dataset.light); } catch {}
  labelLight();
  if (!bases) return;
  if (bases.current === "sat") return;
  const target = lightOff() ? "dark" : "topo";
  if (available.includes(target)) bases.show(target);
});

document.getElementById("about-link").addEventListener("click", (e) => {
  e.preventDefault(); // keep the map position in the URL hash
  if (phone.matches) document.body.classList.add("about-open");
  else {
    document.getElementById("about-text").open = true;
    document.getElementById("about").scrollIntoView({ behavior: "smooth" });
  }
});
document.getElementById("about-close").addEventListener("click", () =>
  document.body.classList.remove("about-open"));


const formatDate = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US",
  { month: "short", day: "numeric", year: "numeric" });
// The date line under the panel, which also says when offline land data is
// missing or unreadable, so a blank map has an explanation.
let packError = null;
function showDataDate() {
  const line = document.getElementById("data-date");
  const saved = styleOptions.landUrl.includes("?pack=") && offline.packs.land.saved;
  const built = saved ? saved.version.slice(0, 10) : meta.built;
  line.classList.remove("warn");
  if (packError) {
    line.classList.add("warn");
    line.textContent = `The saved map couldn't be read (${packError}).`;
  } else if (!saved && !navigator.onLine) {
    line.classList.add("warn");
    line.textContent = "You're offline and the map isn't saved in this app, so land can't be shown. " +
      "Save it from \"offline\" when you have signal.";
  } else if (built) {
    line.textContent = `${saved ? "Offline land data" : "Land data"} from ${formatDate(built)}.`;
  }
}
showDataDate();
window.addEventListener("online", showDataDate);
window.addEventListener("offline", showDataDate);
// A saved copy that fails to load: say so instead of showing a blank map.
map.on("error", (e) => {
  const url = e.sourceId && map.getSource(e.sourceId)?.url;
  if (!packError && url?.includes("?pack=")) {
    packError = String(e.error?.message ?? e.error ?? "unknown error").slice(0, 120);
    console.warn("saved map:", e.error);
    showDataDate();
    layout();
  }
});

document.getElementById("offline-link").addEventListener("click", (e) => {
  e.preventDefault();
  if (phone.matches) document.body.classList.add("about-open");
  document.getElementById("offline").open = true;
  document.getElementById("offline").scrollIntoView({ behavior: phone.matches ? "auto" : "smooth" });
});

// ---- Lookups -----------------------------------------------------------------

/** Land under a point, from the rendered tiles. undefined if the point is off screen. */
function landAt(lngLat) {
  if (!map.getBounds().contains(lngLat)) return undefined;
  const hit = map.queryRenderedFeatures(map.project(lngLat), { layers: ["land-query"] })[0];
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
// The tapped spot: black cross hairs with a white edge, open in the middle so
// the ground under the exact spot stays visible. Marks its center.
const CROSSHAIR = '<svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">' +
  '<g stroke="#fff" stroke-width="5"><path d="M17 1v11M17 22v11M1 17h11M22 17h11"/></g>' +
  '<g stroke="#000" stroke-width="2"><path d="M17 1v11M17 22v11M1 17h11M22 17h11"/></g>' +
  '<rect x="15.5" y="15.5" width="3" height="3" fill="#ff0000" stroke="#fff" stroke-width=".5"/></svg>';
const pinElement = document.createElement("div");
pinElement.className = "tapped-pin";
pinElement.innerHTML = CROSSHAIR;
const marker = new maplibregl.Marker({ element: pinElement, anchor: "center" });

/** The road nearest a point (within a finger's width), or null. */
function roadAt(lngLat) {
  const { x, y } = map.project(lngLat);
  const r = phone.matches ? 14 : 8;
  const layers = TAPPABLE.filter((id) => map.getLayer(id));
  const hits = map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers });
  return hits[0] ?? null;
}

function showTapped(lngLat) {
  following = false;
  marker.setLngLat(lngLat).addTo(map);
  setPin(lngLat);
  render({ kind: "tap", lngLat, props: landAt(lngLat), road: roadAt(lngLat) });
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

function setPin(lngLat) {
  shownPin = lngLat ? `${lngLat.lat.toFixed(5)},${lngLat.lng.toFixed(5)}` : null;
  setHashParam("pin", shownPin);
}
function shareUrl(lngLat) {
  const lat = lngLat.lat.toFixed(5), lng = lngLat.lng.toFixed(5);
  const z = Math.max(SHARE_ZOOM, Math.round(map.getZoom()));
  const base = getHashParam("base");
  return `${location.origin}${location.pathname}#map=${z}/${lat}/${lng}&pin=${lat},${lng}${base ? `&base=${base}` : ""}`;
}

// A shared link opens on its pin, whether it loads fresh or is pasted into an
// open tab (which only changes the hash).
let shownPin = null;
function openPin() {
  const raw = getHashParam("pin");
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
/** A short line sample for the road key: color, and dashed/dotted. */
const lineKey = (color, style = "solid", edge) =>
  el("span", { class: "line-key", style: `border-top:3px ${style} ${color};${edge ? `outline:1px solid ${edge};` : ""}` });
function roadLegend() {
  return [
    lineKey(COLORS.road), "roads ",
    lineKey(COLORS.rough), "rough roads ",
    el("span", { class: "swatch", style: `background:${COLORS.water};border-color:${COLORS.waterLine}` }), "water ",
    lineKey("#666666", "dotted"), "seasonal ",
    lineKey(COLORS.closed, "dotted"), "closed today",
  ];
}
document.querySelector(".legend").append(...legend(), el("br"), ...roadLegend());

const panel = document.getElementById("panel");
const headBox = document.getElementById("head");
const detailsBox = document.getElementById("details");
const coordsField = document.getElementById("coords");
const coordsError = document.getElementById("coords-error");

/** "lat, long" as shown in the field and copied. */
const formatCoords = ({ lat, lng }) => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

function render(spot) {
  const head = [], details = [], extra = [];

  if (spot.kind === "idle") {
    head.push(el("p", {}, phone.matches
      ? "Tap the map to look up a spot, or ⌖ to check where you are."
      : "Click the map, or enter a lat, long above, to look up a spot."));
    if (phone.matches) head.push(el("p", { class: "small" }, ...legend()));
  } else if (spot.kind === "error") {
    head.push(el("p", { class: "warn" }, spot.message));
  } else if (spot.offscreen) {
    head.push(el("h2", {}, "Your location is off screen"),
      el("p", {}, action("↩ back to my location", backToMe)));
  } else {
    const { lngLat, props } = spot;
    const gps = spot.kind === "gps";
    const short = props ? AGENCIES[props.agency]?.short ?? agencyName(props.agency) : null;
    const title = props
      ? (gps ? `You're on ${short.toLowerCase().replace("blm", "BLM")}` : agencyName(props.agency))
      : (gps ? "You're not on public camping land" : "Not BLM, national forest or state forest land");
    const coords = formatCoords(lngLat);
    // Don't overwrite what someone is typing (GPS updates keep coming).
    if (document.activeElement !== coordsField) coordsField.value = coords;
    if (!gps && lastGps) extra.push(el("p", { class: "small" }, action("↩ back to my location", backToMe)));

    const toggle = action(sheet.classList.contains("open") ? "less ▴" : "more ▾", () => {
      sheet.classList.toggle("open");
      toggle.textContent = sheet.classList.contains("open") ? "less ▴" : "more ▾";
    });
    toggle.classList.add("toggle", "small", "arial");

    // A tapped road comes first: can I drive here, then can I camp here.
    if (spot.road) {
      const road = describeRoad(spot.road);
      head.push(el("div", { class: "road" },
        el("h2", {}, road.title),
        ...road.lines.map((line) => el("p", { class: line.includes("closed today") ? "warn" : "" }, line)),
        el("p", { class: "small gray" }, road.note)));
    }
    head.push(el("div", { class: "summary" }, el("h2", {}, title), toggle));
    if (spot.boundary) {
      head.push(el("p", { class: "warn" },
        "You're close to a land boundary. GPS can't be sure which side you're on, so check for signs."));
    }
    if (map.getZoom() < PRECISE_ZOOM) {
      details.push(el("p", { class: "small gray" },
        "Zoomed out, small parcels are simplified. Zoom in for an exact answer."));
    }

    const share = action("share link", () => {
      const url = shareUrl(lngLat);
      if (navigator.share && phone.matches) navigator.share({ title: "Paraje", url }).catch(() => {});
      else navigator.clipboard?.writeText(url).then(() => (share.textContent = "link copied"));
    });
    const tools = el("p", { class: "small arial" },
      link("open in Google Maps", `https://www.google.com/maps/search/?api=1&query=${lngLat.lat},${lngLat.lng}`),
      " · ", share);

    if (props) {
      details.push(el("p", {}, el("b", {}, "Land origin: "), landOrigin(props.agency, props.origin)), tools);
      if (props.agency === "USFS" && NO_MVUM_PLACES.test(props.place ?? "")) {
        details.push(el("p", { class: "warn" }, "This forest has no motor vehicle use map online, so its " +
          "roads aren't shown as open or closed. Check with the ranger district which roads you can drive."));
      }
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

  coordsError.textContent = "";
  panel.replaceChildren(...extra);
  headBox.replaceChildren(...head);
  detailsBox.replaceChildren(...details.filter((d) => d != null && d !== false));
  layout();
}

// ---- Typing or pasting coordinates -------------------------------------------

/**
 * Read "44.05, -121.31" (also with spaces only, degree signs or N/S/E/W) as a
 * point in Oregon. Returns {lngLat} or {error}. Long, lat order is accepted
 * too: in Oregon the two can't be confused.
 */
function parseCoords(text) {
  const parts = text.trim().replace(/°/g, "").match(/^(-?\d+(?:\.\d+)?)\s*([NSEW])?\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*([NSEW])?$/i);
  if (!parts) return { error: "Not a lat, long. Try 44.05, -121.31" };
  const value = (n, dir) => (dir && /[SW]/i.test(dir) ? -Math.abs(Number(n)) : Number(n));
  const lat = value(parts[1], parts[2]), lng = value(parts[3], parts[4]);
  if (Math.min(Math.abs(lat), Math.abs(lng)) > 90 || Math.max(Math.abs(lat), Math.abs(lng)) > 180) return { error: "Not a lat, long. Try 44.05, -121.31" };
  const [[west, south], [east, north]] = OREGON;
  const inOregon = (la, ln) => la >= south && la <= north && ln >= west && ln <= east;
  if (inOregon(lat, lng)) return { lngLat: { lat, lng } };
  if (inOregon(lng, lat)) return { lngLat: { lat: lng, lng: lat } };
  return { error: "That's outside Oregon, which is all this map covers." };
}

function goToTyped() {
  const { lngLat, error } = parseCoords(coordsField.value);
  coordsError.textContent = error ?? "";
  if (error) return;
  coordsField.blur();
  map.jumpTo({ center: lngLat, zoom: Math.max(map.getZoom(), PRECISE_ZOOM + 2) });
  whenIdle(() => showTapped(lngLat));
}
document.getElementById("goto").addEventListener("submit", (e) => { e.preventDefault(); goToTyped(); });
coordsField.addEventListener("paste", () => setTimeout(goToTyped)); // after the pasted text lands
coordsField.addEventListener("focus", () => coordsField.select());
coordsField.addEventListener("input", () => (coordsError.textContent = ""));

// The field and its copy button sit in the map's top-left corner.
const ICON_COPY = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="9"/><path d="M3 11V2.5h7.5"/></svg>';
const ICON_DONE = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2.5 8.5l3.5 3.5 7.5-8"/></svg>';
const copyButton = document.getElementById("copy-coords");
copyButton.innerHTML = ICON_COPY;
copyButton.addEventListener("click", () => {
  const text = coordsField.value.trim();
  if (!text) return;
  navigator.clipboard?.writeText(text).then(() => {
    copyButton.innerHTML = ICON_DONE;
    copyButton.title = "Copied";
    setTimeout(() => { copyButton.innerHTML = ICON_COPY; copyButton.title = "Copy coordinates"; }, 1500);
  });
});
const gotoForm = document.getElementById("goto");
map.addControl({ onAdd: () => gotoForm, onRemove: () => gotoForm.remove() }, "top-left");
gotoForm.classList.add("maplibregl-ctrl");

render({ kind: "idle" });

// ---- Offline -----------------------------------------------------------------

setupOfflineUI({
  state: offline, meta, el, action, formatDate,
  box: document.getElementById("offline-status"),
  // Point the map at saved copies (after saving) or back at the network (after
  // removing). Thumbnails in the layers panel follow styleOptions.
  useFiles({ landUrl, basemapUrl }) {
    if (landUrl) {
      styleOptions.landUrl = landUrl;
      map.getSource("land")?.setUrl("pmtiles://" + landUrl);
    }
    if (basemapUrl && styleOptions.basemapUrl && !override) {
      styleOptions.basemapUrl = basemapUrl;
      map.getSource("protomaps")?.setUrl("pmtiles://" + basemapUrl);
    }
    showDataDate();
  },
});
