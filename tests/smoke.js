// Smoke test: serves the repo root, loads the page in headless Chromium, and
// checks that the known spots give the right answers on desktop and phone.
//
//   cd tests && npm install && npx playwright install chromium   (once)
//   npm run smoke                     needs ../oregon.pmtiles (run data/build.sh)
//
// Env: CHROME=/path/to/chrome to use an existing Chromium build;
//      SHOTS=dir to save screenshots.

const { chromium, devices } = require("playwright");
const { createServer } = require("http-server");
const path = require("path");
const assert = require("assert/strict");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8091;
const BASE = `http://127.0.0.1:${PORT}/`;

// [name, lat, lon, text the panel must contain]
const SPOTS = [
  ["owyhee", 43.0, -117.5, "Bureau of Land Management"],
  ["bend", 43.8, -121.0, "U.S. Forest Service"],
  ["tillamook", 45.6, -123.45, "Oregon Dept. of Forestry"],
  ["portland", 45.52, -122.68, "Not BLM, national forest or state forest land"],
];

const ready = (page) => page.waitForFunction(
  () => window.__map?.loaded() && window.__map.areTilesLoaded() && !window.__map.isMoving(),
  null, { timeout: 60000 });
const panelText = async (page) => (await page.locator("#sheet").innerText()).replace(/\s+/g, " ");

async function shot(page, name) {
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + ".png") });
}

async function main() {
  const server = createServer({ root: ROOT, cache: -1, silent: true });
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || undefined,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  let failed = 0;
  const check = async (name, fn) => {
    try { await fn(); console.log(`ok   ${name}`); }
    catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.replace(/\s+/g, " ").slice(0, 400)}`); }
  };

  try {
    // ---- Desktop ----
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await ctx.newPage();
    const errors = [], statuses = new Set();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript(() => document.addEventListener("securitypolicyviolation",
      (e) => console.error(`CSP blocked ${e.blockedURI || "inline"} (${e.violatedDirective})`)));
    page.on("response", (r) => r.url().endsWith(".pmtiles") && statuses.add(r.status()));

    for (const [name, lat, lon, expect] of SPOTS) {
      await check(`click ${name}`, async () => {
        await page.goto(`${BASE}#map=12/${lat}/${lon}`);
        await ready(page);
        const box = await page.locator("#map").boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        assert.match(await panelText(page), new RegExp(expect));
        assert.match(page.url(), /pin=/);
        // The crosshair is centred on the spot that was clicked.
        const pin = await page.locator(".tapped-pin").boundingBox();
        assert.ok(Math.abs(pin.x + pin.width / 2 - (box.x + box.width / 2)) < 2 &&
          Math.abs(pin.y + pin.height / 2 - (box.y + box.height / 2)) < 2, "crosshair not centred on the click");
        await shot(page, name);
      });
    }

    const waitFor = (pg, re) => pg.waitForFunction(
      (src) => new RegExp(src).test(document.querySelector("#sheet").innerText), re.source, { timeout: 60000 });

    await check("share link opens on its pin (fresh load)", async () => {
      const fresh = await ctx.newPage();
      await fresh.goto(`${BASE}#map=8/44/-120&pin=43.80000,-121.00000`);
      await waitFor(fresh, /U.S. Forest Service/);
      await fresh.close();
    });

    await check("a bad share link is ignored, not an error", async () => {
      for (const pin of ["Infinity,1", "40.7,-74.0", "<b>x</b>,1"]) {
        const fresh = await ctx.newPage();
        const problems = [];
        fresh.on("pageerror", (e) => problems.push(String(e)));
        await fresh.goto(`${BASE}#map=8/44/-120&pin=${encodeURIComponent(pin)}`);
        await ready(fresh);
        assert.equal(await fresh.locator(".tapped-pin").count(), 0, `pin shown for ${pin}`);
        assert.deepEqual(problems, []);
        await fresh.close();
      }
    });

    await check("share link opens on its pin (pasted into open tab)", async () => {
      await page.goto(`${BASE}#map=8/44/-120&pin=43.00000,-117.50000`);
      await waitFor(page, /Bureau of Land Management/);
    });

    // ---- Base maps ----
    const shown = (pg) => pg.evaluate(() => {
      const vis = (id) => window.__map.getLayoutProperty(id, "visibility") !== "none";
      return ["hill-full", "sat", "hill-soft"].filter(vis).concat(
        window.__map.getStyle().layers.filter((l) => l.id.endsWith(":earth") && vis(l.id)).map((l) => l.id));
    });
    const haveBasemap = require("fs").existsSync(path.join(ROOT, "basemap.pmtiles"));

    await check("keys switch base maps and the URL remembers", async () => {
      await page.goto(`${BASE}#map=10/44.0/-121.3`);
      await ready(page);
      await page.locator("#map").click({ position: { x: 5, y: 5 } }); // focus the page
      assert.deepEqual(await shown(page), ["sat"], "new visitors start on satellite");
      await page.keyboard.press("4");
      assert.ok((await shown(page)).includes("hill-full"));
      assert.match(page.url(), /base=relief/);
      if (haveBasemap) {
        await page.keyboard.press("3");
        assert.deepEqual(await shown(page), ["dark:earth"]);
        await page.keyboard.press("2");
        assert.deepEqual(await shown(page), ["hill-soft", "light:earth"]);
        assert.match(page.url(), /base=topo/);
      }
      await page.keyboard.press("1");
      assert.deepEqual(await shown(page), ["sat"]);
      assert.doesNotMatch(page.url(), /base=/);
    });

    await check("hold Space: the satellite image alone, with land, roads and labels hidden", async () => {
      await page.keyboard.press("4");
      await page.keyboard.down(" ");
      assert.deepEqual(await shown(page), ["sat"]);
      const onTop = await page.evaluate(() => window.__map.getStyle().layers
        .filter((l) => l.layout?.visibility !== "none" && !["sat", "background"].includes(l.id)).map((l) => l.id));
      assert.deepEqual(onTop, []);
      await page.keyboard.up(" ");
      assert.ok((await shown(page)).includes("hill-full"));
      assert.equal(await page.evaluate(() => window.__map.getLayoutProperty("land-fill", "visibility")), "visible");
      assert.match(page.url(), /base=relief/);
    });

    await check("layers panel lists 4 base maps with thumbnails", async () => {
      await page.locator(".base-ctrl button").first().click();
      await page.locator(".base-panel").waitFor();
      assert.equal(await page.locator(".base-row").count(), 4);
      assert.equal(await page.locator(".base-row:disabled").count(), haveBasemap ? 0 : 2);
      assert.equal(await page.locator('.base-row[data-base="gray"]').count(), 0);
      await page.waitForTimeout(1500);
      await shot(page, "base-panel");
      await page.locator('.base-row[data-base="sat"]').click();
      assert.deepEqual(await shown(page), ["sat"]);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".base-panel").count(), 0);
    });

    // ---- Road layer ----
    const visible = (pg, id) => pg.evaluate((id) => window.__map.getLayoutProperty(id, "visibility") !== "none", id);
    const drawn = (pg, ids) => pg.evaluate((ids) =>
      window.__map.queryRenderedFeatures({ layers: ids.filter((id) => window.__map.getLayer(id)) }).length, ids);

    await check("road tap: a Forest Service road says who may drive it and when", async () => {
      await page.goto(`${BASE}#map=14/43.95/-121.55&base=topo`);
      await ready(page);
      const pt = await page.evaluate(() => {
        // A point on a road clear of the coordinate box in the top-left corner.
        for (const f of window.__map.queryRenderedFeatures({ layers: ["mvum-rough", "mvum-rough-seasonal"] })) {
          const c = f.geometry.coordinates;
          const p = window.__map.project(f.geometry.type === "LineString" ? c[Math.floor(c.length / 2)] : c[0][0]);
          if (p.x > 300 && p.y > 80) return p;
        }
      });
      const box = await page.locator("#map").boundingBox();
      await page.mouse.click(box.x + pt.x, box.y + pt.y);
      const text = await panelText(page);
      assert.match(text, /Road \d+/);
      assert.match(text, /High-clearance vehicles|passenger car/);
      assert.match(text, /Open (all year|\d\d\/\d\d)/);
      assert.match(text, /U.S. Forest Service/, "the land answer follows the road");
      await shot(page, "road-tap");
    });

    await check("road switches: H hides rough roads and is remembered", async () => {
      assert.ok(await visible(page, "mvum-rough"));
      await page.locator("#map").click({ position: { x: 5, y: 5 } });
      await page.keyboard.press("h");
      assert.ok(!(await visible(page, "mvum-rough")));
      await page.reload();
      await ready(page);
      assert.ok(!(await visible(page, "mvum-rough")), "the choice survives a reload");
      await page.locator("#map").click({ position: { x: 5, y: 5 } });
      await page.keyboard.press("h");
      assert.ok(await visible(page, "mvum-rough"));
      await page.locator(".base-ctrl button").first().click();
      assert.equal(await page.locator(".switch-row").count(), 6);
      await page.locator('[data-switch="roads"]').uncheck();
      assert.ok(!(await visible(page, "mvum-car")));
      await page.locator('[data-switch="roads"]').check();
      await page.keyboard.press("Escape");
    });

    if (haveBasemap) {
      await check("water: lakes and creeks drawn over the land colors, W switches them", async () => {
        await page.goto(`${BASE}#map=13/44.03/-121.45&base=topo`);
        await page.reload();
        await ready(page);
        assert.ok(await drawn(page, ["water-fill", "water-rivers", "water-creeks"]) > 0, "no water drawn");
        // The base map's own water steps aside, or it would cover the blue.
        assert.ok(!(await visible(page, "light:water")), "base map water still drawn over the water layer");
        await page.keyboard.press("3");
        assert.ok(!(await visible(page, "dark:water")));
        await page.keyboard.press("2");
        await page.locator("#map").click({ position: { x: 5, y: 5 } });
        await page.keyboard.press("w");
        assert.ok(!(await visible(page, "water-creeks")));
        assert.ok(await visible(page, "light:water"), "base map water back when the layer is off");
        await page.keyboard.press("w");
        assert.ok(await visible(page, "water-creeks"));
      });
    }

    await check("land switches: B hides BLM land, but a tap still says it's BLM", async () => {
      await page.goto(`${BASE}#map=12/43.0/-117.5&base=topo`);
      await page.reload();
      await ready(page);
      await page.locator("#map").click({ position: { x: 5, y: 5 } });
      const blmDrawn = () => page.evaluate(() =>
        window.__map.queryRenderedFeatures({ layers: ["land-fill"] }).filter((f) => f.properties.agency === "BLM").length);
      assert.ok(await blmDrawn() > 0);
      await page.keyboard.press("b");
      await page.waitForTimeout(300);
      assert.equal(await blmDrawn(), 0, "BLM still drawn");
      const box = await page.locator("#map").boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      assert.match(await panelText(page), /Bureau of Land Management/);
      await page.keyboard.press("b");
      await page.waitForTimeout(300);
      assert.ok(await blmDrawn() > 0);
    });

    await check("coordinate field: Enter goes there; bad or out-of-state input says so and stays put", async () => {
      const center = () => page.evaluate(() => window.__map.getCenter().toArray().map((n) => n.toFixed(3)).join());
      await page.fill("#coords", "45.6, -123.45");
      await page.press("#coords", "Enter");
      await page.waitForFunction(() => /Forestry/.test(document.querySelector("#head").innerText), null, { timeout: 30000 });
      assert.equal(await center(), "-123.450,45.600");
      assert.equal(await page.inputValue("#coords"), "45.60000, -123.45000");
      // The field sits in the map's top-left corner, and its button copies it.
      const field = await page.locator("#coords").boundingBox(), mapBox = await page.locator("#map").boundingBox();
      assert.ok(field.x - mapBox.x < 20 && field.y - mapBox.y < 20, "field not in the map's top-left corner");
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.locator("#copy-coords").click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "45.60000, -123.45000");
      for (const [text, message] of [["not a place", /Not a lat, long/], ["40.7, -74.0", /outside Oregon/]]) {
        await page.fill("#coords", text);
        await page.press("#coords", "Enter");
        assert.match(await page.locator("#coords-error").innerText(), message);
        assert.equal(await center(), "-123.450,45.600", "map moved on bad input");
      }
      // The land title now lives in the box, above land origin.
      assert.equal(await page.locator(".infobox h2").count() > 0, true);
    });

    await check("about, then offline: open at first, a click folds one, the nav link reopens it", async () => {
      const open = () => page.evaluate(() => [...document.querySelectorAll("#about details")].map((d) => d.id + ":" + d.open));
      assert.deepEqual(await open(), ["about-text:true", "offline:true"]);
      await page.locator("#offline summary").click();
      assert.deepEqual(await open(), ["about-text:true", "offline:false"]);
      await page.locator("#offline-link").click();
      assert.deepEqual(await open(), ["about-text:true", "offline:true"]);
    });

    await check("left column uses only 13, 16 and 32 px text", async () => {
      const sizes = await page.evaluate(() => {
        const seen = new Set();
        for (const node of document.querySelectorAll("#side *, #goto *, .base-panel *")) {
          if ([...node.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) || node.matches("input")) {
            seen.add(getComputedStyle(node).fontSize);
          }
        }
        return [...seen].sort();
      });
      assert.deepEqual(sizes.filter((x) => !["13px", "16px", "32px"].includes(x)), []);
    });

    await check("rules link to the official pages", async () => {
      assert.equal(await page.locator('#details li:has-text("Official rules") a').count(), 2);
    });

    await check("forests with no road map say so", async () => {
      await page.goto(`${BASE}#map=12/44.6/-118.6&pin=44.6,-118.6`);
      await waitFor(page, /no motor vehicle use map online/);
    });

    if (haveBasemap) {
      await check("dirt tracks: drawn on BLM land, hidden inside MVUM forests", async () => {
        await page.goto(`${BASE}#map=13/43.0/-117.5&base=topo`);
        await ready(page);
        assert.ok(await drawn(page, ["osm-tracks"]) > 0, "no tracks on BLM land");
        await page.goto(`${BASE}#map=13/43.95/-121.55&base=topo`);
        await page.reload();
        await ready(page);
        assert.equal(await drawn(page, ["osm-tracks"]), 0, "tracks drawn inside the Deschutes");
      });
    }

    await check("land data date shown", async () => {
      assert.match(await page.locator("#data-date").innerText(), /Land data from/);
    });

    await check("range requests (206) and no console errors", async () => {
      assert.deepEqual([...statuses], [206]);
      assert.deepEqual(errors, [], errors.join(" | "));
    });

    // ---- Layouts and light/dark ----
    await check("landscape: scrollable column on the left, map fills the rest", async () => {
      await page.goto(`${BASE}#map=12/43.0/-117.5&pin=43.00000,-117.50000`);
      await waitFor(page, /Bureau of Land Management/);
      const side = await page.locator("#side").boundingBox();
      const map = await page.locator("#map").boundingBox();
      assert.ok(side.width >= 250 && side.width <= 360, `column ${side.width}px wide`);
      assert.ok(map.x > side.x + side.width, "map is right of the column");
      assert.ok(map.width > 800 && map.height > 850, `map only ${map.width}x${map.height}`);
      assert.equal(await page.locator("#side").evaluate((e) => getComputedStyle(e).overflowY), "auto");
      // The page itself doesn't scroll; the column does.
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1));
      await shot(page, "landscape");
    });

    await check("narrow window stacks: header, map, then the panel", async () => {
      const narrow = await browser.newPage({ viewport: { width: 680, height: 900 } });
      await narrow.goto(`${BASE}#map=12/43.0/-117.5`);
      await ready(narrow);
      const map = await narrow.locator("#map").boundingBox();
      const sheet = await narrow.locator("#sheet").boundingBox();
      assert.ok(sheet.y > map.y + map.height - 1, "panel is below the map");
      await narrow.close();
    });

    await check("light off/on: dark page, dark gray / topo map, satellite kept, remembered", async () => {
      const dctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
      const d = await dctx.newPage();
      const toggle = d.locator("#light-toggle");
      await d.goto(`${BASE}#map=10/44.0/-121.3`);
      await ready(d);
      // On satellite (the default), the toggle leaves the map alone.
      await toggle.click();
      assert.equal(await toggle.innerText(), "light on");
      assert.equal(await d.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(0, 0, 0)");
      assert.deepEqual(await shown(d), ["sat"]);
      await toggle.click();
      assert.deepEqual(await shown(d), ["sat"]);
      if (haveBasemap) {
        // Off any other base map: light off → dark gray, light on → topographic.
        await d.locator("#map").click({ position: { x: 5, y: 5 } });
        await d.keyboard.press("4");
        await toggle.click();
        assert.match(d.url(), /base=dark/);
        await d.waitForTimeout(1000);
        await shot(d, "light-off");
        await toggle.click();
        assert.match(d.url(), /base=topo/);
        await toggle.click();
      } else {
        await toggle.click();
      }
      await d.reload();
      assert.equal(await d.evaluate(() => document.documentElement.dataset.light), "off");
      await dctx.close();
    });

    // ---- Phone, with GPS ----
    const phone = await browser.newContext({
      ...devices["Pixel 7"],
      geolocation: { latitude: 43.0, longitude: -117.5, accuracy: 15 },
      permissions: ["geolocation"],
    });
    const p = await phone.newPage();
    await p.goto(`${BASE}#map=9/43.0/-117.5`);
    await ready(p);

    await check("phone layout: fixed bottom sheet, map fills the screen", async () => {
      assert.equal(await p.locator("#sheet").evaluate((e) => getComputedStyle(e).position), "fixed");
      const map = await p.locator("#map").boundingBox();
      assert.ok(map.height > 500, `map only ${map.height}px tall`);
      await shot(p, "phone-idle");
    });

    await check("GPS answers by itself", async () => {
      await p.locator(".maplibregl-ctrl-geolocate").click();
      await p.waitForFunction(() => /You're on/.test(document.querySelector("#sheet").innerText), null, { timeout: 60000 });
      assert.match(await panelText(p), /You're on BLM land/);
      await shot(p, "phone-gps");
    });

    await check("tap overrides GPS, back-to-me resumes", async () => {
      await ready(p);
      const box = await p.locator("#map").boundingBox();
      await p.mouse.click(box.x + 40, box.y + 60);
      assert.match(await panelText(p), /back to my location/);
      await p.getByText("↩ back to my location").click();
      await p.waitForFunction(() => /You're on/.test(document.querySelector("#sheet").innerText), null, { timeout: 60000 });
    });

    await check("sheet expands to show rules", async () => {
      await p.locator(".toggle").click();
      assert.match(await panelText(p), /14 days in any 28-day period/);
      await shot(p, "phone-open");
    });

    await check("phone: top bar has only about, which opens About and Offline", async () => {
      const bar = await p.locator("#topbar").boundingBox();
      assert.ok(bar.height < 45, `top bar ${bar.height}px tall`);
      assert.ok(!(await p.locator("#offline-link").isVisible()), "offline link still in the phone top bar");
      await p.locator("#about-link").click();
      assert.ok(await p.locator("#about-text").isVisible());
      assert.ok(await p.locator("#offline-status").isVisible());
      assert.match(await p.locator("#offline-status").innerText(), /save for offline/);
      await shot(p, "phone-offline");
      await p.locator("#about-close").click();
    });

    // ---- Offline ----
    // A real profile on disk: private-mode contexts keep storage in memory, too
    // small for the saved map.
    const profile = require("fs").mkdtempSync(path.join(require("os").tmpdir(), "paraje-smoke-"));
    const octx = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROME || undefined,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      viewport: { width: 1200, height: 900 },
    });
    const o = octx.pages()[0] ?? await octx.newPage();
    const status = () => o.locator("#offline-status").innerText();
    const openOffline = () => o.evaluate(() => (document.getElementById("offline").open = true));
    const clickAt = async (lat, lon) => {
      const pt = await o.evaluate(([lat, lon]) => window.__map.project([lon, lat]), [lat, lon]);
      const box = await o.locator("#map").boundingBox();
      await o.mouse.click(box.x + pt.x, box.y + pt.y);
    };
    try {
      await check("save for offline: downloads, then the map reads the saved copy", async () => {
        await o.goto(`${BASE}#map=12/43.8/-121.0&base=topo`);
        await ready(o);
        await openOffline();
        await o.locator("#save-offline").click();
        await o.waitForFunction(() => /Saved for offline/.test(document.querySelector("#offline-status").innerText),
          null, { timeout: 300000 });
        assert.match(await o.evaluate(() => window.__map.getStyle().sources.land.url), /\?pack=paraje-pack-land-/);
        assert.match(await o.locator("#data-date").innerText(), /Offline land data from/);
      });

      await check("with no network: page opens, lookups work, base maps draw", async () => {
        await octx.setOffline(true);
        await o.reload();
        await ready(o);
        await clickAt(43.8, -121.0);
        await waitFor(o, /U.S. Forest Service/);
        await o.evaluate(() => window.__map.jumpTo({ center: [-117.5, 43.0], zoom: 12 }));
        await ready(o);
        await clickAt(43.0, -117.5);
        await waitFor(o, /Bureau of Land Management/);
        const labels = await o.evaluate(() => window.__map.queryRenderedFeatures().filter((f) => f.layer.type === "fill").length);
        assert.ok(labels > 0, "base map drew nothing");
        await shot(o, "offline");
        await octx.setOffline(false);
      });

      await check("remove: deletes the saved copy and goes back to the network", async () => {
        await openOffline();
        await o.getByText(/^remove \(/).click();
        await o.waitForFunction(() => /save for offline/.test(document.querySelector("#offline-status").innerText));
        assert.doesNotMatch(await o.evaluate(() => window.__map.getStyle().sources.land.url), /\?pack=/);
        assert.deepEqual(await o.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("paraje-pack-"))), []);
      });

      await check("offline with nothing saved: the page says why land is missing", async () => {
        await octx.setOffline(true);
        await o.waitForFunction(() => /isn't saved in this app/.test(document.querySelector("#data-date").innerText));
        await octx.setOffline(false);
        await o.waitForFunction(() => /Land data from/.test(document.querySelector("#data-date").innerText));
      });

      await check("a cut-off save resumes where it stopped", async () => {
        await openOffline();
        await o.locator("#save-offline").click();
        await o.waitForFunction(() => /Saving… [1-9]/.test(document.querySelector("#offline-status").innerText));
        await o.getByText("cancel").click();
        await o.reload();
        await ready(o);
        await openOffline();
        assert.match(await status(), /finish saving for offline/);
        await o.locator("#save-offline").click();
        await o.waitForFunction(() => /Saved for offline/.test(document.querySelector("#offline-status").innerText),
          null, { timeout: 300000 });
      });
    } finally {
      await octx.close();
      require("fs").rmSync(profile, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
}

main();
