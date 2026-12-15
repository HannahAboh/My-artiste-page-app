// Checks for the bugs found in the 2 Dec sweep, so they can't quietly come back. Run with: npm test
// Uses the pretend world in e2e-server.mjs (pretend Supabase, Paystack, Spotify and email), no network.
import assert from "node:assert/strict";
import { makeWorld } from "./e2e-server.mjs";
import { slugify } from "../worker/billing.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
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
  const live = structuredClone(a.page().draft);
  live.sections.support = true; live.support.links.paypal = "https://paypal.me/hannah";
  a.page().live = live;
  const html = await (await a.call("/p/" + a.acc.slug)).text();
  assert.match(html, /"checkout":"\/api\/tip\?slug=hannah-aboh"/);
  assert.match(html, /From abroad\? Pay \$\{how\}/, "the PayPal / card links show under the Paystack button");
  const tip = await a.j(`/api/tip?slug=${a.acc.slug}`, { method: "POST", body: { amount: 5000, email: "fan@example.com" } });
  const tx = w.T.tx.get(tip.reference);
  assert.equal(tx.subaccount, "ACCT_x"); assert.equal(tx.bearer, "subaccount"); assert.equal(tx.amount, 500000);
  await w.pay(tip.reference); await w.pay(tip.reference);
  assert.equal(w.T.earnings.length, 1, "counted once even if Paystack tells us twice");
  assert.match(w.T.mail.at(-1).subject, /You received ₦5,000/);
  ok("donations go to the artist's own Paystack subaccount, land in Earnings once, and PayPal shows beside them");
}

// --- merch checkout (3 Dec): the server decides the price, stock can't be oversold, a payment counts once ---
{
  const w = makeWorld();
  const a = await artist(w);
  const shopOf = (extra = {}) => ({ currency: "NGN", endpoint: "", products: [
    { id: "t1", name: "Tee", price: 15000, options: ["S", "M"], photos: [], stock: 3, stockAt: "" },
    { id: "p1", name: "Poster", price: 8000, options: [], photos: [], stock: null }], delivery: [{ id: "d1", name: "Lagos", price: 3000 }, { id: "pickup", name: "Pick up", price: 0, pickup: true }], ...extra });
  const publish = async shop => { const draft = { ...a.page().draft, sections: { ...a.page().draft.sections, store: true }, shop };
    await a.me("/api/page", { method: "PUT", body: { draft } }); await a.me("/api/page/publish", { method: "POST" }); };
  const html = async () => (await (await a.call(`/p/${a.acc.slug}`)).text());
  const order = (b = {}) => a.j(`/api/order?slug=${a.acc.slug}`, { method: "POST", body: { items: [{ id: "t1", option: "M", qty: 2 }], delivery: "d1", name: "Fan", email: "fan@example.com", phone: "08031234567", address: "12 Admiralty Way, Lagos", ...b } });
  await publish(shopOf());
  assert.doesNotMatch(await html(), /"shop":/, "no bank connected yet: no checkout on the page");
  assert.equal((await order()).status, 400, "no bank connected: orders are refused");
  await a.me("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "daily" } });
  assert.match(await html(), /"shop":\{[^]*"endpoint":"\/api\/order"/, "with a bank, the page gets the checkout");
  await publish(shopOf({ delivery: [] }));
  assert.doesNotMatch(await html(), /"shop":/, "no delivery options: the Store stays hidden");
  await publish(shopOf());
  assert.match((await order({ items: [{ id: "t1", qty: 1 }] })).error, /choose a size/);
  assert.match((await order({ items: [{ id: "t1", option: "M", qty: 4 }] })).error, /only 3 Tee left/);
  assert.match((await order({ address: "" })).error, /delivery address/);
  assert.ok((await order({ delivery: "pickup", address: "" })).url, "pickup needs no address");
  const r = await order({ total: 1, items: [{ id: "t1", option: "M", qty: 2, price: 1 }, { id: "p1", qty: 1, price: 1 }] });
  const tx = w.T.tx.get(r.reference);
  assert.equal(tx.amount, (15000 * 2 + 8000 + 3000) * 100, "the price comes from the artist's settings, not from the fan's browser");
  assert.equal(tx.subaccount, "ACCT_x"); assert.equal(tx.bearer, "subaccount");
  assert.equal((await a.j(`/api/order/status?slug=${a.acc.slug}&reference=${r.reference}`)).status, "pending");
  await w.pay(r.reference); await w.pay(r.reference); // Paystack can send the same news twice
  assert.equal(w.T.earnings.filter(e => e.reference === r.reference).length, 1, "a payment counts once");
  assert.equal(w.T.mail.filter(m => m.subject.includes(r.id) && m.to === "fan@example.com").length, 1, "one receipt");
  assert.equal((await a.j(`/api/order/status?slug=${a.acc.slug}&reference=${r.reference}`)).status, "paid");
  assert.match((await order({ items: [{ id: "t1", option: "S", qty: 2 }] })).error, /only 1 Tee left/, "stock counts paid orders");
  assert.match(await html(), /"id":"t1"[^}]*"left":1/, "the page shows what's left");
  // a payment for the wrong amount isn't counted
  const r2 = await order({ items: [{ id: "p1", qty: 1 }] }); w.T.tx.get(r2.reference).amount = 100; await w.pay(r2.reference);
  assert.equal(w.T.orders.find(o => o.id === r2.id).status, "pending", "a wrong amount doesn't mark the order paid");
  // tracking needs the email it was paid with
  assert.equal((await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id}&email=someone@example.com`)).status, 404);
  const t = await a.j(`/api/order/track?slug=${a.acc.slug}&id=${r.id.toLowerCase()}&email=FAN@example.com`);
  assert.match(t.order.item, /Tee \(M\) ×2, Poster/); assert.equal(t.order.address, undefined, "tracking never shows the address");
  // the artist's side: only their own orders, mark as sent, a report and proof
  const list = await a.me("/api/orders"); assert.equal(list.orders.length, 1);
  assert.match((await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "rider" } })).error, /rider's name/);
  await a.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "rider", riderName: "Tunde", riderPhone: "0803" } });
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /on its way/.test(m.subject) && /Tunde/.test(m.text)));
  assert.match((await a.j(`/api/order/report?slug=${a.acc.slug}`, { method: "POST", body: { id: r.id, email: "fan@example.com", why: "It arrived damaged", message: "short" } })).error, /a little more/);
  await a.j(`/api/order/report?slug=${a.acc.slug}`, { method: "POST", body: { id: r.id, email: "fan@example.com", why: "It arrived damaged", message: "The shirt was torn at the collar", photos: 2 } });
  assert.ok(w.T.mail.some(m => /Order problem/.test(m.subject) && m.reply_to === "fan@example.com"), "support gets the report, and can reply to the fan");
  assert.ok(w.T.mail.some(m => m.to === "fan@example.com" && /reply to this email with your photos/i.test(m.text)));
  assert.match((await a.me("/api/orders/answer", { method: "POST", body: { id: r.id } })).error, /tracking number or a photo/);
  assert.ok((await a.me("/api/orders/answer", { method: "POST", body: { id: r.id, tracking: "GIG-1", note: "Delivered Friday" } })).ok);
  const b = await artist(w, { email: "other@example.com" });
  assert.equal((await b.me("/api/orders/ship", { method: "POST", body: { id: r.id, method: "pickup" } })).status, 400, "another artist can't touch this order");
  // artists outside Nigeria: no Paystack, each product's Buy opens their own https link, in their own currency
  const c = await artist(w, { email: "uk@example.com" });
  const ld = { ...c.page().draft, sections: { ...c.page().draft.sections, store: true }, shop: { mode: "links", currency: "GBP", products: [
    { id: "u1", name: "Hoodie", price: 40, options: ["M"], photos: [], link: "https://buy.stripe.com/abc" }, { id: "u2", name: "No link", price: 5, link: "javascript:alert(1)" }], delivery: [{ id: "d1", name: "UK delivery", price: 4 }] } };
  await c.me("/api/page", { method: "PUT", body: { draft: ld } }); await c.me("/api/page/publish", { method: "POST" });
  const uk = await (await c.call(`/p/${c.acc.slug}`)).text();
  assert.match(uk, /"mode":"links","currency":"GBP"[^]*"link":"https:\/\/buy\.stripe\.com\/abc"/, "the Buy button opens the artist's own link");
  assert.doesNotMatch(uk, /No link|javascript:alert/, "a product without a safe link isn't shown");
  assert.match((await c.j(`/api/order?slug=${c.acc.slug}`, { method: "POST", body: { items: [{ id: "u1", option: "M", qty: 1 }], delivery: "d1" } })).error, /isn't taking orders/, "no Paystack checkout for link stores");
  assert.deepEqual(w.T.errors, []);
  ok("merch checkout: the server sets the price, stock can't be oversold, a payment counts once, and tracking needs the buyer's email");
}

console.error = quiet;
console.log(`\nAll ${n} sweep checks passed.`);
