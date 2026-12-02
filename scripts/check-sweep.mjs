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
  assert.deepEqual(dream.links.map(l => l[0]), ["Spotify", "Apple Music"], "their extra links are kept");
  assert.match(dream.links[0][1], /open\.spotify\.com\/album/);
  ok("Update songs from Spotify fetches new releases and keeps the artist's own words and links");
}

// --- Help and domain requests reach the support inbox ---
{
  const w = makeWorld();
  const a = await artist(w);
  assert.equal((await a.me("/api/support", { method: "POST", body: { topic: "Connect my own domain", message: "Please connect hannahaboh.com" } })).ok, true);
  const m = w.T.mail.at(-1);
  assert.equal(m.to, "hannah.abo5@gmail.com");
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

console.error = quiet;
console.log(`\nAll ${n} sweep checks passed.`);
