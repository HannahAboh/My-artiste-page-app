// Safety checks for the live artist pages, run with: npm test
// Sign-up auto-fill from Spotify, saving and publishing in the dashboard, the page fans see,
// photos and the mailing list. Uses pretend Supabase, Spotify and photo storage.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../worker/index.js";
import { parseSpotifyLink } from "../worker/spotify.js";
import { checkDraft, slugFromRequest, pageUrlFor } from "../worker/pages.js";
import { feeRules, withFee, paystackFee } from "../worker/fees.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = await readFile(join(ROOT, "template", "page.html"), "utf8");
let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };

import { world, ACC } from "./test-world.mjs";

// --- links ---
{
  assert.deepEqual(parseSpotifyLink("https://open.spotify.com/intl-fr/track/" + "t".repeat(22) + "?si=x"), { type: "track", id: "t".repeat(22), url: "https://open.spotify.com/track/" + "t".repeat(22) });
  assert.equal(parseSpotifyLink("spotify:show:4rOoJ6Egrf8K2IrywzwOMk").type, "show");
  assert.equal(parseSpotifyLink("https://evil.com/?u=open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"), null);
  ok("Spotify artist, song, album, episode and podcast links are all understood");
}

// --- fees on top ---
{
  const ng = feeRules({}, "NGN");
  for (const price of [100000, 250000, 500000, 5000000, 50000000]) {
    const f = withFee(price, ng);
    assert.ok(f.total - paystackFee(f.total, ng) >= price, `we keep the full ₦${price / 100}`);
    assert.ok(f.fee <= 200000 + 100, "never more than the ₦2,000 cap");
  }
  assert.deepEqual(withFee(500000, ng), { price: 500000, fee: 17800, total: 517800 });
  ok("Paystack's fee is added on top, so the full price always reaches us");
}

// --- sign-up auto-fill ---
{
  const w = world();
  const r = await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf?si=1" } });
  const me = await r.json();
  assert.equal(r.status, 200);
  assert.equal(me.slug, "hannah-aboh");
  assert.equal(me.pageUrl, "https://my-artiste-page.joshua.workers.dev/p/hannah-aboh");
  const d = w.pages.get(ACC).draft;
  assert.equal(d.name, "Hannah Aboh");
  assert.equal(d.descriptor, "Gospel · Afro Soul");
  assert.deepEqual(d.discography.map(x => [x.title, x.type]), [["Reach For The Stars", "Single"], ["Dream", "Single"], ["Who We Are", "EP"]]);
  assert.match(d.bio.photo, /^\/media\/a\/.+\.jpg$/, "the Spotify photo is copied to our own storage");
  assert.equal(w.r2.size, 1);
  assert.equal(d.sections.listen, true);
  assert.equal(d.sections.tour, false, "sections with nothing in them start switched off");
  assert.equal(w.pages.get(ACC).live, undefined, "nothing is public until the artist publishes");
  ok("pasting a Spotify artist link fills in name, genres, photo and releases");
}
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/track/" + "t".repeat(22) } });
  assert.equal(w.pages.get(ACC).draft.name, "Hannah Aboh");
  const p = world();
  await p.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk" } });
  const d = p.pages.get(ACC).draft;
  assert.equal(d.name, "Talk Lagos");
  assert.equal(d.descriptor, "Podcast · Ada Media");
  assert.equal(d.discography[0].type, "Episode");
  const none = world({ spotify: false });
  const r = await none.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf", artistName: "Hannah Aboh" } });
  assert.equal(r.status, 200, "sign-up still works if Spotify is unavailable");
  assert.equal(none.pages.get(ACC).draft.spotifyArtist, "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf");
  ok("a song link finds its artist, podcasts get a podcast page, and sign-up works even if Spotify is down");
}
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  w.pages.get(ACC).live = { name: "Hannah Aboh" };
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk" } });
  assert.equal(w.pages.get(ACC).draft.name, "Hannah Aboh", "a second link without asking to start over changes nothing");
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk", rebuild: true } });
  assert.equal(w.pages.get(ACC).draft.name, "Talk Lagos", "starting over rebuilds the draft from the new link");
  assert.equal(w.pages.get(ACC).live.name, "Hannah Aboh", "the live page waits for Publish");
  ok("starting again from a new Spotify link rebuilds the draft only");
}
{
  const w = world();
  const bad = await w.call("/api/img?u=" + encodeURIComponent("https://evil.example.com/x.jpg"));
  assert.equal(bad.status, 400, "only Spotify's image hosts pass through");
  const notHttps = await w.call("/api/img?u=" + encodeURIComponent("http://i.scdn.co/image/x"));
  assert.equal(notHttps.status, 400);
  ok("the photo pass-through only fetches Spotify images");
}

// --- dashboard: save, preview, publish; fans see only published ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  let page = await w.call("/p/hannah-aboh", { token: "" });
  assert.equal(page.status, 503, "before publishing, fans see 'coming soon'");
  const got = await (await w.call("/api/page")).json();
  assert.equal(got.unpublished, true);
  const draft = { ...got.draft, bio: { ...got.draft.bio, short: "Hannah makes music to uplift people." }, socials: { ...got.draft.socials, instagram: "javascript:alert(1)" }, slug: "someone-else", hostCode: "x" };
  assert.equal((await w.call("/api/page", { method: "PUT", body: { draft } })).status, 200);
  const saved = w.pages.get(ACC).draft;
  assert.equal(saved.socials.instagram, "", "unsafe links are removed");
  assert.equal(saved.slug, "hannah-aboh", "an artist can't take over another page's address");
  assert.equal(saved.hostCode, "");
  const prev = await w.call("/api/page/preview");
  assert.match(await prev.text(), /uplift people/);
  assert.equal((await w.call("/api/page/publish", { method: "POST" })).status, 200);
  page = await w.call("/p/hannah-aboh", { token: "" });
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /<title>Hannah Aboh/);
  assert.match(html, /"endpoint":"\/api\/fans\/join\?slug=hannah-aboh"/, "the mailing list saves to our database");
  assert.match(html, /"siteUrl":"https:\/\/my-artiste-page.joshua.workers.dev\/p\/hannah-aboh"/);
  assert.equal((await w.call("/p/hannah-aboh/links", { token: "" })).status, 200, "link-in-bio page works");
  assert.equal((await w.call("/p/hannah-aboh/nope", { token: "" })).status, 302);
  assert.equal((await w.call("/p/nobody", { token: "" })).status, 404);
  // a later draft change isn't public until published again
  await w.call("/api/page", { method: "PUT", body: { draft: { ...saved, name: "Hannah A." } } });
  assert.match(await (await w.call("/p/hannah-aboh", { token: "" })).text(), /<title>Hannah Aboh/);
  assert.equal((await w.call("/api/page", { token: "bad" })).status, 401);
  assert.equal((await w.call("/api/page", { method: "PUT", body: { draft: { name: "" } } })).status, 400);
  ok("drafts save, preview and publish; fans only ever see the published page; bad input is refused");
}

// --- the domain plugs in later ---
{
  const env = { ROOT_DOMAIN: "myartistepage.com" };
  assert.deepEqual(slugFromRequest(new URL("https://hannah-aboh.myartistepage.com/"), env), { slug: "hannah-aboh", rest: "/" });
  assert.equal(slugFromRequest(new URL("https://www.myartistepage.com/"), env), null);
  assert.equal(slugFromRequest(new URL("https://myartistepage.com/join"), env), null);
  assert.equal(pageUrlFor("hannah-aboh", env), "https://hannah-aboh.myartistepage.com");
  assert.equal(pageUrlFor("hannah-aboh", { SITE_URL: "https://x.workers.dev" }), "https://x.workers.dev/p/hannah-aboh");
  const w = world();
  w.env.ROOT_DOMAIN = "myartistepage.com";
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  await w.call("/api/page/publish", { method: "POST" });
  const r = await w.call("/", { token: "", host: "hannah-aboh.myartistepage.com" });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /"siteUrl":"https:\/\/hannah-aboh.myartistepage.com"/);
  ok("once the domain is set, pages live at name.yourdomain with no other change");
}

// --- locked plans ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  await w.call("/api/page/publish", { method: "POST" });
  w.accounts[0].status = "locked";
  assert.equal((await w.call("/p/hannah-aboh", { token: "" })).status, 503);
  // the dashboard stays open (Joshua, 14 Dec): publishing saves, but fans keep seeing "coming back soon" until they pay
  const pub = await w.call("/api/page/publish", { method: "POST" });
  assert.equal(pub.status, 200);
  assert.equal((await pub.json()).paused, true);
  assert.equal((await w.call("/p/hannah-aboh", { token: "" })).status, 503);
  ok("an unpaid page shows 'coming back soon'; publishing saves but stays hidden until they pay");
}

// --- photos ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { skip: true, artistName: "Ada" } });
  const up = await (await w.call("/api/photos", { method: "POST", raw: new Uint8Array(5000), type: "image/webp" })).json();
  assert.match(up.url, /^\/media\/a\/0b6f3c1e-8a7d-4a51-9a0e-1f2b3c4d5e6f\/[0-9a-f]{16}\.webp$/);
  const img = await w.call(up.url, { token: "" });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("Content-Type"), "image/webp");
  assert.equal((await w.call("/api/photos", { method: "POST", raw: new Uint8Array(5000), type: "text/html" })).status, 400);
  assert.equal((await w.call("/api/photos", { method: "POST", raw: new Uint8Array(3000000), type: "image/jpeg" })).status, 413);
  assert.equal((await w.call(`/api/photos?key=a/someone-else/x.webp`, { method: "DELETE" })).status, 403);
  await w.call(`/api/photos?key=${up.key}`, { method: "DELETE" });
  assert.equal((await w.call(up.url, { token: "" })).status, 404);
  ok("photos upload, show on the page, and only their owner can delete them");
}

// --- mailing list ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  const join = body => w.call("/api/fans/join?slug=hannah-aboh", { method: "POST", body: { consent: true, ...body }, token: "" });
  assert.equal((await join({ email: "Fan@Example.com", page: "https://x" })).status, 200);
  assert.equal((await (await join({ email: "fan@example.com" })).json()).already, true);
  assert.equal((await join({ email: "not-an-email" })).status, 400);
  await join({ email: "bot@example.com", company: "spam" });
  assert.equal(w.fans.length, 1, "robots and repeats aren't added");
  const list = await (await w.call("/api/fans")).json();
  assert.deepEqual(list.fans.map(f => f.email), ["fan@example.com"]);
  const csv = await (await w.call("/api/fans?format=csv")).text();
  assert.match(csv, /^Email,Joined,Where,Unsubscribe link\r\n"fan@example.com"/);
  ok("fans join the mailing list from the page, and the artist can download it");
}


// --- donations: any amount, straight to the artist's bank ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  const tip = body => w.call("/api/tip?slug=hannah-aboh", { method: "POST", body, token: "" });
  assert.equal((await tip({ amount: 5000, email: "fan@example.com" })).status, 400, "no donations before a bank is connected");
  assert.deepEqual((await (await w.call("/api/payout/banks")).json()).banks, [{ name: "GTBank", code: "058" }]);
  assert.equal((await (await w.call("/api/payout/check", { method: "POST", body: { bankCode: "058", accountNumber: "0123456789" } })).json()).accountName, "HANNAH ABOH");
  assert.equal((await w.call("/api/payout/check", { method: "POST", body: { bankCode: "058", accountNumber: "123" } })).status, 400);
  const saved = await (await w.call("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "weekly" } })).json();
  assert.deepEqual(saved, { connected: true, bank: "GTBank", accountName: "HANNAH ABOH", last4: "6789", schedule: "weekly" });
  const sub = w.paystackCalls.find(c => c.path === "/subaccount");
  assert.equal(sub.body.percentage_charge, 0, "we keep nothing from donations");
  assert.equal(sub.body.settlement_schedule, "weekly");
  // a custom amount as the fan typed it, plus Paystack's fee on top so the artist gets the whole ₦7,350 (Joshua, 19 Dec)
  const r = await (await tip({ amount: 7350, email: "Fan@Example.com", currency: "NGN" })).json();
  assert.deepEqual([r.amount, r.fee, r.total], [7350, 214, 7564]);
  assert.equal(r.url, "https://checkout.paystack.com/tip123");
  const init = w.paystackCalls.find(c => c.path === "/transaction/initialize").body;
  assert.deepEqual([init.amount, init.currency, init.subaccount, init.bearer], [756400, "NGN", "ACCT_hannah", "subaccount"]);
  assert.match(init.callback_url, /\/p\/hannah-aboh\?thanks=1#support$/);
  assert.equal(init.metadata.gift, 735000);
  { const { feeRules, paystackFee, withFee } = await import("../worker/fees.js"), R = feeRules({});
    for (let a = 100; a <= 400000; a += a < 6000 ? 1 : 97) { const f = withFee(a * 100, R, 100); assert.ok(f.total - paystackFee(f.total, R) >= a * 100 && f.fee <= Math.max(20000, paystackFee(f.total, R) + 100), `artist gets the whole ₦${a}`); } }
  assert.equal((await tip({ amount: 50, email: "fan@example.com" })).status, 400, "₦100 minimum");
  assert.equal((await tip({ amount: 5000, email: "nope" })).status, 400);
  // Paystack confirms it: it shows in Earnings once, even if Paystack tells us twice
  const { createHmac } = await import("node:crypto");
  const evt = JSON.stringify({ event: "charge.success", data: { status: "success", reference: "tip-ref-1", amount: 735000, fees: 21025, currency: "NGN", paid_at: "2026-12-02T10:00:00Z", customer: { email: "fan@example.com" }, metadata: { kind: "tip", account_id: ACC, slug: "hannah-aboh" } } });
  const sign = createHmac("sha512", "sk_test_x").update(evt).digest("hex");
  for (let i = 0; i < 2; i++) {
    const res = await handle(new Request("https://x.test/api/paystack/webhook", { method: "POST", headers: { "x-paystack-signature": sign }, body: evt }), w.env, w.fetcher);
    assert.equal(res.status, 200);
  }
  const earn = await (await w.call("/api/earnings")).json();
  assert.equal(earn.count, 1);
  assert.equal(earn.total, 735000 - 21025);
  assert.match(await (await w.call("/api/earnings?format=csv")).text(), /"donation","fan@example.com","7350","210.25","7139.75","NGN"/);
  // the page fans see gets the any-amount checkout
  await w.call("/api/page", { method: "PUT", body: { draft: { ...w.pages.get(ACC).draft, sections: { ...w.pages.get(ACC).draft.sections, support: true } } } });
  await w.call("/api/page/publish", { method: "POST" });
  assert.match(await (await w.call("/p/hannah-aboh", { token: "" })).text(), /"checkout":"\/api\/tip\?slug=hannah-aboh"/);
  ok("donations: artist connects a bank (Paystack subaccount), fans give any amount, it lands in Earnings once");

  // Hannah's old Netlify page starts donations here too (TIP_ORIGINS), and the fan comes back to that page
  w.env.TIP_ORIGINS = "https://hannahaboh.netlify.app";
  const fromSite = (origin, method = "POST") => handle(new Request("https://x.test/api/tip?slug=hannah-aboh", { method, headers: { Origin: origin, "Content-Type": "application/json" }, body: method === "POST" ? JSON.stringify({ amount: 15000, email: "fan@example.com" }) : undefined }), w.env, w.fetcher);
  const pre = await fromSite("https://hannahaboh.netlify.app", "OPTIONS");
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://hannahaboh.netlify.app");
  const fromNetlify = await fromSite("https://hannahaboh.netlify.app");
  assert.equal(fromNetlify.headers.get("Access-Control-Allow-Origin"), "https://hannahaboh.netlify.app");
  const init2 = w.paystackCalls.filter(c => c.path === "/transaction/initialize").pop().body;
  assert.equal(init2.amount, 1533000, "₦15,000 button charges ₦15,000 + ₦330 Paystack fee, so Hannah gets ₦15,000");
  assert.equal(init2.callback_url, "https://hannahaboh.netlify.app/?thanks=1#support");
  assert.equal((await fromSite("https://evil.example", "OPTIONS")).status, 403, "other sites can't start donations");
  assert.equal((await fromSite("https://evil.example")).headers.get("Access-Control-Allow-Origin"), null);
  ok("donations from Hannah's Netlify page: exact amount, back to her page, other sites refused");
}


// --- booking requests ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  const send = body => w.call("/api/booking?slug=hannah-aboh", { method: "POST", body, token: "" });
  assert.equal((await send({ kind: "Booking", name: "Lagos Jazz Café", email: "events@example.com", date: "2026-12-20", venue: "Lagos", message: "Wedding set?" })).status, 200);
  assert.equal((await send({ name: "", email: "x@example.com", message: "hi" })).status, 400);
  await send({ name: "Bot", email: "b@example.com", message: "spam", "bot-field": "x" });
  const list = await (await w.call("/api/bookings")).json();
  assert.deepEqual(list.bookings.map(b => [b.name, b.status]), [["Lagos Jazz Café", "New"]]);
  await w.call("/api/bookings/status", { method: "POST", body: { id: list.bookings[0].id, status: "Replied" } });
  assert.equal(w.bookings[0].status, "Replied");
  await w.call("/api/page/publish", { method: "POST" });
  assert.match(await (await w.call("/p/hannah-aboh", { token: "" })).text(), /"endpoint":"\/api\/booking\?slug=hannah-aboh"/);
  ok("booking requests from the page are saved for the artist, who can mark them replied");
}

// --- registrations for free events (Tours/Events) ---
{
  const w = world();
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  await w.call("/api/page/publish", { method: "POST" });
  const pg = w.pages.get(w.accounts[0].id);
  pg.live.events = [
    ["27", "December", "Sun", "Abuja", "Transcorp Hilton", "", "#", "2026-12-27", { id: "efree", name: "Praise Night", time: "18:00", paid: false, reg: true }],
    ["20", "December", "Sat", "Lagos", "Terra Kulture", "", "https://tix.africa/x", "2026-12-20", { id: "epaid", paid: true, price: "₦10,000" }],
    ["24", "January", "Sat", "Lagos", "Freedom Park", "", "#", "2027-01-24", { id: "enoreg", paid: false, reg: false }],
  ];
  const reg = (ev, body) => w.call(`/api/events/register?slug=hannah-aboh&event=${ev}`, { method: "POST", body, token: "" });
  assert.equal((await reg("efree", { name: "Tobi", email: "tobi@example.com" })).status, 200);
  assert.equal((await reg("efree", { name: "Tobi again", email: "tobi@example.com" })).status, 200, "registering twice is fine");
  assert.equal((await reg("efree", { name: "", email: "x@example.com" })).status, 400);
  assert.equal((await reg("epaid", { name: "Ada", email: "ada2@example.com" })).status, 404, "paid events use their ticket link");
  assert.equal((await reg("enoreg", { name: "Ada", email: "ada2@example.com" })).status, 404, "registrations switched off");
  assert.equal((await reg("nope", { name: "Ada", email: "ada2@example.com" })).status, 404);
  const regs = w.bookings.filter(b => b.kind === "Registration");
  assert.deepEqual(regs.map(b => [b.name, b.email, b.venue, b.message]), [["Tobi", "tobi@example.com", "efree", "Praise Night"]]);
  // they don't count against booking requests, and a booking request still works
  assert.equal((await w.call("/api/booking?slug=hannah-aboh", { method: "POST", body: { name: "Ada", email: "a@example.com", message: "Hi" }, token: "" })).status, 200);
  assert.match(await (await w.call("/p/hannah-aboh", { token: "" })).text(), /"registerEndpoint":"\/api\/events\/register\?slug=hannah-aboh"/);
  ok("fans register for free events that take registrations (once each), and paid events don't");
}

// --- the live dashboard is up to date with its prototype ---
{
  const { buildDashboard } = await import("./build-dashboard.mjs");
  const { readFile: rf } = await import("node:fs/promises");
  const made = await buildDashboard();
  assert.equal(made, await rf(new URL("../web/dashboard.html", import.meta.url), "utf8"), "run: npm run dashboard");
  assert.ok(!made.includes('fetch("template.txt")') || made.includes("loadTemplate = function"), "the preview uses the real template");
  ok("web/dashboard.html is built from the prototype and connected to the server");
  const { buildOwner } = await import("./build-dashboard.mjs");
  assert.equal(await buildOwner(), await rf(new URL("../web/owner.html", import.meta.url), "utf8"), "run: npm run dashboard (owner page)");
  ok("web/owner.html has the artist dashboard's styles");
}

// --- the draft check ---
{
  const r = checkDraft({ name: "Ada", theme: "purple", sections: { tour: "yes" }, __proto__: { x: 1 } }, { slug: "ada" });
  assert.equal(r.site.theme, "classic");
  assert.equal(r.site.sections.tour, false);
  assert.ok(checkDraft({ name: "x".repeat(10), bio: { text: ["y".repeat(400000)] } }, { slug: "ada" }).error);
  ok("broken settings from the dashboard are fixed or refused in plain words");
}

console.log(`\nAll ${n} live page checks passed.`);
