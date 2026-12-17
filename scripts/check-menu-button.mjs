// Dashboard Menu button (Joshua, 16 Dec 2026): the side menu hides behind a three-line Menu button, like the one on
// the artist's page. Tapping it slides the same grouped menu in; a group opens its pages; choosing a page closes it.
// Checked on every screen shape: phones upright and sideways, small Android sideways, tablets both ways, laptop, big desktop.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const SHOTS = process.env.SHOTS || ""; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const w = await start(8863);
w.env.FREE_DAYS = "30";
const b = await chromium.launch();
const bad = []; const ok = (c, m) => { if (!c) bad.push(m); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const DESK = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const sizes = [
  ["iPhone SE", { ...devices["iPhone SE"] }], ["iPhone 13", { ...devices["iPhone 13"] }], ["iPhone 15 Pro Max", { ...devices["iPhone 15 Pro Max"] }],
  ["iPhone sideways", { ...devices["iPhone 13 landscape"] }], ["small Android sideways", { ...devices["Galaxy S9+ landscape"] }],
  ["Android", { ...devices["Pixel 7"] }], ["iPad upright", { ...devices["iPad (gen 7)"] }], ["iPad sideways", { ...devices["iPad Pro 11 landscape"] }],
  ["laptop", { viewport: { width: 1366, height: 760 }, userAgent: DESK }], ["big desktop", { viewport: { width: 1920, height: 1080 }, userAgent: DESK }],
];

async function signUp(email) {
  const ctx = await b.newContext({ ...devices["iPhone 13"] }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage();
  await p.goto(`${w.origin}/join?plan=monthly`); await p.waitForSelector("#sum:not([hidden])");
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  const link = w.T.mail.find(m => m.to === email).text.match(/https?:\/\/\S+set-password\S*/)[0];
  await p.goto(link); await p.waitForTimeout(800);
  await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
  await p.click("button.btn.wide"); await p.waitForTimeout(1500);
  if (await p.$("[name=spotify]")) { await p.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); await p.click("button.btn.wide"); await p.waitForTimeout(2500); }
  const s = await ctx.storageState(); await ctx.close(); return s;
}
const who = await signUp("menu-artist@example.com");

const shot = async (q, dev, n) => { if (SHOTS) await q.screenshot({ path: `${SHOTS}/${dev.replace(/\W+/g, "-")}-${n}.png` }); };
for (const [dev, opt] of sizes) {
  const c = await b.newContext({ ...opt, storageState: who }); await c.route(block, r => r.abort());
  const q = await c.newPage(); q.on("pageerror", e => bad.push(`${dev} script error: ${e.message}`));
  await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(700);
  const closed = await q.evaluate(() => {
    const btn = document.getElementById("hbBtn"), r = btn.getBoundingClientRect(), top = document.querySelector(".top").getBoundingClientRect();
    const rail = document.querySelector(".side-rail").getBoundingClientRect(), main = document.querySelector(".main").getBoundingClientRect();
    return { btn: r.width > 40 && r.height >= 44 && r.top >= top.top && r.bottom <= top.bottom + 1 && r.left >= 0, text: btn.textContent.trim(),
      railGone: rail.right <= 0, mainLeft: main.left, sideways: Math.max(document.scrollingElement.scrollWidth, document.getElementById("app").scrollWidth) - innerWidth };
  });
  ok(closed.btn && /^menu/i.test(closed.text), `${dev}: Menu button missing or not inside the header ${JSON.stringify(closed)}`);
  ok(closed.railGone, `${dev}: side menu still showing before Menu is tapped`);
  ok(closed.mainLeft >= 0 && closed.mainLeft < 600, `${dev}: page content not using the freed space (left ${closed.mainLeft})`);
  ok(closed.sideways <= 0, `${dev}: ${closed.sideways}px sideways shake`);
  await shot(q, dev, "1-closed");

  await q.click("#hbBtn"); await q.waitForTimeout(600);
  const open = await q.evaluate(() => {
    const rail = document.querySelector(".side-rail"), r = rail.getBoundingClientRect();
    const items = [...rail.querySelectorAll(".sr-it")].filter(x => x.offsetParent && !x.closest(".sr-grp:not(.open) .sr-sub"));
    const cut = items.filter(x => { const s = x.querySelector(":scope > span"); return !s || s.getBoundingClientRect().right > r.right - 4 || s.scrollWidth > s.clientWidth + 1; }).map(x => x.title);
    return { inView: r.left >= -1 && r.right <= innerWidth + 1 && r.top <= 1 + (document.documentElement.classList.contains("ios-scroll") ? 60 : 0) && r.bottom >= innerHeight - 1,
      cut, words: items.map(x => x.title), sideways: Math.max(document.scrollingElement.scrollWidth, document.getElementById("app").scrollWidth) - innerWidth };
  });
  ok(open.inView, `${dev}: menu didn't slide fully in`);
  ok(!open.cut.length, `${dev}: menu words cut off: ${open.cut.join(", ")}`);
  for (const wd of ["Home", "Profile", "Music", "Events", "Income", "Design", "Mailing list"]) ok(open.words.includes(wd), `${dev}: menu has no ${wd}`);
  // Settings, Help and Sign out moved under the picture (Joshua, 16 Dec): the Menu holds only the page sections
  for (const wd of ["Settings", "Help", "Sign out", "Preview"]) ok(!open.words.includes(wd), `${dev}: menu still shows ${wd}`);
  ok(open.sideways <= 0, `${dev}: ${open.sideways}px sideways shake with menu open`);
  await shot(q, dev, "2-open");

  // a group opens its pages and the menu stays open
  await q.click('[data-grp-btn="music"]'); await q.waitForTimeout(500);
  ok(await q.evaluate(() => document.body.classList.contains("hb-open") && document.querySelector('[data-grp="music"]').classList.contains("open")), `${dev}: Music didn't open its pages`);
  await q.locator('[data-nav="page:g-videos"]').scrollIntoViewIfNeeded();
  await shot(q, dev, "3-music");
  // the last item can be reached (scrolls inside the menu on short screens)
  await q.locator('.side-rail [data-nav="fans:"]').scrollIntoViewIfNeeded();
  ok(await q.locator('.side-rail [data-nav="fans:"]').isVisible(), `${dev}: Mailing list can't be reached in the menu`);
  // choosing a page closes the menu and opens that page
  await q.locator('[data-nav="page:g-videos"]').scrollIntoViewIfNeeded(); await q.click('[data-nav="page:g-videos"]'); await q.waitForTimeout(700);
  const after = await q.evaluate(() => ({ open: document.body.classList.contains("hb-open"), vids: document.getElementById("g-videos").open && document.getElementById("g-videos").getBoundingClientRect().height > 0 }));
  ok(!after.open && after.vids, `${dev}: choosing Videos didn't close the menu and open Videos ${JSON.stringify(after)}`);
  await shot(q, dev, "4-videos");
  // the backdrop and Esc close it too
  await q.click("#hbBtn"); await q.waitForTimeout(500); await q.mouse.click((opt.viewport?.width || 400) - 10, 200); await q.waitForTimeout(500);
  ok(!(await q.evaluate(() => document.body.classList.contains("hb-open"))), `${dev}: tapping beside the menu didn't close it`);
  await q.click("#hbBtn"); await q.waitForTimeout(400); await q.keyboard.press("Escape"); await q.waitForTimeout(400);
  ok(!(await q.evaluate(() => document.body.classList.contains("hb-open"))), `${dev}: Esc didn't close the menu`);
  // your picture, top right beside the bell: a round photo (or initials), its small menu fits on screen and works
  const me = await q.evaluate(() => { const r = document.getElementById("meBtn").getBoundingClientRect(), bl = document.querySelector(".top .bell").getBoundingClientRect(), top = document.querySelector(".top").getBoundingClientRect();
    const img = document.getElementById("meImg"); return { right: innerWidth - r.right, size: Math.round(r.width), inTop: r.top >= top.top && r.bottom <= top.bottom + 1, bellLeft: bl.right <= r.left, pic: !img.hidden && img.naturalWidth > 0 || !!document.getElementById("meIni").textContent }; });
  ok(me.inTop && me.right >= 0 && me.right < 40 && me.size >= 40 && me.bellLeft && me.pic, `${dev}: profile picture not top right beside the bell ${JSON.stringify(me)}`);
  await q.click("#meBtn"); await q.waitForTimeout(300);
  const mm = await q.evaluate(() => { const r = document.getElementById("meMenu").getBoundingClientRect(); return { shown: r.height > 100, inView: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, words: [...document.querySelectorAll(".me-it span")].map(x => x.textContent) }; });
  ok(mm.shown && mm.inView, `${dev}: picture menu didn't open fully on screen ${JSON.stringify(mm)}`);
  ok(JSON.stringify(mm.words.slice(1)) === JSON.stringify(["Settings", "Help", "Sign out"]) && /picture/.test(mm.words[0]), `${dev}: picture menu should be picture, Settings, Help, Sign out: ${mm.words}`);
  await shot(q, dev, "6-me");
  await q.click('[data-me="settings:"]'); await q.waitForTimeout(500);
  ok(await q.evaluate(() => document.body.dataset.tab === "settings" && document.getElementById("meMenu").hidden), `${dev}: Settings from the picture menu didn't open Settings`);
  await c.close();
}

await b.close(); await w.stop?.();
if (bad.length) { console.log(bad.map(x => "not ok - " + x).join("\n")); process.exit(1); }
console.log(`All dashboard Menu button checks passed (${sizes.length} screens).`);
process.exit(0);
