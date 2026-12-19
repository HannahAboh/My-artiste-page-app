// Merch orders in the browser (17 Dec 2026): the fan orders without paying, the artist accepts, the fan pays from
// their order page, then follows the parcel (Track my parcel). Nigerian (Paystack) and international (own pay link)
// artists, every screen shape, against the pretend services. Run with: npm run test:browser
import { createRequire } from "node:module";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8857);
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify|giglogistics|dhl\.com|stripe\.com/;
const side = (wd, ht) => ({ viewport: { width: wd, height: ht }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
const sizes = [
  ["iPhone upright", { ...devices["iPhone 13"] }], ["iPhone sideways", { ...devices["iPhone 13 landscape"] }],
  ["small Android sideways", side(640, 360)], ["iPhone SE", { ...devices["iPhone SE"] }], ["small Android upright", side(360, 640)],
  ["tablet upright", { ...devices["iPad (gen 7)"] }], ["tablet sideways", { ...devices["iPad (gen 7) landscape"] }],
  ["laptop", { viewport: { width: 1366, height: 768 } }], ["big desktop", { viewport: { width: 1920, height: 1080 } }],
];

const call = (p, o = {}) => w.handle(new Request(w.origin + p, { method: o.method || "GET", headers: { "Content-Type": "application/json", ...(o.token && { Authorization: "Bearer " + o.token }) }, body: o.body && JSON.stringify(o.body) }));
const j = async (p, o) => (await call(p, o)).json();
async function artist(email, link) {
  const c = await j("/api/checkout", { method: "POST", body: { email, fullName: "Ada Okafor", plan: "monthly", currency: "NGN" } });
  await w.pay(c.reference);
  const token = w.T.users.find(u => u.email === email).token;
  await j("/api/onboarding", { method: "POST", token, body: { spotifyUrl: link } });
  const acc = w.T.accounts.find(a => a.email === email);
  return { acc, me: (p, o = {}) => j(p, { ...o, token }), page: () => w.T.pages.get(acc.id) };
}
const ng = await artist("ng@example.com", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); // the owner's page (hannah-aboh)
await ng.me("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "daily" } });
const publish = async (a, shop) => { const draft = { ...a.page().draft, sections: { ...a.page().draft.sections, store: true }, shop };
  await a.me("/api/page", { method: "PUT", body: { draft } }); await a.me("/api/page/publish", { method: "POST" }); };
await publish(ng, { currency: "NGN", products: [{ id: "t1", name: "Tour Tee", price: 15000, options: ["S", "M"], photos: [], stock: 10, stockAt: "" }],
  delivery: [{ id: "d1", name: "Lagos", price: 3000 }, { id: "pickup", name: "Pick up", price: 0, pickup: true }] });
await ng.me("/api/owner/shop", { method: "POST", body: { store: ng.acc.id, yes: true } });
const us = await artist("us@example.com", "https://open.spotify.com/artist/" + "A".repeat(22));
await publish(us, { mode: "links", currency: "USD", products: [{ id: "u1", name: "Hoodie", price: 55, options: ["M", "L"], photos: [], link: "https://buy.stripe.com/abc" }],
  delivery: [{ id: "d1", name: "US shipping", price: 6 }, { id: "d2", name: "Local delivery", price: 0 }] });
await ng.me("/api/owner/shop", { method: "POST", body: { store: us.acc.id, yes: true } });

const look = p => p.evaluate(() => {
  const card = document.getElementById("shpCard"), H = document.documentElement;
  const outside = [...card.querySelectorAll("button,a,input,select,textarea,.shp-prog,.shp-bp")].filter(e => e.offsetParent).filter(e => { const r = e.getBoundingClientRect(), c = card.getBoundingClientRect(); return r.left < c.left - 1 || r.right > c.right + 1; }).map(e => e.textContent.trim().slice(0, 30));
  return { over: H.scrollWidth - innerWidth, cardOver: card.scrollWidth - card.clientWidth, outside, text: card.innerText };
});
async function fanOrders(p, slug, links) {
  await p.goto(`${w.origin}/p/${slug}`, { waitUntil: "domcontentloaded" });
  await p.locator("#merch .product").first().click();
  await p.locator('[data-opt="M"]').click();
  if (links) await p.locator("[data-order1]").click();
  else { await p.locator("[data-add]").click(); await p.locator('input[name="shpDel"][value="d1"]').check(); await p.locator('[data-go="details"]').click(); }
  if (links) await p.locator('input[name="shpDel"][value="d1"]').check();
  await p.fill('#shpForm input[name="name"]', "Tunde Bello"); await p.fill('#shpForm input[name="email"]', "tunde@example.com");
  await p.fill('#shpForm input[name="phone"]', "08031234567"); await p.fill('#shpForm textarea[name="address"]', "12 Admiralty Way, Lekki, Lagos");
  return look(p);
}

for (const [label, opts] of sizes) {
  for (const [who, a, links] of [["Nigerian", ng, false], ["international", us, true]]) {
    const ctx = await b.newContext({ ...opts, ...(label.includes("laptop") || label.includes("desktop") ? {} : {}) });
    await ctx.route(block, r => r.abort());
    const p = await ctx.newPage(); const errs = []; p.on("pageerror", e => errs.push(e.message));
    const tag = `${who} · ${label}`;
    // the details screen: buyer protection, what happens next, no pay button yet
    const d = await fanOrders(p, a.acc.slug, links);
    if (process.env.SHOTS && label === "iPhone upright") { await p.evaluate(() => { const c = document.getElementById("shpCard"); c.scrollTop = c.scrollHeight; }); await p.screenshot({ path: `/tmp/fan-form-${who}.png` }); }
    ok(d.over <= 1 && d.outside.length === 0, `${tag}: order form fits the screen (${d.over}px, ${d.outside})`);
    ok(/Order now · pay later/i.test(d.text) && /Nothing to pay yet/i.test(d.text) && /How buyer protection works/i.test(d.text), `${tag}: order form shows pay-later + buyer protection`);
    if (process.env.DBG) console.log(await p.evaluate(() => { const f = document.getElementById("shpForm"); return [...f.elements].map(e => e.name + "=" + e.value).join(" | "); }));
    await p.locator('#shpForm button[type="submit"]').click();
    await p.waitForSelector("text=Order placed", { timeout: 8000 }).catch(async () => { console.log(tag, "STUCK:", (await look(p)).text.slice(-400), errs); });
    const placed = await look(p);
    ok(/haven't paid anything yet/.test(placed.text), `${tag}: placed screen says nothing was paid`);
    ok(placed.over <= 1, `${tag}: placed screen fits`);
    const o = w.T.orders.filter(x => x.account_id === a.acc.id).at(-1);
    ok(o.status === "requested", `${tag}: the order waits for the artist (${o.status})`);
    // the artist accepts; the fan opens their order page from the email and pays
    await a.me("/api/orders/accept", { method: "POST", body: { id: o.id, plan: "courier", date: new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10), arrive: new Date(Date.now() + 4 * 864e5).toISOString().slice(0, 10), courier: "GIG Logistics" } });
    await p.goto(`${w.origin}/p/${a.acc.slug}?order=${o.id}&key=${o.fan_key}`, { waitUntil: "domcontentloaded" });
    await p.waitForSelector("[data-pay]");
    const pg = await look(p);
    if (process.env.SHOTS && label === "iPhone upright") await p.screenshot({ path: `/tmp/fan-order-${who}.png` });
    ok(pg.over <= 1 && pg.outside.length === 0, `${tag}: order page fits (${pg.over}px, ${pg.outside})`);
    ok(/Accepted. Pay to confirm/i.test(pg.text) && /Cancel order/i.test(pg.text), `${tag}: order page shows accepted + cancel`);
    if (links) {
      ok(/with Stripe/i.test(pg.text), `${tag}: pay button names Stripe`);
      await p.evaluate(() => { window.__opened = []; window.open = u => { window.__opened.push(u); return null; }; });
      await p.locator("[data-pay]").click(); await p.waitForFunction(() => window.__opened.length);
      ok(/buy\.stripe\.com\/abc/.test(await p.evaluate(() => window.__opened[0])), `${tag}: Pay opens the artist's own link`);
      await a.me("/api/orders/paid", { method: "POST", body: { id: o.id } });
    } else {
      await p.locator("[data-pay]").click();
      await p.waitForURL(/__paystack/); await p.click("#pay");
      await p.waitForSelector("text=Thank you!", { timeout: 15000 });
    }
    ok(w.T.orders.find(x => x.id === o.id).status === "paid", `${tag}: the order is paid`);
    // sent by courier: the fan's Track my parcel button opens DHL with the number filled in
    await a.me("/api/orders/ship", { method: "POST", body: { id: o.id, method: "courier", courier: "DHL", tracking: "JD0123" } });
    await p.goto(`${w.origin}/p/${a.acc.slug}?order=${o.id}&key=${o.fan_key}`, { waitUntil: "domcontentloaded" });
    // the order page itself has Track my parcel (no second tracker screen)
    const go = p.locator('#shpCard a[href*="dhl.com"]');
    await go.waitFor({ timeout: 8000 }).catch(async () => console.log(tag, "TRACK STUCK", await p.evaluate(() => document.getElementById("shpCard").innerText.slice(0, 300)), errs));
    ok(/dhl\.com.*tracking-id=JD0123/.test(await go.getAttribute("href")), `${tag}: Track my parcel opens DHL with the number`);
    ok(await p.locator("#shpCard [data-got]").count() === 1, `${tag}: "I got it" is on the order page once it's sent`);
    const tb = await p.evaluate(() => { const c = document.getElementById("shpCard"); return { over: document.documentElement.scrollWidth - innerWidth, text: c.innerText }; });
    ok(tb.over <= 1 && /JD0123/.test(tb.text) && /Copy/.test(tb.text), `${tag}: tracking shows the number with Copy, and fits`);
    // a damaged item: the fan reports it with a photo straight from their phone (shrunk, uploaded, linked to the report)
    if (!links && ["iPhone upright", "laptop"].includes(label)) {
      const row = w.T.orders.find(x => x.id === o.id); row.paid_at = new Date(Date.now() - 15 * 864e5).toISOString(); row.ship = { ...row.ship, method: "rider", riderName: "Musa", riderPhone: "0803" };
      await p.goto(`${w.origin}/p/${a.acc.slug}?order=${o.id}&key=${o.fan_key}`, { waitUntil: "domcontentloaded" });
      await p.locator("[data-report]").click(); await p.locator("#trkWhy").waitFor();
      await p.selectOption("#trkWhy", "It arrived damaged"); await p.fill("#trkMsg", "The shirt came torn at the collar");
      const png = await p.screenshot({ clip: { x: 0, y: 0, width: 40, height: 40 } });
      await p.setInputFiles("#trkPhotos", { name: "torn.png", mimeType: "image/png", buffer: png });
      await p.locator("#trkSend").click();
      await p.waitForSelector("text=we've got your report", { timeout: 10000 }).catch(() => {});
      const rep = w.T.orders.find(x => x.id === o.id).report;
      ok(rep && rep.photoUrls?.length === 1 && /^\/media\/a\//.test(rep.photoUrls[0]), `${tag}: the fan's photo is uploaded with the report (${JSON.stringify(rep)})`);
      ok(!/reply to the email/i.test(await p.textContent("#trkBody")), `${tag}: the fan isn't asked to email photos`);
      await ng.me("/api/owner/shop", { method: "POST", body: { report: o.id, side: "artist" } }); // the owner closes it, so the store opens again
      ok(!ng.acc.merch_frozen, `${tag}: closing the report unfreezes the store`);
    }
    ok(!errs.length, `${tag}: no page errors (${errs})`);
    await ctx.close();
  }
}
ok(!w.T.errors.length, "pretend services: " + w.T.errors.join(" | "));
await b.close(); await w.close();
if (bad.length) { console.log(bad.map(x => "not ok - " + x).join("\n")); process.exit(1); }
console.log(`ok - merch orders in the browser: order, accept, pay, track (Nigerian + international, ${sizes.length} screen shapes)`);
