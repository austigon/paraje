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
const panelText = async (page) => (await page.locator("#panel").innerText()).replace(/\s+/g, " ");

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
      (src) => new RegExp(src).test(document.querySelector("#panel").innerText), re.source, { timeout: 60000 });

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

    await check("land data date shown", async () => {
      assert.match(await page.locator("#data-date").innerText(), /Land data from/);
    });

    await check("range requests (206) and no console errors", async () => {
      assert.deepEqual([...statuses], [206]);
      assert.deepEqual(errors, []);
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
      await p.waitForFunction(() => /You're on/.test(document.querySelector("#panel").innerText), null, { timeout: 60000 });
      assert.match(await panelText(p), /You're on BLM land/);
      await shot(p, "phone-gps");
    });

    await check("tap overrides GPS, back-to-me resumes", async () => {
      await ready(p);
      const box = await p.locator("#map").boundingBox();
      await p.mouse.click(box.x + 40, box.y + 60);
      assert.match(await panelText(p), /back to my location/);
      await p.getByText("↩ back to my location").click();
      await p.waitForFunction(() => /You're on/.test(document.querySelector("#panel").innerText), null, { timeout: 60000 });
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
