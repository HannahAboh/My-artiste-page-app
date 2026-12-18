// Changing the page address in the real dashboard (Joshua, 18 Dec 2026): the small Home tip shows once, Change opens
// Settings with the box ready, the live check, the change itself, and the old address forwarding once the page is live.
// Nigerian + international artist, every screen shape, against the pretend services.
import { createRequire } from "node:module";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8856);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30";
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify|mzstatic/;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const side = (wd, ht) => ({ viewport: { width: wd, height: ht }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const sizes = [
  ["iPhone upright", { ...devices["iPhone 13"] }], ["iPhone sideways", { ...devices["iPhone 13 landscape"] }],
  ["small Android sideways", side(640, 360)], ["iPhone SE", { ...devices["iPhone SE"] }],
  ["tablet upright", { ...devices["iPad (gen 7)"] }], ["tablet sideways", { ...devices["iPad (gen 7) landscape"] }],
  ["laptop", { viewport: { width: 1366, height: 768 } }], ["big desktop", { viewport: { width: 1920, height: 1080 } }],
];
const TIP = "artistDash.addrTip";
const fresh = c => c.addInitScript(k => { if (!sessionStorage.getItem("t-cleared")) { localStorage.removeItem(k); sessionStorage.setItem("t-cleared", "1"); } }, TIP);
const check = async (q, v) => { await q.fill("#f-pageName", v); await q.waitForTimeout(900); return q.textContent("#pnCheck"); };

for (const [cc, cur] of [["ng", "NGN"], ["us", "USD"]]) {
  const email = `pagename-${cc}@example.com`;
  const ctx = await b.newContext({ ...devices["iPhone 13"] }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage();
  await p.goto(`${w.origin}/join?plan=monthly&currency=${cur}`); await p.waitForSelector("#sum:not([hidden])");
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  const link = w.T.mail.find(m => m.to === email).text.match(/https?:\/\/\S+set-password\S*/)[0];
  await p.goto(link); await p.waitForTimeout(800);
  await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
  await p.click("button.btn.wide"); await p.waitForTimeout(1500);
  // not on Spotify: the name box must be filled first, then the address comes from it
  if (await p.$("#skip")) {
    await p.click("#skip"); await p.waitForTimeout(300);
    ok(/artist or podcast name first/i.test(await p.textContent("#msg")), `${cc}: skipping Spotify with no name should ask for the name`);
    await p.fill("[name=artistName]", cc === "ng" ? "Ada Bello" : "Jade Rivers"); await p.click("#skip"); await p.waitForURL(/dashboard|account/, { timeout: 15000 }).catch(() => {});
  }
  const storage = await ctx.storageState(); await ctx.close();
  const acc = w.T.accounts.find(a => a.email === email);
  ok(acc.slug === (cc === "ng" ? "ada-bello" : "jade-rivers"), `${cc}: address made from the artist name, got ${acc.slug}`);

  // 1. every screen: the tip shows on the first visit, small, on screen; nothing wider than the screen
  for (const [dev, opt] of sizes) {
    const c = await b.newContext({ ...opt, storageState: storage }); await c.route(block, r => r.abort()); await fresh(c);
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} ${dev} script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    const t = await q.evaluate(() => { const e = document.getElementById("addrTip"), r = e.getBoundingClientRect();
      return { vis: !e.hidden && r.height > 0, h: Math.round(r.height), inside: r.left >= -1 && r.right <= innerWidth + 1, url: document.getElementById("addrTipUrl").textContent, over: document.scrollingElement.scrollWidth - innerWidth,
        steps: [...document.querySelectorAll("#setup .setup-it b")].map(b => b.firstChild.textContent.trim()) }; });
    ok(t.vis && t.inside && t.h <= 130, `${cc} ${dev}: tip ${JSON.stringify(t)}`);
    ok(t.url.includes(acc.slug), `${cc} ${dev}: tip shows ${t.url}`);
    ok(t.over <= 1, `${cc} ${dev}: dashboard is ${t.over}px wider than the screen`);
    ok(JSON.stringify(t.steps) === JSON.stringify(["Set up your password", cc === "ng" ? "Add your bank so fans can pay you" : "Add a payment link so fans can pay you", "Publish your page"]), `${cc} ${dev}: to-do list is ${JSON.stringify(t.steps)}`);
    // Change opens Settings with the box ready and on screen
    await q.click("#addrTipGo"); await q.waitForTimeout(800);
    const f = await q.evaluate(() => { const e = document.getElementById("f-pageName"), r = e.getBoundingClientRect(); return { vis: !document.getElementById("pnForm").hidden, inside: r.left >= -1 && r.right <= innerWidth + 1 && r.width > 80 }; });
    ok(f.vis && f.inside, `${cc} ${dev}: Change didn't open the box on screen ${JSON.stringify(f)}`);
    // the next visit (signing in again): no tip
    const again = await c.storageState(); await c.close();
    const c2 = await b.newContext({ ...opt, storageState: again }); await c2.route(block, r => r.abort());
    const q2 = await c2.newPage(); await q2.goto(`${w.origin}/dashboard`); await ready(q2); await q2.waitForTimeout(500);
    ok(await q2.evaluate(() => document.getElementById("addrTip").hidden), `${cc} ${dev}: tip shows again on the next visit`);
    await c2.close();
  }

  // 2. the check and the change, then the old address forwarding once the page is live
  const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort()); await fresh(c);
  const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} change script error: ${e.message}`));
  await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
  await q.click("#addrTipGo"); await q.waitForTimeout(600);
  ok(/kept for the site/i.test(await check(q, "admin")), `${cc}: admin isn't refused`);
  w.T.accounts.push({ id: `other-${cc}`, email: `other-${cc}@example.com`, slug: `taken-${cc}`, status: "active", plan: "monthly" });
  ok(/someone has that one/i.test(await check(q, `taken-${cc}`)), `${cc}: someone else's address isn't refused`);
  ok(/is free/.test(await check(q, `${cc} sings`)), `${cc}: a free name isn't shown as free`);
  await q.click("#pnSave"); await q.waitForTimeout(1200);
  ok(acc.slug === `${cc}-sings`, `${cc}: address not changed (${acc.slug})`);
  ok((await q.textContent("#stSub")).endsWith(`/p/${cc}-sings`), `${cc}: Settings shows ${await q.textContent("#stSub")}`);
  ok(await q.evaluate(() => document.getElementById("addrTip").hidden), `${cc}: tip still showing after the change`);
  // publish, change again: the old one forwards and Settings says so
  const pub = q.waitForResponse(r => r.url().includes("/api/page/publish"));
  await q.evaluate(() => document.querySelector("[data-publish]:not([disabled])")?.click()); await pub; await q.waitForTimeout(600);
  await q.click("#pnChange"); await check(q, `${cc}-music`); await q.click("#pnSave"); await q.waitForTimeout(1200);
  ok(/anyone who opens .*\/p\/[a-z]+-sings/i.test(await q.textContent("#pnDone")), `${cc}: forwarding note says "${await q.textContent("#pnDone")}"`);
  const r = await w.handle(new Request(`${w.origin}/p/${cc}-sings`, { redirect: "manual" }));
  ok(r.status === 302 && r.headers.get("Location").endsWith(`/p/${cc}-music/`), `${cc}: old address gives ${r.status} ${r.headers.get("Location")}`);
  // the Share pop-up uses the new address
  await q.click("#pubbar [data-share]"); await q.waitForTimeout(300);
  ok((await q.textContent("#shareUrl")).endsWith(`/p/${cc}-music`), `${cc}: Share shows ${await q.textContent("#shareUrl")}`);
  // after a reload the forwarding note is still there
  await q.reload(); await ready(q); await q.evaluate(() => document.querySelector('[data-nav="settings:"]')?.click()); await q.waitForTimeout(600);
  ok(/anyone who opens/i.test(await q.textContent("#pnDone")), `${cc}: forwarding note gone after reload`);
  await c.close();
}

await b.close(); await w.stop?.();
if (bad.length) { console.error(bad.map(x => "not ok - " + x).join("\n")); process.exit(1); }
console.log("All page address browser checks passed (NG + international; tip once, small; Change, check, forward; 8 screen shapes).");
process.exit(0);
