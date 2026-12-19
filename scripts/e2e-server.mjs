// A complete pretend world for trying the whole system in a real browser, with no real accounts:
// the real server (worker/), the real web pages (web/), and pretend Supabase (database + logins),
// Paystack (checkout, webhooks, banks), Spotify (several kinds of artist), Resend (emails kept in memory)
// and photo storage. Used by scripts/check-browser.mjs; also handy by hand:
//   node scripts/e2e-server.mjs   then open http://localhost:8790/join
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { handle } from "../worker/index.js";
import { fakeMusic, fakeSongPages } from "./fake-music.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };
const PHOTO = await readFile(join(ROOT, "artists/hannah-aboh/photos/share.jpg"));
const TEMPLATE = await readFile(join(ROOT, "template/page.html"), "utf8");

// --- pretend Spotify: different kinds of artist ---
const id = c => c.repeat(22);
const rel = (name, type, date, n, cover = true) => ({ id: randomUUID().replace(/-/g, "").slice(0, 22), name, album_type: type, total_tracks: n, release_date: date,
  images: cover ? [{ url: `https://i.scdn.co/image/${encodeURIComponent(name)}`, width: 640 }] : [], external_urls: { spotify: "https://open.spotify.com/album/" + id("r") } });
export const ARTISTS = {
  "5YKklNWFgD4II8iXeaXGjf": { name: "Hannah Aboh", genres: ["gospel", "afro soul"], img: true, albums: [rel("Reach For The Stars", "single", "2026-10-30", 1), rel("Dream", "single", "2025-03-01", 1), rel("Who We Are", "single", "2024-06-01", 5, false)] },
  [id("A")]: { name: "Tems Solo", genres: [], img: false, albums: [] },                                  // no photo, no releases, no genres
  [id("B")]: { name: "Ọlá & The Band", genres: ["afrobeats"], img: true, albums: [rel("One", "single", "2026-01-01", 1)] }, // one release, accents and &
  // 12 older albums and 3 newer singles (one a repeat title): Spotify lists albums first, so the newest singles come last
  [id("C")]: { name: "Very Busy Artist With A Long Name That Goes On", genres: ["afropop", "r&b", "highlife"], img: true,
    albums: Array.from({ length: 12 }, (_, i) => rel(`Album ${i + 1}`, "album", `20${10 + i}-05-01`, 12)).concat([rel("Newest Single", "single", "2026-11-20", 1), rel("Summer", "single", "2026-06-01", 1), rel("Album 3", "single", "2013-01-01", 1)]) },
};
const SHOW = { name: "Talk Lagos", publisher: "Ada Media", description: "Weekly chats about life in Lagos.", images: [{ url: "https://i.scdn.co/image/show", width: 640 }],
  episodes: { items: [{ id: id("e"), name: "Episode 1", release_date: "2026-11-01", images: [], external_urls: { spotify: "https://open.spotify.com/episode/" + id("e") } }] } };

export function makeWorld({ port = 8790, secret = "sk_test_harness" } = {}) {
  const origin = `http://localhost:${port}`;
  const T = { domains: [], cf: [], cfTaken: new Set(), orders: [], accounts: [], payments: [], pages: new Map(), fans: [], photos: [], earnings: [], bookings: [], versions: [], ownerLog: [], users: [], oauth: ["google", "apple"], oauthEmail: "temi@gmail.com", links: new Map(), mail: [], r2: new Map(), plans: [], tx: new Map(), errors: [], settings: [{ key: "signups", value: { open: true } }], terms: [] }; // tests start with public sign-ups open (live default: paused)
  const res = (d, s = 200) => new Response(d === undefined ? "" : JSON.stringify(d), { status: s, headers: { "Content-Type": "application/json" } });
  const filt = url => Object.fromEntries([...url.searchParams].filter(([k]) => !["limit", "order", "on_conflict", "select"].includes(k)).map(([k, v]) => [k, v]));
  const match = (row, f) => Object.entries(f).every(([k, v]) => { if (v === "not.is.null") return row[k] != null; if (v === "is.null") return row[k] == null;
    const m = v.match(/^(eq|neq|gte|lt|in)\.(.*)$/s); if (!m) return true; return m[1] === "eq" ? String(row[k]) === m[2] : m[1] === "neq" ? String(row[k]) !== m[2] : m[1] === "in" ? m[2].replace(/^\(|\)$/g, "").split(",").includes(String(row[k])) : m[1] === "lt" ? row[k] != null && String(row[k]) < m[2] : String(row[k]) >= m[2]; });
  const tokenUser = h => { const t = String(h || "").replace(/^Bearer\s+/i, ""); return T.users.find(u => u.token === t); };

  async function supabase(u, init = {}) {
    const url = new URL(u), m = init.method || "GET", body = init.body ? JSON.parse(init.body) : null, f = filt(url);
    const hdr = k => (init.headers?.get ? init.headers.get(k) : init.headers?.[k] || init.headers?.[k.toLowerCase()]);
    const p = url.pathname;
    // --- logins ---
    // which "Continue with ..." services are switched on (T.oauth), and a pretend Google / Apple sign-in as T.oauthEmail
    if (p === "/auth/v1/settings") return res({ external: Object.fromEntries((T.oauth || []).map(x => [x, true])) });
    if (p === "/auth/v1/authorize") {
      const prov = url.searchParams.get("provider"), back = url.searchParams.get("redirect_to");
      let user = T.users.find(x => x.email === T.oauthEmail);
      if (!user) { user = { id: randomUUID(), email: T.oauthEmail, password: null, token: "tok-" + randomUUID() }; T.users.push(user); }
      user.provider = prov; user.signedInAt = new Date().toISOString();
      return new Response("", { status: 302, headers: { Location: `${back}#access_token=${user.token}&refresh_token=r-${user.token}&expires_in=3600&token_type=bearer` } });
    }
    if (p === "/auth/v1/admin/generate_link") {
      let user = T.users.find(x => x.email === body.email);
      if (body.type === "invite" && user) return res({ msg: "A user with this email address has already been registered" }, 422);
      if (!user) { user = { id: randomUUID(), email: body.email, password: null, token: "tok-" + randomUUID() }; T.users.push(user); }
      const hash = "h" + randomUUID().replace(/-/g, "");
      T.links.set(hash, { user: user.id, used: false });
      return res({ id: user.id, hashed_token: hash });
    }
    // admin: look up a login, or change its settings
    if (p.startsWith("/auth/v1/admin/users/")) {
      const user = T.users.find(x => x.id === decodeURIComponent(p.split("/").pop()));
      if (!user) return res({ msg: "User not found" }, 404);
      if (m === "DELETE") { T.users.splice(T.users.indexOf(user), 1); return res({}); }
      if (m === "PUT") { if (body.password) user.password = body.password; if (body.user_metadata) user.meta = { ...user.meta, ...body.user_metadata }; }
      return res({ id: user.id, email: user.email, last_sign_in_at: user.signedInAt || null, email_confirmed_at: user.unconfirmed ? null : user.confirmedAt || "2026-01-01T00:00:00Z", user_metadata: user.meta || {} });
    }
    if (p === "/auth/v1/verify") {
      const l = T.links.get(body.token_hash);
      if (!l || l.used) return res({ msg: "Token has expired or is invalid" }, 403);
      l.used = true;
      const user = T.users.find(x => x.id === l.user); user.signedInAt = new Date().toISOString(); user.unconfirmed = false; // the email link proves the email
      return res({ access_token: user.token, refresh_token: "r-" + user.token, expires_in: 3600 });
    }
    if (p === "/auth/v1/token") {
      // Google sign-in straight from the site: the pretend Google pass is "gid:<email>:<hashed nonce>"; Supabase checks the nonce
      if (url.searchParams.get("grant_type") === "id_token") {
        const [, email, hashed] = String(body.id_token || "").split(":");
        const want = createHash("sha256").update(String(body.nonce || "")).digest("hex");
        if (body.provider !== "google" || !email || hashed !== want) return res({ msg: "Bad ID token" }, 400);
        let user = T.users.find(x => x.email === email);
        if (!user) { user = { id: randomUUID(), email, password: null, token: "tok-" + randomUUID() }; T.users.push(user); }
        user.provider = "google"; user.signedInAt = new Date().toISOString(); T.idTokenSignIns = (T.idTokenSignIns || 0) + 1;
        return res({ access_token: user.token, refresh_token: "r-" + user.token, expires_in: 3600 });
      }
      if (url.searchParams.get("grant_type") === "refresh_token") { const user = T.users.find(x => "r-" + x.token === body.refresh_token); return user ? res({ access_token: user.token, refresh_token: body.refresh_token, expires_in: 3600 }) : res({ msg: "Invalid Refresh Token" }, 400); }
      const user = T.users.find(x => x.email === String(body.email).toLowerCase() && x.password && x.password === body.password);
      if (user) user.signedInAt = new Date().toISOString();
      return user ? res({ access_token: user.token, refresh_token: "r-" + user.token, expires_in: 3600 }) : res({ error_description: "Invalid login credentials" }, 400);
    }
    // "Sign out" ends the session at Supabase too (pen test 3)
    if (p === "/auth/v1/logout") { T.logouts = (T.logouts || 0) + 1; return new Response(null, { status: 204 }); }
    if (p === "/auth/v1/user") {
      const user = tokenUser(hdr("Authorization"));
      if (!user) return res({ msg: "invalid JWT" }, 401);
      if (m === "PUT") { if (String(body.password || "").length < 6) return res({ msg: "Password should be at least 6 characters." }, 422); user.password = body.password; if (body.data) user.meta = { ...user.meta, ...body.data }; }
      // like Supabase: a login is confirmed unless a test made it unconfirmed (someone signed up with an email they don't own)
      return res({ id: user.id, email: user.email, email_confirmed_at: user.unconfirmed ? null : user.confirmedAt || "2026-01-01T00:00:00Z", user_metadata: user.meta || {}, app_metadata: { provider: user.provider || "email" } });
    }
    // --- tables ---
    const table = p.split("/").pop();
    const rows = { domains: T.domains, orders: T.orders, accounts: T.accounts, payments: T.payments, fans: T.fans, photos: T.photos, earnings: T.earnings, bookings: T.bookings, page_versions: T.versions, terms_acceptances: T.terms, owner_log: T.ownerLog }[table];
    const conflict = url.searchParams.get("on_conflict"), prefer = hdr("Prefer") || "";
    // small site-wide settings (the private beta): an upsert by key replaces the value
    if (table === "settings") {
      if (m === "GET") return res(T.settings.filter(r => match(r, f)));
      if (m === "POST") { const old = T.settings.find(r => r.key === body.key); if (old) Object.assign(old, body); else T.settings.push({ ...body }); return res(undefined, 201); }
    }
    if (table === "pages") {
      if (m === "GET") return res([...T.pages.values()].filter(r => match(r, f)));
      if (m === "POST") {
        // like the real database: an upsert is checked as a new row first, so it must carry the draft (draft is NOT NULL)
        if (body.draft == null) return new Response(JSON.stringify({ message: 'null value in column "draft" of relation "pages" violates not-null constraint' }), { status: 400 });
        const row = { ...(T.pages.get(body.account_id) || {}), ...body }; T.pages.set(body.account_id, row); return res([row], 201);
      }
    }
    if (rows) {
      if (m === "GET") return res(rows.filter(r => match(r, f)));
      if (m === "POST") {
        if (conflict) { const keys = conflict.split(","); if (rows.some(r => keys.every(k => r[k] === body[k]))) return res([], 201); }
        if (table === "accounts" && rows.some(r => r.email === body.email)) return res({ message: "duplicate key value violates unique constraint" }, 409);
        const row = { ...(table === "accounts" && { id: randomUUID(), user_id: null, slug: null, onboarded: false, reminders_sent: 0, cancel_at_period_end: false }), ...(["fans", "bookings", "domains", "owner_log"].includes(table) && { id: rows.length + 1 }), ...(table === "page_versions" && { id: randomUUID(), by_owner: false }), created_at: new Date(Date.now() + (["page_versions", "owner_log"].includes(table) ? rows.length : 0)).toISOString(), ...body };
        rows.push(row); return res(prefer.includes("return=representation") ? [row] : undefined, 201);
      }
      if (m === "PATCH") { const hit = rows.filter(r => match(r, f)); hit.forEach(r => Object.assign(r, body)); return res(prefer.includes("return=representation") ? hit : undefined); }
      if (m === "DELETE") {
        const hit = rows.filter(r => match(r, f)); hit.forEach(r => rows.splice(rows.indexOf(r), 1));
        // like the real database: removing an account removes its rows (on delete cascade); payments keep, without the account
        if (table === "accounts") for (const a of hit) {
          T.pages.delete(a.id);
          for (const list of [T.domains, T.fans, T.photos, T.bookings, T.versions, T.ownerLog]) for (let i = list.length - 1; i >= 0; i--) if (list[i].account_id === a.id) list.splice(i, 1);
          // payments, orders and donations stay, without the account (on delete set null; Terms v2 round 2)
          [T.payments, T.orders, T.earnings].forEach(l => l.forEach(x => { if (x.account_id === a.id) x.account_id = null; }));
        }
        return res(prefer.includes("return=representation") ? hit : undefined); }
    }
    T.errors.push(`pretend Supabase doesn't know ${m} ${p}`);
    return res({ message: "unknown" }, 400);
  }

  async function spotify(u) {
    const url = new URL(u);
    if (url.host === "accounts.spotify.com") return res({ access_token: "tok", expires_in: 3600 });
    const p = url.pathname.replace("/v1/", "");
    let mm;
    if ((mm = p.match(/^artists\/(\w{22})$/)) && ARTISTS[mm[1]]) { const a = ARTISTS[mm[1]]; return res({ name: a.name, genres: a.genres, images: a.img ? [{ url: `https://i.scdn.co/image/${mm[1]}`, width: 640 }] : [] }); }
    if ((mm = p.match(/^artists\/(\w{22})\/albums$/)) && ARTISTS[mm[1]]) {
      // Spotify's newer rule: more than 10 at once is refused
      if (Number(url.searchParams.get("limit") || 20) > 10) return res({ error: { status: 400, message: "Invalid limit" } }, 400);
      const groups = (url.searchParams.get("include_groups") || "album,single,compilation,appears_on").split(",");
      const all = ARTISTS[mm[1]].albums.filter(a => groups.includes(a.album_type)).sort((a, b) => (a.album_type === b.album_type ? b.release_date.localeCompare(a.release_date) : a.album_type === "album" ? -1 : 1));
      return res({ items: all.slice(0, Number(url.searchParams.get("limit") || 20)) });
    }
    if (p === "tracks/" + id("t")) return res({ artists: [{ id: "5YKklNWFgD4II8iXeaXGjf" }] });
    if (p === "shows/4rOoJ6Egrf8K2IrywzwOMk") return res(SHOW);
    if (p === "episodes/" + id("e")) return res({ show: { id: "4rOoJ6Egrf8K2IrywzwOMk" } });
    return res({ error: { status: 404 } }, 404);
  }

  let txn = 0;
  async function paystack(u, init = {}) {
    const url = new URL(u), m = init.method || "GET", body = init.body ? JSON.parse(init.body) : null;
    const ok = d => res({ status: true, data: d });
    const p = url.pathname;
    if (p === "/plan" && m === "GET") return ok(T.plans);
    if (p === "/plan" && m === "POST") { const pl = { ...body, plan_code: "PLN_" + body.interval + "_" + body.currency }; T.plans.push(pl); return ok(pl); }
    if (p === "/transaction/initialize") {
      const reference = body.reference || "ref" + ++txn;
      T.tx.set(reference, { ...body, reference, status: "pending" });
      return ok({ authorization_url: `${origin}/__paystack?reference=${reference}`, reference });
    }
    if (p.startsWith("/transaction/verify/")) { const t = T.tx.get(decodeURIComponent(p.split("/").pop())); return t ? ok(txData(t)) : res({ status: false, message: "not found" }, 400); }
    if (p === "/bank") return ok([{ name: "GTBank", code: "058", active: true, currency: "NGN" }, { name: "Opay", code: "999992", active: true, currency: "NGN" }]);
    if (p === "/bank/resolve") return url.searchParams.get("account_number") === "0123456789" ? ok({ account_name: "HANNAH ABOH" }) : res({ status: false, message: "Could not resolve" }, 422);
    if (p === "/subaccount" && m === "POST" && body.settlement_schedule === "weekly" && /merch/.test(body.business_name || "")) { T.merchSubs = (T.merchSubs || []).concat(body); return ok({ subaccount_code: "ACCT_merch", settlement_bank: "Guaranty Trust Bank" }); }
    if (p === "/subaccount" && m === "POST") return ok({ subaccount_code: "ACCT_x", settlement_bank: "Guaranty Trust Bank" });
    if (p.startsWith("/subaccount/") && m === "PUT") { T.subUpdates = (T.subUpdates || []).concat({ code: p.split("/").pop(), ...body }); return ok({ subaccount_code: p.split("/").pop() }); }
    if (p.startsWith("/subaccount/") && m === "GET") return ok({ subaccount_code: p.split("/").pop(), account_number: "0123456789", settlement_bank_code: "058", bank: { code: "058" } });
    if (p.endsWith("/manage/link")) return ok({ link: `${origin}/__paystack-manage` });
    if (p === "/subscription" && m === "POST") { T.subs = (T.subs || []).concat({ start: body.start_date, plan: body.plan, customer: body.customer }); return ok({ subscription_code: "SUB_" + (T.subs.length) }); }
    if (p === "/subscription/disable") { T.subs = (T.subs || []).concat({ off: body.code }); return ok({}); }
    if (p === "/subscription/enable") { T.subs = (T.subs || []).concat({ on: body.code }); return ok({}); }
    // renewal heads-up (PR 65) asks Paystack when a subscription next charges
    if (p.startsWith("/subscription/") && m === "GET") return ok((T.subInfo || {})[decodeURIComponent(p.split("/").pop())] || { status: "active" });
    if (p === "/refund") { T.refunds = (T.refunds || []).concat(body.transaction); return ok({ status: "pending" }); }
    if (p === "/transaction/charge_authorization") { T.charges = (T.charges || []).concat(body); return ok({ status: T.cardDeclined ? "failed" : "success", reference: body.reference }); }
    T.errors.push("pretend Paystack doesn't know " + m + " " + p);
    return res({ status: false, message: "unknown" }, 400);
  }
  const txData = t => ({ reference: t.reference, status: t.status, amount: t.amount, currency: t.currency || "NGN", paid_at: t.paid_at, fees: Math.round(t.amount * 0.015),
    customer: { email: t.email, customer_code: "CUS_" + t.email }, metadata: t.metadata, plan: t.plan || null, subaccount: t.subaccount ? { subaccount_code: t.subaccount } : {},
    authorization: { authorization_code: "AUTH_" + t.reference, reusable: true, signature: "SIG_" + t.email } });

  // --- pretend Cloudflare (Registrar + Workers custom domains). Names with "taken" in them are taken; .org costs us too much. ---
  async function cloudflare(u, init = {}) {
    const url = new URL(u), m = init.method || "GET", body = init.body ? JSON.parse(init.body) : null, p = url.pathname.replace("/client/v4", "");
    T.cf.push({ m, p, body });
    const ok = (r, s = 200) => res({ success: true, errors: [], result: r }, s);
    if (p.endsWith("/registrar/domain-check")) return ok({ domains: body.domains.map(name => {
      const tld = name.split(".").slice(1).join("."), taken = /taken/.test(name) || T.cfTaken.has(name) || T.domains.some(d => d.domain === name && d.status === "live");
      return { name, registrable: !taken && tld !== "dev", ...(taken && { reason: "domain_unavailable" }), ...(tld === "dev" && { reason: "extension_not_supported_via_api" }),
        pricing: { currency: "USD", registration_cost: tld === "org" ? "22.00" : "10.44", renewal_cost: tld === "org" ? "22.00" : "10.44" } }; }) });
    if (p.endsWith("/registrar/registrations") && m === "POST") { (T.cfRegs ||= {})[body.domain_name] = 0; return ok({ domain_name: body.domain_name, state: "in_progress", completed: false }, 202); }
    let mm;
    if ((mm = p.match(/\/registrar\/registrations\/([^/]+)\/registration-status$/))) {
      const d = decodeURIComponent(mm[1]); T.cfRegs[d]++;
      return ok({ domain_name: d, state: T.cfRegs[d] > 1 ? "succeeded" : "in_progress", completed: T.cfRegs[d] > 1, context: { registration: { expires_at: new Date(Date.now() + 365 * 864e5).toISOString(), auto_renew: true } } });
    }
    if (p === "/zones" && m === "GET") return ok((T.zones || []).filter(z => z.name === url.searchParams.get("name")));
    if (p === "/zones" && m === "POST") { const z = { id: "zone-" + body.name, name: body.name }; (T.zones ||= []).push(z); return ok(z); }
    if (p.endsWith("/workers/domains") && m === "PUT") return ok({ hostname: body.hostname, service: body.service, zone_id: body.zone_id });
    T.errors.push("pretend Cloudflare doesn't know " + m + " " + p);
    return res({ success: false, errors: [{ message: "unknown" }] }, 400);
  }

  async function resend(u, init) { const b = JSON.parse(init.body); T.mail.push({ to: b.to[0], subject: b.subject, text: b.text, reply_to: b.reply_to }); return res({ id: "m" + T.mail.length }); }

  const fetcher = async (u, init) => {
    const url = new URL(u instanceof Request ? u.url : u);
    if (url.origin === origin) return supabase(String(url), init);
    if (url.host.endsWith("spotify.com")) return spotify(String(url), init);
    if (url.host === "api.paystack.co") return paystack(String(url), init);
    if (url.host === "api.resend.com") return resend(String(url), init);
    if (url.host === "api.cloudflare.com") return cloudflare(String(url), init);
    if (url.host === "i.scdn.co") return new Response(PHOTO, { headers: { "Content-Type": "image/jpeg" } });
    const music = fakeMusic(String(url), T) || fakeSongPages(String(url)); if (music) return music;
    T.errors.push("no network in tests: " + url);
    throw new Error("no network in tests: " + url);
  };

  const env = { SITE_URL: origin, SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", PAYSTACK_SECRET_KEY: secret,
    SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "secret", RESEND_API_KEY: "re", EMAIL_FROM: "test@example.com", DASHBOARD_URL: "/dashboard", PLAN_CURRENCIES: "NGN", GRACE_DAYS: "7", FREE_DAYS: "0" /* paid sign-up; free-month checks switch it on */, PAYOUT_CHECK: "off" /* older checks: new banks pay out at once; check-terms.mjs switches the owner check on */, TERMS_AT_SIGNUP: "off" /* older checks: no terms box at sign-up or in the dashboard; check-terms.mjs switches it on */, CARD_AT_SIGNUP: "off" /* older checks: free month with no card; check-card-signup.mjs switches it on */, PAGE_TEMPLATE: TEMPLATE,
    CF_API_TOKEN: "cf-token", CF_ACCOUNT_ID: "cf-account", WORKER_NAME: "my-artiste-page-app",
    OWNER_PAGES_CLAIMABLE: "yes" /* no owner account here yet, so the first Hannah may take hannah-aboh (worker/pages.js blockedSlug) */ };
  env.PHOTOS = {
    async put(k, b, o) { T.r2.set(k, { b: new Uint8Array(b), t: o.httpMetadata.contentType }); },
    async get(k) { const x = T.r2.get(k); return x && { body: x.b, httpMetadata: { contentType: x.t } }; },
    async delete(k) { T.r2.delete(k); },
    async list({ prefix = "" } = {}) { return { objects: [...T.r2.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false }; },
  };
  env.ASSETS = {
    async fetch(req) {
      let p = new URL(req.url).pathname;
      if (p.endsWith("/")) p += "index.html";
      if (!extname(p)) p += ".html";
      try { return new Response(await readFile(join(ROOT, "web", p.replace(/\.\.+/g, ""))), { headers: { "Content-Type": TYPES[extname(p)] || "application/octet-stream" } }); }
      catch { return new Response(await readFile(join(ROOT, "web", "404.html")), { status: 404, headers: { "Content-Type": TYPES[".html"] } }); }
    },
  };

  /** Pays a pretend checkout: Paystack's webhook first (signed), like the real thing. */
  async function pay(reference, { webhook = true } = {}) {
    const t = T.tx.get(reference);
    t.status = "success"; t.paid_at = new Date().toISOString();
    if (!webhook) return t;
    const raw = JSON.stringify({ event: "charge.success", data: txData(t) });
    const sig = createHmac("sha512", secret).update(raw).digest("hex");
    await handle(new Request(`${origin}/api/paystack/webhook`, { method: "POST", headers: { "x-paystack-signature": sig, "Content-Type": "application/json" }, body: raw }), env, fetcher);
    return t;
  }

  async function serve(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/auth/v1/")) {
      const r = await supabase(req.url, { method: req.method, headers: req.headers, body: req.method === "GET" ? undefined : await req.text() });
      r.headers.set("Access-Control-Allow-Origin", "*");
      return r;
    }
    if (url.pathname === "/__paystack") {
      const t = T.tx.get(url.searchParams.get("reference"));
      return new Response(`<!doctype html><meta name=viewport content="width=device-width"><title>Pretend Paystack</title><h1>Pretend Paystack</h1><p>${t.email} pays ${t.currency || "NGN"} ${t.amount / 100}</p><form method=post><button id=pay>Pay</button></form>`, { headers: { "Content-Type": "text/html" } });
    }
    return handle(req, env, fetcher);
  }

  return { T, env, fetcher, origin, pay, serve, handle: req => handle(req, env, fetcher) };
}

export async function start(port = 8790) {
  const w = makeWorld({ port });
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const url = new URL(req.url, w.origin);
    let r;
    try {
      if (url.pathname === "/__paystack" && req.method === "POST") {
        const ref = url.searchParams.get("reference");
        const t = await w.pay(ref);
        r = Response.redirect(`${t.callback_url}${t.callback_url.includes("?") ? "&" : "?"}trxref=${ref}&reference=${ref}`, 302);
      } else r = await w.serve(new Request(w.origin + req.url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body }));
    } catch (e) { w.T.errors.push(e.stack); r = new Response("harness error " + e.message, { status: 500 }); }
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise(ok => server.listen(port, ok));
  return { ...w, close: () => new Promise(ok => server.close(ok)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) { const w = await start(); console.log("Open " + w.origin + "/join"); }
