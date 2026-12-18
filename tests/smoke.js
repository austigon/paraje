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
  ["bend", 43.8, -121.0, "Deschutes NF"],
  ["tillamook", 45.6, -123.45, "Tillamook State Forest"],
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
    catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`); }
  };

  try {
    // ---- Desktop ----
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await ctx.newPage();
    const errors = [], statuses = new Set();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("response", (r) => r.url().endsWith(".pmtiles") && statuses.add(r.status()));

    for (const [name, lat, lon, expect] of SPOTS) {
      await check(`click ${name}`, async () => {
        await page.goto(`${BASE}#map=12/${lat}/${lon}`);
        await ready(page);
        const box = await page.locator("#map").boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        assert.match(await panelText(page), new RegExp(expect));
        assert.match(page.url(), /pin=/);
        await shot(page, name);
      });
    }

    const waitFor = (pg, re) => pg.waitForFunction(
      (src) => new RegExp(src).test(document.querySelector("#sheet").innerText), re.source, { timeout: 60000 });

    await check("share link opens on its pin (fresh load)", async () => {
      const fresh = await ctx.newPage();
      await fresh.goto(`${BASE}#map=8/44/-120&pin=43.80000,-121.00000`);
      await waitFor(fresh, /Deschutes NF/);
      await fresh.close();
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
      await page.keyboard.press("3");
      assert.ok((await shown(page)).includes("hill-full"));
      assert.match(page.url(), /base=relief/);
      if (haveBasemap) {
        await page.keyboard.press("4");
        assert.deepEqual(await shown(page), ["dark:earth"]);
        await page.keyboard.press("2");
        assert.deepEqual(await shown(page), ["hill-soft", "light:earth"]);
        assert.match(page.url(), /base=topo/);
      }
      await page.keyboard.press("1");
      assert.deepEqual(await shown(page), ["sat"]);
      assert.doesNotMatch(page.url(), /base=/);
    });

    await check("hold Space to peek at satellite", async () => {
      await page.keyboard.press("3");
      await page.keyboard.down(" ");
      assert.deepEqual(await shown(page), ["sat"]);
      await page.keyboard.up(" ");
      assert.ok((await shown(page)).includes("hill-full"));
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
        await d.keyboard.press("3");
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
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
}

main();
