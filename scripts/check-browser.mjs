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
/** The dashboard's side menu sits behind the Menu button (Joshua, 16 Dec): open it first. */
async function openMenu(page) {
  if (await page.evaluate(() => document.body.classList.contains("hb") && !document.body.classList.contains("hb-open"))) { await page.click("#hbBtn"); await page.waitForTimeout(450); }
}
/** Side menu: pages inside a group (Your page, Money) show once their main button is tapped. */
async function navTo(page, nav) {
  if (nav === "settings:" || nav === "help:") { // these sit under the profile picture, top right (Joshua, 16 Dec)
    if (await page.locator("#meBtn").count()) { await page.keyboard.press("Escape"); await page.click("#meBtn"); await page.click(`[data-me="${nav}"]`); return; }
  }
  await openMenu(page);
  const it = page.locator(`.side-rail .sr-it[data-nav="${nav}"]`);
  const grp = it.locator("xpath=ancestor::div[contains(@class,'sr-grp')]");
  if (await grp.count() && !(await grp.evaluate(g => g.classList.contains("open")))) { await grp.locator(".sr-head").click(); await page.waitForTimeout(320); }
  await it.click();
}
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

    // 1. sales page -> join (email) -> Paystack -> "Payment successful": paste Spotify link -> dashboard (Joshua, 5 Dec)
    await page.goto(w.origin + "/");
    await page.goto(w.origin + "/join?plan=monthly");
    await page.waitForFunction(() => document.querySelector("#sum") && !document.querySelector("#sum").hidden);
    assert.equal(await page.textContent("#sP"), "₦5,000", "prices show with the ₦ sign"); assert.equal(await page.textContent("#sF"), "₦178", "the Paystack fee is added on top");
    await page.fill("[name=email]", email);
    await page.click("#go"); await page.waitForURL(/__paystack/);
    await page.click("#pay"); await page.waitForURL(/welcome/);
    await page.waitForSelector("#spForm:not([hidden])");
    await page.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf?si=x");
    await page.click("#go"); await page.waitForURL(/dashboard/);
    await page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    // "Set up your password" is on the to-do list; tapping it opens Settings with the password boxes ready
    await navTo(page, "home:").catch(() => {});
    const pwStep = page.locator('.setup-it[data-nav-x="settings:pw"]');
    await pwStep.waitFor(); assert.doesNotMatch(await pwStep.getAttribute("class"), /\bok\b/, "the password step isn't ticked yet");
    await pwStep.click(); await page.waitForSelector("#stPwForm:not([hidden])");
    await page.fill("#f-pw1", "password123"); await page.fill("#f-pw2", "password123"); await page.click("#stPwSave");
    await page.waitForFunction(() => document.querySelector("#stPwForm").hidden);
    assert.equal(w.T.users.find(u => u.email === email).password, "password123", "the password is really saved");
    await navTo(page, "home:");
    await page.waitForFunction(() => document.querySelector('.setup-it[data-nav-x="settings:pw"]')?.classList.contains("ok"));
    clean("during sign-up");
    ok(`${label}: pay, paste the Spotify link on the success screen, land in the dashboard, and set the password from the to-do list`);

    // 2. every side item opens, with no prototype leftovers
    for (const nav of SIDE) { await navTo(page, nav); await page.waitForTimeout(150); }
    const body = await page.textContent("body");
    assert.doesNotMatch(body, /Prototype:|In the real version|pretend I tapped/, "no prototype-only text in the live dashboard");
    clean("opening the dashboard screens");
    ok(`${label}: all ${SIDE.length} dashboard screens open, with no prototype text`);

    // 3. fill in the sections Joshua hadn't tried yet, then publish
    const go = nav => navTo(page, nav);
    await go("page:g-release"); await page.fill("#f-rt", "New Dawn"); await page.fill("#f-rd", "2026-12-25");
    // Bio, Music links, New release, Socials and Videos have Save buttons too (Joshua, 9 Dec): only saved changes reach the page
    assert.match(await page.textContent('[data-gp="release"]'), /Changes not saved/);
    await page.click('[data-gs="release"]'); await page.waitForFunction(() => /On your page/.test(document.querySelector('[data-gp="release"]').textContent));
    await go("page:g-contact"); await page.fill("#f-ig", "https://instagram.com/never-saved");
    await go("page:g-profile"); await page.fill("#f-short", "Saved short bio."); await page.click('[data-gs="profile"]'); await page.fill("#f-short", "Not saved short bio.");
    await go("page:g-videos"); await page.fill("#vidNew", "https://youtu.be/dQw4w9WgXcQ"); await page.click("#vidAdd"); await page.click('[data-vsave="0"]');
    await page.fill("#vidNew", "https://youtu.be/aaaaaaaaaaa"); await page.click("#vidAdd"); // added but never saved: it mustn't show
    assert.match(await page.textContent('#vidList [data-vi="0"]'), /Not saved yet/); assert.match(await page.textContent('#vidList [data-vi="1"]'), /On your page/);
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
    // Donations has a Save button: nothing is connected to Paystack until it's tapped
    assert.match(await page.textContent("#payPill"), /Not saved yet/);
    assert.equal(w.T.accounts.find(a => a.email === email).payout_subaccount ?? null, null, "the bank isn't connected before Save");
    await page.click("#paySave");
    await page.waitForFunction(() => /On your page/.test(document.querySelector("#payPill").textContent), null, { timeout: 8000 });
    assert.ok(w.T.accounts.find(a => a.email === email).payout_subaccount, "Save donations connects the bank");
    await page.waitForTimeout(1500);
    await page.locator("[data-publish]:visible").first().click();
    await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 8000 });
    const acc = w.T.accounts.find(a => a.email === email), live = w.T.pages.get(acc.id).live;
    for (const k of ["release", "tour", "booking", "support"]) assert.equal(live.sections[k], true, `${k} switches on when filled in`);
    assert.equal(live.release.title, "New Dawn", "the saved release is on the page");
    assert.equal(live.socials.instagram || "", "", "a social link that was never saved isn't on the page");
    assert.equal(live.bio.short, "Saved short bio.", "the page has the last saved bio, not the unsaved change");
    assert.deepEqual(live.songs.map(x => x.video.href), ["https://youtu.be/dQw4w9WgXcQ"], "only the saved video is on the page");
    assert.equal(acc.payout_schedule, live.dash.payoutSchedule, "Paystack payout schedule matches the dashboard");
    assert.equal(typeof live.theme, "object", "colours come from the artist's photo");
    assert.match(live.bio.tone || "", /^#[0-9a-f]{6}$/);
    clean("editing and publishing");
    ok(`${label}: release, tour dates, bookings and donations switch on and publish; colours come from the photo`);

    // 3b. moving payouts to another bank only happens from the link in the artist's email
    w.T.accounts.find(a => a.email === email).payout_account_last4 = "1111"; // pretend the current bank ends 1111
    await page.fill("#f-acct", "012345678"); await page.fill("#f-acct", "0123456789");
    await page.waitForFunction(() => /HANNAH ABOH/.test(document.querySelector("#acctName")?.textContent || ""), null, { timeout: 8000 });
    await page.click("#paySave"); // the change is only asked for when they tap Save donations
    await page.waitForSelector("#bankNote", { timeout: 8000 });
    assert.match(await page.textContent("#bankNote"), /Check your email[\s\S]*Until then, payouts still go to the account ending \d{4}/, "the dashboard says to check email, and where payouts go until then");
    const bankMail = w.T.mail.filter(m => m.to === email && /confirm your new payout bank/i.test(m.subject)).at(-1);
    assert.ok(bankMail, "a confirm email is sent");
    const bankLink = bankMail.text.match(/https?:\/\/\S+bank-change\?t=\S+/)[0];
    const mailPage = await ctx.newPage(); mailPage.on("pageerror", e => errors.push(`bank link: ${e.message}`));
    await mailPage.goto(bankLink);
    assert.match(await mailPage.textContent("h1"), /Change your bank/i);
    await mailPage.click("button[type=submit]");
    await mailPage.waitForFunction(() => /Bank changed/i.test(document.querySelector("h1")?.textContent || ""));
    assert.equal(w.T.accounts.find(a => a.email === email).payout_account_last4, "6789");
    assert.ok(w.T.mail.some(m => m.to === email && /bank was changed/i.test(m.subject)), "the artist gets a 'bank changed' email");
    await mailPage.close();
    clean("changing the bank");
    ok(`${label}: changing the payout bank only happens from the link in the artist's email`);

    // 4. the page as a fan sees it
    const fan = await ctx.newPage();
    fan.on("pageerror", e => errors.push(`fan page: ${e.message}`));
    fan.on("console", m => { if (/Content Security Policy|Refused to (execute|load|run)/i.test(m.text())) errors.push(`fan page blocked something: ${m.text()}`); });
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

    // 6. merch: the artist adds a product and a delivery option; a fan fills a cart and pays; the artist sends it; the fan tracks it
    await go("page:g-merch");
    assert.equal(await page.locator("#merchList .mx").count(), 0, "a new artist starts with no products");
    assert.equal(await page.locator("#merchDel .mx-del").count(), 0, "and no delivery options");
    assert.ok(!(await page.isChecked("#merchPick")), "and pickup off");
    await page.click("#merchAdd");
    await page.fill('#merchList [data-mx="name"]', "Tour tee"); await page.fill('#merchList [data-mx="price"]', "15000"); await page.fill('#merchList [data-mx="stock"]', "2");
    await page.click('#merchList .toggle:has([data-mx-flag=hasSizes])'); await page.fill('#merchList [data-mx="options"]', "S, M, L");
    await page.setInputFiles("#merchList [data-mx-file]", PNG); await page.waitForFunction(() => document.querySelector("#merchList .mx-ph img"));
    assert.match(await page.textContent("#merchList .mx-head"), /Not saved yet/, "a new product isn't on the page until it's saved");
    // a product added by mistake comes off with its X straight away (it's still blank)
    await page.click("#merchAdd"); assert.equal(await page.locator("#merchList .mx").count(), 2);
    await page.click("#merchList .mx:nth-child(2) .mx-trash"); assert.equal(await page.locator("#merchList .mx").count(), 1, "the blank product is removed");
    await page.click("#merchList .mx-open");
    // saving checks the Required boxes
    await page.fill('#merchList [data-mx="price"]', ""); await page.click("#merchList [data-mx-save]");
    assert.ok(await page.isVisible("#merchList .field.bad"), "saving without a price marks the box in red");
    await page.fill('#merchList [data-mx="price"]', "15000"); await page.click("#merchList [data-mx-save]");
    assert.match(await page.textContent("#merchList .mx-head"), /On your page/, "saved");
    // a named product asks before it's deleted
    await page.click("#merchList .mx-trash"); assert.ok(await page.isVisible("#merchList .mx-sure"));
    await page.click("#merchList [data-mx-no]"); assert.equal(await page.locator("#merchList .mx").count(), 1, "Keep it keeps the product");
    // delivery is priced per order by default (18 Dec); this artist chooses fixed prices
    assert.ok(await page.isVisible('#merchDelMode [data-v="each"].on'), "new artists add the delivery price for each order");
    await page.click('#merchDelMode [data-v="fixed"]');
    assert.ok(!(await page.isHidden("#merchDelNone")), "the artist is told to add a delivery option");
    await page.click("#merchDelAdd"); await page.fill(".mx-del [data-dl=name]", "Delivery in Lagos"); await page.fill(".mx-del [data-dl=price]", "3000");
    assert.match(await page.textContent("#merchDelPill"), /Not saved yet/);
    await page.click("#merchDelSave"); assert.match(await page.textContent("#merchDelPill"), /On your page/, "delivery saved");
    await page.waitForTimeout(1500);
    await page.locator("[data-publish]:visible").first().click();
    await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 8000 });
    assert.equal(w.T.pages.get(acc.id).live.sections.store, true, "naming a product switches the Store on");
    // a new store waits for the owner's check (17 Dec); approve it like the owner would
    // a new store waits for the owner's check (the store check form is tested in check-orders-browser); approve it like the owner would
    assert.notEqual(acc.store_status, "approved", "a new store isn't open yet"); acc.store_status = "approved";
    await fan.goto(`${w.origin}/p/${acc.slug}`);
    await fan.click('#merch [data-p]'); await fan.click("[data-add]");
    assert.match(await fan.textContent("#shpErr"), /choose a size/, "a size must be chosen");
    await fan.click('[data-opt="M"]'); await fan.click('[data-q="1"]'); await fan.click("[data-add]");
    assert.match(await fan.textContent("#shpCard"), /Your cart[\s\S]*Tour tee[\s\S]*M ·[\s\S]*₦30,000[\s\S]*Delivery in Lagos[\s\S]*Total₦33,000/, "the cart adds the delivery fee");
    await fan.click('[data-go="details"]');
    await fan.fill("#shpForm [name=name]", "Ada Fan"); await fan.fill("#shpForm [name=email]", "buyer@example.com"); await fan.fill("#shpForm [name=phone]", "08031234567");
    await fan.fill("#shpForm [name=address]", "12 Admiralty Way, Lekki, Lagos");
    await fan.click('#shpForm button[type=submit]'); await fan.waitForSelector("text=Order placed");
    const order = w.T.orders.find(o => o.account_id === acc.id);
    assert.equal(order.status, "requested", "the fan hasn't paid yet"); assert.equal(order.total, 3300000);
    assert.ok(w.T.mail.some(m => /New order/.test(m.subject)), "the artist is told about the order");
    // the artist accepts in Earnings, then the fan pays from their order page
    await page.reload(); await page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    await go("earnings:"); await page.click(`[data-oopen="${order.id}"]`); await page.click(`[data-ord-way="${order.id}"][data-v="courier"]`); await page.click(`[data-ord-accept="${order.id}"]`);
    await page.waitForFunction(id => !document.querySelector(`[data-ord-accept="${id}"]`), order.id, { timeout: 8000 });
    assert.equal(order.status, "accepted");
    await fan.goto(`${w.origin}/p/${acc.slug}?order=${order.id}&key=${order.fan_key}`);
    await fan.click("[data-pay]"); await fan.waitForURL(/__paystack/);
    assert.match(await fan.textContent("body"), /buyer@example.com pays NGN 33000/, "Paystack is asked for the server's total");
    await fan.click("#pay"); await fan.waitForFunction(() => /MAP-/.test(document.querySelector(".shp-no")?.textContent || ""), null, { timeout: 10000 });
    assert.equal(order.status, "paid");
    assert.ok(["ACCT_x", "ACCT_merch"].includes(w.T.tx.get(order.reference).subaccount), "the money goes to the artist's own Paystack subaccount");
    assert.ok(w.T.earnings.some(e => e.reference === order.reference && e.kind === "order"), "the order reaches Earnings");
    assert.ok(w.T.mail.some(m => m.to === "buyer@example.com" && /Receipt/.test(m.subject) && m.subject.includes(order.id)), "the fan gets a receipt");
    await fan.goto(`${w.origin}/p/${acc.slug}`);
    assert.match(await fan.textContent("#merch"), /Sold out/, "stock goes down: 2 in stock, 2 sold");
    await page.reload(); await page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    await go("earnings:"); await page.click(`[data-oopen="${order.id}"]`); await page.click(`[data-ship="${order.id}"]`); await page.click('#shipHow [data-v="courier"]'); await page.selectOption("#shipCourierPick", "GIG Logistics"); await page.fill("#shipTrack", "GIG-123");
    await page.click("#shipSave"); await page.waitForFunction(() => /Marked as sent/.test(document.querySelector("#toast").textContent));
    assert.equal(order.ship.tracking, "GIG-123"); assert.equal(order.ship.courier, "GIG Logistics"); assert.ok(order.sent_at);
    assert.ok(w.T.mail.some(m => m.to === "buyer@example.com" && /on its way/.test(m.subject)), "the fan is told it's on its way");
    await fan.goto(`${w.origin}/p/${acc.slug}?order=${order.id}`);
    await fan.fill("#trkEmail", "buyer@example.com"); await fan.click("#trkFind");
    await fan.waitForFunction(() => /GIG-123/.test(document.querySelector("#trkBody").textContent));
    await fan.click("#trkGot"); await fan.waitForTimeout(400);
    assert.ok(order.got_at, "\"I got it\" is saved");
    clean("buying merch");
    ok(`${label}: an artist sells merch; a fan fills a cart, pays, gets a receipt and tracks the order`);
    await ctx.close();
  }
  assert.deepEqual(w.T.errors, [], "the pretend services were asked something they don't know");
} finally {
  await browser.close(); await w.close(); console.error = quiet;
}
console.log(`\nAll ${n} browser checks passed.`);
