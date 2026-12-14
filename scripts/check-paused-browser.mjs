// Page paused (free month ended / payment due): the dashboard stays open (Joshua, 14 Dec).
// Nigerian + international artist, on phone, tablet and laptop, against the pretend services
// (whose database refuses rows that break the real NOT NULL rules).
import { createRequire } from "node:module";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8851);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30";
const b = await chromium.launch();
const bad = [];
let n = 0;
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const fansStatus = async slug => (await fetch(`${w.origin}/p/${slug}`)).status;
const sizes = [["phone", { ...devices["iPhone 13"] }], ["tablet", { ...devices["iPad (gen 7)"] }], ["laptop", { viewport: { width: 1366, height: 860 } }]];

for (const [cc, cur, price] of [["ng", "NGN", "₦7,209"], ["us", "USD", "$5.21"]]) {
  const email = `paused-${cc}@example.com`;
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
  await p.goto(`${w.origin}/dashboard`); await ready(p);
  await p.evaluate(() => document.querySelector("[data-publish]")?.click()); await p.waitForTimeout(1200);
  const acc = w.T.accounts.find(a => a.email === email);
  ok(await fansStatus(acc.slug) === 200, `${cc}: page should be live during the free month`);
  const storage = await ctx.storageState();
  await ctx.close();

  // day 30, not paid: the daily check pauses it
  acc.status = "locked"; acc.paid_until = acc.free_until = new Date(Date.now() - 1000).toISOString();
  for (const [dev, opt] of sizes) {
    const c = await b.newContext({ ...opt, storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} ${dev} script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    const tag = `${cc} ${dev}`;
    ok(q.url().includes("/dashboard"), `${tag}: paused artist was sent to ${q.url()} instead of the dashboard`);
    const card = await q.$("#payCard");
    ok(card && await card.isVisible(), `${tag}: no pay card on Home`);
    const ct = card ? await card.innerText() : "";
    ok(/free month has ended/i.test(ct) && ct.includes(price), `${tag}: pay card text wrong: ${ct.replace(/\s+/g, " ")}`);
    ok(!(await q.$eval("#payBar", e => e.offsetParent !== null).catch(() => false)), `${tag}: bar shows on Home too`);
    const box = await card?.boundingBox(); const vw = q.viewportSize().width;
    ok(box && box.x >= 0 && box.x + box.width <= vw + 1, `${tag}: pay card runs off the screen`);
    ok(await q.$eval("#payCard a", a => a.getAttribute("href")).catch(() => "") , `${tag}: Pay button has no link`);
    // another page: slim bar, still usable; publish saves but stays paused
    await q.evaluate(() => document.querySelector('[data-nav="page:g-profile"]').click()); await q.waitForTimeout(700);
    ok(await q.$eval("#payBar", e => e.offsetParent !== null).catch(() => false), `${tag}: no reminder bar on the Profile page`);
    await q.fill("#f-desc", `Singer ${dev}`); await q.waitForTimeout(1300);
    const resp = q.waitForResponse(r => r.url().includes("/api/page/publish"));
    await q.evaluate(() => document.querySelector("[data-publish]:not([disabled])")?.click());
    const r = await (await resp).json();
    const said = await q.waitForFunction(() => /as soon as you pay/i.test(document.body.innerText), null, { timeout: 4000 }).then(() => true, () => false);
    ok(r.ok && r.paused, `${tag}: publish while paused returned ${JSON.stringify(r)}`);
    ok(said, `${tag}: publish message doesn't say it goes live after paying`);
    ok(await fansStatus(acc.slug) === 503, `${tag}: fans should see coming back soon while paused`);
    ok(JSON.stringify([...w.T.pages.values()].find(x => x.account_id === acc.id)?.live || "").includes(`Singer ${dev}`), `${tag}: published changes weren't saved`);
    await c.close(); n++;
  }

  // payment didn't go through on a paid plan: page still live, bar says so
  acc.status = "past_due"; acc.paid_until = new Date(Date.now() - 1000).toISOString(); acc.free_until = null; acc.grace_until = new Date(Date.now() + 3 * 864e5).toISOString();
  {
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} past_due script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    ok(/didn.t go through/i.test(await q.$eval("#payCard", e => e.innerText).catch(() => "")), `${cc} past_due: card should say the payment didn't go through`);
    ok(await fansStatus(acc.slug) === 200, `${cc} past_due: page should stay live during the grace days`);
    await c.close(); n++;
  }

  // paid: everything back, no card, fans see the page (with the change made while paused)
  acc.status = "active"; acc.paid_until = new Date(Date.now() + 30 * 864e5).toISOString(); acc.grace_until = null;
  {
    const c = await b.newContext({ viewport: { width: 1366, height: 860 }, storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} paid script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    ok(!(await q.$("#payCard")) && !(await q.$("#payBar")), `${cc} paid: pay card/bar still showing`);
    const res = await fetch(`${w.origin}/p/${acc.slug}`);
    ok(res.status === 200, `${cc} paid: fans page status ${res.status}`);
    ok(JSON.stringify([...w.T.pages.values()].find(x => x.account_id === acc.id)?.live || "").includes("Singer laptop"), `${cc} paid: live page isn't the one saved while paused`);
    await c.close(); n++;
  }
}
await b.close(); await w.close();
if (bad.length) { console.log("not ok\n- " + bad.join("\n- ")); process.exit(1); }
console.log(`All ${n} paused-dashboard browser checks passed (NG + international; phone, tablet, laptop; payment due; paid again).`);
