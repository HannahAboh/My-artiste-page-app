// The whole system in a real (headless) browser, on a phone-sized and a laptop-sized screen:
// sign up and pay, set a password, paste a Spotify link, open every dashboard screen, fill in tour dates,
// a release, bookings, donations and PayPal, publish, then use the page as a fan (mailing list, booking,
// donation). Fails on any script error in any page. Everything is pretend (see e2e-server.mjs).
// Run with: npm run test:browser   (needs Playwright: npm i -D playwright && npx playwright install chromium)
import assert from "node:assert/strict";
import { start } from "./e2e-server.mjs";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  try { ({ chromium } = (await import(process.env.PLAYWRIGHT || "/opt/node-tools/node_modules/playwright/index.js")).default); }
  catch { console.log("Skipped: Playwright isn't installed (npm i -D playwright && npx playwright install chromium)."); process.exit(0); }
}

const SIDE = ["home:", "page:g-sections", "page:g-profile", "page:g-music", "page:g-videos", "page:g-release", "page:g-shows", "page:g-booking", "page:g-contact", "page:g-payouts", "page:g-merch", "earnings:", "look:", "fans:", "settings:", "help:"];
let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};
const w = await start(8799);
const browser = await chromium.launch();

try {
  for (const [label, width, height] of [["phone", 390, 844], ["laptop", 1440, 900]]) {
    const email = `${label}@example.com`;
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes/, r => r.abort());
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(`${page.url()}: ${e.message}`));
    page.on("dialog", d => { errors.push("a pop-up dialog appeared: " + d.message()); d.dismiss(); });
    const clean = what => { assert.deepEqual(errors, [], `${label}: script errors ${what}`); };

    // 1. sales page -> join -> Paystack -> welcome -> email link -> password -> Spotify link -> dashboard
    await page.goto(w.origin + "/");
    await page.goto(w.origin + "/join?plan=monthly");
    await page.waitForFunction(() => document.querySelector("#fee") && !document.querySelector("#fee").hidden);
    assert.match(await page.textContent("#fee"), /₦7,000 \+ ₦209 Paystack fee/, "prices show with the ₦ sign");
    await page.fill("[name=fullName]", "Ada Okafor"); await page.fill("[name=email]", email);
    await page.click("#go"); await page.waitForURL(/__paystack/);
    await page.click("#pay"); await page.waitForURL(/welcome/);
    await page.waitForFunction(() => /Check your/.test(document.querySelector("#t").textContent));
    const link = w.T.mail.filter(m => m.to === email).at(-1).text.match(/https?:\/\/\S+set-password\S+/)[0];
    await page.goto(link); await page.fill("[name=pw]", "password123"); await page.fill("[name=pw2]", "password123");
    await page.click("#go"); await page.waitForURL(/start/);
    await page.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf?si=x");
    await page.click("#go"); await page.waitForURL(/dashboard/);
    await page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    clean("during sign-up");
    ok(`${label}: sign up, pay, set a password and build the page from Spotify`);

    // 2. every side item opens, with no prototype leftovers
    for (const nav of SIDE) { await page.click(`.sr-it[data-nav="${nav}"]`); await page.waitForTimeout(150); }
    const body = await page.textContent("body");
    assert.doesNotMatch(body, /Prototype:|In the real version|pretend I tapped/, "no prototype-only text in the live dashboard");
    clean("opening the dashboard screens");
    ok(`${label}: all ${SIDE.length} dashboard screens open, with no prototype text`);

    // 3. fill in the sections Joshua hadn't tried yet, then publish
    const go = nav => page.click(`.sr-it[data-nav="${nav}"]`);
    await go("page:g-release"); await page.fill("#f-rt", "New Dawn"); await page.fill("#f-rd", "2026-12-25");
    const PNG = { name: "poster.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==", "base64") };
    await go("page:g-shows"); await page.click("#tourAdd");
    await page.click("#tourSave"); // nothing filled in yet: it must say what's missing, not save
    assert.match(await page.textContent("#tourCard"), /Add the tour's name[\s\S]*Add a picture[\s\S]*Add at least one tour date/, "saving an empty tour says what's missing"); await page.click("#showAdd"); await page.fill("#sd0", "2026-12-20"); await page.fill("#sc0", "Lagos"); await page.fill("#sv0", "Terra Kulture");
    await page.fill("#sl0", "https://tix.africa/x"); // a tour date with tickets
    await page.fill("#f-tourName", "Uplift Tour 2027"); await page.setInputFiles("#tourFly [data-tflyer]", PNG); await page.waitForFunction(() => document.querySelector("#tourFly img"));
    await page.click("#showAdd"); await page.fill("#sd1", "2025-01-10"); await page.fill("#sc1", "Old Town"); // a date that has passed
    await page.click("#tourSave"); assert.match(await page.textContent("#showList"), /Add the link where fans buy tickets/, "a tour date needs its ticket link");
    await page.fill("#sl1", "https://tix.africa/old"); await page.click("#tourSave");
    await page.waitForFunction(() => /On your page/.test(document.querySelector("#tourPill").textContent));
    await page.click("#eventAdd"); await page.fill("#en0", "Praise Night"); await page.fill("#ed0", "2026-12-27"); await page.fill("#et0", "18:00"); await page.fill("#ec0", "Abuja"); await page.fill("#ev0", "Transcorp Hilton"); // a free event taking registrations
    await page.click('#eventList [data-i="0"] .toggle:has([data-sf=reg])');
    await page.click('[data-ssave="0"]'); assert.match(await page.textContent('#eventList [data-i="0"]'), /Add a picture/, "an event needs its picture");
    await page.setInputFiles('#eventList [data-sflyer="0"]', PNG); await page.waitForFunction(() => document.querySelector('#eventList [data-i="0"] .ev-fly img'));
    await page.click('[data-ssave="0"]'); await page.waitForFunction(() => /On your page/.test(document.querySelector('#eventList [data-i="0"] .ev-st').textContent));
    await page.click("#eventAdd"); await page.fill("#en1", "Live in Ibadan"); await page.fill("#ed1", "2027-01-10"); await page.fill("#ec1", "Ibadan");
    await page.click('#eventList [data-i="1"] .toggle:has([data-sf=paid])'); await page.fill("#el1", "https://tix.africa/y"); await page.selectOption("#es1", "Few left"); // a paid event
    await page.fill("#et1", "19:30"); await page.setInputFiles('#eventList [data-sflyer="1"]', PNG); await page.waitForFunction(() => document.querySelector('#eventList [data-i="1"] .ev-fly img'));
    await page.click('[data-ssave="1"]'); await page.waitForFunction(() => /On your page/.test(document.querySelector('#eventList [data-i="1"] .ev-st').textContent));
    await page.click("#eventAdd"); await page.fill("#en2", "Not saved yet"); await page.fill("#ed2", "2027-03-01"); // a half-filled event that's never saved: it mustn't show
    await go("page:g-booking"); await page.fill("#f-be", "bookings@example.com");
    await go("page:g-payouts"); await page.selectOption("#f-bank", "GTBank"); await page.fill("#f-acct", "0123456789");
    await page.waitForFunction(() => /HANNAH ABOH/.test(document.querySelector("#acctName")?.textContent || ""), null, { timeout: 8000 });
    await page.fill("#f-lpaypal2", "https://paypal.me/hannah");
    await page.waitForTimeout(1500);
    await page.locator("[data-publish]:visible").first().click();
    await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 8000 });
    const acc = w.T.accounts.find(a => a.email === email), live = w.T.pages.get(acc.id).live;
    for (const k of ["release", "tour", "booking", "support"]) assert.equal(live.sections[k], true, `${k} switches on when filled in`);
    assert.equal(acc.payout_schedule, live.dash.payoutSchedule, "Paystack payout schedule matches the dashboard");
    assert.equal(typeof live.theme, "object", "colours come from the artist's photo");
    assert.match(live.bio.tone || "", /^#[0-9a-f]{6}$/);
    clean("editing and publishing");
    ok(`${label}: release, tour dates, bookings and donations switch on and publish; colours come from the photo`);

    // 4. the page as a fan sees it
    const fan = await ctx.newPage();
    fan.on("pageerror", e => errors.push(`fan page: ${e.message}`));
    await fan.goto(`${w.origin}/p/${acc.slug}`);
    for (const id of ["bio", "release", "shows", "contact", "support"]) assert.ok(await fan.locator("#" + id).count(), `fan page has #${id}`);
    assert.match(await fan.textContent("#shows"), /Lagos/); assert.doesNotMatch(await fan.textContent("#shows"), /Old Town/, "a tour date that has passed is hidden");
    assert.equal(await fan.locator("#shows [data-href=allDates]").count(), 0, "no \"All tour dates\" button without a link");
    assert.match(await fan.textContent("#eventList"), /6pm[\s\S]*Praise Night[\s\S]*Transcorp Hilton, Abuja[\s\S]*Free[\s\S]*Register[\s\S]*Live in Ibadan[\s\S]*Few left[\s\S]*Tickets/);
    assert.match(await fan.textContent("#showList"), /Lagos[\s\S]*Terra Kulture[\s\S]*Tickets/);
    assert.doesNotMatch(await fan.textContent("#eventList"), /Not saved yet/, "an event that was never saved doesn't show");
    assert.equal((await fan.textContent("#tourPart .ev-h")).trim(), "Uplift Tour 2027", "the tour name is the heading of the tour dates");
    assert.ok(await fan.locator("#tourPart .ev-tourfly img").count(), "the tour poster shows above the tour dates");
    await fan.click("#shows [data-reg]"); await fan.fill(".ev-reg [name=name]", "Tobi"); await fan.fill(".ev-reg [name=email]", "tobi@example.com"); await fan.click(".ev-reg button");
    await fan.waitForFunction(() => /registered/.test(document.querySelector("#shows .ev-ok")?.textContent || ""));
    assert.ok(w.T.bookings.some(b => b.kind === "Registration" && b.email === "tobi@example.com" && b.message === "Praise Night"), "the registration is saved");
    assert.ok(await fan.locator("#support a", { hasText: "PayPal" }).count(), "PayPal button shows beside Paystack");
    const nameFits = await fan.evaluate(() => [...document.querySelectorAll("#bio .sig")].every(el => el.scrollWidth <= el.parentElement.clientWidth + 2));
    assert.ok(nameFits, "the name fits on screen");
    await fan.fill("#email", "fan@example.com"); await fan.check("#consent"); await fan.click('#joinForm button[type="submit"]');
    await fan.waitForFunction(() => /on the list/.test(document.querySelector("#msg").textContent));
    await fan.fill("#contactForm [name=name]", "Promoter"); await fan.fill("#contactForm [name=email]", "p@example.com"); await fan.fill("#contactForm [name=message]", "Hello");
    await fan.click("#contactForm button[type=submit]");
    await fan.waitForFunction(() => /has been sent/.test(document.querySelector("#cfMsg").textContent));
    await fan.fill("#supEmail", "giver@example.com"); await fan.click("#supGo"); await fan.waitForURL(/__paystack/);
    await fan.click("#pay"); await fan.waitForURL(/thanks=1/);
    assert.ok(w.T.earnings.some(e => e.account_id === acc.id), "the donation reaches Earnings");
    clean("on the fan page");
    ok(`${label}: fans join the mailing list, send a booking request and donate`);

    // 5. Settings and Help do real things
    await page.bringToFront();
    await go("settings:");
    await page.click("#stPwBtn"); await page.fill("#f-pw1", "newpassword1"); await page.fill("#f-pw2", "newpassword1"); await page.click("#stPwSave");
    await page.waitForFunction(() => /Password changed/.test(document.querySelector("#toast").textContent));
    assert.equal(w.T.users.find(u => u.email === email).password, "newpassword1");
    await go("help:"); await page.fill("#f-hpMsg", "Testing help"); await page.click("#hpSend");
    await page.waitForFunction(() => !document.querySelector("#hpSent").hidden);
    assert.ok(w.T.mail.some(m => m.reply_to === email && /Help/.test(m.subject)));
    clean("in Settings and Help");
    ok(`${label}: changing the password and sending a Help message really work`);
    await ctx.close();
  }
  assert.deepEqual(w.T.errors, [], "the pretend services were asked something they don't know");
} finally {
  await browser.close(); await w.close(); console.error = quiet;
}
console.log(`\nAll ${n} browser checks passed.`);
