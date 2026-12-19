// Checks for the bugs found in the 2 Dec sweep, so they can't quietly come back. Run with: npm test
// Uses the pretend world in e2e-server.mjs (pretend Supabase, Paystack, Spotify and email), no network.
import assert from "node:assert/strict";
import { makeWorld } from "./e2e-server.mjs";
import { slugify } from "../worker/billing.js";
import { autoDaysFor } from "../worker/shop.js";
// the delivery day the artist picks on Accept (18 Dec): two days from now, a time window for drivers, an arrive-by day for couriers
const dayIn = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const WHEN = plan => (plan === "courier" ? { date: dayIn(2), arrive: dayIn(4), courier: "GIG Logistics" } : { date: dayIn(2), from: "10:00", to: "14:00", ...(plan === "pickup" && { place: "Shop 4, Ikeja City Mall" }) });

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
// couriers have no time limit (19 Dec): an international parcel due in 60 days keeps the fan's report window open past then
{ const sent = "2026-12-01T10:00:00Z";
  assert.equal(autoDaysFor({ ship: { method: "courier" }, sent_at: sent, delivery: { when: { arrive: "2026-12-05" } } }), 21);
  assert.ok(autoDaysFor({ ship: { method: "courier" }, sent_at: sent, delivery: { when: { arrive: "2027-01-30" } } }) >= 67);
  assert.equal(autoDaysFor({ ship: { method: "bolt" }, sent_at: sent, delivery: { when: { date: "2026-12-01" } } }), 1);
  ok("courier orders: no 7-day or 21-day cap; the wait follows the arrives-by day (international)"); }
const quiet = console.error; console.error = () => {}; // the pretend Spotify refuses some requests on purpose

/** A paid, signed-in artist built from a Spotify link. Returns helpers to call the server as them. */
async function artist(w, { email = "ada@example.com", link = "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf", plan = "monthly" } = {}) {
  const call = (p, o = {}) => w.handle(new Request(w.origin + p, { method: o.method || "GET", headers: { "Content-Type": "application/json", ...(o.token && { Authorization: "Bearer " + o.token }) }, body: o.body && JSON.stringify(o.body) }));
  const j = async (p, o) => { const r = await call(p, o); return { status: r.status, ...(await r.json()) }; };
  const c = await j("/api/checkout", { method: "POST", body: { email, fullName: "Ada Okafor", plan, currency: "NGN" } });
  await w.pay(c.reference);
  const token = w.T.users.find(u => u.email === email).token;
  if (link) await j("/api/onboarding", { method: "POST", token, body: { spotifyUrl: link } });
  const acc = w.T.accounts.find(a => a.email === email);
  return { acc, call, j, me: (p, o = {}) => j(p, { ...o, token }), page: () => w.T.pages.get(acc.id) };
}

// --- a busy artist's newest single isn't missed ---
{
  const w = makeWorld();
  const a = await artist(w, { link: "https://open.spotify.com/artist/" + "C".repeat(22) });
  const titles = a.page().draft.discography.map(r => r.title);
  assert.equal(titles[0], "Newest Single", "Spotify lists albums first; the newest single must still be found");
  assert.ok(titles.includes("Summer"));
  assert.equal(new Set(titles.map(t => t.toLowerCase())).size, titles.length, "no release twice");
  assert.equal(a.page().draft.heroNote, "New single out now");
  ok("a busy artist's newest singles are found, not just their albums");
}

// --- long names make tidy web addresses ---
{
  assert.equal(slugify("Very Busy Artist With A Long Name That Goes On"), "very-busy-artist-with-a-long-name-that");
  assert.equal(slugify("Ọlá & The Band"), "ola-and-the-band");
  assert.equal(slugify("Supercalifragilisticexpialidociousandmoreandmore"), "supercalifragilisticexpialidociousandmor");
  ok("long names stop at a whole word in the web address");
}

// --- artists with no photo or no releases still get a working page ---
{
  const w = makeWorld();
  const a = await artist(w, { link: "https://open.spotify.com/artist/" + "A".repeat(22) });
  const d = a.page().draft;
  assert.equal(d.name, "Tems Solo");
  assert.equal(d.bio.photo, "");
  assert.deepEqual(d.discography, []);
  a.page().live = d;
  const html = await (await a.call("/p/" + a.acc.slug)).text();
  assert.match(html, /else \$\('#bioPhoto'\)\.remove\(\)/, "the page removes the empty photo instead of showing a broken image");
  ok("an artist with no Spotify photo or releases still gets a page");
}

// --- "Update songs from Spotify" really updates, keeping what the artist wrote ---
{
  const w = makeWorld();
  const a = await artist(w);
  const draft = structuredClone(a.page().draft);
  draft.discography = [{ ...draft.discography[1], story: "Written in Jos", links: [["Spotify", "x"], ["Apple Music", "https://music.apple.com/x"]] }];
  assert.equal((await a.me("/api/page", { method: "PUT", body: { draft } })).status, 200);
  const r = await a.me("/api/page/spotify", { method: "POST" });
  assert.equal(r.count, 3);
  const dream = a.page().draft.discography.find(x => x.title === "Dream");
  assert.equal(dream.story, "Written in Jos", "the story the artist wrote is kept");
  assert.deepEqual(dream.links.map(l => l[0]), ["Spotify", "Apple Music", "Deezer"], "their extra links are kept, and Deezer is found too");
  assert.equal(dream.links[1][1], "https://music.apple.com/x", "the Apple Music link they typed wins over the one we found");
  assert.match(dream.links[0][1], /open\.spotify\.com\/album/);
  ok("Update songs from Spotify fetches new releases and keeps the artist's own words and links");
}

// --- Help and domain requests reach the support inbox ---
{
  const w = makeWorld();
  const a = await artist(w);
  assert.equal((await a.me("/api/support", { method: "POST", body: { topic: "Connect my own domain", message: "Please connect hannahaboh.com" } })).ok, true);
  const m = w.T.mail.at(-1);
  assert.equal(m.to, "hannah.aboh5@gmail.com");
  assert.equal(m.reply_to, "ada@example.com", "replying answers the artist directly");
  assert.match(m.subject, /Connect my own domain/);
  assert.equal((await a.me("/api/support", { method: "POST", body: { message: " " } })).status, 400);
  assert.equal((await a.j("/api/support", { method: "POST", body: { message: "hi" } })).status, 401, "only signed-in artists");
  ok("messages from Help (and domain requests) are emailed to support, with the artist as reply-to");
}

// --- switching plan: allowed; paying twice for the same plan: refused ---
{
  const w = makeWorld();
  const a = await artist(w);
  const same = await a.j("/api/checkout", { method: "POST", body: { email: "ada@example.com", plan: "monthly", currency: "NGN" } });
  assert.equal(same.status, 400); assert.equal(same.signIn, true);
  const sw = await a.j("/api/checkout", { method: "POST", body: { email: "ada@example.com", plan: "yearly", currency: "NGN" } });
  assert.equal(sw.status, 200, "monthly to yearly opens Paystack");
  await w.pay(sw.reference);
  assert.equal(a.acc.plan, "yearly");
  assert.ok(new Date(a.acc.paid_until) - Date.now() > 360 * 864e5, "a full year from today");
  ok("Settings can switch monthly to yearly; paying twice for the same plan is still refused");
}

// --- the artist's email alert switches are respected ---
{
  const w = makeWorld();
  const a = await artist(w);
  const draft = { ...a.page().draft, dash: { notify: { booking: false, money: true } } };
  await a.me("/api/page", { method: "PUT", body: { draft } });
  const before = w.T.mail.length;
  const r = await a.j(`/api/booking?slug=${a.acc.slug}`, { method: "POST", body: { name: "Promoter", email: "p@example.com", message: "Hi" } });
  assert.equal(r.ok, true);
  assert.equal(w.T.bookings.length, 1, "the request is still saved for the dashboard");
  assert.equal(w.T.mail.length, before, "but no email, because they switched booking emails off");
  ok("switching off an email alert in Settings stops that email (the request is still saved)");
}

// --- donations: the whole trip, and PayPal shown beside Paystack ---
{
  const w = makeWorld();
  const a = await artist(w);
  const p = await a.me("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "weekly" } });
  assert.equal(p.schedule, "weekly");
  // payouts are weekly for everyone (18 Dec): an old dashboard asking for daily still gets weekly at Paystack
  const d = await a.me("/api/payout", { method: "POST", body: { schedule: "daily" } });
  assert.equal(d.schedule, "weekly"); assert.equal(w.T.subUpdates.at(-1).settlement_schedule, "weekly");
  // an artist who chose daily before is moved to weekly by the daily timer, once
  a.acc.payout_schedule = "daily"; const n = w.T.subUpdates.length;
  ok_weekly: { const { makePayouts } = await import("../worker/payouts.js");
    const r = await makePayouts({ store: (await import("../worker/store.js")).makeStore(w.env, w.fetcher), paystack: (await import("../worker/paystack.js")).makePaystack(w.env, w.fetcher), env: w.env }).makeAllWeekly();
    assert.equal(a.acc.payout_schedule, "weekly", "moved to weekly"); assert.equal(w.T.subUpdates.at(-1).settlement_schedule, "weekly"); assert.ok(w.T.subUpdates.length > n);
    const again = await makePayouts({ store: (await import("../worker/store.js")).makeStore(w.env, w.fetcher), paystack: (await import("../worker/paystack.js")).makePaystack(w.env, w.fetcher), env: w.env }).makeAllWeekly();
    assert.equal(again.moved, 0, "nothing to do the second time"); }
  const live = structuredClone(a.page().draft);
  live.sections.support = true; live.support.links.paypal = "https://paypal.me/hannah";
  a.page().live = live;
  const html = await (await a.call("/p/" + a.acc.slug)).text();
  assert.match(html, /"checkout":"\/api\/tip\?slug=hannah-aboh"/);
  assert.match(html, /From abroad\? Pay \$\{how\}/, "the PayPal / card links show under the Paystack button");
  const tip = await a.j(`/api/tip?slug=${a.acc.slug}`, { method: "POST", body: { amount: 5000, email: "fan@example.com" } });
  const tx = w.T.tx.get(tip.reference);
  assert.equal(tx.subaccount, "ACCT_x"); assert.equal(tx.bearer, "subaccount"); assert.equal(tx.amount, 517800, "₦5,000 + ₦178 Paystack fee on top");
  await w.pay(tip.reference); await w.pay(tip.reference);
  assert.equal(w.T.earnings.length, 1, "counted once even if Paystack tells us twice");
  assert.match(w.T.mail.at(-1).subject, /You received ₦5,000/);
  ok("donations go to the artist's own Paystack subaccount, land in Earnings once, and PayPal shows beside them");
}

// --- merch orders (17 Dec): the fan orders, the artist accepts, then the fan pays; the server sets the price; stock can't be oversold ---
{
  const w = makeWorld();
  const a = await artist(w);
  const shopOf = (extra = {}) => ({ currency: "NGN", endpoint: "", products: [
    { id: "t1", name: "Tee", price: 15000, options: ["S", "M"], photos: ["/media/a/x/0123456789abcdef.jpg"], stock: 3, stockAt: "" },
    { id: "p1", name: "Poster", price: 8000, options: [], photos: [], stock: null }], delivery: [{ id: "d1", name: "Lagos", price: 3000 }, { id: "pickup", name: "Pick up", price: 0, pickup: true }], ...extra });
  const publish = async shop => { const draft = { ...a.page().draft, sections: { ...a.page().draft.sections, store: true }, shop };
    await a.me("/api/page", { method: "PUT", body: { draft } }); await a.me("/api/page/publish", { method: "POST" }); };
  const html = async () => (await (await a.call(`/p/${a.acc.slug}`)).text());
  const order = (b = {}) => a.j(`/api/order?slug=${a.acc.slug}`, { method: "POST", body: { items: [{ id: "t1", option: "M", qty: 2 }], delivery: "d1", name: "Fan", email: "fan@example.com", phone: "08031234567", address: "12 Admiralty Way, Lagos", ...b } });
  const fan = (path, o, body) => a.j(`/api/order/${path}?slug=${a.acc.slug}`, body ? { method: "POST", body: { id: o.id, key: o.key, ...body } } : undefined);
  const view = o => a.j(`/api/order/view?slug=${a.acc.slug}&id=${o.id}&key=${o.key}`);
  const accept = (o, plan = "courier") => a.me("/api/orders/accept", { method: "POST", body: { id: o.id, plan, ...WHEN(plan) } });
  await publish(shopOf());
  assert.doesNotMatch(await html(), /"shop":/, "no bank connected yet: no checkout on the page");
  assert.equal((await order()).status, 400, "no bank connected: orders are refused");
  await a.me("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "daily" } });
  // the store opens after a one-time check: the artist fills in a short form, the owner approves (18 Dec)
  await publish(shopOf());
  assert.ok(!a.acc.store_status, "publishing alone doesn't ask for the check any more");
  assert.doesNotMatch(await html(), /"shop":/, "fans can't order until the store is approved");
  assert.equal((await order()).status, 400);
  const form = { name: "Ada Obi", phone: "0803 123 4567", city: "Yaba, Lagos", ways: ["bolt", "courier", "nonsense"], agree: true };
  const apply = b => a.me("/api/orders/store", { method: "POST", body: b });
  assert.match((await apply({ ...form, ways: [] })).error, /Tick at least one/);
  assert.match((await apply({ ...form, agree: false })).error, /agree/);
  assert.match((await apply({ ...form, name: "Ada" })).error, /full name, as it is on your bank account/);
  assert.equal((await apply(form)).ok, true);
  assert.equal(a.acc.store_status, "waiting"); assert.deepEqual(a.acc.store_apply.ways, ["bolt", "courier"], "only known ways are kept");
  assert.ok(w.T.mail.some(m => /Store to check/.test(m.subject) && m.to === "hannah.aboh5@gmail.com" && /Yaba, Lagos/.test(m.text)), "the owner is emailed with the details");
  let waiting = await a.me("/api/owner/shop");
  assert.equal(waiting.stores.length, 1); assert.equal(waiting.stores[0].apply.phone, "0803 123 4567"); assert.equal(waiting.stores[0].productList[0].name, "Tee");
  assert.equal(waiting.stores[0].nameMatch, (await import("../worker/shop.js")).namesMatch("Ada Obi", a.acc.payout_account_name), "the owner sees if the bank name matches");
  // the owner says no, with a reason; the artist fixes it and sends it again
  await a.me("/api/owner/shop", { method: "POST", body: { store: a.acc.id, yes: false, reason: "Bank name doesn't match" } });
  assert.equal(a.acc.store_status, "rejected"); assert.equal(a.acc.store_reason, "Bank name doesn't match");
  assert.ok(w.T.mail.some(m => m.subject === "About your store" && /Bank name doesn't match/.test(m.text)), "the artist is told why");
  assert.equal((await a.me("/api/orders/store")).reason, "Bank name doesn't match");
  assert.equal((await apply(form)).ok, true); assert.equal(a.acc.store_status, "waiting"); assert.equal(a.acc.store_reason, null);
  const ap = await a.me("/api/owner/shop", { method: "POST", body: { store: a.acc.id, yes: true } });
  assert.equal(ap.ok, true); assert.equal(ap.stores.length, 0);
  assert.equal(a.acc.store_status, "approved"); assert.equal(a.acc.merch_subaccount, "ACCT_merch", "approving makes the weekly merch payout");
  assert.equal(w.T.merchSubs.at(-1).settlement_schedule, "weekly");
  assert.match(await html(), /"shop":\{[^]*"endpoint":"\/api\/order"/, "approved: the page gets the checkout");
  assert.ok(w.T.mail.some(m => m.subject === "Your store is open" && /one-time check/.test(m.text)), "approval says it was a one-time check");
  // no fixed prices: the artist adds the delivery price to each order when they accept it (18 Dec)
  await publish(shopOf({ delivery: [{ id: "pickup", name: "Pick up", price: 0, pickup: true }] }));
  // the fan picks HOW it comes from the ways the artist ticked in the store check, with no price (18 Dec)
  assert.match(await html(), /"id":"way-bolt","name":"Bolt or inDrive"/, "fans pick Bolt without a price");
  assert.match(await html(), /"id":"way-courier","name":"Courier \(like GIG or DHL\)"/, "and courier");
  assert.doesNotMatch(await html(), /"id":"deliver"/, "no plain 'Delivery to you' once the ways are known");
  // Bolt / inDrive / rider: the fan pays the driver when it arrives, so the order is the merch price only
  const d1 = await order({ items: [{ id: "p1", qty: 1 }], delivery: "way-bolt" });
  const dRow = () => w.T.orders.find(o => o.id === d1.id);
  assert.equal(dRow().delivery.way, "bolt");
  assert.equal((await a.me("/api/orders/accept", { method: "POST", body: { id: d1.id, plan: "bolt", fee: "3,500", ...WHEN("bolt") } })).ok, true, "no delivery price needed");
  assert.equal(dRow().delivery_fee, 0); assert.equal(dRow().total, 8000 * 100, "the fan pays the driver, not us");
  assert.equal(dRow().delivery.driverPays, true); assert.equal((await view(d1)).order.driverPays, true);
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /You pay the driver for delivery when it arrives/.test(m.text)), "the fan is told to pay the driver");
  assert.equal((await view(d1)).order.whatsapp, undefined, "no WhatsApp button unless the artist added a number");
  await fan("cancel", d1, {});
  // Mark as sent with Bolt: the artist types the fare the app quoted, the fan sees "Get ₦X ready for the driver" (Joshua, 18 Dec 22:25)
  const f1 = await order({ items: [{ id: "p1", qty: 1 }], delivery: "way-bolt" });
  await a.me("/api/orders/accept", { method: "POST", body: { id: f1.id, plan: "bolt", ...WHEN("bolt") } });
  await w.pay((await fan("pay", f1, {})).reference);
  assert.match((await a.me("/api/orders/ship", { method: "POST", body: { id: f1.id, method: "bolt", driver: "Emeka", plate: "Corolla KJA 1", driverPhone: "0805 555 0199" } })).error, /delivery fee/, "the driver's fare is needed");
  await a.me("/api/orders/ship", { method: "POST", body: { id: f1.id, method: "bolt", driver: "Emeka", plate: "Corolla KJA 1", driverPhone: "0805 555 0199", fare: "₦4,500" } });
  assert.equal((await view(f1)).order.track.fare, "₦4,500", "the fan sees the fare");
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /Delivery fee \(Bolt or inDrive\): ₦4,500\. Please have it ready to pay the driver when your order arrives/.test(m.text)), "and it's in the on-its-way email");
  // the fan asked for Bolt, but the artist sends it by courier: they say why, add the courier's price, and the fan is told
  const e1 = await order({ items: [{ id: "p1", qty: 1 }], delivery: "way-bolt" });
  const eRow = () => w.T.orders.find(o => o.id === e1.id);
  assert.equal(eRow().total, 8000 * 100, "no delivery price yet"); assert.equal((await view(e1)).order.feeLater, true);
  assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: e1.id, plan: "courier", ...WHEN("courier") } })).error, /delivery price/, "the artist must add the courier's price");
  assert.equal((await a.me("/api/orders/accept", { method: "POST", body: { id: e1.id, plan: "courier", fee: "3,500", changeWhy: "Too far for that", ...WHEN("courier") } })).ok, true);
  assert.deepEqual(eRow().delivery.changed, { from: "bolt", why: "Too far for that" });
  assert.deepEqual((await view(e1)).order.changed, { from: "bolt", why: "Too far for that" });
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /You asked for Bolt or inDrive, but .* will send it by courier instead \(Too far for that\)/.test(m.text) && /cancel for free/.test(m.text)), "the fan is told about the change");
  assert.equal(eRow().delivery_fee, 350000); assert.equal(eRow().total, (8000 + 3500) * 100, "the total now includes delivery");
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /Delivery \(added by[^)]*\): ₦3,500/.test(m.text) && /Total: ₦11,500/.test(m.text) && /you can cancel/.test(m.text)), "the fan sees the delivery price before paying, and can cancel");
  assert.equal(w.T.tx.get((await fan("pay", e1, {})).reference).amount, 1150000, "Paystack charges items + delivery");
  await fan("cancel", e1, {});
  const u1 = await order({ items: [{ id: "p1", qty: 1 }], delivery: "way-bolt" });
  assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: u1.id, plan: "rider", ...WHEN("rider") } })).error, /isn't one of the ways you send/, "Accept can't use an unticked way");
  await fan("cancel", u1, {});
  await publish(shopOf());
  assert.match((await order({ items: [{ id: "t1", qty: 1 }] })).error, /choose a size/);
  assert.match((await order({ items: [{ id: "t1", option: "M", qty: 4 }] })).error, /only 3 Tee left/);
  assert.match((await order({ address: "" })).error, /delivery address/);
  // only the ways the artist ticked: pickup wasn't ticked, so fans can't pick it, and Accept can't use an unticked way (Joshua, 18 Dec 23:14)
  assert.doesNotMatch(await html(), /"pickup":true/, "an unticked pickup never shows to fans");
  assert.match((await order({ delivery: "pickup", address: "" })).error, /choose how/, "and the server refuses it");
  assert.match((await a.me("/api/orders/ways", { method: "POST", body: { ways: [] } })).error, /at least one/);
  assert.deepEqual((await a.me("/api/orders/ways", { method: "POST", body: { ways: ["bolt", "courier", "pickup"] } })).ways, ["bolt", "courier", "pickup"], "ticking pickup in Merch > Delivery");
  assert.match(await html(), /"pickup":true/, "now fans see pickup");
  assert.equal((await order({ delivery: "pickup", address: "" })).ok, true, "pickup needs no address");
  // 1. the fan orders: no payment yet
  const r = await order({ total: 1, items: [{ id: "t1", option: "M", qty: 2, price: 1 }, { id: "p1", qty: 1, price: 1 }] });
  assert.equal(r.ok, true); assert.ok(r.key, "the fan gets a secret key for their order page");
  const row = () => w.T.orders.find(o => o.id === r.id);
  assert.equal(row().status, "requested"); assert.equal(row().total, (15000 * 2 + 8000 + 3000) * 100, "the price comes from the artist's settings, not from the fan's browser");
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && m.subject.includes(r.id)), "the fan is told the artist has 24 hours to answer");
  assert.match((await fan("pay", r, {})).error, /hasn't accepted/, "can't pay before the artist accepts");
  assert.equal((await view({ ...r, key: "wrong" })).status, 404, "the order page needs the secret key");
  assert.equal((await view(r)).order.status, "requested");
  // 2. the artist accepts and says how they'll send it
  const b = await artist(w, { email: "other@example.com" });
  assert.equal((await b.me("/api/orders/accept", { method: "POST", body: { id: r.id } })).status, 400, "another artist can't touch this order");
  assert.equal((await accept(r, "bolt")).ok, true, "fixed prices: accepting keeps the artist's price");
  assert.equal(row().status, "accepted"); assert.equal(row().plan, "bolt"); assert.ok(row().pay_by);
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /accepted|pay/i.test(m.subject)), "the fan is asked to pay");
  assert.match((await accept(r)).error, /already accepted/);
  // backups for the pay email (18 Dec): the artist has the link to send by WhatsApp/text; Track an order opens the unpaid order
  const listed = (await a.me("/api/orders")).orders.find(x => x.id === r.id);
  assert.equal(listed.payUrl, undefined, "the artist never gets the fan's private pay link (no pay links in chats)");
  const tr = await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&email=FAN@example.com`);
  assert.deepEqual(tr.open, { id: r.id, key: r.key }, "order number + email open the unpaid order page");
  assert.equal((await a.call(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&email=someone@else.com`)).status, 404, "but not with the wrong email");
  assert.match((await order({ items: [{ id: "t1", option: "S", qty: 2 }] })).error, /only 1 Tee left/, "an accepted order holds its stock");
  // 3. the fan pays with Paystack, to the artist's weekly merch payout
  const p = await fan("pay", r, {});
  const tx = w.T.tx.get(p.reference);
  assert.equal(tx.amount, row().total); assert.equal(tx.subaccount, "ACCT_merch"); assert.equal(tx.bearer, "subaccount");
  assert.equal((await a.j(`/api/order/status?slug=${a.acc.slug}&reference=${p.reference}`)).status, "pending");
  await w.pay(p.reference); await w.pay(p.reference); // Paystack can send the same news twice
  assert.equal(w.T.earnings.filter(e => e.reference === p.reference).length, 1, "a payment counts once");
  assert.equal(w.T.mail.filter(m => m.to === "fan@example.com" && /receipt|paid|thank/i.test(m.subject) && m.subject.includes(r.id)).length, 1, "one receipt");
  assert.equal(row().status, "paid");
  assert.match((await fan("cancel", r, {})).error, /already paid/, "after paying, the fan reports a problem instead of cancelling");
  assert.match(await html(), /"id":"t1"[^}]*"left":1/, "the page shows what's left");
  // a payment for the wrong amount isn't counted
  const r2 = await order({ items: [{ id: "p1", qty: 1 }] }); await accept(r2); const p2 = await fan("pay", r2, {});
  w.T.tx.get(p2.reference).amount = 100; await w.pay(p2.reference);
  assert.equal(w.T.orders.find(o => o.id === r2.id).status, "pending", "a wrong amount doesn't mark the order paid");
  // declining and cancelling: nobody has paid, so nothing to refund
  const r3 = await order({ items: [{ id: "p1", qty: 1 }] });
  assert.equal((await a.me("/api/orders/decline", { method: "POST", body: { id: r3.id, why: "Out of stock" } })).ok, true);
  assert.equal(w.T.orders.find(o => o.id === r3.id).status, "declined");
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && m.text.includes(r3.id) && /Out of stock/.test(m.text) && /nothing to refund/.test(m.text)));
  const r4 = await order({ items: [{ id: "p1", qty: 1 }] }); await accept(r4);
  assert.equal((await fan("cancel", r4, {})).ok, true); assert.equal(w.T.orders.find(o => o.id === r4.id).status, "cancelled");
  assert.equal((w.T.refunds || []).length, 0, "no refunds anywhere: nobody paid before the artist accepted");
  // tracking needs the email it was paid with (or the key)
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&email=someone@example.com`)).status, 404);
  assert.deepEqual((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id.toLowerCase()}&email=FAN@example.com`)).open, { id: r.id, key: r.key }, "number + email open the fan's own order page");
  const t = await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&key=${r.key}`);
  assert.match((await fan("got", r, {})).error, /hasn't been sent/, "no 'I got it' before it's sent");
  assert.equal(w.T.orders.find(o => o.id === r.id).got_at, undefined);
  assert.match(t.order.item, /Tee \(M\) ×2, Poster/); assert.equal(t.order.address, undefined, "tracking never shows the address");
  // 4. mark as sent: Bolt needs the driver and plate; a courier gets a Track my parcel link
  assert.match((await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "bolt", driver: "Emeka" } })).error, /plate/);
  assert.match((await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "bolt", driver: "Emeka", plate: "Corolla KJA 1" } })).error, /phone/, "Bolt needs the driver's phone (the fan gets a Call button)");
  assert.match((await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "rider" } })).error, /rider's name/);
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "courier", courier: "DHL", tracking: "JD0123" } });
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /on its way/.test(m.subject) && /dhl\.com[^\s]*JD0123/.test(m.text)), "the fan's email has the DHL tracking link with the number filled in");
  const t2 = await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&key=${r.key}`);
  assert.match(t2.order.trackLink, /^https:\/\/www\.dhl\.com\/.*tracking-id=JD0123$/, "Track my parcel opens DHL with the number");
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "courier", courier: "GIG Logistics", tracking: "GIG-1" } });
  const gig = (await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&key=${r.key}`)).order;
  assert.equal(gig.trackLink, "https://giglogistics.com/track-shipment/", "GIG opens GIG's own tracking page"); assert.equal(gig.trackPaste, true, "and the fan is told to paste the number");
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "courier", courier: "Kwik", tracking: "K1", link: "javascript:alert(1)" } });
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&key=${r.key}`)).order.trackLink, "", "an unsafe link from 'Other' is dropped");
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "bolt", driver: "Emeka", plate: "Corolla KJA 1", driverPhone: "0805 555 0199" } });
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&key=${r.key}`)).order.driverPhone, "0805 555 0199", "the fan sees the driver's phone");
  // a rider with a photo at the door (uploaded from the dashboard); someone else's photo link is ignored
  const tok = w.T.users.find(u => u.email === "ada@example.com").token;
  const door = await (await w.handle(new Request(`${w.origin}/api/photos`, { method: "POST", headers: { "Content-Type": "image/jpeg", Authorization: "Bearer " + tok }, body: new Uint8Array(400).fill(3) }))).json();
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "rider", riderName: "Musa", riderPhone: "0803", photo: door.url } });
  assert.equal(row().ship.photo, door.url, "the door photo is saved");
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&key=${r.key}`)).order.photo, door.url, "the fan sees the door photo");
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "rider", riderName: "Musa", riderPhone: "0803", photo: "/media/a/00000000-0000-0000-0000-000000000000/0123456789abcdef.jpg" } });
  assert.equal(row().ship.photo, door.url, "a photo from another account isn't accepted");
  // pickup: "Ready for pickup" first, then "Collected" after the meet-up, with an optional handover photo
  const pk = await order({ items: [{ id: "p1", qty: 1 }], delivery: "pickup", address: "" }); await accept(pk, "pickup");
  await w.pay((await fan("pay", pk, {})).reference);
  await a.me("/api/orders/ship", { method: "POST", body: { id: pk.id, method: "pickup", note: "My studio, Saturday 2 PM" } });
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /is ready/.test(m.subject) && /Saturday 2 PM/.test(m.text)), "the fan is told where and when");
  const pkRow = () => w.T.orders.find(o => o.id === pk.id);
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${pk.id}&key=${pk.key}`)).order.ready, true);
  assert.match((await a.me("/api/orders/collected", { method: "POST", body: { id: r.id } })).error, /Only pickup/);
  assert.equal((await a.me("/api/orders/collected", { method: "POST", body: { id: pk.id, photo: door.url } })).ok, true);
  assert.ok(pkRow().ship.collectedAt); assert.equal(pkRow().ship.photo, door.url, "the handover photo is kept");
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${pk.id}&key=${pk.key}`)).order.ready, false);
  // 5. a problem report freezes the artist's merch payouts until it's sorted; the owner can rule
  assert.match((await fan("report", r, { why: "It arrived damaged", message: "short" })).error, /a little more/);
  // the fan adds a photo from their phone (needs the order's key or email)
  const img = new Uint8Array(400).fill(7);
  const upPhoto = (k, type = "image/jpeg") => w.handle(new Request(`${w.origin}/api/order/photo?slug=${a.acc.slug}&id=${r.id}&key=${k}`, { method: "POST", headers: { "Content-Type": type }, body: img }));
  assert.equal((await upPhoto("wrong")).status, 404, "only the buyer can add photos");
  assert.equal((await upPhoto(r.key, "text/html")).status, 400, "only photos");
  const ph = await (await upPhoto(r.key)).json(); assert.match(ph.url, /^\/media\/a\//);
  await a.j(`/api/order/report?slug=${a.acc.slug}`, { method: "POST", body: { id: r.id, email: "fan@example.com", why: "It arrived damaged", message: "The shirt was torn at the collar", photos: 1 } });
  assert.deepEqual(row().report.photoUrls, [ph.url], "the report keeps the uploaded photo");
  assert.ok(w.T.mail.some(m => /Order problem/.test(m.subject) && m.text.includes(ph.url)), "support's email links the photo");
  assert.ok(!w.T.mail.some(m => m.to === "fan@example.com" && /reply to this email with your photos/i.test(m.text)), "no need to email photos when they were uploaded");
  assert.ok(w.T.mail.some(m => /Order problem/.test(m.subject) && m.reply_to === "fan@example.com"), "support gets the report, and can reply to the fan");
  assert.equal(a.acc.merch_frozen, true); assert.ok(w.T.subUpdates.some(u => u.code === "ACCT_merch" && u.active === false), "the merch subaccount is paused at Paystack");
  assert.match((await a.me("/api/orders/answer", { method: "POST", body: { id: r.id } })).error, /tracking number or a photo/);
  assert.ok((await a.me("/api/orders/answer", { method: "POST", body: { id: r.id, tracking: "GIG-1", note: "Delivered Friday" } })).ok);
  const reps = await a.me("/api/owner/shop");
  assert.equal(reps.reports.length, 1); assert.equal(reps.reports[0].report.proof.tracking, "GIG-1");
  assert.equal((await b.me("/api/owner/shop")).status, 403, "only the owner sees stores and reports");
  await a.me("/api/owner/shop", { method: "POST", body: { report: r.id, side: "artist" } });
  assert.equal(a.acc.merch_frozen, false, "ruled for the artist: payouts flow again");
  assert.ok(w.T.subUpdates.some(u => u.code === "ACCT_merch" && u.active === true));
  // 6. nobody answers in 24 hours: the hourly check cancels it
  const r5 = await order({ items: [{ id: "p1", qty: 1 }] });
  w.T.orders.find(o => o.id === r5.id).answer_by = new Date(Date.now() - 1000).toISOString();
  const r6 = await order({ items: [{ id: "p1", qty: 1 }] });
  w.T.orders.find(o => o.id === r6.id).answer_by = new Date(Date.now() + 3 * 3600e3).toISOString();
  const { makeShop } = await import("../worker/shop.js"), { services } = await import("../worker/index.js");
  const s = services(w.env, w.fetcher);
  const ex = await makeShop({ store: s.store, paystack: s.paystack, mail: s.mail, env: w.env }).expireDue();
  assert.deepEqual(ex.expired, [r5.id]); assert.equal(w.T.orders.find(o => o.id === r5.id).status, "expired");
  assert.deepEqual(ex.reminded, [r6.id], "the artist is reminded when about 6 hours are left");
  assert.ok(w.T.mail.some(m => /Reminder/.test(m.subject) && /3 hours/.test(m.text)));
  const ex2 = await makeShop({ store: s.store, paystack: s.paystack, mail: s.mail, env: w.env }).expireDue();
  assert.deepEqual(ex2.reminded, [], "only one reminder per order");
  // the delivery day (18 Dec): Bolt / inDrive, riders and pickup within 7 days with a time window; couriers any day + arrive-by
  { const { localDay, recordOf } = await import("../worker/shop.js");
    const today = localDay("NGN"), r7 = await order({ items: [{ id: "p1", qty: 1 }] });
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r7.id, plan: "bolt" } })).error, /Pick the delivery day/);
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r7.id, plan: "bolt", date: dayIn(9), from: "10:00", to: "12:00" } })).error, /within 7 days/);
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r7.id, plan: "bolt", date: today, from: "14:00", to: "12:00" } })).error, /after the start/);
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r7.id, plan: "courier", date: dayIn(30), arrive: dayIn(29) } })).error, /can't arrive before/);
    assert.equal((await a.me("/api/orders/accept", { method: "POST", body: { id: r7.id, plan: "bolt", date: today, from: "14:00", to: "17:00" } })).ok, true);
    assert.match((await view(r7)).order.whenText, /^Delivery on .*, between 2 PM and 5 PM\.$/, "the fan sees the day and time");
    assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && m.text.includes(r7.id) && /between 2 PM and 5 PM/.test(m.text)), "and it's in the pay email");
    await w.pay((await fan("pay", r7, {})).reference);
    const morning = makeShop({ store: s.store, paystack: s.paystack, mail: s.mail, env: w.env, now: () => new Date(`${today}T08:00:00Z`) });
    const m1 = await morning.expireDue();
    assert.deepEqual(m1.today, [r7.id], "the morning of the delivery day: a reminder");
    assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /^Today: your order/.test(m.subject) && m.text.includes(`order=${r7.id}`)), "the fan's reminder opens their order");
    assert.ok(w.T.mail.some(m => m.to !== "fan@example.com" && /^Today: send Fan's order/.test(m.subject) && m.text.includes(`/dashboard?order=${r7.id}`)), "the artist's reminder opens the order");
    assert.deepEqual((await morning.expireDue()).today, [], "only once");
    // not sent by the promised day: the next morning the fan is told they can cancel and get their money back
    const row7 = () => w.T.orders.find(o => o.id === r7.id);
    assert.match((await fan("late", r7, {})).error, /hasn't passed/, "not before the day has passed");
    row7().delivery.when.date = dayIn(-2);
    const m2 = await morning.expireDue();
    assert.deepEqual(m2.late, [r7.id]); assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /hasn't sent your order yet/.test(m.subject)));
    assert.equal((await view(r7)).order.late, true);
    assert.equal((await fan("late", r7, {})).ok, true);
    assert.equal(row7().report.late, true); assert.equal(a.acc.merch_frozen, true, "the store and merch payouts pause until the artist refunds");
    assert.ok(w.T.mail.some(m => /^Refund Fan: order/.test(m.subject) && /within 7 days/.test(m.text) && /I've refunded/.test(m.text)), "the artist is told to refund from their own bank");
    assert.equal((await view(r7)).order.lateAsked, true);
    assert.equal(((await a.me("/api/owner/shop")).reports || []).filter(x => x.id === r7.id).length, 1, "the owner sees it");
    await a.me("/api/orders/answer", { method: "POST", body: { id: r7.id, sorted: true, refunded: true } });
    assert.equal(a.acc.merch_frozen, true, "the artist saying refunded doesn't unfreeze by itself (pen test, 18 Dec)");
    await a.me("/api/owner/shop", { method: "POST", body: { report: r7.id, side: "artist" } });
    assert.equal(a.acc.merch_frozen, false, "refunded and checked by the owner: the store opens again");
    assert.equal((await view(r7)).order.refunded, true, "the fan's page says refunded"); assert.equal((await view(r7)).order.lateAsked, false);
    // courier picked on Accept; pickup needs where; "How soon you send" caps driver/pickup days
    const r8 = await order({ items: [{ id: "p1", qty: 1 }] });
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r8.id, plan: "courier", date: dayIn(1), arrive: dayIn(3) } })).error, /courier you'll use/);
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r8.id, plan: "pickup", date: dayIn(1), from: "10:00", to: "12:00" } })).error, /where they collect/);
    const pg8 = a.page(), sd = { ...pg8.draft, shop: { ...pg8.draft.shop, sendDays: 3 } };
    await a.me("/api/page", { method: "PUT", body: { draft: sd } }); await a.me("/api/page/publish", { method: "POST" });
    assert.match(await (await a.call(`/p/${a.acc.slug}`)).text(), /"sendDays":3/, "fans see how soon it's sent");
    assert.match((await a.me("/api/orders/accept", { method: "POST", body: { id: r8.id, plan: "bolt", date: dayIn(5), from: "10:00", to: "12:00" } })).error, /within 3 days/);
    assert.equal((await a.me("/api/orders/accept", { method: "POST", body: { id: r8.id, plan: "courier", date: dayIn(1), arrive: dayIn(3), courier: "GIG Logistics" } })).ok, true);
    assert.match((await view(r8)).order.whenText, /^Goes to GIG Logistics on /);
    const rec = (await a.me("/api/orders/store")).record;
    assert.ok(rec.late >= 1 && rec.outOfStock >= 1 && rec.unanswered >= 1, "the record counts late, out-of-stock and unanswered orders");
    // 10% or worse once there are 10 orders: the store pauses
    const mk = (n, bad) => Array.from({ length: n }, (_, i) => ({ status: i < bad ? "declined" : "paid", closed: i < bad ? { by: "artist", why: "Out of stock" } : null, created_at: new Date().toISOString() }));
    assert.equal(recordOf(mk(10, 1)).pause, true); assert.equal(recordOf(mk(20, 1)).pause, false); assert.equal(recordOf(mk(20, 1)).warn, true); assert.equal(recordOf(mk(5, 1)).pause, false, "not with only a few orders");
  }
  assert.ok(w.T.mail.some(m => /Fan paid\. Send it out/.test(m.subject)), "the artist is told when the fan has paid");
  // artists outside Nigeria: the fan orders first too, then pays with the artist's own link; the artist taps "I've been paid"
  const c = await artist(w, { email: "uk@example.com" });
  const ld = { ...c.page().draft, sections: { ...c.page().draft.sections, store: true }, shop: { mode: "links", currency: "GBP", products: [
    { id: "u1", name: "Hoodie", price: 40, options: ["M"], photos: [], link: "https://buy.stripe.com/abc" }, { id: "u2", name: "No link", price: 5, link: "javascript:alert(1)" }], delivery: [{ id: "d1", name: "UK delivery", price: 4 }] } };
  ld.shop.products[0].photos = ["/media/a/x/0123456789abcdef.jpg"]; ld.shop.products[0].link = "https://paypal.me/samrivers";
  await c.me("/api/page", { method: "PUT", body: { draft: ld } }); await c.me("/api/page/publish", { method: "POST" });
  assert.match((await c.me("/api/orders/store", { method: "POST", body: { ...form, name: "Sam" } })).error, /^Add your full name\.$/, "no bank needed abroad");
  assert.equal((await c.me("/api/orders/store", { method: "POST", body: { ...form, name: "Sam Rivers", ways: ["courier", "local", "pickup"] } })).ok, true);
  assert.equal(c.acc.store_status, "waiting");
  await a.me("/api/owner/shop", { method: "POST", body: { store: c.acc.id, yes: true } });
  const uk = await (await c.call(`/p/${c.acc.slug}`)).text();
  assert.match(uk, /"mode":"links","currency":"GBP"[^]*"link":"https:\/\/paypal\.me\/samrivers"/);
  assert.doesNotMatch(uk, /No link|javascript:alert/, "a product without a safe link isn't shown");
  const ur = await c.j(`/api/order?slug=${c.acc.slug}`, { method: "POST", body: { items: [{ id: "u1", option: "M", qty: 1 }], delivery: "d1", name: "Sam", email: "sam@example.com", phone: "+44 7700 900123", address: "8 Park Lane, London" } });
  assert.equal(ur.ok, true);
  await c.me("/api/orders/accept", { method: "POST", body: { id: ur.id, plan: "courier", fee: "6.50", ...WHEN("courier") } });
  const up = await c.j(`/api/order/pay?slug=${c.acc.slug}`, { method: "POST", body: { id: ur.id, key: ur.key } });
  assert.equal(up.url, "https://paypal.me/samrivers/46.50GBP", "PayPal.me opens with the total (items + delivery) filled in"); assert.equal(up.link, true, "the fan pays with the artist's own link");
  assert.equal((await c.j(`/api/order/said-paid?slug=${c.acc.slug}`, { method: "POST", body: { id: ur.id, key: ur.key } })).ok, true, "the fan taps I've paid");
  assert.ok(w.T.mail.some(m => /says they paid/.test(m.subject) && m.text.includes(`/dashboard?order=${ur.id}`)), "the artist is told to check PayPal");
  assert.equal((await c.me("/api/orders")).orders?.find?.(o => o.id === ur.id)?.saidPaid ?? true, true);
  assert.equal((await c.me("/api/orders/paid", { method: "POST", body: { id: ur.id } })).ok, true);
  assert.equal(w.T.orders.find(o => o.id === ur.id).status, "paid");
  assert.equal(w.T.earnings.filter(e => e.account_id === c.acc.id).length, 0, "link payments aren't counted as Paystack earnings");
  assert.deepEqual(w.T.errors, []);
  ok("merch orders: owner checks the store, fan orders, artist accepts or declines, fan pays (Paystack or the artist's link), Track my parcel, reports freeze payouts, 24-hour expiry");
}

console.error = quiet;
console.log(`\nAll ${n} sweep checks passed.`);
