// Share (Copy link / Visit my page) under Preview and Publish in the dashboard + an empty short bio shows nothing on the page (Joshua, 16 Dec 2026).
// Nigerian + international artist, on every screen shape, against the pretend services.
import { createRequire } from "node:module";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8853);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30";
const b = await chromium.launch();
const bad = [];
let n = 0;
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const side = (wd, ht) => ({ viewport: { width: wd, height: ht }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const sizes = [
  ["iPhone upright", { ...devices["iPhone 13"] }],
  ["iPhone sideways", { ...devices["iPhone 13 landscape"] }],
  ["small Android sideways", side(640, 360)],
  ["iPhone SE", { ...devices["iPhone SE"] }],
  ["tablet upright", { ...devices["iPad (gen 7)"] }],
  ["tablet sideways", { ...devices["iPad (gen 7) landscape"] }],
  ["laptop", { viewport: { width: 1366, height: 768 } }],
  ["big desktop", { viewport: { width: 1920, height: 1080 } }],
];

// a page as fans see it, opened at a screen size: is there a short bio, and does anything run off the screen?
async function pageLook(ctx, url) {
  const p = await ctx.newPage(); await p.goto(url); await p.waitForTimeout(500);
  const r = await p.evaluate(() => ({
    short: [...document.querySelectorAll("#bio .bio-short, #bio .side-bio")].map(e => e.textContent),
    lowerKids: document.querySelector("#bio .lower")?.children.length ?? -1,
    over: document.scrollingElement.scrollWidth - innerWidth,
    name: document.querySelector("#bio .sig")?.textContent || "",
  }));
  await p.close(); return r;
}

for (const [cc, cur] of [["ng", "NGN"], ["us", "USD"]]) {
  const email = `mypage-${cc}@example.com`;
  const ctx = await b.newContext({ ...devices["iPhone 13"] });
  await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`${cc} sign-up script error: ${e.message}`));
  await p.goto(`${w.origin}/join?plan=monthly&currency=${cur}`); await p.waitForSelector("#sum:not([hidden])");
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  const link = w.T.mail.find(m => m.to === email).text.match(/https?:\/\/\S+set-password\S*/)[0];
  await p.goto(link); await p.waitForTimeout(800);
  await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
  await p.click("button.btn.wide"); await p.waitForTimeout(1500);
  if (await p.$("[name=spotify]")) { await p.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); await p.click("button.btn.wide"); await p.waitForTimeout(2500); }
  const storage = await ctx.storageState(); await ctx.close();
  const acc = w.T.accounts.find(a => a.email === email);
  const pageUrl = `${w.origin}/p/${acc.slug}`;

  // 1. not published yet: the button is there on every screen, goes to their page, and the note says "Coming soon"
  for (const [dev, opt] of sizes) {
    const c = await b.newContext({ ...opt, storageState: storage, permissions: ["clipboard-read", "clipboard-write"] }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} ${dev} script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(700);
    const tag = `${cc} ${dev}`;
    ok(await q.$eval("#shareOpts", e => e.hidden), `${tag}: Copy link / Visit my page show before tapping Share`);
    await q.$eval("#shareBtn", e => e.scrollIntoView({ block: "center" })); await q.waitForTimeout(300);
    const below = await q.evaluate(() => { const s = document.getElementById("shareBtn").getBoundingClientRect(), pv = document.querySelector(".panel [data-preview]").getBoundingClientRect(); return s.top >= pv.bottom - 1; });
    ok(below, `${tag}: Share isn't under Preview and Publish`);
    await q.click("#shareBtn"); await q.waitForTimeout(300);
    await q.click("#shareCopy"); await q.waitForTimeout(400);
    const clip = await q.evaluate(() => navigator.clipboard.readText()).catch(() => "");
    ok(clip === pageUrl, `${tag}: Copy link copied "${clip}"`);
    ok(/link copied/i.test(await q.$eval("body", e => e.innerText)), `${tag}: no "Link copied" message`);
    const r = await q.evaluate(() => {
      const H = document.documentElement, app = document.getElementById("app");
      const sc = H.classList.contains("ios-scroll") ? app : document.scrollingElement;
      const home = document.querySelector('.panel [data-mypage]'), share = document.getElementById("shareBtn"), copy = document.getElementById("shareCopy");
      const vis = el => !!el && el.offsetParent !== null && getComputedStyle(el).visibility !== "hidden";
      const inside = el => { if (!vis(el)) return false; el.scrollIntoView({ block: "nearest" }); const b = el.getBoundingClientRect(); return b.left >= -1 && b.right <= innerWidth + 1 && b.top >= -1 && b.bottom <= innerHeight + 1 && b.width > 40; };
      return { homeHref: home?.href, homeVis: vis(home), homeIn: inside(home) && inside(copy) && inside(share),
        homeText: home?.textContent,
        note: document.getElementById("viewNote")?.hidden ? "" : document.getElementById("viewNote")?.textContent,
        over: Math.max(document.scrollingElement.scrollWidth, sc.scrollWidth) - innerWidth };
    });
    ok(r.homeVis && r.homeIn, `${tag}: Share, Copy link or Visit my page missing or cut off on Home`);
    ok(/visit my page/i.test(r.homeText || ""), `${tag}: Visit button says "${r.homeText}"`);
    ok(r.homeHref === pageUrl, `${tag}: Visit my page goes to ${r.homeHref}, not ${pageUrl}`);
    ok(/not published yet/i.test(r.note) && /coming soon/i.test(r.note), `${tag}: unpublished note says "${r.note}"`);
    ok(r.over <= 1, `${tag}: dashboard is ${r.over}px wider than the screen`);
    // Settings > Free address has Open too
    await q.evaluate(() => document.querySelector('[data-nav="settings:"]').click()); await q.waitForTimeout(500);
    ok(await q.$eval('#st [data-mypage], [data-screen="settings"] [data-mypage]', a => a.href).catch(() => "") === pageUrl, `${tag}: Settings has no Open link to the page`);
    await c.close(); n++;
  }
  ok((await fetch(pageUrl)).status !== 200 || /coming soon/i.test(await (await fetch(pageUrl)).text()), `${cc}: unpublished page should show Coming soon`);

  // 2. empty the short bio, save, publish: the note goes, the button opens the real page, and the page has no short bio
  {
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} publish script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    await q.evaluate(() => document.querySelector('[data-nav="page:g-profile"]').click()); await q.waitForTimeout(600);
    ok(/optional/i.test(await q.$eval("#f-short", e => e.parentElement.innerText).catch(() => "")), `${cc}: Short bio isn't marked Optional`);
    await q.fill("#f-short", ""); await q.waitForTimeout(300);
    await q.evaluate(() => document.querySelector('[data-gs="profile"]').click()); await q.waitForTimeout(1500);
    const pub = q.waitForResponse(r => r.url().includes("/api/page/publish"));
    await q.evaluate(() => document.querySelector("[data-publish]:not([disabled])")?.click());
    await pub; await q.waitForTimeout(800);
    // the dashboard preview has no short bio either
    const pv = await q.evaluate(() => { const f = [...document.querySelectorAll("[data-frame]")].find(x => x.contentDocument?.querySelector("#bio")); return f ? f.contentDocument.querySelectorAll("#bio .bio-short, #bio .side-bio").length : -1; });
    ok(pv === 0 || pv === -1, `${cc}: dashboard preview still has ${pv} short-bio lines`);
    await q.evaluate(() => document.querySelector('[data-nav="home:"]').click()); await q.waitForTimeout(500);
    ok(await q.$eval("#viewNote", e => e.hidden), `${cc}: note still shows after publishing`);
    await q.click("#shareBtn"); await q.waitForTimeout(300);
    const [tab] = await Promise.all([c.waitForEvent("page"), q.click(".panel [data-mypage]")]);
    await tab.waitForLoadState(); ok(tab.url() === pageUrl, `${cc}: View my page opened ${tab.url()}`);
    ok(await tab.$("#bio") !== null, `${cc}: View my page didn't open the artist's page`);
    await tab.close();
    // a change not published yet: the note says fans see the last published version
    await q.evaluate(() => document.querySelector('[data-nav="page:g-profile"]').click()); await q.waitForTimeout(400);
    await q.fill("#f-desc", "Singer and writer"); await q.waitForTimeout(1300);
    await q.evaluate(() => document.querySelector('[data-nav="home:"]').click()); await q.waitForTimeout(500);
    ok(/last published version/i.test(await q.$eval("#viewNote", e => e.hidden ? "" : e.textContent)), `${cc}: note doesn't mention unpublished changes`);
    await c.close(); n++;
  }
  // the published page on every screen: no short bio, no empty line, name still there, nothing off the screen
  for (const [dev, opt] of sizes) {
    const c = await b.newContext(opt); await c.route(block, r => r.abort());
    const r = await pageLook(c, pageUrl);
    ok(r.short.length === 0, `${cc} ${dev}: empty short bio still on the page (${JSON.stringify(r.short)})`);
    ok(r.lowerKids === 1 && r.name.trim(), `${cc} ${dev}: name area has ${r.lowerKids} items, name "${r.name}"`);
    ok(r.over <= 1, `${cc} ${dev}: page is ${r.over}px wider than the screen`);
    await c.close(); n++;
  }
  // with a short bio it shows as before
  {
    const pg = [...w.T.pages.values()].find(x => x.account_id === acc.id);
    const keep = JSON.stringify(pg.live); pg.live.bio.short = "Lines about me."; pg.live.dash && (pg.live.dash.short = "Lines about me.");
    const c = await b.newContext({ ...devices["iPhone 13"] }); await c.route(block, r => r.abort());
    const r = await pageLook(c, pageUrl);
    ok(r.short.includes("Lines about me."), `${cc}: short bio doesn't show when filled in`);
    await c.close(); pg.live = JSON.parse(keep); n++;
  }
  // their own domain connected: the button goes there
  {
    acc.custom_domain = `${cc}-artist-example.com`;
    const c = await b.newContext({ viewport: { width: 1366, height: 768 }, storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(500);
    ok(await q.$eval(".panel [data-mypage]", a => a.href) === `https://${acc.custom_domain}/`, `${cc}: with a custom domain the button should open it`);
    await c.close(); acc.custom_domain = null; n++;
  }
  // paused: the note says fans see "coming back soon"
  {
    const was = { s: acc.status, p: acc.paid_until, f: acc.free_until };
    acc.status = "locked"; acc.paid_until = acc.free_until = new Date(Date.now() - 1000).toISOString();
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(500);
    ok(/coming back soon/i.test(await q.$eval("#viewNote", e => e.hidden ? "" : e.textContent)), `${cc}: paused note missing`);
    await c.close(); Object.assign(acc, { status: was.s, paid_until: was.p, free_until: was.f }); n++;
  }
}
await b.close(); await w.close();
if (bad.length) { console.log("not ok\n- " + bad.join("\n- ")); process.exit(1); }
console.log(`All ${n} Share + empty bio checks passed (NG + international; phone upright/sideways, small Android sideways, iPhone SE, tablet both ways, laptop, big desktop).`);
