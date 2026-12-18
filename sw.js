// Paraje's service worker: lets the site open and work with no signal.
//
//   app files   saved on install, served from the cache, refreshed in the
//               background (stale-while-revalidate), so a new version of the
//               site shows up on the next launch
//   data.json   network first, the saved copy when offline
//   map packs   oregon.pmtiles / basemap.pmtiles saved by "save for offline"
//               (offline.js), stored as 4 MB pieces in a cache per version.
//               The page asks for them as `oregon.pmtiles?pack=<cache name>`,
//               and the range requests MapLibre makes are answered from the
//               pieces. Plain `oregon.pmtiles` always goes to the network.
//   fonts, map icons, satellite and hillshade tiles
//               cache first; tiles you've looked at are kept, up to
//               MAX_TILES, oldest dropped first
//
// Packs are written by the page (offline.js), not here, so a download shows
// progress and can be cancelled. See docs/DESIGN.md, "Offline".

const SHELL = "paraje-shell-v3";
const ASSETS = "paraje-assets"; // fonts and icon sprites from protomaps.github.io
const TILES = "paraje-tiles"; // satellite and elevation tiles
const MAX_TILES = 4000; // about 150-200 MB of satellite imagery

const SHELL_FILES = [
  "index.html", "data.json", "forests.json", "style.css", "map.js", "land.js", "basemaps.js", "hash.js",
  "offline.js", "roads.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
  "vendor/maplibre-gl.mjs", "vendor/maplibre-gl-worker.mjs", "vendor/maplibre-gl.css",
  "vendor/pmtiles.js", "vendor/protomaps-basemaps.js",
];
const TILE_HOSTS = ["basemap.nationalmap.gov", "s3.amazonaws.com"];
const ASSET_HOST = "protomaps.github.io";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // One at a time, so one missing file doesn't stop the rest.
    await Promise.all(SHELL_FILES.map((f) => cache.add(f).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("paraje-shell-") && name !== SHELL) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    if (url.pathname.endsWith(".pmtiles")) {
      const pack = url.searchParams.get("pack");
      if (pack) event.respondWith(fromPack(req, pack));
      return; // not saved: straight to the network, range requests and all
    }
    if (url.pathname.endsWith("/data.json")) return event.respondWith(networkFirst(req));
    return event.respondWith(staleWhileRevalidate(req));
  }
  if (url.hostname === ASSET_HOST) return event.respondWith(cacheFirst(req, ASSETS));
  if (TILE_HOSTS.includes(url.hostname)) return event.respondWith(cacheFirst(req, TILES, MAX_TILES));
});

// ---- App files ---------------------------------------------------------------

/** The cache key for a request: pages all map to index.html. */
function shellKey(req) {
  return req.mode === "navigate" ? new URL("index.html", self.registration.scope).href : req;
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  const key = shellKey(req);
  const cached = await cache.match(key, { ignoreSearch: true });
  const fresh = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") cache.put(key, res.clone());
    return res;
  });
  if (cached) {
    fresh.catch(() => {});
    return cached;
  }
  return fresh;
}

async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    // Don't hang on a weak signal: after 4 s use the saved copy, if there is one.
    const res = await Promise.race([
      fetch(req, { cache: "no-store" }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("slow")), 4000)),
    ]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    throw err;
  }
}

// ---- Fonts, icons and tiles ----------------------------------------------------

let putsSinceTrim = 0;

async function cacheFirst(req, name, max) {
  const cache = await caches.open(name);
  const cached = await cache.match(req);
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    if (max && ++putsSinceTrim >= 100) {
      putsSinceTrim = 0;
      trim(cache, max);
    }
  }
  return res;
}

/** Drop the oldest entries (keys() lists them in the order they were added). */
async function trim(cache, max) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(key);
}

// ---- Map packs ---------------------------------------------------------------

/** A pack's info: { size, piece, etag, complete }, written by offline.js. */
const infos = new Map();
async function packInfo(cache, name) {
  if (!infos.has(name)) {
    const res = await cache.match("info");
    if (!res) return null;
    infos.set(name, await res.json());
  }
  return infos.get(name);
}

/** Answer a (range) request for a .pmtiles file from a saved pack. */
async function fromPack(req, name) {
  // Only Paraje's own packs, and never create a cache just by asking for one.
  const known = name.startsWith("paraje-pack-") && (await caches.has(name));
  const cache = known && (await caches.open(name));
  const info = known && (await packInfo(cache, name));
  if (!info || !info.complete) {
    // The pack is gone (removed, or cleared by the browser): use the network.
    const plain = new URL(req.url);
    plain.searchParams.delete("pack");
    return fetch(plain, { headers: req.headers });
  }

  const { size, piece } = info;
  let start = 0, end = size - 1;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get("range") || "");
  if (m) {
    if (m[1] === "") start = Math.max(0, size - Number(m[2])); // last N bytes
    else {
      start = Number(m[1]);
      if (m[2] !== "") end = Math.min(Number(m[2]), size - 1);
    }
  }
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }

  // Collect the bytes from the pieces the range touches.
  const parts = [];
  for (let i = Math.floor(start / piece); i <= Math.floor(end / piece); i++) {
    const res = await cache.match(`piece/${i}`);
    if (!res) return new Response(null, { status: 504, statusText: "Saved map is incomplete" });
    const blob = await res.blob();
    const from = Math.max(start - i * piece, 0);
    const to = Math.min(end - i * piece + 1, blob.size);
    parts.push(blob.slice(from, to));
  }
  const body = new Blob(parts);
  const headers = {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(body.size),
    "Accept-Ranges": "bytes",
    ETag: info.etag || `"${name}"`,
  };
  if (!m) return new Response(body, { status: 200, headers });
  headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status: 206, headers });
}

// The page tells us when it removes a pack, so we forget what we read about it.
self.addEventListener("message", (event) => {
  if (event.data?.type === "packs-changed") infos.clear();
});
