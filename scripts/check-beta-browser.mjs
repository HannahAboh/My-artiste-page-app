// Private beta in a real browser: the owner's /beta page and the invite sign-up, Nigerian + international artists,
// on phone (upright and sideways), tablet and laptop, against the pretend services.
// SHOTS=folder saves screenshots for a sample.
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8861);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30";
w.env.EMAIL_FROM = "onboarding@resend.dev";
w.env.ROOT_DOMAIN = "myartist.page"; // addresses show as name.myartist.page // like the live site today, until the email domain is verified
const SHOTS = process.env.SHOTS || "";
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const b = await chromium.launch();
const bad = [];
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const sizes = {
  phone: { ...devices["iPhone 13"] },
  "phone-sideways": { ...devices["iPhone 13 landscape"] },
  tablet: { ...devices["iPad (gen 7)"] },
  laptop: { viewport: { width: 1366, height: 860 } },
};
const shot = async (p, name) => { if (SHOTS) await p.evaluate(o => { document.querySelectorAll(".reveal").forEach(e => e.classList.add("in")); const l = document.querySelector("#link"); if (l) l.textContent = l.textContent.replace(o, "https://myartist.page"); }, w.origin), await p.waitForTimeout(900), await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };
const fits = async (p, what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${what}: page is wider than the screen`);

// the owner (Joshua signs in to Hannah's account)
const owner = { id: randomUUID(), email: "owner@example.com", password: "x", token: "tok-owner" };
w.T.users.push(owner);
w.T.accounts.push({ id: randomUUID(), user_id: owner.id, email: owner.email, slug: "hannah-aboh", plan: "monthly", status: "active", onboarded: true, paid_until: "2027-01-02T00:00:00Z", reminders_sent: 0, cancel_at_period_end: false });
const session = JSON.stringify({ access_token: owner.token, refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 86400 });

async function ownerPage(size) {
  const ctx = await b.newContext({ ...sizes[size], deviceScaleFactor: SHOTS ? 2 : undefined });
  await ctx.route(block, r => r.abort());
  await ctx.addInitScript(s => localStorage.setItem("map.session", s), session);
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`owner page (${size}): ${e.message}`));
  await p.goto(`${w.origin}/beta`); await p.waitForSelector(".state");
  return { p, ctx };
}

// 1. first visit: nothing started; turn the link on
{
  const { p, ctx } = await ownerPage("phone");
  ok(/Not started/.test(await p.textContent(".state")), "owner: starts as not started");
  ok(await p.isVisible(".note"), "owner: email-domain warning shows while emails only reach the owner");
  await shot(p, "1-owner-start");
  await p.click("#start"); await p.waitForSelector("#link");
  ok(/Invite link is on/.test(await p.textContent(".state")), "owner: link on");
  await shot(p, "2-owner-link-on");
  await ctx.close();
}
const link = w.T.settings[0] && `${w.origin}/join?invite=${w.T.settings[0].value.code}`;
ok(!!link, "a link was made");

// 2. testers join on every screen size: Nigerian and international
let i = 0;
for (const [size, opt] of Object.entries(sizes)) for (const [cc, cur] of [["ng", "NGN"], ["us", "USD"]]) {
  const email = `tester-${cc}-${++i}@example.com`;
  const ctx = await b.newContext({ ...opt, deviceScaleFactor: SHOTS ? 2 : undefined });
  await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`join (${size} ${cc}): ${e.message}`));
  await p.goto(`${link}&currency=${cur}`);
  await p.waitForFunction(() => document.querySelector("#go")?.textContent === "Join the beta", null, { timeout: 10000 }).catch(() => bad.push(`join (${size} ${cc}): beta screen didn't show`));
  ok(await p.isHidden(".switch") && await p.isHidden("#sum") && await p.isHidden(".lock"), `join (${size} ${cc}): no plan, price or card shown`);
  ok(/You're invited/.test(await p.textContent(".title")), `join (${size} ${cc}): title`);
  await fits(p, `join (${size} ${cc})`);
  if (cc === "ng" && (size === "phone" || size === "laptop")) await shot(p, `3-join-invited-${size}`);
  await p.fill("[name=name]", `tester${cc}${i}`);
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  ok(/You're in the beta/.test(await p.textContent(".msg.ok")), `join (${size} ${cc}): confirmation`);
  if (cc === "ng" && size === "phone") await shot(p, "4-join-check-email");
  const a = w.T.accounts.find(x => x.email === email);
  ok(a && a.beta === true && a.paid_until === null && a.currency === cur, `join (${size} ${cc}): account is a beta tester in ${cur}`);
  // first tester: all the way into the dashboard, where Settings shows the beta (nothing to pay or cancel)
  if (i === 1) {
    const mail = w.T.mail.find(m => m.to === email);
    ok(/private beta/.test(mail.text), "welcome email mentions the beta");
    await p.goto(mail.text.match(/https?:\/\/\S+set-password\S*/)[0]); await p.waitForTimeout(800);
    await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
    await p.click("button.btn.wide"); await p.waitForTimeout(1500);
    if (await p.$("[name=spotify]")) { await p.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); await p.click("button.btn.wide"); await p.waitForTimeout(2500); }
    await p.goto(`${w.origin}/dashboard`);
    await p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
    const plan = await p.evaluate(() => ({ seg: getComputedStyle(document.querySelector("#stPlanSeg")).display, price: document.querySelector("#stPlanPrice")?.textContent }));
    ok(plan.seg === "none" && /beta/i.test(plan.price), `dashboard settings should show the beta, got ${JSON.stringify(plan)}`);
    await p.goto(`${w.origin}/account`); await p.waitForSelector(".row");
    ok(/Private beta/.test(await p.textContent("#rows")) && !(await p.$("#card-btn")), "account page shows the beta, no card button");
  }
  await ctx.close();
}

// 3. the owner's page on every size: testers listed, the off switch, ending the beta
for (const size of Object.keys(sizes)) {
  const { p, ctx } = await ownerPage(size);
  ok((await p.$$(".person")).length === 8, `owner (${size}): 8 testers listed`);
  await fits(p, `owner (${size})`);
  if (size === "phone") await shot(p, "5-owner-testers");
  await ctx.close();
}
{
  const { p, ctx } = await ownerPage("phone");
  await p.click("#sw"); await p.waitForFunction(() => /off/.test(document.querySelector(".state").textContent));
  // the closed link shows the normal sign-up, with a note
  const v = await b.newPage(); await v.route(block, r => r.abort());
  await v.goto(link); await v.waitForSelector("#msg:not([hidden])");
  ok(/isn't open any more/.test(await v.textContent("#msg")) && /free month/i.test(await v.textContent("#go")), "closed link: normal sign-up with a note");
  await v.close();
  await p.click("#sw"); await p.waitForFunction(() => /on/.test(document.querySelector(".state").textContent));
  await p.click("#end"); await p.waitForSelector(".ask");
  ok(/8 testers/.test(await p.textContent(".ask")), "end: says how many testers move");
  await shot(p, "6-owner-end-ask");
  await p.click("#yesEnd"); await p.waitForSelector("#again");
  ok(/8 testers have moved/.test(await p.textContent(".msg.ok")), "end: done message");
  await shot(p, "7-owner-ended");
  ok(w.T.accounts.filter(a => /^tester-/.test(a.email)).every(a => a.beta === false && a.free_until), "every tester moved to the free month");
  await ctx.close();
  const v2 = await b.newPage(); await v2.route(block, r => r.abort());
  await v2.goto(link); await v2.waitForSelector("#msg:not([hidden])");
  ok(/beta has ended/.test(await v2.textContent("#msg")), "ended link says the beta has ended");
  await v2.close();
}

await b.close(); await w.close();
if (w.T.errors.length) bad.push(...w.T.errors);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log("All private beta browser checks passed (owner page + invite sign-up; Nigerian + international; phone, phone sideways, tablet, laptop).");
