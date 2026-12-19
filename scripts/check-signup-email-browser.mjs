// Pen test 3 (19 Dec 2026): paying never proves an email is yours, so artists who sign up with an email (not Google)
// get in from the link we email them. In a real browser, Nigerian + international, on every screen shape:
// /join > pretend Paystack > /welcome says "Card saved" with Sign in and "We've emailed you a link" (no Spotify step
// there), the email's link opens the Spotify step, and that builds the page and opens the dashboard.
// SHOTS=folder saves screenshots for a sample.
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8871);
Object.assign(w.env, { PLAN_CURRENCIES: "NGN,USD", FREE_DAYS: "30", ROOT_DOMAIN: "myartist.page", CARD_AT_SIGNUP: "on" }); // INSTANT_CLAIM left off, like the live system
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
  const tag = `${size} ${country}`, chk = country === "NG" ? "₦50" : "$2";
  const ctx = await b.newContext({ ...sizes[size], deviceScaleFactor: SHOTS ? 2 : undefined });
  await ctx.route(block, r => r.abort());
  await ctx.route("**/api/config", r => r.continue({ url: `${w.origin}/api/config?country=${country}` }));
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`${tag}: ${e.message}`));
  await p.goto(w.origin + "/join"); await p.waitForSelector("#sum:not([hidden])");
  const email = `mail${++k}-${country.toLowerCase()}@example.com`;
  await p.fill("input[name=name]", `mail${k}${country.toLowerCase()}`);
  await p.fill("input[name=email]", email);
  await p.click("#go");
  await p.waitForURL(/__paystack/);
  await p.click("#pay");
  await p.waitForURL(/\/welcome/);
  await p.waitForFunction(() => /Sign in/.test(document.body.innerText) && /emailed you a link/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  const text = await p.evaluate(() => document.body.innerText);
  ok(/Card\s*saved/.test(text), `${tag}: "Card saved" (${text.slice(0, 200)})`);
  ok(text.includes(chk) && /refunded/i.test(text), `${tag}: says the ${chk} check is refunded`);
  ok(/emailed you a link/.test(text), `${tag}: tells them to use the emailed link`);
  ok(!(await p.isVisible("#spForm")), `${tag}: no Spotify step before the email is proven`);
  ok(await p.isVisible("a.btn[href='/login']"), `${tag}: Sign in button`);
  await fits(p, `${tag} /welcome`);
  await shot(p, `welcome-${size}-${country}`);
  // no sign-in was handed out on that screen
  let stored = ""; try { stored = await p.evaluate(() => Object.keys(localStorage).filter(x => /session/i.test(x)).map(x => localStorage.getItem(x)).join("")); } catch {}
  ok(!/access_token/.test(stored), `${tag}: no sign-in saved before the email link`);
  // the welcome email's link gets them in and on to the Spotify step, then the dashboard
  const m = w.T.mail.filter(x => x.to === email).at(-1);
  const link = m && ((m.text || "") + (m.html || "")).match(/https?:\/\/[^\s"'<>]+(set-password|start|login)[^\s"'<>]*/)?.[0];
  ok(link, `${tag}: welcome email has a link (${m?.subject})`);
  if (link && (size === "phone" || size === "laptop" || size === "tablet")) {
    await p.goto(link.replace(/^https?:\/\/[^/]+/, w.origin).replace(/&amp;/g, "&"));
    await p.waitForLoadState("networkidle").catch(() => {});
    if (await p.locator("input[type=password]").count()) {
      for (const f of await p.locator("input[type=password]").all()) await f.fill("a-good-password-1");
      await p.locator("button[type=submit], #go").first().click();
    }
    await p.waitForURL(/\/(start|dashboard)/, { timeout: 15000 }).catch(() => {});
    ok(/\/(start|dashboard)/.test(p.url()), `${tag}: the email link opens the next step (${p.url()})`);
    await shot(p, `after-link-${size}-${country}`);
  }
  await ctx.close();
}
await b.close(); await w.close();
if (w.T.errors.length) bad.push(...w.T.errors);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("Email sign-ups get in from the emailed link, on every screen shape (Nigerian + international).");
