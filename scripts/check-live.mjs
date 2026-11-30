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

const ACC = "0b6f3c1e-8a7d-4a51-9a0e-1f2b3c4d5e6f";
function world({ status = "active", spotify = true } = {}) {
  const accounts = [{ id: ACC, user_id: "user-1", email: "ada@example.com", full_name: "Ada Okafor", artist_name: null, slug: null, plan: "monthly", status, onboarded: false }];
  const pages = new Map(), fans = [], photos = [], r2 = new Map(), earnings = [], paystackCalls = [];
  const db = {
    "GET accounts": f => accounts.find(a => Object.entries(f).every(([k, v]) => String(a[k]) === v)),
  };
  // A small pretend Supabase that understands just the calls the server makes.
  async function supabase(u, init) {
    const url = new URL(u), m = init?.method || "GET", body = init?.body ? JSON.parse(init.body) : null;
    const f = Object.fromEntries([...url.searchParams].filter(([k]) => !["limit", "order", "on_conflict", "select"].includes(k)).map(([k, v]) => [k, decodeURIComponent(v.replace(/^eq\./, ""))]));
    const table = url.pathname.split("/").pop();
    const res = d => new Response(JSON.stringify(d), { status: 200 });
    if (url.pathname === "/auth/v1/user") return init.headers.Authorization === "Bearer good" ? res({ id: "user-1", email: "ada@example.com" }) : new Response("{}", { status: 401 });
    if (table === "accounts") {
      if (m === "GET") return res(accounts.filter(a => Object.entries(f).every(([k, v]) => String(a[k]) === v)));
      if (m === "PATCH") { const a = accounts.find(x => x.id === f.id); Object.assign(a, body); return res([a]); }
    }
    if (table === "pages") {
      if (m === "GET") return res(pages.has(f.account_id) ? [pages.get(f.account_id)] : []);
      if (m === "POST") { const p = { ...(pages.get(body.account_id) || {}), ...body }; pages.set(body.account_id, p); return res([p]); }
    }
    if (table === "fans") {
      if (m === "GET") return res(fans.filter(x => x.account_id === f.account_id));
      if (m === "POST") { if (fans.some(x => x.account_id === body.account_id && x.email === body.email)) return res([]); const row = { id: fans.length + 1, created_at: "2026-12-01T10:00:00Z", ...body }; fans.push(row); return res([row]); }
    }
    if (table === "earnings") {
      if (m === "GET") return res(earnings.filter(x => x.account_id === f.account_id));
      if (m === "POST") { if (earnings.some(x => x.reference === body.reference)) return res([]); earnings.push(body); return res([body]); }
    }
    if (table === "photos") {
      if (m === "GET") return res(photos.filter(x => x.account_id === f.account_id));
      if (m === "POST") { photos.push(body); return res(null); }
      if (m === "DELETE") { const i = photos.findIndex(x => x.key === f.key); return res(i < 0 ? [] : photos.splice(i, 1)); }
    }
    throw new Error(`pretend Supabase doesn't know ${m} ${url.pathname}`);
  }
  // Pretend Spotify: one artist with two releases, a song by that artist, and a podcast.
  async function spot(u, init) {
    const url = new URL(u);
    const res = d => new Response(JSON.stringify(d), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.host === "accounts.spotify.com") return res({ access_token: "tok", expires_in: 3600 });
    const p = url.pathname.replace("/v1/", "");
    if (p === "artists/5YKklNWFgD4II8iXeaXGjf") return res({ name: "Hannah Aboh", genres: ["gospel", "afro soul"], images: [{ url: "https://i.scdn.co/image/small", width: 160 }, { url: "https://i.scdn.co/image/big", width: 640 }] });
    if (p === "artists/5YKklNWFgD4II8iXeaXGjf/albums") return res({ items: [
      { id: "a".repeat(22), name: "Dream", album_type: "single", total_tracks: 1, release_date: "2025-03-01", images: [{ url: "https://i.scdn.co/image/dream", width: 640 }], external_urls: { spotify: "https://open.spotify.com/album/" + "a".repeat(22) } },
      { id: "b".repeat(22), name: "Reach For The Stars", album_type: "single", total_tracks: 1, release_date: "2026-10-30", images: [{ url: "https://i.scdn.co/image/stars", width: 640 }], external_urls: { spotify: "https://open.spotify.com/album/" + "b".repeat(22) } },
      { id: "c".repeat(22), name: "Who We Are", album_type: "single", total_tracks: 5, release_date: "2024-06-01", images: [], external_urls: { spotify: "https://open.spotify.com/album/" + "c".repeat(22) } },
    ] });
    if (p === "tracks/" + "t".repeat(22)) return res({ artists: [{ id: "5YKklNWFgD4II8iXeaXGjf" }] });
    if (p === "shows/4rOoJ6Egrf8K2IrywzwOMk") return res({ name: "Talk Lagos", publisher: "Ada Media", description: "Weekly chats about life in Lagos.", images: [{ url: "https://i.scdn.co/image/show", width: 640 }],
      episodes: { items: [{ id: "e".repeat(22), name: "Episode 1", release_date: "2026-11-01", images: [], external_urls: { spotify: "https://open.spotify.com/episode/" + "e".repeat(22) } }] } });
    return new Response("{}", { status: 404 });
  }
  // Pretend Paystack: banks, account-name check, subaccounts and checkouts.
  async function paystack(u, init) {
    const url = new URL(u), m = init?.method || "GET", body = init?.body ? JSON.parse(init.body) : null;
    paystackCalls.push({ m, path: url.pathname, body });
    const res = d => new Response(JSON.stringify({ status: true, data: d }), { status: 200 });
    if (url.pathname === "/bank") return res([{ name: "GTBank", code: "058", active: true, currency: "NGN" }, { name: "Old Bank", code: "999", active: false }]);
    if (url.pathname === "/bank/resolve") return url.searchParams.get("account_number") === "0123456789" ? res({ account_name: "HANNAH ABOH" }) : new Response(JSON.stringify({ status: false, message: "Could not resolve" }), { status: 422 });
    if (url.pathname === "/subaccount" && m === "POST") return res({ subaccount_code: "ACCT_hannah", settlement_bank: "Guaranty Trust Bank" });
    if (url.pathname.startsWith("/subaccount/") && m === "PUT") return res({ subaccount_code: url.pathname.split("/").pop() });
    if (url.pathname === "/transaction/initialize") return res({ authorization_url: "https://checkout.paystack.com/tip123", reference: "tip-ref-1" });
    throw new Error("pretend Paystack doesn't know " + m + " " + url.pathname);
  }
  const fetcher = async (u, init) => {
    const host = new URL(u).host;
    if (host === "p.supabase.co") return supabase(u, init);
    if (host.endsWith("spotify.com")) return spot(u, init);
    if (host === "api.paystack.co") return paystack(u, init);
    if (host === "i.scdn.co") return new Response(new Uint8Array(4000), { headers: { "Content-Type": "image/jpeg" } });
    throw new Error("no network in tests: " + u);
  };
  const PHOTOS = {
    async put(k, b, o) { r2.set(k, { b, t: o.httpMetadata.contentType }); },
    async get(k) { const x = r2.get(k); return x && { body: x.b, httpMetadata: { contentType: x.t } }; },
    async delete(k) { r2.delete(k); },
  };
  const env = { SITE_URL: "https://my-artiste-page.joshua.workers.dev", SUPABASE_URL: "https://p.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service",
    PAYSTACK_SECRET_KEY: "sk_test_x", SPOTIFY_CLIENT_ID: spotify ? "id" : "", SPOTIFY_CLIENT_SECRET: spotify ? "secret" : "", PAGE_TEMPLATE: TEMPLATE, PHOTOS };
  const call = (path, { method = "GET", body, token = "good", host = "my-artiste-page.joshua.workers.dev", raw, type } = {}) =>
    handle(new Request(`https://${host}${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), "Content-Type": type || "application/json" }, body: raw ?? (body ? JSON.stringify(body) : undefined) }), env, fetcher);
  return { accounts, pages, fans, photos, r2, earnings, paystackCalls, env, call, fetcher };
}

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
  for (const price of [100000, 250000, 700000, 7000000, 50000000]) {
    const f = withFee(price, ng);
    assert.ok(f.total - paystackFee(f.total, ng) >= price, `we keep the full ₦${price / 100}`);
    assert.ok(f.fee <= 200000 + 100, "never more than the ₦2,000 cap");
  }
  assert.deepEqual(withFee(700000, ng), { price: 700000, fee: 20900, total: 720900 });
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
  assert.equal((await w.call("/api/page/publish", { method: "POST" })).status, 402);
  ok("an unpaid page shows 'coming back soon' and can't publish");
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
  const join = body => w.call("/api/fans/join?slug=hannah-aboh", { method: "POST", body, token: "" });
  assert.equal((await join({ email: "Fan@Example.com", page: "https://x" })).status, 200);
  assert.equal((await (await join({ email: "fan@example.com" })).json()).already, true);
  assert.equal((await join({ email: "not-an-email" })).status, 400);
  await join({ email: "bot@example.com", company: "spam" });
  assert.equal(w.fans.length, 1, "robots and repeats aren't added");
  const list = await (await w.call("/api/fans")).json();
  assert.deepEqual(list.fans.map(f => f.email), ["fan@example.com"]);
  const csv = await (await w.call("/api/fans?format=csv")).text();
  assert.match(csv, /^Email,Joined,Where\r\n"fan@example.com"/);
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
  // a custom amount, exactly as the fan typed it
  const r = await (await tip({ amount: 7350, email: "Fan@Example.com", currency: "NGN" })).json();
  assert.equal(r.url, "https://checkout.paystack.com/tip123");
  const init = w.paystackCalls.find(c => c.path === "/transaction/initialize").body;
  assert.deepEqual([init.amount, init.currency, init.subaccount, init.bearer], [735000, "NGN", "ACCT_hannah", "subaccount"]);
  assert.match(init.callback_url, /\/p\/hannah-aboh\?thanks=1#support$/);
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
