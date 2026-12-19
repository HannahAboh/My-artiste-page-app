// Protection against fraud and spam (security review, 13 Dec 2026).
//
// 1. Artist pages get a "content security policy": the browser only runs the page design's own scripts,
//    so nothing an artist types into their settings can ever run as code on their page (or reach the
//    dashboard login of someone who opens it, while pages and the dashboard share one address).
// 2. Fan forms (bookings, event registrations, mailing list, donations, orders) and the sign-up and
//    "forgot password" boxes have a speed limit per visitor, and the fan forms can also have Cloudflare's free
//    robot check (Turnstile) once TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are added (docs/setup-live.md).
// 3. Changing the bank that payouts go to must be confirmed from the artist's email (below, and index.js /api/payout).

/** A fresh random code for one page view, so only scripts marked with it can run. */
export const newNonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/[^A-Za-z0-9]/g, "");

/**
 * The rule sent with every artist page. Scripts need the code (nonce); scripts those scripts load
 * (Apple Music artwork, the robot check) are allowed through 'strict-dynamic'. Pictures, videos, players
 * and fonts are not limited, so nothing on the page looks or works differently.
 */
export const pageCsp = nonce =>
  [`script-src 'nonce-${nonce}' 'strict-dynamic' 'unsafe-inline' https:`, "object-src 'none'", "base-uri 'none'", "frame-ancestors 'self'"].join("; ");

/** Marks the page design's own <script> tags with the nonce. Text the artist typed can never contain "<script"
 * here: it is turned into safe text before it reaches the page (see render.js). */
export const withNonce = (html, nonce) => html.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`);

/** The visitor's address as Cloudflare sees it (used only to count requests, never stored). */
const visitor = request => request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For")?.split(",")[0].trim() || "unknown";

/**
 * True when this visitor may send one more of this kind of request now. Uses Cloudflare's free rate limiter
 * (FORM_LIMIT in wrangler.toml: a few per minute each). Without it (tests, local runs) everything is allowed.
 */
export async function allowed(env, request, kind, about = "") {
  if (!env.FORM_LIMIT?.limit) return true;
  try {
    if ((await env.FORM_LIMIT.limit({ key: `${kind}:${visitor(request)}` })).success === false) return false;
    // pen test 2: also per person emailed, so many computers together can't flood one inbox
    return !about || (await env.FORM_LIMIT.limit({ key: `${kind}-to:${String(about).toLowerCase().slice(0, 200)}` })).success !== false;
  }
  catch (e) { console.error("rate limit check failed", e.message); return true; }
}

/** True when the robot check passed (or isn't switched on yet: no TURNSTILE_SECRET_KEY). */
export async function notRobot(env, request, token, fetcher = fetch) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token || typeof token !== "string" || token.length > 4096) return false;
  try {
    const r = await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: visitor(request) }).toString(),
    });
    return (await r.json())?.success === true;
  } catch (e) { console.error("robot check failed", e.message); return true; } // if Cloudflare can't answer, don't block real fans
}

// --- changing the payout bank: confirmed from the artist's email ---
// Someone who got hold of an artist's login (a borrowed phone, a stolen session) could otherwise send
// the artist's money to their own bank. So a NEW bank only takes over once the artist taps the link we
// email to the address they paid with, which a stranger can't open. The link carries the change itself,
// locked with our secret key (nobody can read or alter it), and works for 24 hours.

const enc = new TextEncoder(), dec = new TextDecoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
async function bankKey(env) {
  const secret = env.BANK_LINK_SECRET || env.PAYSTACK_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("no secret to lock bank links with");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`bank-change:${secret}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export const BANK_LINK_HOURS = 24;

/** Locks a bank change into a link code. */
export async function sealBankChange(env, change, now = Date.now()) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = enc.encode(JSON.stringify({ ...change, exp: now + BANK_LINK_HOURS * 3600e3 }));
  const out = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await bankKey(env), body);
  return `${b64u(iv)}.${b64u(out)}`;
}
/** The bank change in a link code, or null if it was altered, made with another key or is too old. */
export async function openBankChange(env, code, now = Date.now()) {
  try {
    const [iv, data] = String(code || "").split(".");
    if (!iv || !data || code.length > 2000) return null;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, await bankKey(env), unb64u(data));
    const c = JSON.parse(dec.decode(plain));
    return c && c.exp > now ? c : null;
  } catch { return null; }
}
