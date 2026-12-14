// The free first month from start to finish, in a real (headless) browser, against a pretend database that
// keeps the real database's rules (supabase/schema.sql): a Nigerian and an international artist each
// sign up with just an email (no card), open the email link, set a password, paste a Spotify link, land in the
// dashboard, tap Publish, and fans see the page. Then 30 days pass: the page shows "Coming back soon"
// until they pay, and paying brings it back. Joshua, 14 Dec 2026.
// Run with: node scripts/check-free-month.mjs
import assert from "node:assert/strict";
import { start } from "./e2e-server.mjs";
import worker from "../worker/index.js";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  try { ({ chromium } = (await import(process.env.PLAYWRIGHT || "/opt/node-tools/node_modules/playwright/index.js")).default); }
  catch { console.log("Skipped: Playwright isn't installed."); process.exit(0); }
}

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};
const w = await start(8797);
w.env.FREE_DAYS = "30";                // as in wrangler.toml
w.env.PLAN_CURRENCIES = "NGN";         // as live today: everyone pays in naira until dollars are switched on
const browser = await chromium.launch();
const ARTISTS = [
  ["Nigerian artist", "NG", "ada.ng@example.com", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"],
  ["International artist (US)", "US", "sam.us@example.com", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"],
];
const status = async slug => (await w.handle(new Request(`${w.origin}/p/${slug}`))).status;

try {
  for (const [label, country, email, spotify] of ARTISTS) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes/, r => r.abort());
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(`${page.url()}: ${e.message}`));
    page.on("dialog", d => { errors.push("a pop-up dialog appeared: " + d.message()); d.dismiss(); });
    w.T.errors.length = 0;

    // 1. sign up with only an email: no card, no Paystack
    await page.goto(`${w.origin}/join?plan=monthly&country=${country}`);
    await page.waitForFunction(() => document.querySelector("#freeNote") && !document.querySelector("#freeNote").hidden);
    assert.match(await page.textContent("#freeNote"), /No card needed/);
    await page.fill("[name=email]", email);
    await page.click("#go");
    await page.waitForFunction(() => /Check your email/.test(document.querySelector(".title")?.textContent || ""));
    const acc = () => w.T.accounts.find(a => a.email === email);
    assert.equal(acc().status, "active"); assert.ok(acc().free_until, "the free month is remembered");
    assert.equal(w.T.tx.size ? [...w.T.tx.values()].filter(t => t.email === email).length : 0, 0, "no Paystack payment was started");
    ok(`${label}: signs up with just an email, no card`);

    // 2. the email link: set a password, paste the Spotify link, land in the dashboard
    const link = w.T.mail.filter(m => m.to === email).at(-1).text.match(/https?:\/\/\S+set-password\S+/)[0];
    await page.goto(link);
    await page.fill("[name=pw]", "password123"); await page.fill("[name=pw2]", "password123"); await page.click("#go");
    await page.waitForURL(/start/);
    await page.fill("[name=spotify]", spotify); await page.click("#go");
    await page.waitForURL(/dashboard/);
    await page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    const slug = acc().slug; assert.ok(slug, "they have a web name");
    assert.equal(await status(slug), 503, "before Publish, fans see 'coming soon' (nothing is public until they publish)");
    ok(`${label}: email link, password, Spotify link, dashboard; page waits for Publish`);

    // 3. Publish: fans see the page
    await page.waitForTimeout(1200);
    await page.locator("[data-publish]:visible").first().click();
    await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 8000 });
    assert.equal(await status(slug), 200, "after Publish, fans see the page");
    assert.deepEqual(w.T.errors, [], "the database accepted every save");
    ok(`${label}: Publish works and the page is live`);

    // 4. 30 days later, unpaid: the page pauses ("Coming back soon"), the dashboard asks them to pay
    acc().paid_until = acc().free_until = new Date(Date.now() - 3600e3).toISOString();
    // the real daily timer, with its calls going to the pretend services
    const jobs = [], realFetch = globalThis.fetch; globalThis.fetch = w.fetcher;
    try { await worker.scheduled({ cron: "0 8 * * *" }, w.env, { waitUntil: p => jobs.push(p) }); await Promise.all(jobs); }
    finally { globalThis.fetch = realFetch; }
    assert.equal(acc().status, "locked");
    assert.equal(await status(slug), 503, "after the free month, unpaid: Coming back soon");
    assert.ok(w.T.mail.some(m => m.to === email && /free month/i.test(m.subject)), "they get the 'free month ended' email");
    ok(`${label}: day 30 unpaid, the page pauses and they get an email`);

    // 5. they pay: the page is back, exactly as published
    await page.goto(`${w.origin}/join?plan=monthly&renew=1&country=${country}`);
    await page.waitForFunction(() => document.querySelector("#sum") && !document.querySelector("#sum").hidden);
    await page.fill("[name=email]", email).catch(() => {});
    await page.click("#go"); await page.waitForURL(/__paystack/);
    await page.click("#pay"); await page.waitForURL(/welcome|dashboard|account/);
    assert.equal(acc().status, "active", "paying unpauses the account");
    assert.equal(await status(slug), 200, "the page is back after paying");
    assert.deepEqual(errors, [], `${label}: script errors`);
    assert.deepEqual(w.T.errors, [], "the database accepted every save");
    ok(`${label}: paying brings the page straight back`);
    await ctx.close();
  }
  console.log(`\nAll ${n} free-month checks passed.`);
} finally {
  console.error = quiet;
  await browser.close(); await w.close();
}
