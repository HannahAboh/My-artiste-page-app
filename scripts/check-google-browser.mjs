// Google sign-in straight from the site (16 Dec 2026): Google sends people back to /login with a Google pass,
// which Supabase swaps for a sign-in, so Google's screen names myartist.page instead of the supabase.co code.
// Checks log-in, sign-up (/join keeps the plan and name), "Cancel" on Google's screen, a forged return, and that
// without GOOGLE_CLIENT_ID (or off the main site) the old way through Supabase still works. Phone, sideways, tablet, laptop.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8873);
w.T.oauth = ["google"];
const CLIENT = "123-test.apps.googleusercontent.com";
w.env.GOOGLE_CLIENT_ID = CLIENT;
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const sizes = {
  phone: { ...devices["iPhone 13"] },
  "phone-sideways": { ...devices["iPhone 13 landscape"] },
  "small-android-sideways": { viewport: { width: 640, height: 360 }, isMobile: true, hasTouch: true },
  tablet: { ...devices["iPad (gen 7)"] },
  "tablet-sideways": { ...devices["iPad (gen 7) landscape"] },
  laptop: { viewport: { width: 1366, height: 768 } },
  desktop: { viewport: { width: 1920, height: 1080 } },
};

/** A browser where "Google" answers as `email` (or cancels / sends a bad answer). Records what Google was asked. */
async function browser(size, google) {
  const ctx = await b.newContext({ ...sizes[size] });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const asked = [];
  await ctx.route(/accounts\.google\.com/, r => {
    const q = new URL(r.request().url()).searchParams; asked.push(q);
    const back = q.get("redirect_uri"), st = q.get("state");
    const hash = google.cancel ? `error=access_denied&state=${st}` : `id_token=gid:${google.email}:${q.get("nonce")}&state=${google.forge ? "forged" : st}`;
    return r.fulfill({ status: 302, headers: { Location: `${back}#${hash}` } });
  });
  const p = await ctx.newPage();
  p.on("pageerror", e => bad.push(`${size}: ${e.message}`));
  return { ctx, p, asked };
}
const fits = async (p, what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${what}: page is wider than the screen`);

let i = 0;
for (const size of Object.keys(sizes)) {
  i++;
  // 1. an artist who signed up with Google logs in: straight to the dashboard
  {
    const email = `artist${i}@gmail.com`, user = { id: randomUUID(), email, password: null, token: "tok-" + randomUUID(), provider: "google" };
    w.T.users.push(user);
    w.T.accounts.push({ id: randomUUID(), user_id: user.id, email, slug: `artist-${i}`, plan: "monthly", status: "active", onboarded: true, paid_until: "2027-06-01T00:00:00Z", reminders_sent: 0, cancel_at_period_end: false });
    const { ctx, p, asked } = await browser(size, { email });
    await p.goto(`${w.origin}/login`);
    await p.waitForSelector("[data-oauth=google]");
    await fits(p, `log in (${size})`);
    await p.click("[data-oauth=google]");
    await p.waitForURL(/\/dashboard/, { timeout: 10000 }).catch(() => bad.push(`log in (${size}): didn't reach the dashboard (at ${p.url()})`));
    const q = asked[0];
    ok(q && q.get("client_id") === CLIENT && q.get("redirect_uri") === `${w.origin}/login` && q.get("response_type") === "id_token", `log in (${size}): asked Google directly, coming back to /login`);
    ok(q && /^[0-9a-f]{64}$/.test(q.get("nonce") || ""), `log in (${size}): Google gets a hashed one-time code`);
    ok(!p.url().includes("id_token"), `log in (${size}): Google's pass is cleared from the address`);
    await ctx.close();
  }
  // 2. a new artist signs up with Google from /join: back on /join with the plan and name kept, shown as signed in
  {
    const email = `new${i}@gmail.com`;
    const { ctx, p } = await browser(size, { email });
    await p.goto(`${w.origin}/join?plan=yearly&name=temi-${i}`);
    await p.waitForSelector("[data-oauth=google]");
    await fits(p, `join (${size})`);
    await p.click("[data-oauth=google]");
    await p.waitForURL(/\/join\?/, { timeout: 10000 }).catch(() => {});
    await p.waitForSelector("#who:not([hidden])", { timeout: 10000 }).catch(() => bad.push(`join (${size}): not shown as signed in (at ${p.url()})`));
    ok(/Signed in with Google/.test(await p.textContent("#who").catch(() => "")) && (await p.textContent("#who")).includes(email), `join (${size}): says "Signed in with Google as ${email}"`);
    const u = new URL(p.url());
    ok(u.searchParams.get("plan") === "yearly" && u.searchParams.get("name") === `temi-${i}`, `join (${size}): plan and name kept (${p.url()})`);
    await fits(p, `join after Google (${size})`);
    await ctx.close();
  }
  // 3. "Cancel" on Google's screen from /join: just back where they were, no error
  {
    const { ctx, p } = await browser(size, { cancel: true });
    await p.goto(`${w.origin}/join?plan=monthly`);
    await p.waitForSelector("[data-oauth=google]");
    await p.click("[data-oauth=google]");
    await p.waitForURL(/\/join\?plan=monthly/, { timeout: 10000 }).catch(() => bad.push(`cancel (${size}): not back on /join (at ${p.url()})`));
    await p.waitForSelector("[data-oauth=google]");
    ok(await p.isHidden("#who"), `cancel (${size}): not signed in`);
    await ctx.close();
  }
}

// 3b. private beta invite link (/join?invite=...): Google keeps the invite, then "Join the beta" works (Nigerian + US)
{
  const owner = { id: randomUUID(), email: "owner@example.com", password: "x", token: "tok-owner" };
  w.T.users.push(owner);
  w.T.accounts.push({ id: randomUUID(), user_id: owner.id, email: owner.email, slug: "hannah-aboh", plan: "monthly", status: "active", onboarded: true, paid_until: "2027-06-01T00:00:00Z", reminders_sent: 0, cancel_at_period_end: false });
  const r = await (await w.handle(new Request(`${w.origin}/api/owner/beta`, { method: "POST", headers: { Authorization: "Bearer tok-owner", "Content-Type": "application/json" }, body: JSON.stringify({ action: "open" }) }))).json();
  const link = r.link.replace(/^https?:\/\/[^/]+/, w.origin);
  ok(/invite=/.test(link), "beta: invite link made");
  for (const [size, cur] of [["phone", "NGN"], ["laptop", "USD"], ["tablet-sideways", "NGN"]]) {
    w.env.PLAN_CURRENCIES = "NGN,USD";
    const email = `beta-${size}@gmail.com`;
    const { ctx, p } = await browser(size, { email });
    await p.goto(`${link}&currency=${cur}`);
    await p.waitForFunction(() => document.querySelector("#go")?.textContent === "Join the beta", null, { timeout: 10000 }).catch(() => bad.push(`beta (${size}): invite screen didn't show`));
    await p.click("[data-oauth=google]");
    await p.waitForSelector("#who:not([hidden])", { timeout: 10000 }).catch(() => bad.push(`beta (${size}): not signed in after Google (at ${p.url()})`));
    ok(new URL(p.url()).searchParams.get("invite") === link.split("invite=")[1], `beta (${size}): invite kept after Google`);
    ok(await p.textContent("#go") === "Join the beta", `beta (${size}): still the beta screen after Google`);
    await fits(p, `beta (${size})`);
    await p.click("#go");
    await p.waitForURL(/\/start|\/dashboard|\/welcome/, { timeout: 10000 }).catch(() => {});
    const a = w.T.accounts.find(x => x.email === email);
    ok(a && a.beta === true && a.currency === cur, `beta (${size}): joined the beta in ${cur} as ${email} (at ${p.url()})`);
    await ctx.close();
  }
}

// 4. a return that this browser didn't start is refused
{
  const { ctx, p } = await browser("phone", { email: "someone@gmail.com", forge: true });
  const before = w.T.idTokenSignIns || 0;
  await p.goto(`${w.origin}/login`); await p.waitForSelector("[data-oauth=google]");
  await p.click("[data-oauth=google]");
  await p.waitForSelector("#msg:not([hidden])", { timeout: 10000 }).catch(() => {});
  ok(/didn't sign you in/.test(await p.textContent("#msg")), "forged return: error shown");
  ok((w.T.idTokenSignIns || 0) === before, "forged return: nothing sent to Supabase");
  ok(!(await p.evaluate(() => localStorage.getItem("map.session"))), "forged return: not signed in");
  await ctx.close();
}

// 5. off the main site (e.g. the workers.dev address) or without GOOGLE_CLIENT_ID: the old way through Supabase
{
  const cfg = async origin => (await w.handle(new Request(`${origin}/api/config`))).json();
  ok((await cfg(w.origin)).googleClientId === CLIENT, "config: client id given on the main site");
  ok((await cfg("https://my-artiste-page-app.example.workers.dev")).googleClientId === "", "config: not on other addresses");
  delete w.env.GOOGLE_CLIENT_ID;
  ok((await cfg(w.origin)).googleClientId === "", "config: nothing without GOOGLE_CLIENT_ID");
  const email = "old-way@gmail.com"; w.T.oauthEmail = email;
  const { ctx, p, asked } = await browser("laptop", { email });
  await p.goto(`${w.origin}/join?plan=monthly`); await p.waitForSelector("[data-oauth=google]");
  await p.click("[data-oauth=google]");
  await p.waitForSelector("#who:not([hidden])", { timeout: 10000 }).catch(() => bad.push("old way: not signed in"));
  ok(asked.length === 0, "old way: went through Supabase, not straight to Google");
  await ctx.close();
}

await b.close();
w.close?.();
if (bad.length) { console.error("✗ Google sign-in problems:\n- " + bad.join("\n- ")); process.exit(1); }
console.log(`✓ Google sign-in straight from the site works on ${Object.keys(sizes).length} screen shapes (log in, join, beta invite, cancel), forged returns are refused, and the old way still works when it's off`);
process.exit(0);
