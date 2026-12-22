// End-to-end browser test against the deployed site, as a real user would.
// Run it with scripts/e2e_browser.sh, which creates a temporary user, test
// photos (including an MPO, bug 005) and always cleans up.
//
// Drives the Chrome already installed on the machine (puppeteer-core does not
// download a browser): /Applications on a Mac, google-chrome on GitHub's
// Ubuntu runners, or CHROME_PATH.
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

const { SITE, EMAIL, PASSWORD, OUT, PHOTOS } = process.env;
const CHROME =
  process.env.CHROME_PATH ??
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
const results = [];
const problems = []; // console errors, page errors, CSP violations
const check = (ok, label) => {
  results.push(`${ok ? "  ok  " : "  FAIL"}  ${label}`);
  console.log(results.at(-1));
  if (!ok) throw new Error(`check failed: ${label}`);
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    // GitHub runners have no GPU, and Chrome no longer falls back to software
    // WebGL by itself: allow SwiftShader so the globe really renders in CI.
    "--enable-unsafe-swiftshader",
    "--use-angle=swiftshader",
    ...(process.env.CI ? ["--no-sandbox"] : []), // runners have no user namespaces for the sandbox
  ],
});
const page = await browser.newPage();
// Count WebGL draw calls on every page, to check when the globe is really
// drawn. (Screenshots of a WebGL canvas are not pixel-stable in headless
// Chrome, and counting animation frames misses a frame that runs but draws
// nothing, which is exactly how the zoom bug hid.)
await page.evaluateOnNewDocument(() => {
  window.__draws = 0;
  for (const Ctx of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!Ctx) continue;
    for (const name of ["drawArrays", "drawElements"]) {
      const original = Ctx.prototype[name];
      Ctx.prototype[name] = function (...args) {
        window.__draws++;
        return original.apply(this, args);
      };
    }
  }
});
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error") problems.push(`console: ${m.text()}`);
});
const alerts = [];
page.on("dialog", async (d) => {
  alerts.push(d.message());
  await d.accept();
});
await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
await page.setViewport({ width: 1440, height: 900 });
const shot = (name, opts = {}) => page.screenshot({ path: `${OUT}/${name}.png`, ...opts });
const waitText = (selector, text, timeout = 30000) =>
  page.waitForFunction((s, t) => document.querySelector(s)?.textContent.includes(t), { timeout }, selector, text);

try {
  // 1. Private page redirects to sign in.
  await page.goto(`${SITE}/trips.html`, { waitUntil: "networkidle0" });
  check(page.url().includes("/login.html?next="), "signed-out visit to My trips redirects to sign in");

  // 2. Wrong password shows a friendly error.
  await page.type("input[name=email]", EMAIL);
  await page.type("input[name=password]", "wrong-password-123");
  await page.click("button[type=submit]");
  await waitText(".form-error", "Wrong email or password");
  check(true, "wrong password shows 'Wrong email or password.'");

  // 3. Real sign-in (Cognito SRP through Amplify) and redirect back.
  await page.$eval("input[name=password]", (el) => (el.value = ""));
  await page.type("input[name=password]", PASSWORD);
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("button[type=submit]")]);
  check(page.url().endsWith("/trips.html"), "sign in lands on My trips (the ?next= page)");
  await page.waitForSelector(".empty__line");
  await shot("01-trips-empty");
  check(true, "empty state: 'Your first trip starts here.'");

  // 4. Create a trip through the dialog.
  await page.click("#new-trip");
  await page.waitForSelector("dialog[open]");
  await page.type("dialog input[name=name]", "Portugal <b>summer</b>"); // markup must stay text
  // No dates to type: a trip runs from its earliest photo to its latest.
  check((await page.$$("dialog input[type=date]")).length === 0, "new trip asks only for a name (no date pickers)");
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("dialog button[type=submit]")]);
  check(page.url().includes("/upload.html?trip="), "new trip opens the upload page for that trip");
  const tripId = new URL(page.url()).searchParams.get("trip");

  // 5. Upload four files: two located, one without GPS, one not an image.
  const input = await page.$("#file-input");
  await input.uploadFile(...PHOTOS.split(","));
  await page.waitForFunction(() => !document.getElementById("view-trip").hidden, { timeout: 120000 });
  check(await page.$eval("#cancel", (b) => getComputedStyle(b).display === "none"), "Cancel button hidden once uploads finish");
  const statuses = await page.$$eval(".queue-item__status", (els) => els.map((e) => e.textContent.trim()));
  console.log("        queue:", statuses.join(" | "));
  check(statuses.some((s) => s.includes("Located · Lisbon")), "Lisbon photo located");
  check(statuses.some((s) => s.includes("Located · Porto")), "Porto photo located");
  check(statuses.some((s) => s.includes("No location in photo")), "photo without GPS flagged");
  check(statuses.some((s) => s.includes("Could not read this image")), "fake image rejected by the worker");
  await shot("02-upload-done");

  // 6. Trip page: title as text, timeline, pins, stamp.
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0" }), page.click("#view-trip")]);
  await page.waitForSelector(".photo-tile img");
  const title = await page.$eval("h1", (h) => ({ text: h.textContent, bold: h.querySelector("b") !== null }));
  check(title.text.startsWith("Portugal <b>summer</b>") && !title.bold, "trip name with markup shown as text (no XSS)");
  check(title.text.includes("July."), "title gets the month accent: ', in July.'");
  // Photos taken on 14 and 15 July (the GPS-less one on the 15th too).
  const meta = await page.$eval(".trip-hero__meta", (m) => m.textContent);
  check(meta.startsWith("14–15 Jul 2026"), `trip dates run from the earliest photo to the latest (${meta.split(" · ")[0]})`);
  const days = await page.$$eval(".day__head h2", (hs) => hs.map((h) => h.textContent));
  check(days.join(",") === "Day1,Day2", `two days in the timeline (${days.join(", ")})`);
  // The globe: a real WebGL canvas with a label, and the same pins as a list.
  await page.waitForSelector("#trip-globe .globe__canvas, #trip-globe.globe-fallback", { timeout: 30000 });
  check((await page.$("#trip-globe .globe__canvas")) !== null, "globe renders with WebGL (no fallback)");
  const label = await page.$eval("#trip-globe .globe__canvas", (c) => c.getAttribute("aria-label"));
  check(Boolean(label), "globe canvas has an aria-label");
  const places = await page.$$eval("#trip-places .pin-list__city", (els) => els.map((e) => e.textContent).sort());
  check(places.join(",") === "Lisbon,Porto", `pin list shows the two cities (${places.join(", ")})`);
  const countries = await page.$$eval("#trip-places .pin-group__country", (els) => els.map((e) => e.textContent));
  check(countries.join(",") === "Portugal", `pin list is grouped by country (${countries.join(", ")})`);
  await page.waitForFunction(
    () => [...document.querySelectorAll("#trip-globe .globe-pin")].some((p) => p.style.visibility === "visible"),
    { timeout: 15000 },
  );
  check(true, "a pin is visible on the globe after flying to the trip");
  // Trackpad/wheel zoom on a still globe (the render loop is idle): it must
  // apply without a drag. It used to wait for the next drag.
  await new Promise((r) => setTimeout(r, 2500)); // fly-to done
  const drawsDuring = async (ms, action = async () => {}) => {
    const start = await page.evaluate(() => window.__draws);
    await action();
    await new Promise((r) => setTimeout(r, ms));
    return (await page.evaluate(() => window.__draws)) - start;
  };
  check((await drawsDuring(800)) === 0, "a still globe draws nothing (rendering stops when idle)");
  const globeBox = await (await page.$("#trip-globe")).boundingBox();
  await page.mouse.move(globeBox.x + globeBox.width / 2, globeBox.y + globeBox.height / 2);
  const zoomDraws = await drawsDuring(800, () => page.mouse.wheel({ deltaY: 400 }));
  check(zoomDraws > 0, `wheel/trackpad zoom is drawn at once on a still globe, without dragging (${zoomDraws} draw calls)`);
  await page.click("#trip-places .pin-list__item");
  await page.waitForSelector("#photo-panel:not([hidden])");
  check(true, "a city in the pin list opens its photo (same as clicking the pin)");
  await page.keyboard.press("Escape");
  check((await page.$(".stamp-round")) !== null, "postmark stamp shown");
  check((await page.$$(".chip--warning")).length === 1, "'No location' chip on the GPS-less photo");
  await shot("03-trip", { fullPage: true });

  // 7. Photo panel, keyboard navigation.
  await page.click(".photo-tile");
  await page.waitForFunction(() => {
    const img = document.querySelector("#photo-panel:not([hidden]) img");
    return img && img.complete && img.naturalWidth > 0;
  });
  await shot("04-photo-panel");
  check(true, "photo in the panel loaded");
  const firstCount = await page.$eval(".photo-panel__count", (e) => e.textContent);
  await page.keyboard.press("ArrowRight");
  const secondCount = await page.$eval(".photo-panel__count", (e) => e.textContent);
  check(firstCount === "1 / 3" && secondCount === "2 / 3", "photo panel steps with the arrow keys");
  await page.keyboard.press("Escape");
  check(await page.$eval("#photo-panel", (p) => p.hidden), "Escape closes the photo panel");

  // 8. Delete one photo from the panel.
  await page.click(".photo-tile");
  await page.waitForSelector("#photo-panel:not([hidden])");
  await page.click(".photo-panel__actions .is-danger");
  await page.waitForSelector("dialog[open]");
  await Promise.all([page.waitForResponse((r) => r.request().method() === "GET" && r.url().includes(`/trips/${tripId}`)), page.click("dialog button[type=submit]")]);
  await page.waitForFunction(() => document.querySelectorAll(".photo-tile").length === 2);
  check(true, "deleting a photo removes it from the trip");

  // 9. Mobile: timeline / map toggle and tab bar.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.reload({ waitUntil: "networkidle0" });
  await shot("05-trip-mobile-timeline");
  await page.click('.view-toggle button[data-view="map"]');
  await new Promise((r) => setTimeout(r, 1500));
  await shot("06-trip-mobile-map");
  check(await page.$eval(".trip-days", (e) => getComputedStyle(e).display === "none"), "mobile Map view hides the timeline");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  check(overflow === 0, "no horizontal overflow on mobile");

  // Phone, My trips: the place list is below the globe. Choosing a place
  // scrolls back up so the fly-to and the card can be seen.
  await page.goto(`${SITE}/trips.html`, { waitUntil: "networkidle0" });
  await page.waitForSelector("#globe .globe__canvas", { timeout: 30000 });
  await page.waitForSelector("#pin-list .pin-list__item");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await new Promise((r) => setTimeout(r, 300));
  await page.click("#pin-list .pin-list__item");
  await page.waitForSelector("#globe .globe__popup:not([hidden]) .pin-popup", { timeout: 15000 });
  const inView = await page.evaluate(() => {
    const box = document.getElementById("globe").getBoundingClientRect();
    const bar = document.getElementById("app-bar").offsetHeight;
    return box.top >= bar - 1 && box.top < innerHeight / 2;
  });
  check(inView, "phone: choosing a place scrolls up to the globe (below the app bar) and opens the card");
  const fits = await page.evaluate(() => {
    const g = document.getElementById("globe").getBoundingClientRect();
    const c = document.querySelector("#globe .globe__popup").getBoundingClientRect();
    const m = 6; // a real margin, not just touching the edge
    // Nothing on the globe may cover the card either (e.g. the trip badge).
    const covering = [...document.querySelectorAll(".trips-map .map-badge")].filter((b) => {
      if (getComputedStyle(b).display === "none" || b.hidden) return false;
      const r = b.getBoundingClientRect();
      return r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top;
    });
    const ok = c.top >= g.top + m && c.bottom <= g.bottom - m && c.left >= g.left + m && c.right <= g.right - m && covering.length === 0;
    return { ok, card: [c.top, c.bottom].map(Math.round), globe: [g.top, g.bottom].map(Math.round) };
  });
  check(fits.ok, `phone: the whole card (photo and button) fits inside the globe (card ${fits.card}, globe ${fits.globe})`);
  await shot("06b-trips-mobile-place");
  await page.keyboard.press("Escape");
  await page.setViewport({ width: 1440, height: 900 });

  // 10. My trips with pins; bug 002 live: end date before start date.
  await page.goto(`${SITE}/trips.html`, { waitUntil: "networkidle0" });
  await page.waitForSelector("#globe .globe__canvas", { timeout: 30000 });
  await page.waitForSelector("#pin-list .pin-list__item");
  // A city in the list brings its pin round and opens the same card the pin shows.
  await page.click("#pin-list .pin-list__item");
  await page.waitForSelector("#globe .globe__popup:not([hidden]) .pin-popup", { timeout: 15000 });
  const card = await page.$eval("#globe .globe__popup", (p) => ({
    title: p.querySelector(".pin-popup__title")?.textContent,
    link: p.querySelector("a")?.getAttribute("href"),
  }));
  check(Boolean(card.title) && card.link?.startsWith("trip.html?id="), `pin card shows the city and "Open trip" (${card.title})`);
  await shot("07b-trips-pin-card");
  await page.keyboard.press("Escape");
  await page.hover(".trip-row");
  await new Promise((r) => setTimeout(r, 800));
  await shot("07-trips");
  const row = await page.$eval(".trip-row .mono", (m) => m.textContent);
  // The 14 July photo was deleted in step 8, so the trip now spans only the
  // 15th: dates follow the photos, including when one is deleted.
  check(row.startsWith("15 Jul 2026"), `My trips dates follow the photos after a deletion (${row})`);
  await page.click(".trip-row .icon-btn");
  const menu = await page.$$eval(".menu button", (bs) => bs.map((b) => b.textContent));
  check(!menu.some((t) => /date/i.test(t)), `trip menu has no "Edit dates" (${menu.join(", ")})`);
  await page.keyboard.press("Escape");

  // 11. Account page, then delete everything.
  await page.goto(`${SITE}/account.html`, { waitUntil: "networkidle0" });
  await waitText("#email", EMAIL);
  await page.waitForSelector(".stats-grid strong");
  await shot("08-account");
  const stats = await page.$$eval(".stats-grid strong", (s) => s.map((e) => e.textContent).join(","));
  // The Lisbon photo was deleted in step 8: Porto + the GPS-less photo remain.
  check(stats === "1,2,1,1", `account stats: 1 trip, 2 photos, 1 city, 1 country (${stats})`);
  await page.type("input[name=confirm]", "delete"); // wrong case first
  await page.click("#delete-form button");
  await waitText("#delete-error", "Type DELETE");
  check(true, "delete needs DELETE typed exactly");
  await page.$eval("input[name=confirm]", (el) => (el.value = "DELETE"));
  await Promise.all([page.waitForNavigation({ waitUntil: "networkidle0", timeout: 60000 }), page.click("#delete-form button")]);
  check(page.url().endsWith("/index.html"), "account deleted, back on the landing page");
} catch (error) {
  await shot("FAILED").catch(() => {});
  const state = await page.evaluate(() => ({
    url: location.href,
    queue: [...document.querySelectorAll(".queue-item__status")].map((e) => e.textContent.trim()),
    count: document.getElementById("queue-count")?.textContent,
    viewTripHidden: document.getElementById("view-trip")?.hidden,
  })).catch(() => null);
  console.log("FAILED STATE:", JSON.stringify(state));
  throw error;
} finally {
  const csp = problems.filter((p) => p.includes("Content Security Policy") || p.includes("Refused"));
  // Expected: 400 = the deliberate wrong password (Cognito), 404 = polling while
  // a photo processes, 422 = the deliberate end-before-start dates.
  const real = problems.filter((p) => !/status of (400|404|422) \(\)/.test(p));
  console.log("\nCSP violations:", csp.length ? csp : "none");
  console.log("other console/page errors:", real.length ? real : "none");
  await browser.close();
  if (csp.length || real.length) process.exitCode = 1; // unexpected errors fail the run
}
