// Offline: "save for offline" downloads the map files into the browser, and the
// service worker (sw.js) serves the map from them when there's no signal.
//
// Each file is saved as a "pack": a cache named paraje-pack-<kind>-<version>
// holding the file in 4 MB pieces plus an "info" entry ({ size, piece, etag,
// complete }). Pieces make a cut-off download resumable, and let the service
// worker answer a range request without reading a 290 MB file into memory.
// Packs are versioned by data.json, and a newer pack is only switched to when
// the page next opens, so one session never mixes two versions of a file.
//
// Land data (about 50 MB) updates quietly in the background when a new build is
// out. The base map (about 290 MB) only offers an "update" link.

const PIECE = 4 * 1024 * 1024;
const FILES = { land: "oregon.pmtiles", basemap: "basemap.pmtiles" };
const PREFIX = "paraje-pack-";

// Fonts and icon sprites the base maps load from protomaps.github.io. Saved
// with the packs so labels and road shields still draw offline.
const ASSETS = "https://protomaps.github.io/basemaps-assets";
const FONTS = ["Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic"];
const GLYPH_RANGES = ["0-255", "256-511", "8192-8447"]; // Latin, accents, punctuation
const ASSET_URLS = [
  ...["light", "dark"].flatMap((f) => ["", "@2x"].flatMap((r) =>
    [".json", ".png"].map((ext) => `${ASSETS}/sprites/v4/${f}${r}${ext}`))),
  ...FONTS.flatMap((font) => GLYPH_RANGES.map((range) =>
    `${ASSETS}/fonts/${encodeURIComponent(font)}/${range}.pbf`)),
];

export const supported = "serviceWorker" in navigator && "caches" in window && window.isSecureContext;

const packName = (kind, version) => `${PREFIX}${kind}-${version}`;
const fileUrl = (kind) => new URL(FILES[kind], location.href).href;
const packUrl = (kind, name) => `${fileUrl(kind)}?pack=${encodeURIComponent(name)}`;
const megabytes = (bytes) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;

async function readInfo(name) {
  const res = await (await caches.open(name)).match("info");
  return res ? res.json() : null;
}

/**
 * The packs on this device, after tidying up: for each kind, the newest
 * complete pack (older ones are deleted), and any newer pack still downloading.
 * Returns { land: { saved, pending }, basemap: { saved, pending } }, where each
 * is null or { name, version, info }.
 */
async function findPacks() {
  const found = { land: [], basemap: [] };
  for (const name of await caches.keys()) {
    const m = name.match(/^paraje-pack-(land|basemap)-(.+)$/);
    if (m) found[m[1]].push({ name, version: m[2], info: await readInfo(name) });
  }
  const result = {};
  for (const [kind, packs] of Object.entries(found)) {
    packs.sort((a, b) => b.version.localeCompare(a.version)); // newest first
    const saved = packs.find((p) => p.info?.complete) ?? null;
    const pending = packs.find((p) => !p.info?.complete && (!saved || p.version > saved.version)) ?? null;
    for (const p of packs) if (p !== saved && p !== pending) await caches.delete(p.name);
    result[kind] = { saved, pending };
  }
  return result;
}

/**
 * Run before the map is made: registers the service worker and says where the
 * map should read its files from, saved packs if there are any.
 */
export async function prepareOffline() {
  const state = { packs: { land: {}, basemap: {} } };
  if (!supported) return state;
  navigator.serviceWorker.register("sw.js").catch(() => {});
  try {
    state.packs = await findPacks();
  } catch {
    return state; // storage unavailable (private browsing, for one)
  }
  // Pack URLs only work once the service worker controls the page. On the very
  // first visit it doesn't yet, but then nothing is saved either.
  if (!navigator.serviceWorker.controller) return state;
  const { land, basemap } = state.packs;
  if (land.saved) state.landUrl = packUrl("land", land.saved.name);
  if (basemap.saved) state.basemapUrl = packUrl("basemap", basemap.saved.name);
  return state;
}

/** Download one pack, resuming if part of it is already saved. */
async function downloadPack(kind, version, { signal, onBytes }) {
  const name = packName(kind, version);
  const cache = await caches.open(name);
  const url = fileUrl(kind);
  const get = (from, to) => fetch(url, {
    headers: { range: `bytes=${from}-${to}` }, cache: "no-store", signal,
  });

  let info = await readInfo(name);
  if (!info) {
    const probe = await get(0, 0);
    const total = Number(probe.headers.get("Content-Range")?.split("/")[1]);
    if (probe.status !== 206 || !total) throw new Error("the server doesn't support partial downloads");
    await probe.arrayBuffer();
    info = { size: total, piece: PIECE, etag: probe.headers.get("ETag"), version, complete: false };
    await cache.put("info", new Response(JSON.stringify(info)));
  }

  const have = new Set((await cache.keys()).map((r) => new URL(r.url).pathname.split("/").pop()));
  const count = Math.ceil(info.size / info.piece);
  const pieceSize = (i) => Math.min(info.piece, info.size - i * info.piece);
  for (let i = 0; i < count; i++) if (have.has(String(i))) onBytes(pieceSize(i));

  for (let i = 0; i < count; i++) {
    if (have.has(String(i))) continue;
    const from = i * info.piece;
    const res = await get(from, from + pieceSize(i) - 1);
    const etag = res.headers.get("ETag");
    if (info.etag && etag && etag !== info.etag) {
      // The file was rebuilt while we were downloading it: start over.
      await caches.delete(name);
      throw new Error("the map was updated while saving; try again");
    }
    const buf = await res.arrayBuffer();
    if (res.status !== 206 || buf.byteLength !== pieceSize(i)) throw new Error("the download was cut off");
    await cache.put(`piece/${i}`, new Response(buf));
    onBytes(buf.byteLength);
  }
  info.complete = true;
  await cache.put("info", new Response(JSON.stringify(info)));
  return { name, version, info };
}

async function saveAssets() {
  const cache = await caches.open("paraje-assets");
  await Promise.all(ASSET_URLS.map(async (u) => {
    if (!(await cache.match(u))) await cache.add(u);
  }));
}

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

/**
 * The "Offline" section: save, progress, remove, updates. `useFiles(urls)`
 * points the map at new file URLs ({ landUrl, basemapUrl }, either may be
 * undefined for "the network copy").
 */
export function setupOfflineUI({ state, meta, box, useFiles, el, action, formatDate }) {
  const kinds = ["land", ...(meta.basemap ? ["basemap"] : [])];
  const version = { land: meta.version ?? meta.built, basemap: meta.basemap };
  const size = (kind) => meta.sizes?.[kind] ?? 0;
  let job = null; // { controller, done, total } while saving

  const missing = () => kinds.filter((k) => !state.packs[k]?.saved);
  const savedBytes = () => kinds.reduce((n, k) => n + (state.packs[k]?.saved?.info.size ?? 0), 0);

  function render(error) {
    const parts = [];
    if (!supported) {
      parts.push(el("p", {}, "Saving the map for use without signal needs a newer browser."));
      return box.replaceChildren(...parts);
    }
    const todo = missing();
    if (isIOS && !isStandalone() && !job) {
      parts.push(el("p", { class: "warn" }, "On iPhone, first add Paraje to your Home Screen (Share, then " +
        "Add to Home Screen), open it from there, and save the map there. The Home Screen app may not see " +
        "a map saved in Safari, and Safari can delete saved maps after a week without use."));
    }
    if (job) {
      parts.push(el("p", {}, `Saving… ${megabytes(job.done)} of ${megabytes(job.total)}. `,
        action("cancel", () => job?.controller.abort())));
      parts.push(el("p", { class: "small gray" }, "Keep this page open until it's done."));
    } else if (todo.length === 0) {
      const date = formatDate(state.packs.land.saved.version.slice(0, 10));
      parts.push(el("p", {}, `Saved for offline: land data from ${date}. `,
        action(`remove (${megabytes(savedBytes())})`, remove)));
      if (state.packs.land.saved.version < version.land) {
        parts.push(el("p", { class: "small gray" }, state.packs.land.pending?.info?.complete
          ? "Newer land data is saved, and will be used next time you open Paraje."
          : "Newer land data is out; it downloads by itself when you're online."));
      }
      if (version.basemap && state.packs.basemap?.saved && state.packs.basemap.saved.version < version.basemap) {
        parts.push(el("p", { class: "small" }, "A newer base map is out. ",
          action(`update (${megabytes(size("basemap"))})`, () => save(["basemap"]))));
      }
    } else {
      const bytes = todo.reduce((n, k) => n + size(k), 0);
      const what = todo.length === 2 ? "the land data and the Topographic and Dark gray base maps"
        : todo[0] === "land" ? "the land data" : "the Topographic and Dark gray base maps";
      parts.push(el("p", {}, `Save ${what} to use Paraje with no signal (${megabytes(bytes)}). `));
      const button = action(state.packs.land?.pending || state.packs.basemap?.pending
        ? "finish saving for offline" : "save for offline", () => save(todo));
      button.id = "save-offline";
      parts.push(el("p", {}, button));
      if (!navigator.onLine) parts.push(el("p", { class: "warn" }, "You're offline, so only places you've already looked at will show."));
    }
    if (error) parts.push(el("p", { class: "warn" }, `Couldn't save: ${error}.`));
    parts.push(el("p", { class: "small gray" },
      "Satellite and Shaded relief work offline only where you've already looked."));
    box.replaceChildren(...parts);
  }

  async function save(which, { quiet = false } = {}) {
    if (job) return;
    const total = which.reduce((n, k) => n + size(k), 0);
    const controller = new AbortController();
    if (!quiet) {
      navigator.storage?.persist?.().catch(() => {});
      const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
      if (quota && quota - usage < total) {
        return render(`this device has room for ${megabytes(quota - usage)} and the map needs ${megabytes(total)}`);
      }
      job = { controller, done: 0, total };
      render();
    }
    let lastPaint = 0;
    const onBytes = (n) => {
      if (!job) return;
      job.done += n;
      if (Date.now() - lastPaint > 250) { lastPaint = Date.now(); render(); }
    };
    let error;
    try {
      if (!quiet) await saveAssets();
      const urls = {};
      for (const kind of which) {
        const pack = await downloadPack(kind, version[kind], { signal: controller.signal, onBytes });
        if (quiet) state.packs[kind].pending = pack;
        else {
          state.packs[kind] = { saved: pack, pending: null };
          urls[kind === "land" ? "landUrl" : "basemapUrl"] = packUrl(kind, pack.name);
        }
      }
      if (!quiet) {
        // Make sure the service worker is in charge before pointing the map at it.
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller) {
          await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
        }
        useFiles(urls);
      }
    } catch (err) {
      error = err.name === "AbortError" ? null : err.message;
      if (err.name !== "AbortError") console.warn("save for offline:", err);
    }
    job = null;
    if (!quiet || !error) render(error);
  }

  async function remove() {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) || name === "paraje-tiles") await caches.delete(name);
    }
    navigator.serviceWorker.controller?.postMessage({ type: "packs-changed" });
    state.packs = { land: { saved: null, pending: null }, basemap: { saved: null, pending: null } };
    useFiles({ landUrl: fileUrl("land"), basemapUrl: meta.basemap ? fileUrl("basemap") : undefined });
    render();
  }

  // Newer land data: fetch it quietly, for next time.
  const land = state.packs.land;
  if (supported && land?.saved && version.land && land.saved.version < version.land && navigator.onLine) {
    setTimeout(() => save(["land"], { quiet: true }), 5000);
  }
  window.addEventListener("online", () => render());
  window.addEventListener("offline", () => render());
  render();
}
