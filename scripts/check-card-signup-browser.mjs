// Card at sign-up with the first month free (Joshua, 18 Dec 2026) in a real browser, Nigerian + international
// artists, on every screen shape: /join shows the bold "Your first month is free" box, the ₦50 / $2 card check
// "Refunded immediately", the "Why we ask for your card" note and the "Add card and start free month" button.
// The pretend Paystack page takes the check, then /welcome says "Card saved", the check is refunded, and the
// Spotify step builds the page and opens the dashboard. Renewing artists still see the normal pay form.
// SHOTS=folder saves screenshots for a sample.
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8864);
w.env.INSTANT_CLAIM = "on"; // these screens cover the "build your page straight after paying" way (a switch since pen test 3, 19 Dec; off by default)
Object.assign(w.env, { PLAN_CURRENCIES: "NGN,USD", FREE_DAYS: "30", ROOT_DOMAIN: "myartist.page", CARD_AT_SIGNUP: "on" });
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
const shot = async (p, name) => { if (!SHOTS) return; await p.evaluate(() => document.querySelectorAll(".reveal").forEach(e => e.classList.add("in"))); await p.waitForTimeout(500); await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

let k = 0;
for (const size of Object.keys(sizes)) for (const country of ["NG", "US"]) {
  const tag = `${size} ${country}`, cur = country === "NG" ? "₦" : "$", chk = country === "NG" ? "₦50" : "$2";
  const ctx = await b.newContext({ ...sizes[size], deviceScaleFactor: SHOTS ? 2 : undefined });
  await ctx.route(block, r => r.abort());
  await ctx.route("**/api/config", r => r.continue({ url: `${w.origin}/api/config?country=${country}` }));
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`${tag}: ${e.message}`));
  await p.goto(w.origin + "/join"); await p.waitForSelector("#sum:not([hidden])");
  // the bold free-month box, the check line and the reason
  ok(await p.isVisible("#freeBand"), `${tag}: "Your first month is free" box shows`);
  ok(/Your first month is free/.test(await p.textContent("#freeBand")), `${tag}: free box words`);
  const band = await p.$eval("#freeBand b", e => ({ w: getComputedStyle(e).fontWeight, s: parseFloat(getComputedStyle(e).fontSize) }));
  ok(Number(band.w) >= 700 && band.s >= 20, `${tag}: free box is bold and big (${JSON.stringify(band)})`);
  const today = await p.textContent("#sT");
  ok(today.includes(`${chk} card check`) && /Refunded immediately/.test(today), `${tag}: Today line (${today})`);
  const why = await p.textContent("#freeNote");
  ok(/Why we ask for your card/.test(why) && /subscription only starts on/.test(why) && why.includes(`The ${chk} is only a card check. We refund it to you immediately.`), `${tag}: why note (${why.slice(0, 160)})`);
  ok(/Add card and start free month/.test(await p.textContent("#go")), `${tag}: button words`);
  ok(await p.isVisible(".lock"), `${tag}: Secure card payment by Paystack line`);
  ok((await p.textContent("#sP")).startsWith(cur), `${tag}: prices in ${cur}`);
  await fits(p, `${tag} /join`);
  await shot(p, `join-${size}-${country}`);
  // yearly updates the agreement line
  await p.click(".switch label:nth-child(2)");
  ok(/every year/.test(await p.textContent("#freeNote")), `${tag}: yearly in the note`);
  await p.click(".switch label:nth-child(1)");
  // only one size per country goes all the way through (the pretend Paystack page is the same everywhere)
  if (size === "phone" || size === "laptop") {
    const email = `artist${++k}-${country.toLowerCase()}@example.com`;
    await p.fill("input[name=name]", `artist${k}${country.toLowerCase()}`);
    await p.fill("input[name=email]", email);
    await p.click("#go");
    await p.waitForURL(/__paystack/);
    ok((await p.textContent("body")).includes(`${country === "NG" ? "NGN 50" : "USD 2"}`), `${tag}: Paystack asks for the check amount only`);
    await p.click("#pay");
    await p.waitForURL(/\/welcome/); await p.waitForSelector("#spForm:not([hidden])");
    ok(/Card saved/.test(await p.textContent("#okLabel")), `${tag}: "Card saved" label`);
    const note = await p.textContent("#cardOk");
    ok(/free month has started/.test(note) && note.includes(`refunded your ${chk} card check`), `${tag}: refund note (${note})`);
    await fits(p, `${tag} /welcome`);
    await shot(p, `welcome-${size}-${country}`);
    await p.click("#skip"); await p.fill("input[name=artistName]", `Artist ${k}`); await p.click("#go");
    await p.waitForURL(/\/dashboard/, { timeout: 15000 });
    const a = w.T.accounts.find(x => x.email === email);
    ok(a && a.subscription_code && a.free_until, `${tag}: account with card saved and free month`);
    ok((w.T.refunds || []).includes([...w.T.tx.values()].find(t => t.email === email)?.reference), `${tag}: check refunded`);
  }
  // renewing artists: the normal pay form, no free box, no card check
  await p.goto(w.origin + "/join?renew=1"); await p.waitForSelector("#sum:not([hidden])");
  ok(!(await p.isVisible("#freeBand")) && !/card check/.test(await p.textContent("#sT")) && /Continue to payment/.test(await p.textContent("#go")), `${tag}: renew form unchanged`);
  await ctx.close();
}
await b.close(); await w.close();
if (w.T.errors.length) bad.push(...w.T.errors);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("Card at sign-up works in the browser on every screen shape (Nigerian + international).");
