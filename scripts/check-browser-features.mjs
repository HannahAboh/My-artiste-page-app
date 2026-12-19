// The Alerts bell, Cancel my plan and buying a domain, in a real (headless) browser, for several artists
// on a phone and a laptop. Everything is pretend (see e2e-server.mjs). Run with: npm run test:browser
// Set SHOTS=folder to save screenshots of each step.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { start } from "./e2e-server.mjs";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  try { ({ chromium } = (await import(process.env.PLAYWRIGHT || "/opt/node-tools/node_modules/playwright/index.js")).default); }
  catch { console.log("Skipped: Playwright isn't installed."); process.exit(0); }
}

let n = 0;
/** The dashboard's side menu sits behind the Menu button (Joshua, 16 Dec): open it first. */
async function openMenu(page) {
  if (await page.evaluate(() => document.body.classList.contains("hb") && !document.body.classList.contains("hb-open"))) { await page.click("#hbBtn"); await page.waitForTimeout(450); }
}
/** Side menu: pages inside a group (Your page, Money) show once their main button is tapped. */
async function navTo(page, nav) {
  if (nav === "settings:" || nav === "help:") { // these sit under the profile picture, top right (Joshua, 16 Dec)
    if (await page.locator("#meBtn").count()) { await page.keyboard.press("Escape"); await page.click("#meBtn"); await page.click(`[data-me="${nav}"]`); return; }
  }
  await openMenu(page);
  const it = page.locator(`.side-rail .sr-it[data-nav="${nav}"]`);
  const grp = it.locator("xpath=ancestor::div[contains(@class,'sr-grp')]");
  if (await grp.count() && !(await grp.evaluate(g => g.classList.contains("open")))) { await grp.locator(".sr-head").click(); await page.waitForTimeout(320); }
  await it.click();
}
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};
const SHOTS = process.env.SHOTS; if (SHOTS) await mkdir(SHOTS, { recursive: true });
const w = await start(8798);
w.env.INSTANT_CLAIM = "on"; // these screens cover the "build your page straight after paying" way (a switch since pen test 3, 19 Dec; off by default)
const browser = await chromium.launch();
// things that happen after the artist last opened Alerts (a few seconds apart, newest last)
let t0 = 0; const ago = mins => (mins > 60 * 24 ? new Date(Date.now() - mins * 60000) : new Date(t0 + (200 - mins) * 10)).toISOString();

const ARTISTS = [
  ["Tems Solo", "https://open.spotify.com/artist/" + "A".repeat(22), "temssolo", "phone", 390, 844],
  ["Ọlá & The Band", "https://open.spotify.com/artist/" + "B".repeat(22), "olatheband", "laptop", 1440, 900],
  ["Talk Lagos", "https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk", "talklagos", "phone", 390, 844],
];

try {
  for (const [name, link, label, size, width, height] of ARTISTS) {
    const email = `${label}@example.com`;
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes/, r => r.abort());
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(`${page.url()}: ${e.message}`));
    page.on("dialog", d => { errors.push("a pop-up dialog appeared: " + d.message()); d.dismiss(); });
    const clean = what => assert.deepEqual(errors, [], `${name}: script errors ${what}`);
    const shot = async (f, sel) => { if (!SHOTS) return; await page.waitForTimeout(1300); if (sel) await page.locator(sel).first().evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${label}-${size}-${f}.png` }); };
    const ready = () => page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    const nav = v => navTo(page, v);

    // sign up and pay, then close the "Payment successful" screen and use the backup email: password, then Spotify link
    await page.goto(w.origin + "/join?plan=monthly");
    await page.waitForFunction(() => document.querySelector("#sum") && !document.querySelector("#sum").hidden);
    await page.fill("[name=email]", email);
    await page.click("#go"); await page.waitForURL(/__paystack/); await page.click("#pay"); await page.waitForURL(/welcome/);
    await page.waitForSelector("#spForm:not([hidden])");
    const setPw = w.T.mail.filter(m => m.to === email).at(-1).text.match(/https?:\/\/\S+set-password\S+/)[0];
    await page.goto(setPw); await page.fill("[name=pw]", "password123"); await page.fill("[name=pw2]", "password123");
    await page.click("#go"); await page.waitForURL(/start/);
    await page.fill("[name=spotify]", link); await page.click("#go"); await page.waitForURL(/dashboard/); await ready();
    const acc = w.T.accounts.find(a => a.email === email);
    acc.subscription_code = "SUB_" + label; acc.subscription_token = "tok";
    // a brand-new artist: no alerts at all
    assert.equal(await page.isHidden("#bellCount"), true, "a new artist has no red number");
    await page.click(".bell"); await page.waitForTimeout(300);
    assert.match(await page.textContent("#actList"), /Nothing yet/);
    clean("signing up");

    // --- 1. Alerts: real things from fans show on the bell and the side items ---
    await navTo(page, "page:g-shows"); await page.click("#eventAdd"); await page.fill("#en0", "Praise Night");
    await page.waitForTimeout(1200); // saved as a draft
    await page.waitForTimeout(3000); t0 = Date.now() - 2500;
    const evId = (w.T.pages.get(acc.id).draft.dash.events || [])[0]?.id;
    w.T.earnings.push({ reference: "d-" + label, account_id: acc.id, kind: "donation", amount: 500000, fee: 0, net: 500000, currency: "NGN", fan_name: "Tobi Adeyemi", paid_at: ago(12) });
    w.T.orders.push({ id: "MAP-" + label.slice(0, 6).toUpperCase(), reference: "o-" + label, account_id: acc.id, status: "paid", items: [{ name: "Tour tee", option: "M", qty: 1, price: 1500000 }], delivery: { name: "Lagos rider", price: 0 },
      subtotal: 1500000, delivery_fee: 0, total: 1500000, currency: "NGN", fan_name: "Ada Okafor", fan_email: "ada@example.com", fan_phone: "0800", address: "2 Allen Ave, Ikeja", paid_at: ago(60) });
    w.T.bookings.push({ id: w.T.bookings.length + 1, account_id: acc.id, kind: "Wedding", name: "Lagos Jazz Café", email: "jazz@example.com", event_date: "2026-12-20", venue: "Lagos", message: "Can you sing at our wedding?", status: "New", created_at: ago(180) });
    w.T.bookings.push({ id: w.T.bookings.length + 1, account_id: acc.id, kind: "Registration", name: "Chiamaka Eze", email: "chi@example.com", venue: evId, message: "Registered", status: "New", created_at: ago(30) });
    w.T.fans.push({ id: w.T.fans.length + 1, account_id: acc.id, email: "kunle@example.com", source: "page", created_at: ago(5) });
    w.T.fans.push({ id: w.T.fans.length + 1, account_id: acc.id, email: "old.fan@example.com", source: "page", created_at: ago(60 * 24 * 30) }); // a month ago: not new
    await page.reload(); await ready();
    assert.equal(await page.textContent("#bellCount"), "5", "donation, order, booking, registration and the new fan");
    await openMenu(page);
    const badge = async v => (await page.locator(`.side-rail .sr-it[data-nav="${v}"] .badge`).isVisible()) ? page.textContent(`.side-rail .sr-it[data-nav="${v}"] .badge`) : "";
    const head = async g => { const b = page.locator(`.sr-grp[data-grp="${g}"] .sr-head .badge`); return (await b.isVisible()) ? b.textContent() : ""; };
    assert.equal(await head("events"), "2", "closed Events adds up Tours/Events and Bookings");
    assert.equal(await head("money"), "2", "closed Income shows the donation and the order");
    assert.equal(await head("profile"), "", "nothing new under Profile");
    assert.equal(await badge("fans:"), "1");
    await shot("1-bell");
    await page.click('.sr-grp[data-grp="money"] .sr-head'); await page.waitForTimeout(350);
    assert.equal(await badge("earnings:"), "2", "money and orders on Earnings");
    assert.equal(await head("money"), "", "an open group shows the numbers on its pages instead");
    await page.click('.sr-grp[data-grp="events"] .sr-head'); await page.waitForTimeout(350);
    assert.equal(await page.locator('.sr-grp[data-grp="money"]').evaluate(g => g.classList.contains("open")), false, "one group open at a time");
    assert.equal(await badge("page:g-booking"), "1");
    assert.equal(await badge("page:g-shows"), "1", "registrations on Tours/Events");
    await shot("1b-menu-open");
    await page.keyboard.press("Escape"); await page.waitForTimeout(450); // close the menu again
    await page.click(".bell"); await page.waitForTimeout(500);
    const list = await page.textContent("#actList");
    for (const t of ["Tobi Adeyemi sent you ₦5,000", "New order: Tour tee", "Booking request from Lagos Jazz Café", "Chiamaka Eze registered for Praise Night", "kunle@example.com"]) assert.ok(list.replace(/\s+/g, " ").includes(t), `alerts list shows "${t}"`);
    assert.match(await page.textContent("#actStats"), /₦20,000[\s\S]*Received in the last 7 days/);
    await shot("2-alerts");
    await page.waitForTimeout(600);
    assert.equal(await page.isHidden("#bellCount"), true, "opening Alerts clears the bell");
    await page.waitForTimeout(1200); await page.reload(); await ready();
    assert.equal(await page.isHidden("#bellCount"), true, "and it stays cleared after a reload");
    // something new while the dashboard is open
    w.T.fans.push({ id: w.T.fans.length + 1, account_id: acc.id, email: "new.fan@example.com", source: "page", created_at: new Date().toISOString() });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction(() => document.querySelector("#bellCount").textContent === "1", null, { timeout: 5000 });
    assert.match(await page.textContent("#toast"), /New fan joined/);
    await nav("fans:"); await page.waitForTimeout(300);
    assert.ok(!(await badge("fans:")), "opening Mailing list clears its number");
    clean("using Alerts");
    ok(`${name} (${size}): the bell and red numbers count real donations, orders, bookings, registrations and fans; opening them clears them`);

    // --- 2. Cancel my plan, then restart ---
    await nav("settings:"); await page.click("#stCancel");
    assert.match(await page.textContent("#stCancelled"), /Cancel your plan\? You won't be charged again/);
    await shot("3-cancel-ask", "#stCancelled");
    await page.click("#stCancelNo"); assert.equal(await page.isHidden("#stCancelled"), true, "Keep my plan changes nothing");
    assert.equal(acc.cancel_at_period_end, false);
    await page.click("#stCancel"); await page.click("#stCancelYes");
    await page.waitForFunction(() => /cancelled and you won't be charged/.test(document.querySelector("#stCancelled").textContent));
    assert.equal(acc.cancel_at_period_end, true); assert.equal(acc.status, "active");
    assert.match(await page.textContent("#stCancel"), /Restart my plan/);
    assert.match(await page.textContent("#stBill"), /Ends/);
    await shot("4-cancelled", "#stCancelled");
    await page.reload(); await ready(); await nav("settings:");
    assert.match(await page.textContent("#stCancel"), /Restart my plan/, "still cancelled after a reload");
    await page.click("#stCancel"); await page.waitForFunction(() => /Cancel my plan/.test(document.querySelector("#stCancel").textContent));
    assert.equal(acc.cancel_at_period_end, false);
    clean("cancelling");
    ok(`${name} (${size}): Cancel my plan asks first, cancels for real, and Restart my plan turns it back on`);

    // --- 3. Buy a domain ---
    await nav("settings:"); await page.fill("#dmQ", name); await page.click("#dmGo");
    await page.waitForFunction(() => document.querySelectorAll("#dmRes .dm-row").length > 2);
    const res = await page.textContent("#dmRes");
    assert.match(res, new RegExp(`${label}\\.com\\s*₦38,000 a year \\+ ₦[\\d,]+ Paystack fee`));
    assert.match(res, new RegExp(`${label}\\.com\\.ng`)); assert.match(res, /Taken/, ".org is shown as taken (too dear for us)");
    await page.click(`[data-dm-pick="${label}.com"]`);
    assert.match(await page.textContent("#dmBuy"), /Billed separately from your page plan/);
    await shot("5-domain-search", "#dmBuy");
    await page.click("#dmPay"); await page.waitForURL(/__paystack/); await page.click("#pay");
    await page.waitForURL(/dashboard/); await ready();
    await page.waitForFunction(() => /Setting up|Live/.test(document.querySelector("#dmLive")?.textContent || ""), null, { timeout: 8000 });
    await shot("6-domain-setting-up", "#dmLive");
    w.T.domains.filter(d => d.account_id === acc.id).forEach(d => { d.updated_at = "2000-01-01"; });
    await page.reload(); await ready(); await nav("settings:");
    await page.waitForFunction(l => new RegExp(`${l}\\.com[\\s\\S]*Live`).test(document.querySelector("#dmLive").textContent), label, { timeout: 8000 });
    assert.match(await page.textContent("#stBill"), new RegExp(`Domain\\s*${label}\\.com`));
    assert.equal(acc.custom_domain, `${label}.com`);
    assert.equal(await page.isHidden("#dmTabs"), true, "one domain at a time");
    await shot("7-domain-live", "#dmLive");
    clean("buying a domain");
    ok(`${name} (${size}): search, pay on Paystack, come back to "Setting up", then "Live" with a Domain line on the bill`);
    await ctx.close();
  }
  assert.deepEqual(w.T.errors, [], "no unknown calls in the pretend world");
} finally {
  await browser.close(); await w.close(); console.error = quiet;
}
console.log(`\nAll ${n} browser checks for Alerts, Cancel and Domains passed.`);
