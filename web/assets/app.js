// Shared helpers for the sales and account pages: settings, sign-in, and talking to the server.
// Sign-in uses Supabase's login service directly with its public key (safe to show in a web page).

const SESSION = "map.session";
let configPromise;

export const $ = (s, el = document) => el.querySelector(s);

export function config() {
  return (configPromise ||= fetch("/api/config").then(r => r.json()));
}

export function money({ amount, currency }) {
  const n = amount / 100;
  // narrowSymbol: "₦5,000" everywhere, not "NGN 5,000" on phones set to US or UK English
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: n % 1 ? 2 : 0 }).format(n); }
  catch { return `${currency} ${n}`; }
}

export function niceDate(d) {
  return d ? new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : "";
}

function save(s) {
  if (!s?.access_token) return null;
  const session = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600) };
  try { localStorage.setItem(SESSION, JSON.stringify(session)); } catch {}
  return session;
}
function load() {
  try { return JSON.parse(localStorage.getItem(SESSION) || "null"); } catch { return null; }
}
export function signOut() {
  // pen test 3, 19 Dec: also end the session at Supabase, so a copied sign-in stops working after "Sign out"
  const s = load();
  try { localStorage.removeItem(SESSION); } catch {}
  if (s?.access_token) config().then(c => fetch(`${c.supabaseUrl}/auth/v1/logout`, { method: "POST", keepalive: true, headers: { apikey: c.supabaseAnonKey, Authorization: `Bearer ${s.access_token}` } })).catch(() => {});
}

async function auth(path, body, token) {
  const c = await config();
  const r = await fetch(`${c.supabaseUrl}/auth/v1/${path}`, {
    method: body ? (path === "user" ? "PUT" : "POST") : "GET",
    headers: { apikey: c.supabaseAnonKey, "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.msg || j.error_description || j.message || "Something went wrong. Please try again.");
  return j;
}

export async function signIn(email, password) {
  try { return save(await auth("token?grant_type=password", { email, password })); }
  catch (e) { throw new Error(/invalid/i.test(e.message) ? "That email and password don't match." : e.message); }
}

/** Uses the one-time link from the email, then sets the password. */
export async function setPasswordWithLink(type, tokenHash, password) {
  // The link works once. If it already worked on this page but the password was refused (too weak, say),
  // keep the session it gave us so trying again with a better password still works.
  let s = verified.get(tokenHash);
  if (!s) {
    try { s = save(await auth("verify", { type, token_hash: tokenHash })); }
    catch { throw new Error("This link has expired or was already used. Ask for a new one below."); }
    verified.set(tokenHash, s);
  }
  await auth("user", { password, data: { needs_password: false } }, s.access_token);
  return s;
}
const verified = new Map();

/** Signs in with a one-time link made by our server (the "Payment successful" screen), without a password yet. */
export async function signInWithLink(type, tokenHash) {
  try { return save(await auth("verify", { type, token_hash: tokenHash })); }
  catch { throw new Error("That didn't sign you in. Use the link in your email instead."); }
}

/** Changes the signed-in artist's password (dashboard Settings). */
export async function changePassword(password) {
  const s = await session();
  if (!s) throw new Error("Please sign in again first.");
  await auth("user", { password, data: { needs_password: false } }, s.access_token);
}

export async function session() {
  let s = load();
  if (!s) return null;
  if (s.expires_at - 60 < Date.now() / 1000) {
    try { s = save(await auth("token?grant_type=refresh_token", { refresh_token: s.refresh_token })); }
    catch { signOut(); return null; }
  }
  return s;
}

/** Set while the page is leaving on purpose (the artist just deleted their account): a call that answers
 *  "not signed in" then doesn't send them to the log-in page instead of where they were going. */
let leaving = false;
export function leavingNow(on = true) { leaving = on; }

/** Calls our own server. Signed-in calls carry the login token. */
export async function api(path, { method = "GET", body, signedIn = false, token = "" } = {}) {
  const headers = { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) };
  if (signedIn) {
    const s = await session();
    if (!s) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; throw new Error("Please sign in."); }
    headers.Authorization = `Bearer ${s.access_token}`;
  }
  const r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && signedIn && !leaving) { signOut(); location.href = "/login"; }
  if (!r.ok) { const e = new Error(j.error || "Something went wrong. Please try again."); e.data = j; throw e; }
  return j;
}

/** Where a signed-in artist should land. */
export async function homeFor(me) {
  // a paused page still opens the dashboard, which shows how to pay (Joshua, 14 Dec)
  if (!me.onboarded) return "/start";
  const c = await config();
  return c.dashboardUrl || "/account";
}

export function busy(btn, on) {
  btn.classList.toggle("busy", on);
  btn.disabled = on;
}

export function showMsg(el, text, ok = false) {
  el.textContent = text;
  el.classList.toggle("ok", ok);
  el.hidden = !text;
}

// Slide-up reveal for headings and cards, like the artist page.
export function reveals() {
  const els = document.querySelectorAll(".reveal");
  if (!("IntersectionObserver" in window)) return els.forEach(e => e.classList.add("in"));
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
  els.forEach(e => io.observe(e));
}

/** How an artist's address is shown: "name.myartist.page" once the domain is set, "site/p/name" until then. */
export function pageAddress(c) {
  return c && c.rootDomain ? { pre: "", suf: `.${c.rootDomain}` } : { pre: `${location.host}/p/`, suf: "" };
}

/** A page name as it will appear in the address: small letters, numbers and dashes. */
export function cleanName(v) {
  return String(v || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40);
}

// ---- Log in with Google or Apple (Supabase does the sign-in; we only send people there and read the answer) ----
// The buttons only show for the services switched on in OAUTH_PROVIDERS (wrangler.toml), once Joshua has
// added the Google and Apple keys in Supabase (docs/setup-google-apple.md).

/** Sends the visitor to Google or Apple. They come back to `next` (a path on this site), already signed in. */
export async function oauthStart(provider, next = location.pathname + location.search) {
  const c = await config();
  if (provider === "google" && c.googleClientId) return googleStart(c.googleClientId, next);
  const back = new URL(safePath(next) === "/login" && next !== "/login" ? "/" : safePath(next), location.origin).href;
  try { localStorage.setItem("map.oauth", String(Date.now())); } catch {} // oauthFinish only takes a sign-in it asked for
  location.href = `${c.supabaseUrl}/auth/v1/authorize?provider=${encodeURIComponent(provider)}&redirect_to=${encodeURIComponent(back)}`;
}

/** On the page they come back to: keeps the sign-in Supabase put in the address, then tidies the address.
 *  Returns { ok: true }, { error } if Google/Apple said no, or null if this isn't a return from them. */
export function oauthFinish() {
  const h = new URLSearchParams(location.hash.slice(1)), q = new URLSearchParams(location.search);
  const err = h.get("error_description") || q.get("error_description");
  if (!h.get("access_token") && !err) return null;
  history.replaceState(null, "", location.pathname + (err ? "" : location.search));
  // pen test 2: a sign-in in the address that this browser didn't start (someone else's link, to sign you into THEIR
  // account and see what you type) is ignored
  let asked = 0; try { asked = Number(localStorage.getItem("map.oauth")) || 0; localStorage.removeItem("map.oauth"); } catch {}
  if (!err && !(Date.now() - asked < 15 * 60e3)) return null;
  if (err) return { error: "That didn't sign you in. Please try again, or use your email." };
  save({ access_token: h.get("access_token"), refresh_token: h.get("refresh_token"), expires_in: Number(h.get("expires_in")) || 3600 });
  return { ok: true };
}

/** The email of whoever is signed in on this browser (and how: "google", "apple" or "email"), or null. */
export async function signedInAs() {
  const s = await session();
  if (!s) return null;
  try { const u = await auth("user", null, s.access_token); return u.email ? { email: u.email, provider: u.app_metadata?.provider || "email" } : null; }
  catch { return null; }
}

/** The signed-in artist's account, or null (no sign-in, or no page for that email). Never sends anyone anywhere. */
export async function myAccount() {
  const s = await session();
  if (!s) return null;
  const r = await fetch("/api/me", { headers: { Authorization: `Bearer ${s.access_token}` } }).catch(() => null);
  if (!r || !r.ok) return null;
  return r.json().catch(() => null);
}

/** The sign-in token if someone is signed in, for calls that work either way. */
export async function maybeToken() {
  return (await session())?.access_token || "";
}

// ---- Google sign-in straight from this site (16 Dec 2026) ----
// Through Supabase, Google's screen says "Sign in to <code>.supabase.co". Here Google sends people back to
// myartist.page/login with a signed Google pass (an ID token), which Supabase swaps for a normal sign-in.
// Same Google client and same accounts as before. On when GOOGLE_CLIENT_ID is set in Cloudflare (main site only).
const GKEY = "map.google";
const randomText = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, "0")).join("");
}
/** Only an address on this site (pen test 2: "/\evil.example" and "/\t/evil" used to slip through and lead away). */
export function safePath(p) {
  if (typeof p !== "string" || !p.startsWith("/") || /[\\\u0000-\u001f]/.test(p)) return "/login";
  try { const u = new URL(p, location.origin); return u.origin === location.origin ? u.pathname + u.search + u.hash : "/login"; } catch { return "/login"; }
}

async function googleStart(clientId, next) {
  const state = randomText(), nonce = randomText();
  try { localStorage.setItem(GKEY, JSON.stringify({ state, nonce, next: safePath(next), at: Date.now() })); } catch {}
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: `${location.origin}/login`, response_type: "id_token",
    scope: "openid email profile", state, nonce: await sha256Hex(nonce),
  });
  location.href = `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** On /login: if Google has just sent someone back, signs them in and returns them to the page they started on.
 *  Returns null (not a return from Google), { ok: true }, { error }, or { away: true } while moving to another page. */
export async function googleReturn() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.get("id_token") && !h.get("error")) return null;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(GKEY) || "null"); localStorage.removeItem(GKEY); } catch {}
  history.replaceState(null, "", location.pathname + location.search);
  if (!saved || saved.state !== h.get("state")) return { error: "That didn't sign you in. Please try again, or use your email." };
  const next = safePath(saved.next), here = next.split(/[?#]/)[0] === location.pathname;
  const go = () => { location.replace(next); return { away: true }; };
  if (h.get("error")) return h.get("error") === "access_denied" && !here ? go() : { error: "That didn't sign you in. Please try again, or use your email." };
  try { save(await auth("token?grant_type=id_token", { provider: "google", id_token: h.get("id_token"), nonce: saved.nonce })); }
  catch { return { error: "That didn't sign you in. Please try again, or use your email." }; }
  return here ? { ok: true } : go();
}

/** Cloudflare's robot check (Turnstile) for sign-up and "Forgot password". Only once it's set up (config().botKey);
 *  most people never see it, a doubtful visitor gets one tap-to-confirm box. Resolves to "" when it's off. */
let botLoad = null;
export async function botToken() {
  const key = (await config().catch(() => ({}))).botKey;
  if (!key) return "";
  return new Promise(res => {
    let done = false; const end = t => { if (!done) { done = true; res(t || ""); } };
    botLoad = botLoad || new Promise((ok, no) => { const sc = document.createElement("script"); sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; sc.async = true; sc.onload = ok; sc.onerror = no; document.head.append(sc); });
    botLoad.then(() => {
      let box = document.getElementById("botBox");
      if (!box) { box = document.createElement("div"); box.id = "botBox"; box.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483000"; document.body.append(box); }
      const id = window.turnstile.render(box, { sitekey: key, appearance: "interaction-only",
        callback: t => { end(t); setTimeout(() => { try { window.turnstile.remove(id); } catch {} }, 0); },
        "error-callback": () => end(""), "timeout-callback": () => end("") });
    }).catch(() => end(""));
    setTimeout(() => end(""), 30000);
  });
}
