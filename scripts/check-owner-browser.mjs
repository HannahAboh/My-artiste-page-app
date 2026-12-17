// The owner's dashboard in a real browser (Joshua, 15 Dec 2026): myartist.page/owner looks like the artist dashboard,
// with Overview, Artists, Income and Beta in the side menu, and the crown "Owner" button in the artist dashboard
// (only for the owner). Every screen shape: phones upright and sideways, a small Android sideways, tablets both ways,
// laptop and big desktop. Nigerian and international artists, against the pretend services.
// SHOTS=folder saves screenshots.
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8871);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30"; w.env.ROOT_DOMAIN = "myartist.page";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const sizes = {
  phone: { ...devices["iPhone 13"] },
  "phone-sideways": { ...devices["iPhone 13 landscape"] },
  "small-android-sideways": { viewport: { width: 640, height: 360 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  tablet: { ...devices["iPad (gen 7)"] },
  "tablet-sideways": { ...devices["iPad (gen 7) landscape"] },
  laptop: { viewport: { width: 1366, height: 768 } },
  desktop: { viewport: { width: 1920, height: 1080 } },
};
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
// the side menu hides behind the Menu button (Joshua, 16 Dec): open it, then tap the item
const menu = async p => { await p.click("#hbBtn"); await p.waitForFunction(() => document.body.classList.contains("hb-open")); await p.waitForTimeout(450); };
const nav = async (p, to) => { await menu(p); await p.click(`.side-rail .sr-it[data-nav="${to}"]`); };
const fits = async (p, what) => {
  const r = await p.evaluate(() => {
    const wide = document.documentElement.scrollWidth > innerWidth + 1;
    const out = [...document.querySelectorAll("#main *")].filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.right > innerWidth + 1; }).map(e => e.className || e.tagName).slice(0, 3);
    return { wide, out };
  });
  ok(!r.wide && !r.out.length, `${what}: wider than the screen ${JSON.stringify(r.out)}`);
};

// sign up two real artists (Nigerian and American) so the dashboard has pages; the Nigerian one is the owner
async function signUp(email, cur) {
  const ctx = await b.newContext({ ...devices["iPhone 13"] }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`sign-up ${email}: ${e.message}`));
  await p.goto(`${w.origin}/join?plan=monthly&currency=${cur}`); await p.waitForSelector("#sum:not([hidden])");
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  const link = w.T.mail.find(m => m.to === email).text.match(/https?:\/\/\S+set-password\S*/)[0];
  await p.goto(link); await p.waitForTimeout(800);
  await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
  await p.click("button.btn.wide"); await p.waitForTimeout(1500);
  if (await p.$("[name=spotify]")) { await p.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); await p.click("button.btn.wide"); await p.waitForTimeout(2500); }
  const storage = await ctx.storageState(); await ctx.close();
  const acc = w.T.accounts.find(a => a.email === email);
  acc.country = cur === "NGN" ? "NG" : "US";
  return storage;
}
const ownerState = await signUp("owner-ng@example.com", "NGN");
const artistState = await signUp("artist-us@example.com", "USD");
w.env.OWNER_EMAILS = "owner-ng@example.com";
// more artists to look at: Nigerian and international, every status
const day = d => new Date(Date.now() + d * 864e5).toISOString();
for (const [name, cc, cur, extra] of [
  ["Ada Okafor", "NG", "NGN", { status: "active", paid_until: day(20), subscription_code: "SUB_1" }],
  ["Grace Ekpo", "NG", "NGN", { status: "active", beta: true }],
  ["Tobi Lawal", "NG", "NGN", { status: "past_due", paid_until: day(-2), grace_until: day(5), subscription_code: "SUB_2" }],
  ["Liam Carter With A Very Long Stage Name", "GB", "USD", { status: "locked", paid_until: day(-4), free_until: day(-4) }],
  ["The Morning Walk Podcast", "CA", "USD", { status: "active", beta: true }],
  ["Kojo Mensah", "GH", "USD", { status: "active", paid_until: day(24), free_until: day(24) }],
]) w.T.accounts.push({ id: randomUUID(), email: `${name.split(" ")[0].toLowerCase()}@example.com`, artist_name: name, slug: name.split(" ")[0].toLowerCase() + "-page", country: cc, currency: cur, plan: "monthly", onboarded: true, reminders_sent: 0, cancel_at_period_end: false, created_at: day(-Math.random() * 20), ...extra });
w.T.payments.push({ reference: "p1", account_id: null, email: "ada@example.com", plan: "monthly", amount: 517800, currency: "NGN", paid_at: new Date().toISOString() });

let i = 0;
for (const [size, opt] of Object.entries(sizes)) {
  const ctx = await b.newContext({ ...opt, storageState: ownerState, ...(SHOTS && { deviceScaleFactor: 2 }) }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`owner page (${size}): ${e.message}`));
  // from the artist dashboard: the crown Owner button
  await p.goto(`${w.origin}/dashboard`); await ready(p); await p.waitForTimeout(500);
  await menu(p);
  const crown = p.locator(".side-rail .sr-owner");
  ok(await crown.count() === 1 && await crown.isVisible(), `${size}: the owner has no Owner button in the dashboard menu`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-0-dashboard-menu.png` });
  await crown.scrollIntoViewIfNeeded(); await crown.click(); await p.waitForURL(/\/owner$/);
  await p.waitForSelector(".money2"); await p.waitForTimeout(900);
  ok(/Owner/.test(await p.textContent(".title")), `${size}: overview title`);
  // money first, and on screen straight away, even on a sideways phone (review, 16 Dec)
  const mb = await p.locator(".money2").boundingBox(), vh = p.viewportSize().height;
  ok(mb && mb.y + mb.height <= vh, `${size}: this month's money isn't fully on the first screen (bottom ${mb && Math.round(mb.y + mb.height)} of ${vh})`);
  ok((await p.textContent(".money2")).includes("₦5,000") && /New this month/.test(await p.textContent(".money2")), `${size}: money or change since last month`);
  // needs a look: why, and a button
  const needs = await p.textContent(".need >> nth=0").catch(() => "");
  ok(await p.locator(".need").count() === 2, `${size}: Needs a look should list the failed card and the paused page`);
  ok(/Card didn't go through/.test(await p.locator(".need").allTextContents().then(x => x.join(" "))), `${size}: no reason for the failed card`);
  ok(await p.locator(".need [data-restore]").count() === 1 && await p.locator('.need a[href^="mailto:"]').count() === 1, `${size}: Needs a look buttons`);
  await p.click(".need [data-restore]"); await p.waitForSelector("#yesRestore");
  ok(/Restore Liam/.test(await p.textContent(".ask")), `${size}: Restore from Needs a look asks first`);
  await p.click("#no"); await nav(p, "home"); await p.waitForSelector(".money2"); await p.waitForTimeout(700);
  await fits(p, `${size} overview`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-1-overview.png`, fullPage: true });
  // Artists: filter, search, open one, pause and restore
  await nav(p, "artists"); await p.waitForSelector("#list .rowlink"); await p.waitForTimeout(700);
  ok(await p.locator("#list .rowlink").count() === 8, `${size}: should list all 8 artists`);
  await fits(p, `${size} artists`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-2-artists.png` });
  await p.click('.chips [data-f="paused"]');
  ok(await p.locator("#list .rowlink").count() === 1, `${size}: Paused filter`);
  await p.click('.chips [data-f="all"]'); await p.fill("#q", "kojo");
  ok(await p.locator("#list .rowlink").count() === 1, `${size}: search`);
  await p.click("#list .rowlink"); await p.waitForSelector(".facts"); await p.waitForTimeout(700);
  ok(/Ghana/.test(await p.textContent(".facts")), `${size}: country name`);
  await p.click("#pause"); await p.waitForSelector("#yesPause");
  await fits(p, `${size} pause question`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-3-pause.png` });
  await p.click("#yesPause"); await p.waitForSelector("#restore");
  const kojo = w.T.accounts.find(a => a.email === "kojo@example.com");
  ok(kojo.status === "locked", `${size}: pause didn't pause`);
  await p.click("#restore"); await p.click("#yesRestore"); await p.waitForSelector("#pause");
  ok(kojo.status === "active" && kojo.free_until === kojo.paid_until, `${size}: restore didn't put the free month back`);
  // Income and Beta
  await nav(p, "income"); await p.waitForSelector(".pay"); await p.waitForTimeout(700);
  ok((await p.textContent("#main")).includes("₦5,000"), `${size}: income shows what the owner keeps`);
  await fits(p, `${size} income`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-4-income.png`, fullPage: true });
  await nav(p, "beta"); await p.waitForSelector(".state"); await p.waitForTimeout(700);
  await fits(p, `${size} beta`);
  ok(await p.locator('a[href="/beta"]').count() === 1, `${size}: link to the full beta page`);
  // open an artist's dashboard (17 Dec 2026): edit as them with a pink bar, bank view-only, then History
  const us = w.T.accounts.find(a => a.email === "artist-us@example.com");
  await nav(p, "artists"); await p.waitForSelector("#list .rowlink"); await p.fill("#q", "artist-us");
  await p.click("#list .rowlink"); await p.waitForSelector(".big-open");
  ok(await p.locator("#history").count() === 1, `${size}: no History on the artist screen`);
  await p.click(".big-open"); await p.waitForURL(/\/dashboard\?as=/); await ready(p); await p.waitForTimeout(900);
  const barBox = await p.locator(".owner-bar").boundingBox();
  ok(barBox && barBox.y >= 0 && barBox.y + barBox.height <= p.viewportSize().height / 2, `${size}: the "editing as the owner" bar isn't showing at the top`);
  ok(/You're editing .+ as the owner/.test(await p.textContent(".owner-bar").catch(() => "")), `${size}: owner bar words`);
  ok(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), `${size}: owner view is wider than the screen`);
  const en = await p.evaluate(() => [...document.querySelectorAll("#g-payouts .inner input, #g-payouts .inner select")].filter(e => !e.disabled).map(e => e.id || e.name || e.type));
  ok(!en.length, `${size}: bank details can be changed in owner view ${en.join(",")}`);
  const words = `Fixed by the owner on ${size}`;
  await p.evaluate(w => { const t = document.querySelector('[data-k="short"]'); t.value = w; t.dispatchEvent(new Event("input", { bubbles: true })); }, words);
  await p.waitForTimeout(2200);
  ok(w.T.pages.get(us.id)?.draft?.dash?.short === words, `${size}: the change wasn't saved to the artist's page (${JSON.stringify(w.T.pages.get(us.id)?.draft?.dash?.short)})`);
  ok(w.T.pages.get(w.T.accounts.find(a => a.email === "owner-ng@example.com").id)?.draft?.dash?.short !== words, `${size}: the change went to the owner's own page`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-5-owner-view.png` });
  await p.click(".owner-bar a"); await p.waitForSelector("#history .hrow"); await p.waitForTimeout(700);
  ok(/Saved changes/.test(await p.textContent("#history")), `${size}: History doesn't show the change`);
  await fits(p, `${size} artist with History`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${size}-6-history.png`, fullPage: true });
  // back to the artist dashboard from the side menu
  ok(!(await p.evaluate(() => document.body.classList.contains("hb-open"))), `${size}: the menu stays open after choosing a page`);
  await menu(p);
  const back = p.locator('.sr-foot a[href="/dashboard"]'); await back.scrollIntoViewIfNeeded();
  ok(await back.isVisible(), `${size}: no way back to the artist dashboard`);
  await ctx.close(); i++;
}

// an ordinary artist: no Owner button, and /owner says no
{
  const ctx = await b.newContext({ ...devices["iPhone 13"], storageState: artistState }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage();
  await p.goto(`${w.origin}/dashboard`); await ready(p); await p.waitForTimeout(500);
  await menu(p);
  ok(!(await p.locator(".sr-owner").isVisible()), "an ordinary artist sees the Owner button");
  await p.goto(`${w.origin}/owner`); await p.waitForSelector(".msg");
  ok(/only for the site owner/.test(await p.textContent(".msg")), "an ordinary artist can open /owner");
  ok(!(await p.textContent("body")).includes("kojo@example.com"), "an ordinary artist sees other artists' emails");
  await ctx.close();
}
// the beta page's top button goes back to the owner dashboard
{
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 }, storageState: ownerState }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); await p.goto(`${w.origin}/beta`); await p.waitForSelector(".state");
  ok(await p.locator('header a[href="/owner"]').count() === 1, "beta page has no Owner button");
  await ctx.close();
}

await b.close(); await w.close?.();
if (w.T.errors.length) bad.push(...w.T.errors);
if (bad.length) { console.error(bad.map(x => "not ok - " + x).join("\n")); process.exit(1); }
console.log(`ok - owner dashboard on ${i} screen shapes, Nigerian and international artists; ordinary artists can't see it`);
process.exit(0);
