// Public sign-ups paused (Joshua, 16 Dec) in a real browser, Nigerian + international visitors, on every screen shape:
// the front page's Claim buttons lead to "Opening soon" on /join (no form, no Google button), the invite link still
// shows the normal invite sign-up, renewing artists still see the pay form, and the owner's /beta page has the switch.
// SHOTS=folder saves screenshots for a sample.
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8863);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30"; w.env.ROOT_DOMAIN = "myartist.page";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|itunes|open\.spotify|accounts\.google/;
const sizes = {
  phone: { ...devices["iPhone 13"] },
  "phone-sideways": { ...devices["iPhone 13 landscape"] },
  "small-android-sideways": { ...devices["Galaxy S8 landscape"] },
  "iphone-se": { ...devices["iPhone SE"] },
  tablet: { ...devices["iPad (gen 7)"] },
  "tablet-sideways": { ...devices["iPad (gen 7) landscape"] },
  laptop: { viewport: { width: 1366, height: 768 } },
  desktop: { viewport: { width: 1920, height: 1080 } },
};
const fits = async (p, what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${what}: page is wider than the screen`);

// the owner (Joshua signs in to Hannah's account); public sign-ups start paused, like the live site
const owner = { id: randomUUID(), email: "owner@example.com", password: "x", token: "tok-owner" };
w.T.users.push(owner);
w.T.accounts.push({ id: randomUUID(), user_id: owner.id, email: owner.email, slug: "hannah-aboh", plan: "monthly", status: "active", onboarded: true, paid_until: "2027-01-02T00:00:00Z", reminders_sent: 0, cancel_at_period_end: false });
w.T.settings = w.T.settings.filter(s => s.key !== "signups");
w.T.settings.push({ key: "beta", value: { open: true, code: "invitecode", startedAt: new Date().toISOString() } });
const session = JSON.stringify({ access_token: owner.token, refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 86400 });

async function open(size, country, { signedIn = false } = {}) {
  const ctx = await b.newContext({ ...sizes[size], deviceScaleFactor: SHOTS ? 2 : undefined });
  await ctx.route(block, r => r.abort());
  await ctx.route("**/api/config", r => r.continue({ url: `${w.origin}/api/config?country=${country}` }));
  if (signedIn) await ctx.addInitScript(s => localStorage.setItem("map.session", s), session);
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`${size} ${country}: ${e.message}`));
  return { p, ctx };
}
const shot = async (p, name) => { if (!SHOTS) return; await p.evaluate(() => document.querySelectorAll(".reveal").forEach(e => e.classList.add("in"))); await p.waitForTimeout(700); await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

for (const size of Object.keys(sizes)) for (const country of ["NG", "US"]) {
  const tag = `${size} ${country}`;
  const { p, ctx } = await open(size, country);
  // front page stays; typing a name and pressing Claim lands on "Opening soon"
  await p.goto(w.origin + "/"); await p.waitForSelector(".claim input");
  await p.fill(".claim input", "temi"); await p.click(".claim .btn");
  await p.waitForURL(/\/join/); await p.waitForFunction(() => document.querySelector(".form")?.dataset.soon === "1");
  const t = await p.textContent("#f");
  ok(/Opening soon/.test(t) && /temi\.myartist\.page/.test(t) && /invite link/.test(t), `${tag}: Opening soon text (${t.slice(0, 120)})`);
  ok(!(await p.$("input[name=email]")) && !(await p.$("#go")) && !(await p.$("[data-social] button")), `${tag}: no sign-up form or Google button`);
  ok(await p.isVisible("a[href='/login']"), `${tag}: Log in still there`);
  await fits(p, tag);
  await shot(p, `paused-${size}-${country}`);
  // the invite link still shows the invite sign-up
  await p.goto(w.origin + "/join?invite=invitecode"); await p.waitForFunction(() => /invited/.test(document.querySelector(".title").textContent));
  ok(await p.isVisible("input[name=email]") && /Join the beta/.test(await p.textContent("#go")), `${tag}: invite sign-up works while paused`);
  // a wrong invite link while paused: "Opening soon" with a short note
  await p.goto(w.origin + "/join?invite=nope12345"); await p.waitForFunction(() => document.querySelector(".form")?.dataset.soon === "1");
  ok(/isn't open any more/.test(await p.textContent("#f")), `${tag}: closed invite note`);
  // an artist renewing still sees the pay form
  await p.goto(w.origin + "/join?renew=1"); await p.waitForSelector("#sum:not([hidden])");
  ok(await p.isVisible("input[name=email]"), `${tag}: renew form still shows`);
  await ctx.close();
}

// the owner's switch on /beta, every screen shape
for (const size of Object.keys(sizes)) {
  const { p, ctx } = await open(size, "NG", { signedIn: true });
  await p.goto(w.origin + "/beta"); await p.waitForSelector("#pub");
  ok(/Public sign-ups: Paused/.test(await p.textContent("#body")), `${size}: owner sees Paused`);
  await fits(p, `${size} owner`);
  if (size === "phone") await shot(p, "owner-switch-paused");
  await p.click("#pub"); await p.waitForFunction(() => /Public sign-ups: Open/.test(document.querySelector("#body").textContent));
  if (size === "phone") await shot(p, "owner-switch-open");
  // open: /join shows the normal sign-up again
  const v = await b.newContext({ ...sizes[size] }); await v.route(block, r => r.abort());
  const q = await v.newPage(); await q.goto(w.origin + "/join"); await q.waitForSelector("#sum:not([hidden])");
  ok(await q.isVisible("input[name=email]") && !(await q.$(".form[data-soon]")), `${size}: open shows the sign-up form`);
  await v.close();
  await p.click("#pub"); await p.waitForFunction(() => /Public sign-ups: Paused/.test(document.querySelector("#body").textContent));
  await ctx.close();
}

await b.close(); await w.close();
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("Public sign-ups paused: front page, Opening soon, invite link, renew and the owner switch work on every screen (NG + US)");
