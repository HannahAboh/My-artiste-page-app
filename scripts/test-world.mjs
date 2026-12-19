// A pretend world for testing the live system without real accounts: Supabase, Spotify,
// Paystack and photo storage, all kept in memory. Used by check-live.mjs and the dashboard check.
import { fakeMusic } from "./fake-music.mjs";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../worker/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = await readFile(join(ROOT, "template", "page.html"), "utf8");

export const ACC = "0b6f3c1e-8a7d-4a51-9a0e-1f2b3c4d5e6f";
export function world({ status = "active", spotify = true } = {}) {
  const accounts = [{ id: ACC, user_id: "user-1", email: "ada@example.com", full_name: "Ada Okafor", artist_name: null, slug: null, plan: "monthly", status, onboarded: false }];
  const mails = [], pages = new Map(), fans = [], photos = [], r2 = new Map(), earnings = [], paystackCalls = [], bookings = [];
  const db = {
    "GET accounts": f => accounts.find(a => Object.entries(f).every(([k, v]) => String(a[k]) === v)),
  };
  // A small pretend Supabase that understands just the calls the server makes.
  async function supabase(u, init) {
    const url = new URL(u), m = init?.method || "GET", body = init?.body ? JSON.parse(init.body) : null;
    const f = Object.fromEntries([...url.searchParams].filter(([k]) => !["limit", "order", "on_conflict", "select"].includes(k)).map(([k, v]) => [k, decodeURIComponent(v.replace(/^eq\./, ""))]));
    const table = url.pathname.split("/").pop();
    const res = d => new Response(JSON.stringify(d), { status: 200 });
    if (url.pathname === "/auth/v1/token") return body?.email === "ada@example.com" && body?.password === "right-password" ? res({ access_token: "fresh" }) : new Response(JSON.stringify({ error_description: "Invalid login credentials" }), { status: 400 });
    if (url.pathname === "/auth/v1/user") return init.headers.Authorization === "Bearer good" ? res({ id: "user-1", email: "ada@example.com" }) : new Response("{}", { status: 401 });
    if (table === "accounts") {
      if (m === "GET") return res(accounts.filter(a => Object.entries(f).every(([k, v]) => String(a[k]) === v)));
      if (m === "PATCH") { const a = accounts.find(x => x.id === f.id); Object.assign(a, body); return res([a]); }
    }
    if (table === "pages") {
      if (m === "GET") return res(pages.has(f.account_id) ? [pages.get(f.account_id)] : []);
      if (m === "POST") {
        // like the real database: an upsert is checked as a new row first, so it must carry the draft (draft is NOT NULL)
        if (body.draft == null) return new Response(JSON.stringify({ message: 'null value in column "draft" of relation "pages" violates not-null constraint' }), { status: 400 });
        const p = { ...(pages.get(body.account_id) || {}), ...body }; pages.set(body.account_id, p); return res([p]);
      }
    }
    if (table === "fans") {
      if (m === "GET") return res(fans.filter(x => x.account_id === f.account_id));
      if (m === "POST") { if (fans.some(x => x.account_id === body.account_id && x.email === body.email)) return res([]); const row = { id: fans.length + 1, created_at: "2026-12-01T10:00:00Z", ...body }; fans.push(row); return res([row]); }
    }
    if (table === "bookings") {
      if (m === "GET") return res(bookings.filter(x => x.account_id === f.account_id && (!f["created_at"] || x.created_at >= f["created_at"].replace(/^gte\./, ""))
        && ["kind", "venue", "email"].every(k => !f[k] || (f[k].startsWith("neq.") ? x[k] !== f[k].slice(4) : x[k] === f[k]))));
      if (m === "POST") { const row = { id: bookings.length + 1, created_at: new Date().toISOString(), ...body }; bookings.push(row); return res([row]); }
      if (m === "PATCH") { const r = bookings.find(x => String(x.id) === f.id && x.account_id === f.account_id); if (r) Object.assign(r, body); return res(null); }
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
    if (host === "challenges.cloudflare.com") { const f = new URLSearchParams(init.body); return new Response(JSON.stringify({ success: f.get("response") === "human" && f.get("secret") === "ts-secret" })); }
    if (host === "api.resend.com") { mails.push(JSON.parse(init.body)); return new Response("{}"); }
    if (host === "i.scdn.co") return new Response(new Uint8Array(4000), { headers: { "Content-Type": "image/jpeg" } });
    const music = fakeMusic(u); if (music) return music;
    throw new Error("no network in tests: " + u);
  };
  const PHOTOS = {
    async put(k, b, o) { r2.set(k, { b, t: o.httpMetadata.contentType }); },
    async get(k) { const x = r2.get(k); return x && { body: x.b, httpMetadata: { contentType: x.t } }; },
    async delete(k) { r2.delete(k); },
  };
  const env = { SITE_URL: "https://my-artiste-page.joshua.workers.dev", SUPABASE_URL: "https://p.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service",
    PAYSTACK_SECRET_KEY: "sk_test_x", SPOTIFY_CLIENT_ID: spotify ? "id" : "", SPOTIFY_CLIENT_SECRET: spotify ? "secret" : "", PAGE_TEMPLATE: TEMPLATE, PHOTOS, OWNER_PAGES_CLAIMABLE: "yes", PAYOUT_CHECK: "off" /* no settings table in this small world; check-terms.mjs covers the payout check */ };
  const call = (path, { method = "GET", body, token = "good", host = "my-artiste-page.joshua.workers.dev", raw, type } = {}) =>
    handle(new Request(`https://${host}${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), "Content-Type": type || "application/json" }, body: raw ?? (body ? JSON.stringify(body) : undefined) }), env, fetcher);
  return { mails, accounts, pages, fans, photos, r2, earnings, bookings, paystackCalls, env, call, fetcher };
}

