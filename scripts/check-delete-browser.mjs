// "Delete my page and account" in a real browser (Joshua, 18 Dec 2026): the artist taps it in Settings, types DELETE,
// and everything is gone straight away; the owner page has "Delete page and account" on every artist (even unfinished ones).
// Every screen shape, Nigerian and international artists, against the pretend services. SHOTS=folder saves screenshots.
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8877);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30"; w.env.ROOT_DOMAIN = "myartist.page";
w.env.OWNER_PAGES = "nobody-here"; // the sign-ups below all use the same Spotify artist, so none should count as the owner by page name
const SHOTS = process.env.SHOTS || "";
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const ONLY = process.env.ONLY;
const sizes0 = {
  phone: { ...devices["iPhone 13"] },
  "phone-sideways": { ...devices["iPhone 13 landscape"] },
  "small-android-sideways": { viewport: { width: 640, height: 360 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  tablet: { ...devices["iPad (gen 7)"] },
  "tablet-sideways": { ...devices["iPad (gen 7) landscape"] },
  laptop: { viewport: { width: 1366, height: 768 } },
  desktop: { viewport: { width: 1920, height: 1080 } },
};
const sizes = ONLY ? { [ONLY]: sizes0[ONLY] } : sizes0;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const menu = async p => { await p.click("#hbBtn"); await p.waitForFunction(() => document.body.classList.contains("hb-open")); await p.waitForTimeout(450); };
// screenshots for Joshua: no real photos (the round profile picture shows plain initials instead)
const shot = async (p, name) => {
  if (!SHOTS) return;
  await p.evaluate(() => { const i = document.querySelector("#meImg"), t = document.querySelector("#meIni"); if (i) i.hidden = true; if (t) { t.hidden = false; t.textContent = "TA"; } }).catch(() => {});
  await p.screenshot({ path: `${SHOTS}/${name}.png` });
};
// the dialog card must sit fully on screen, or scroll inside itself
const fitsDlg = async (p, what) => {
  const r = await p.evaluate(() => { const c = document.querySelector("#delCard").getBoundingClientRect(); return { l: c.left, r: c.right, t: c.top, b: c.bottom, w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth }; });
  ok(r.l >= 0 && r.r <= r.w + 1 && r.t >= 0 && r.b <= r.h + 1 && r.sw <= r.w + 1, `${what}: the delete box doesn't fit the screen ${JSON.stringify(r)}`);
};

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

// --- the artist deletes their own page, on every screen shape (Nigerian and international in turn) ---
let i = 0;
for (const [size, opt] of Object.entries(sizes)) {
  const cur = i++ % 2 ? "USD" : "NGN", email = `del-${size}@example.com`;
  const state = await signUp(email, cur);
  const acc = w.T.accounts.find(a => a.email === email);
  acc.subscription_code = "SUB_" + size;
  const ctx = await b.newContext({ ...opt, storageState: state, ...(SHOTS && { deviceScaleFactor: 2 }) }); await ctx.route(block, r => r.abort());
  // signedOut: after deleting, opening /dashboard sends them to log in (its "Please sign in." on the way is expected)
  let signedOut = false;
  const p = await ctx.newPage(); p.on("pageerror", e => { if (!(signedOut && /Please sign in/.test(e.message))) bad.push(`dashboard (${size}): ${e.message}`); });
  await p.goto(`${w.origin}/dashboard`); await ready(p); await p.waitForTimeout(400);
  await p.click("#meBtn"); await p.click('[data-me="settings:"]'); await p.waitForTimeout(600);
  // a fan paid for merch that isn't sent: it says to finish the orders first
  const order = { id: "MAP-" + size.slice(0, 6).toUpperCase(), reference: "r-" + size, account_id: acc.id, status: "paid", items: [], subtotal: 1, total: 1, currency: cur, paid_at: new Date().toISOString(), created_at: new Date().toISOString() };
  w.T.orders.push(order);
  const delBtn = p.locator('[data-toast*="deletes your page"]'); await delBtn.scrollIntoViewIfNeeded(); await delBtn.click();
  await p.waitForSelector("[data-del-orders]");
  ok(/Finish your orders first/.test(await p.textContent("#delH")), `${size}: unsent order not mentioned`);
  await fitsDlg(p, `${size} orders`);
  if (size === "phone") await shot(p, `artist-${cur}-phone-orders-first`);
  await p.click("[data-del-x] >> nth=0"); await p.waitForTimeout(200);
  order.sent_at = new Date().toISOString();
  // Terms v2 round 2: sent, but paid less than 120 days ago (a fan's bank can still take it back)
  await delBtn.click(); await p.waitForSelector("#delH");
  await p.waitForTimeout(600); ok(/can.t delete just yet/.test(await p.textContent("#delH")) && /120 days/.test(await p.textContent("#delCard")), `${size}: 30-day wait not explained (${await p.textContent("#delH")})`);
  await fitsDlg(p, `${size} wait`);
  await p.click("[data-del-x] >> nth=0"); await p.waitForTimeout(200);
  order.paid_at = new Date(Date.now() - 121 * 864e5).toISOString();
  // now the real question
  await delBtn.click(); await p.waitForSelector("#delType");
  ok(await p.isDisabled("#delYes"), `${size}: Delete works before typing DELETE`);
  ok(/won't be charged again/.test(await p.textContent("#delCard")), `${size}: plan line missing`);
  await fitsDlg(p, `${size} ask`);
  await p.fill("#delType", "delete");
  ok(!(await p.isDisabled("#delYes")), `${size}: typing delete doesn't unlock the button`);
  await shot(p, `artist-${cur}-${size}-ask`);
  await Promise.all([p.waitForURL(/\/deleted$/, { timeout: 20000 }), p.click("#delYes")]);
  await p.waitForLoadState("load"); await p.waitForTimeout(700);
  ok(new URL(p.url()).pathname === "/deleted", `${size}: not on the deleted page (${p.url()})`);
  ok(/Your page\s*is deleted/.test(await p.evaluate(() => document.querySelector("h1")?.textContent || "")), `${size}: deleted page not shown`);
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${size}: deleted page wider than the screen`);
  await shot(p, `artist-${cur}-${size}-done`);
  ok(!w.T.accounts.some(a => a.email === email), `${size}: account still there`);
  ok(!w.T.users.some(u => u.email === email), `${size}: login still there`);
  ok((w.T.subs || []).some(x => x.off === "SUB_" + size), `${size}: plan not stopped`);
  signedOut = true; await p.goto(`${w.origin}/dashboard`); await p.waitForTimeout(1500);
  ok(/\/login/.test(p.url()), `${size}: dashboard still opens after deleting (${p.url()})`);
  await ctx.close();
}

// --- the owner deletes artists from the owner page (an unfinished one too), phone and laptop ---
const ownerState = await signUp("owner-ng@example.com", "NGN");
w.env.OWNER_EMAILS = "owner-ng@example.com";
const add = (name, cc, cur, extra = {}) => { const id = randomUUID(); w.T.accounts.push({ id, email: `${name.split(" ")[0].toLowerCase()}@example.com`, artist_name: name, slug: name.split(" ")[0].toLowerCase() + "-page", country: cc, currency: cur, plan: "monthly", status: "active", onboarded: true, reminders_sent: 0, cancel_at_period_end: false, created_at: new Date().toISOString(), ...extra }); return id; };
const targets = { phone: add("Unfinished Ada", "NG", "NGN", { onboarded: false, slug: null }), laptop: add("Maya Brooks", "US", "USD", { paid_until: new Date(Date.now() + 9e8).toISOString(), subscription_code: "SUB_maya" }) };
w.T.orders.push({ id: "MAP-MAYA01", reference: "r-maya", account_id: targets.laptop, status: "paid", items: [], subtotal: 1, total: 1, currency: "USD", paid_at: new Date().toISOString(), created_at: new Date().toISOString() }); // not sent: the owner may delete only for fraud
for (const size of ["phone", "laptop"]) {
  const id = targets[size];
  const ctx = await b.newContext({ ...sizes[size], storageState: ownerState, ...(SHOTS && { deviceScaleFactor: 2 }) }); await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`owner (${size}): ${e.message}`));
  await p.goto(`${w.origin}/owner`); await p.waitForSelector('[data-go-f="all"]', { timeout: 15000 });
  await p.click('[data-go-f="all"] >> nth=0'); await p.waitForSelector(`#list [data-art="${id}"]`);
  await p.locator(`#list [data-art="${id}"]`).scrollIntoViewIfNeeded(); await p.click(`#list [data-art="${id}"]`);
  await p.waitForSelector("#del"); await p.waitForTimeout(500);
  if (size === "phone") ok(/hasn't finished setting up/.test(await p.textContent("#main")), "owner phone: unfinished note missing");
  await p.locator("#del").scrollIntoViewIfNeeded(); await shot(p, `owner-${size}-artist`);
  await p.click("#del"); await p.waitForSelector("#yesDelete");
  if (size === "laptop") ok(/not sent yet/.test(await p.textContent("#main")), "owner laptop: unsent order warning missing");
  await p.locator(".ask").scrollIntoViewIfNeeded(); await shot(p, `owner-${size}-ask`);
  if (size === "laptop") { // Terms v2 round 2: an unsent paid order blocks the owner too, unless it's fraud
    await p.click("#yesDelete"); await p.waitForTimeout(1200);
    ok(w.T.accounts.some(a => a.id === id) && /not sent yet/.test(await p.textContent("#main")), "owner laptop: deleted with an unsent order and no fraud reason");
    if (!(await p.$("#yesDelete"))) { await p.click("#del"); await p.waitForSelector("#yesDelete"); }
    await p.selectOption("#delWhy", "fraud");
  }
  await p.click("#yesDelete"); await p.waitForTimeout(1200);
  ok(!w.T.accounts.some(a => a.id === id), `owner ${size}: artist not deleted`);
  ok(!(await p.$(`#list [data-art="${id}"]`)) && !!(await p.$("#list")), `owner ${size}: not back on the list, or the artist is still in it`);
  await shot(p, `owner-${size}-after`);
  await ctx.close();
}
ok((w.T.subs || []).some(x => x.off === "SUB_maya"), "owner delete: plan not stopped");
ok(w.T.accounts.some(a => a.email === "owner-ng@example.com"), "owner's own account went");

await b.close(); await w.stop?.();
if (w.T.errors.length) bad.push(...w.T.errors);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("All delete-page browser checks passed (artist: 7 screen shapes, NG + international; owner: phone + laptop).");
process.exit(0);
