// iPhone top bar + empty bio photo (Joshua, 15 Dec 2026).
// 1. On iPhone/iPad the dashboard scrolls in its own box that starts under the clock bar, so nothing slides above
//    the DASHBOARD header; the header, Publish bar and side menu stay put; no sideways shake on any screen.
// 2. An artist who signed up without Spotify sees an empty photo box ("Add a photo"), never the sample photo.
import { createRequire } from "node:module";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8861);
w.env.FREE_DAYS = "30";
const b = await chromium.launch();
const bad = []; const ok = (c, m) => { if (!c) bad.push(m); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const DESK = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const sizes = [
  ["iPhone SE", { ...devices["iPhone SE"] }, true], ["iPhone mini", { ...devices["iPhone 12 Mini"] }, true], ["iPhone 13", { ...devices["iPhone 13"] }, true], ["iPhone 15 Pro Max", { ...devices["iPhone 15 Pro Max"] }, true],
  ["iPhone sideways", { ...devices["iPhone 13 landscape"] }, true], ["iPad upright", { ...devices["iPad (gen 7)"] }, true],
  ["iPad sideways", { ...devices["iPad Pro 11 landscape"] }, true], ["small Android sideways", { ...devices["Galaxy S9+ landscape"] }, false],
  ["Android", { ...devices["Pixel 7"] }, false], ["laptop", { viewport: { width: 1366, height: 760 }, userAgent: DESK }, false],
  ["big desktop", { viewport: { width: 1920, height: 1080 }, userAgent: DESK }, false],
];

async function signUp(email, spotify) {
  const ctx = await b.newContext({ ...devices["iPhone 13"] }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`sign-up script error: ${e.message}`));
  await p.goto(`${w.origin}/join?plan=monthly`); await p.waitForSelector("#sum:not([hidden])");
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  const link = w.T.mail.find(m => m.to === email).text.match(/https?:\/\/\S+set-password\S*/)[0];
  await p.goto(link); await p.waitForTimeout(800);
  await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
  await p.click("button.btn.wide"); await p.waitForTimeout(1500);
  if (await p.$("[name=spotify]")) {
    if (spotify) { await p.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); await p.click("button.btn.wide"); }
    else { if (await p.$("[name=artistName]")) await p.fill("[name=artistName]", "Test Artist"); await p.click("#skip"); }
    await p.waitForTimeout(2500);
  }
  const s = await ctx.storageState(); await ctx.close(); return s;
}

const blank = await signUp("test-artist@example.com", false);
const spot = await signUp("spotify-artist@example.com", true);

for (const [dev, opt, apple] of sizes) {
  const c = await b.newContext({ ...opt, storageState: blank }); await c.route(block, r => r.abort());
  const q = await c.newPage(); q.on("pageerror", e => bad.push(`${dev} script error: ${e.message}`));
  await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(700);
  const r = await q.evaluate(async () => {
    const H = document.documentElement, app = document.getElementById("app"), top = document.querySelector(".top");
    const sc = H.classList.contains("ios-scroll") ? app : document.scrollingElement;
    const out = { ios: H.classList.contains("ios-scroll"), canScroll: sc.scrollHeight > sc.clientHeight + 50 };
    const before = top.getBoundingClientRect().top;
    sc.scrollTo(0, 600); await new Promise(r => setTimeout(r, 300));
    out.scrolled = sc.scrollTop; out.topMoved = Math.abs(top.getBoundingClientRect().top - before);
    out.docScroll = H.classList.contains("ios-scroll") ? document.scrollingElement.scrollTop : 0;
    out.sideways = Math.max(document.scrollingElement.scrollWidth, app.scrollWidth) - innerWidth;
    const pb = document.querySelector(".pubbar").getBoundingClientRect(); out.pubbar = pb.height > 0 && pb.bottom <= innerHeight + 1 && pb.top < innerHeight;
    // the Publish bar's words are readable (not squashed to a letter per line, not cut off) and its buttons fit inside it
    const st = document.getElementById("pubState"), sr = st.getBoundingClientRect();
    out.words = { w: Math.round(sr.width), h: Math.round(sr.height), cut: st.scrollWidth > st.clientWidth + 1 };
    out.btnsIn = [...document.querySelectorAll(".pubbar .btn")].filter(x => x.offsetParent).every(x => { const r = x.getBoundingClientRect(); return r.left >= pb.left - 1 && r.right <= pb.right + 1 && x.scrollWidth <= x.clientWidth + 1; });
    // nothing from the page is drawn above the header's top edge
    const t = top.getBoundingClientRect(); out.above = t.top;
    const rail = document.querySelector(".side-rail"); out.rail = rail ? getComputedStyle(rail).display !== "none" : false;
    if (out.rail) { const rr = rail.getBoundingClientRect(); out.railOk = rr.top <= 0.5 && rr.bottom >= innerHeight - 1; }
    // photo box
    const th = document.getElementById("photoThumb");
    out.photo = { none: th.classList.contains("none"), label: document.querySelector('label[for="photoIn"]').textContent.trim(), adjHidden: document.getElementById("photoAdj").hidden, src: th.src.slice(0, 30) };
    out.welcome = document.querySelector('[data-screen="home"] .head .sub').textContent + " | " + document.querySelector("#setup .setup-it b").textContent;
    sc.scrollTo(0, 0); return out;
  });
  ok(r.ios === apple, `${dev}: iPhone/iPad mode is ${r.ios}, expected ${apple}`);
  ok(r.canScroll && r.scrolled > 100, `${dev}: dashboard didn't scroll (${r.scrolled})`);
  ok(r.topMoved < 1, `${dev}: header moved ${r.topMoved}px while scrolling`);
  ok(r.above < 1, `${dev}: header starts ${r.above}px down`);
  ok(r.docScroll === 0, `${dev}: the page behind the dashboard scrolled`);
  ok(r.sideways <= 0, `${dev}: ${r.sideways}px sideways shake`);
  ok(r.pubbar, `${dev}: Publish bar not on screen`);
  ok(r.words.w >= 80 && r.words.h <= 50 && !r.words.cut, `${dev}: Publish bar words squashed or cut off ${JSON.stringify(r.words)}`);
  ok(r.btnsIn, `${dev}: Preview/Publish buttons don't fit in the bar`);
  if (r.rail) ok(r.railOk, `${dev}: side menu doesn't reach top and bottom`);
  ok(r.photo.none && r.photo.label === "Add a photo" && r.photo.adjHidden && !r.photo.src.startsWith("data:image/jpeg"), `${dev}: new artist photo box wrong ${JSON.stringify(r.photo)}`);
  ok(!/spotify/i.test(r.welcome) && /set up/.test(r.welcome), `${dev}: artist who skipped Spotify is told it came from Spotify: ${r.welcome}`);
  // side menu still opens and its items work; header still on top after switching pages
  const item = await q.$('[data-nav="page:g-profile"]');
  if (item && await item.isVisible()) { await item.click(); await q.waitForTimeout(700); ok(await q.$eval("#g-profile", g => g.open), `${dev}: Profile didn't open from the side menu`); }
  await q.screenshot({ path: `/tmp/t/${dev.replace(/\W+/g, "-")}.png` });
  await c.close();
}

// existing artists keep their own photo
{
  const c = await b.newContext({ ...devices["iPhone 13"], storageState: spot }); await c.route(block, r => r.abort());
  const q = await c.newPage(); await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(700);
  const r = await q.evaluate(() => { const th = document.getElementById("photoThumb"); return { welcome: document.querySelector('[data-screen="home"] .head .sub').textContent + " | " + document.querySelector("#setup .setup-it b").textContent, none: th.classList.contains("none"), src: th.getAttribute("src"), label: document.querySelector('label[for="photoIn"]').textContent.trim(), adj: document.getElementById("photoAdj").hidden }; });
  ok(!r.none && r.src && !r.src.startsWith("data:image/svg") && r.label === "Change photo" && !r.adj && /built your page from Spotify/.test(r.welcome) && /built from Spotify/.test(r.welcome), `artist with a Spotify photo: ${JSON.stringify(r).slice(0, 200)}`);
  await c.close();
}

await b.close(); await w.stop?.();
if (bad.length) { console.log(bad.map(x => "not ok - " + x).join("\n")); process.exit(1); }
console.log(`All iPhone top bar, Publish bar, empty photo + Spotify wording checks passed (${sizes.length} screens).`);
process.exit(0);
