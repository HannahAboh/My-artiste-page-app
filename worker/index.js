// The website's server, running on Cloudflare Workers.
// It serves the sales and account pages (from web/) and answers these addresses:
//
//   GET  /api/config              public settings the pages need (prices, Supabase public key)
//   POST /api/checkout            start a Paystack payment for a plan
//   GET  /api/name?name=          is this page address free? ("Claim your name" box)
//   GET  /api/confirm?reference=  after payment: has it gone through? (and can they choose their password here?)
//   POST /api/claim               right after paying: sign in on the "Payment successful" screen (no email to wait for)
//   POST /api/paystack/webhook    Paystack's payment news (signed)
//   POST /api/forgot              email a "set a new password" link
//   GET  /api/me                  the signed-in artist's account
//   POST /api/onboarding          save the artist's Spotify link (first login)
//   POST /api/page-name           change the page link made from their name (beta sign-up, before the page is live)
//   POST /api/billing/card        a Paystack link to change the card on file
//   GET  /api/site-status?slug=   is this artist's page live, or "coming back soon"?
//   GET  /api/spotify?link=       what a Spotify link would fill in (name, photo, releases), before signing up
//   GET  /api/page                the signed-in artist's page: draft, live copy, address
//   PUT  /api/page                save the draft (fans don't see it yet)
//   POST /api/page/publish        put the draft live
//   GET  /api/page/preview        the draft as a finished page, for the dashboard preview
//   POST /api/page/song           "Add a song": reads a song link from any app and finds it on the others (songs.js)
//   GET  /api/song-check          the same look-up without signing in, to check it on the live system
//   POST /api/photos              upload one photo (already shrunk by the dashboard), returns its address
//   DELETE /api/photos?key=       remove a photo
//   POST /api/fans/join?slug=     a fan joins an artist's mailing list (from the artist's page)
//   GET  /api/fans                the signed-in artist's mailing list (?format=csv for a spreadsheet)
//   POST /api/booking?slug=       a booking request from an artist's page (saved, and emailed to the artist)
//   GET  /api/bookings            the artist's booking requests;  POST /api/bookings/status marks one replied
//   GET  /api/page/template       the shared page design, for the dashboard's live preview
//   GET  /api/payout/banks        Nigerian banks, for the Donations screen
//   POST /api/payout/check        the name on a bank account, before saving it
//   GET|POST /api/payout          the artist's payout bank and Daily/Weekly choice (a Paystack subaccount)
//   POST /api/tip?slug=           a fan donates any amount: returns Paystack's checkout address
//   GET  /api/earnings            the artist's donations, with totals (?format=csv for a spreadsheet)
//   POST /api/page/spotify        fetch the artist's newest releases from Spotify into the draft ("Update songs from Spotify")
//   POST /api/support             a message from the dashboard's Help screen, emailed to our support inbox
//   POST /api/billing/cancel      cancel the plan from the dashboard (the page stays live until the paid time runs out)
//   POST /api/billing/restart     undo a cancel before it runs out (or get a link to pay again)
//   GET  /api/domains             the artist's own domain bought from us, and whether buying is switched on
//   GET  /api/domains/search?q=   free names and our yearly price
//   POST /api/domains/buy         open Paystack for a domain; it's bought once the payment is confirmed
//   POST /api/domains/confirm     back from Paystack: check the payment and start buying
//   GET  /api/beta?code=          is this private beta invite link still open? (the sign-up page asks)
//   GET|POST /api/owner/beta      the owner's beta page (myartist.page/beta): link on/off, new link, testers, end the beta
//   GET  /api/owner               the owner's dashboard (myartist.page/owner): every artist, status, income
//   POST /api/owner/act           the owner pauses, restores or deletes an artist's page { id, action: "pause" | "restore" | "delete" }
//   GET|POST /api/account/delete  the artist deletes their own page and account (GET: anything stopping it; POST { confirm: "DELETE" })
//   GET  /api/owner/shop          stores to check and open problem reports;  POST /api/owner/shop { store, yes } or { report, side }
//   POST /api/order               a fan's order (nothing paid yet);  GET /api/order/view?id&key  their order page
//   POST /api/order/pay|cancel    the fan pays (Paystack or the artist's link) or cancels before paying
//   POST /api/orders/accept|decline|paid   the artist answers an order; "paid" = "I've been paid" (own PayPal/Stripe link)
//   POST /api/domains/renew       switch yearly renewal on or off;  POST /api/domains/pay-renewal pays after a failed renewal
//
// And the artist pages themselves: name.ROOT_DOMAIN (once the domain is set up), a connected custom
// domain, or /p/name on any address until then. Photos are served from /media/.
//
// Once a day (see wrangler.toml) it sends reminders and locks pages whose grace period is over.

import { makeBilling, accountSummary, parseSpotify, slugify, cleanEmail, currencyFor, PLAN_KIND, planMoney, paidTx } from "./billing.js";
import { makePaystack, validSignature } from "./paystack.js";
import { makeBackup, BACKUP_CRON } from "./backup.js";
import { makeStore, supabaseBase } from "./store.js";
import { makeMail, brevoKeepAlive } from "./mail.js";
import { makeSpotify, parseSpotifyLink } from "./spotify.js";
import { siteFromSpotify, releasesFromSpotify } from "./starter.js";
import { withOtherLinks } from "./links.js";
import { makeSongs } from "./songs.js";
import { makePayouts, payoutSummary } from "./payouts.js";
import { recordOf, makeShop, trackView, storeOpen } from "./shop.js";
export const ORDERS_CRON = "15 * * * *"; // every hour at :15. Must match wrangler.toml.
import { makeDomains, DOMAIN_KIND } from "./domains.js";
import { makeBeta, isOwner } from "./beta.js";
import { makeErase, hadFreeMonth } from "./erase.js";
import { makeOwner, VIEW_AS_WRITES, keepVersion, logOwner, samePage } from "./owner.js";
import { checkDraft, renderPage, pageUrlFor, slugFromRequest, reservedSlug, blockedSlug } from "./pages.js";
import { newNonce, pageCsp, withNonce, allowed, notRobot, sealBankChange, openBankChange, BANK_LINK_HOURS } from "./security.js";
import { escHtml } from "./render.js";
import { makeTerms, TERMS } from "./terms.js";
// TERMS_AT_SIGNUP = "off" (test worlds only) switches off the sign-up box, the dashboard box and the lock after the start date
const termsAtSignup = env => String(env.TERMS_AT_SIGNUP ?? "on").toLowerCase() !== "off";
import { slugTaken, accountBySlug, rememberMove, movedFrom } from "./moved.js";

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra } });

/** CORS headers for /api/tip when the request comes from an outside artist page listed in TIP_ORIGINS, else null. */
export function tipCors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.TIP_ORIGINS || "").split(/[\s,]+/).map(o => o.replace(/\/+$/, "")).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return null;
  return { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" };
}

export function services(env, fetcher = fetch) {
  const store = makeStore(env, fetcher);
  const paystack = makePaystack(env, fetcher);
  const mail = makeMail(env, fetcher);
  return { store, paystack, mail, billing: makeBilling({ store, paystack, mail, env }), domains: makeDomains({ store, paystack, mail, env, fetcher }), beta: makeBeta({ store, mail, env }) };
}

/** True while the owner holds this artist's payouts (settings "donation_holds") or their store is frozen. Fails closed. */
async function payoutHeldFor(store, acc) {
  if (!acc) return false;
  if (acc.merch_frozen) return true;
  try { return !!((await store.getSetting("donation_holds")) || {})[acc.id]; } catch { return true; }
}

/** Joshua, 19 Dec: this many disputed donations for one artist pauses their page automatically. */
const DISPUTES_TO_PAUSE = 3;

async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

async function whoIsSignedIn(request, store) {
  const auth = request.headers.get("Authorization") || "";
  const user = await store.userFromToken(auth.replace(/^Bearer\s+/i, ""));
  if (!user?.id) return {};
  let acc = await store.findAccount({ user_id: user.id });
  // Pen test 3, 19 Dec: the email match is only for an account no login has yet, and only for a proven email
  // (confirmed, or Google/Apple). It never hands over an account that already belongs to a different login.
  if (!acc && user.email && (user.email_confirmed_at || user.confirmed_at)) {
    const byEmail = await store.findAccount({ email: cleanEmail(user.email) });
    if (byEmail && !byEmail.user_id) { await store.updateAccount(byEmail.id, { user_id: user.id }); acc = { ...byEmail, user_id: user.id }; }
  }
  return { user, acc };
}

/** The artist's own "email me about this" switches (dashboard Settings > Email alerts). On unless switched off. */
async function wantsEmail(store, accountId, kind) {
  try { return (await store.getPage(accountId))?.draft?.dash?.notify?.[kind] !== false; } catch { return true; }
}

async function uniqueSlug(store, name, accId, env) {
  const base = slugify(name);
  for (let i = 1; i < 50; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!(await slugTaken(store, env, slug, accId))) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

const PHOTO_TYPES = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/avif": "avif" };
const MAX_PHOTO_BYTES = 2500000;   // 2.5 MB each (the dashboard shrinks photos to well under this)
const MAX_PHOTOS = 150;            // per artist
const MAX_PHOTO_TOTAL = 40000000;  // 40 MB per artist, so 10 GB of free storage holds about 250 full accounts

async function putPhoto(env, store, accountId, body, type) {
  const key = `a/${accountId}/${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}.${PHOTO_TYPES[type]}`;
  await env.PHOTOS.put(key, body, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  await store.addPhoto({ key, account_id: accountId, bytes: body.byteLength });
  return key;
}

/** Keeps our own copy of a photo from Spotify, so the page never depends on Spotify's links. */
async function copyPhoto(env, store, accountId, src, fetcher) {
  try {
    const r = await fetcher(src);
    const type = (r.headers.get("Content-Type") || "").split(";")[0];
    if (!r.ok || !PHOTO_TYPES[type]) return null;
    const body = await r.arrayBuffer();
    if (body.byteLength > MAX_PHOTO_BYTES) return null;
    return `/media/${await putPhoto(env, store, accountId, body, type)}`;
  } catch (e) { console.error("photo copy failed", e.message); return null; }
}

/** A photo for an order (a fan's report photo): stored like the artist's photos, but not in their photo library. */
async function putOrderPhoto(env, accountId, body, type) {
  const key = `a/${accountId}/${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}.${PHOTO_TYPES[type]}`;
  await env.PHOTOS.put(key, body, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
  return `/media/${key}`;
}

async function servePhoto(env, key) {
  if (!env.PHOTOS || !/^a\/[0-9a-f-]{36}\/[0-9a-f]{16}\.(webp|jpg|png|avif)$/.test(key)) return new Response("Not found", { status: 404 });
  const obj = await env.PHOTOS.get(key);
  if (!obj) return new Response("Not found", { status: 404 });
  return new Response(obj.body, { headers: { "Content-Type": obj.httpMetadata?.contentType || "image/webp", "Cache-Control": "public, max-age=31536000, immutable", ETag: obj.httpEtag || "", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
}

const isOwnHost = (host, env) => {
  const h = host.toLowerCase(), root = String(env.ROOT_DOMAIN || "").toLowerCase();
  return h === root || h === `www.${root}` || h.endsWith(".workers.dev") || h === "localhost" || h === new URL(env.SITE_URL || "http://localhost").hostname;
};

// Merch checkout is on for artists with a connected bank (MERCH_CHECKOUT = "off" switches it off for everyone).
// What's left in stock comes from paid orders, so the orders are only read when a product has a stock number.
// Exchange rates for the "about £X" fans abroad see beside naira prices: naira for one unit of each currency.
// Cloudflare keeps the answer for a day. If FX_URL ever fails, only dollars are shown, at USD_RATE.
const FX_SHOWN = ["USD", "GBP", "EUR", "CAD", "AUD", "GHS", "KES", "ZAR"];
let fx = { at: 0, rates: null };
async function fxRates(env, fetcher) {
  const fallback = Number(env.USD_RATE) > 0 ? { USD: Number(env.USD_RATE) } : null;
  if (!env.FX_URL) return fallback;
  if (fx.rates && Date.now() - fx.at < 6 * 3600e3) return fx.rates;
  try {
    const r = await fetcher(env.FX_URL, { cf: { cacheTtl: 86400, cacheEverything: true } });
    const all = (await r.json())?.rates || {}, ngn = Number(all.NGN);
    if (ngn > 100 && ngn < 100000) {
      const rates = Object.fromEntries(FX_SHOWN.filter(c => Number(all[c]) > 0).map(c => [c, Math.round((ngn / Number(all[c])) * 100) / 100]));
      fx = { at: Date.now(), rates }; return rates;
    }
  } catch (e) { console.error("exchange rates failed", e.message); }
  return fallback;
}

async function shopOpts(env, store, acc, site, fetcher = fetch) {
  const merchCheckout = !!acc.payout_subaccount && String(env.MERCH_CHECKOUT || "").toLowerCase() !== "off";
  const counted = (merchCheckout || site?.shop?.mode === "links") && site?.sections?.store !== false && (site?.shop?.products || []).some(p => p && p.stock !== null && p.stock !== undefined && p.stock !== "");
  let orders = [];
  if (counted) try { orders = await store.listOrders(acc.id, { statuses: ["paid", "accepted", "pending"] }); } catch (e) { console.error("orders for stock failed", e.message); }
  const fx = merchCheckout && site?.shop && String(site.shop.currency || "NGN").toUpperCase() === "NGN" ? await fxRates(env, fetcher) : null;
  return { merchCheckout, orders, fx, storeOpen: storeOpen(acc), sendWays: acc.store_apply?.ways || [] };
}

async function servePage(env, store, acc, target, url, fetcher = fetch) {
  const asset = p => (env.ASSETS ? env.ASSETS.fetch(new Request(new URL(p, url.origin))) : null);
  const status = (r, code) => r && new Response(r.body, { status: code, headers: r.headers });
  if (!acc) return status(await asset("/404"), 404) || new Response("Page not found", { status: 404 });
  if (acc.status === "locked") return status(await asset("/coming-soon"), 503) || new Response("Coming back soon", { status: 503 });
  if (target.rest === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { headers: { "Content-Type": "text/plain" } });
  const page = await store.getPage(acc.id);
  if (!page?.live || !env.PAGE_TEMPLATE) return status(await asset("/coming-soon"), 503) || new Response("Coming soon", { status: 503 });
  if (!["/", "/links", "/links/"].includes(target.rest)) {
    const home = url.pathname.slice(0, url.pathname.length - target.rest.length) || "/";
    return Response.redirect(new URL(home, url.origin).toString(), 302);
  }
  const html = renderPage(env.PAGE_TEMPLATE, page.live, { slug: acc.slug, pageUrl: acc.custom_domain ? `https://${acc.custom_domain}` : pageUrlFor(acc.slug, env, url.origin), donations: !!acc.payout_subaccount, payoutHeld: await payoutHeldFor(store, acc), botKey: env.TURNSTILE_SITE_KEY || "", ...(await shopOpts(env, store, acc, page.live, fetcher)) });
  return pageResponse(html, { "Cache-Control": "public, max-age=30" });
}

/**
 * Builds an artist's first page from their Spotify link (or a blank one with { skip: true }), and gives them
 * their web name. Used by /start (after the email link) and by /api/claim (choosing a password right after paying).
 * Returns { account, filled } or { error }.
 */
async function firstPage(env, store, acc, b, fetcher = fetch) {
  const patch = { onboarded: true };
  let found = null;
  if (b.skip !== true) {
    const ref = parseSpotifyLink(b.spotifyUrl);
    if (!ref) return { error: "That doesn't look like a Spotify link. Paste your artist profile, a song, an album or your podcast link from Spotify." };
    found = await withOtherLinks(await makeSpotify(env, fetcher).lookup(ref), fetcher);
    const kind = found?.kind || (ref.type === "show" || ref.type === "episode" ? "show" : "artist");
    Object.assign(patch, {
      spotify_url: found?.url || ref.url, spotify_type: kind, spotify_id: found?.id || ref.id,
      spotify_name: found?.name || null, spotify_image: found?.image || null,
    });
  }
  if (b.artistName) patch.artist_name = String(b.artistName).trim().slice(0, 80);
  else if (b.rebuild === true && patch.spotify_name) patch.artist_name = patch.spotify_name;
  const name = patch.artist_name || patch.spotify_name || acc.artist_name || acc.full_name || acc.email.split("@")[0];
  if (!acc.slug) {
    // security 18 Dec: the address they asked for at sign-up (want_slug) is given now that they've signed in, if still free
    const want = acc.want_slug ? slugify(acc.want_slug) : "";
    const free = want && want !== "artist" && !(await slugTaken(store, env, want, acc.id));
    patch.slug = free ? want : await uniqueSlug(store, name, acc.id, env);
  }
  const updated = await store.updateAccount(acc.id, patch);
  // Build their first page from Spotify. Only if they don't have one yet (so nothing they wrote is lost),
  // or when they asked to start over from a new link: that replaces the draft only, the live page stays until they publish.
  const rebuild = b.rebuild === true && !b.skip;
  if (rebuild || !(await store.getPage(acc.id))) {
    const draft = siteFromSpotify({ slug: updated.slug, name, spotify: found || (patch.spotify_url ? { url: patch.spotify_url, kind: patch.spotify_type } : null) });
    if (draft.bio.photo && env.PHOTOS) draft.bio.photo = (await copyPhoto(env, store, acc.id, draft.bio.photo, fetcher)) || draft.bio.photo;
    await store.savePage(acc.id, { draft });
  }
  return { account: updated, filled: found ? { name: found.name, photo: !!found.image, image: found.image || "", releases: found.releases?.length || 0 } : null };
}

// Signing in straight from the "Payment successful" screen, instead of waiting for the email (Joshua, 5 Dec).
// Only for the person who has just paid for a plan: the Paystack payment must be real (checked with Paystack),
// for this account's email, less than CLAIM_HOURS old, and the login must never have been used. After that
// first sign-in they choose a password from the dashboard's to-do list; the welcome email stays as a backup.
export const CLAIM_HOURS = 48;
/** Which "Continue with ..." buttons to show: the ones switched on in Supabase (Authentication > Sign In / Providers).
 *  Read from Supabase's public settings and remembered for 10 minutes, so turning Google or Apple on there is enough.
 *  OAUTH_PROVIDERS (optional) limits the list, for example "google" to show Google only, or "none" to hide both. */
let oauthCache = { at: 0, list: [] };
async function oauthProviders(env, fetcher, now = Date.now()) {
  const base = supabaseBase(env);
  if (!base || !env.SUPABASE_ANON_KEY) return [];
  if (now - oauthCache.at > 600e3 || oauthCache.base !== base) {
    let list = [];
    try {
      const r = await fetcher(`${base}/auth/v1/settings`, { headers: { apikey: env.SUPABASE_ANON_KEY } });
      const ext = r.ok ? (await r.json())?.external || {} : {};
      list = ["google", "apple"].filter(p => ext[p] === true);
    } catch {}
    oauthCache = { at: now, base, list };
  }
  const only = String(env.OAUTH_PROVIDERS || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  return only.length ? oauthCache.list.filter(p => only.includes(p)) : oauthCache.list;
}

/** True if the person signed in on this browser owns this account's email (they signed up with Google or Apple). */
async function sameLogin(request, store, acc) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || !acc) return null;
  const user = await store.userFromToken(token).catch(() => null);
  return user?.id && cleanEmail(user.email) === cleanEmail(acc.email) ? user : null;
}

export async function canStartHere(store, acc, tx, now = Date.now(), viaLogin = null, env = {}) {
  if (!acc || !tx || !paidTx(tx)) return false;
  // Pen test 3, 19 Dec: paying (or the refunded card check) never proves the email is yours: Paystack doesn't check.
  // So a sign-in is only handed out here to someone already signed in with Google/Apple as that email. Everyone
  // else gets in from the link we email them, which proves the email. INSTANT_CLAIM = "on" brings back the old
  // "build your page straight after paying" for email sign-ups (the browser secret check below still applies).
  if (!viaLogin && String(env.INSTANT_CLAIM || "").toLowerCase() !== "on") return false;
  if (tx.metadata?.kind !== PLAN_KIND) return false;
  if (cleanEmail(tx.customer?.email) !== cleanEmail(acc.email)) return false;
  const paid = new Date(tx.paid_at || tx.paidAt || tx.transaction_date || 0).getTime();
  if (!(paid > 0 && now - paid < CLAIM_HOURS * 3600e3)) return false;
  // signed up with Google or Apple: they're already signed in as this email, so the screen can carry on until the page is built
  if (acc.user_id && viaLogin && viaLogin.id === acc.user_id) return !acc.onboarded;
  // Pen test, 18 Dec: only an account this payment made. An account that already existed (a free month someone hasn't
  // opened yet) is not handed to whoever paid with its email: Paystack doesn't check the payer owns the email.
  // They sign in from the email we send instead.
  if (!(new Date(acc.created_at || 0).getTime() >= paid - 10 * 60e3)) return false;
  if (!acc.user_id) return true;
  const u = await store.getUser(acc.user_id).catch(() => null);
  return !!u && !(u.user || u).last_sign_in_at; // signed in before = this screen has done its job
}

/** An artist page, with the rule that only the page design's own scripts may run on it (see security.js). */
function pageResponse(html, headers = {}) {
  const nonce = newNonce();
  return new Response(withNonce(html, nonce), { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": pageCsp(nonce), "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", ...headers } });
}

/** A small plain page for the bank-change link (opened from the artist's email). */
function bankPage(heading, lines, url, button, status = 200, extra = "") {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escHtml(heading)}</title>
<style>body{margin:0;background:#f2ece2;font:16px/1.5 Helvetica,Arial,sans-serif;color:#1e1814;display:grid;place-items:center;min-height:100vh;padding:20px;box-sizing:border-box}
main{max-width:440px;width:100%;background:#fbf8f3;border-radius:20px;padding:32px 26px}h1{font-size:26px;line-height:1.1;text-transform:uppercase;margin:0 0 14px}
p{margin:0 0 10px}.small{font-size:13px;color:#7a6c5f;margin-top:16px}a{color:inherit}button,.btn{display:inline-block;background:#1e1814;color:#f2ece2;border:0;border-radius:99px;padding:14px 26px;font:700 11px/1 Helvetica,Arial,sans-serif;letter-spacing:2px;text-transform:uppercase;text-decoration:none;cursor:pointer;margin-top:8px}</style></head>
<body><main><h1>${escHtml(heading)}</h1>${lines.map(l => `<p>${escHtml(l)}</p>`).join("")}${extra}${url ? `<a class="btn" href="${escHtml(url)}">${escHtml(button)}</a>` : ""}</main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" } });
}
const hideEmail = e => String(e || "").replace(/^(.)[^@]*(@.*)$/, (_, a, b) => `${a}***${b}`);

const tooFast = () => json({ error: "That's a lot of tries in a short time. Please wait a minute and try again." }, 429);
const robot = () => json({ error: "We couldn't check that you're not a robot. Please refresh the page and try again." }, 403);

/**
 * The owner editing as an artist (17 Dec 2026, see worker/owner.js): the dashboard sends X-View-As: <artist id>.
 * Only the owner's login gets in; reading is fine, changing only what VIEW_AS_WRITES lists, and each change is logged.
 */
async function viewAs(request, env, fetcher, id, path) {
  const { store } = services(env, fetcher);
  const { user, acc } = await whoIsSignedIn(request, store);
  if (!user) return json({ error: "Please log in." }, 401);
  if (!isOwner(acc, env)) return json({ error: "Only the site owner can open another artist's dashboard." }, 403);
  const target = await store.findAccount({ id }).catch(() => null);
  if (!target) return json({ error: "That artist wasn't found. Go back to the owner page and try again." }, 404);
  const key = `${request.method} ${path}`, write = !["GET", "HEAD"].includes(request.method);
  if (write && !(key in VIEW_AS_WRITES)) return json({ error: "That's view-only while you're editing as the owner. Only the artist can change it." }, 403);
  // "Saved changes" only when the page really changed (the dashboard also saves by itself when it opens)
  const before = key === "PUT /api/page" ? await store.getPage(target.id).catch(() => null) : null;
  const res = await handle(request, env, fetcher, { user, acc: target, owner: acc });
  if (write && res.ok) {
    const after = before ? await store.getPage(target.id).catch(() => null) : null;
    if (!before || !samePage(before.draft, after?.draft)) await logOwner(store, target.id, VIEW_AS_WRITES[key]);
  }
  return res;
}

export async function handle(request, env, fetcher = fetch, as = null) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  // editing as an artist: every "who is signed in" below answers with that artist
  const signedIn = as ? async () => as : whoIsSignedIn;
  const viewAsId = request.headers.get("X-View-As");
  if (viewAsId && !as && path.startsWith("/api/")) return viewAs(request, env, fetcher, viewAsId.trim(), path);
  const { store, paystack, mail, billing, domains, beta } = services(env, fetcher);
  const site = String(env.SITE_URL || url.origin).replace(/\/$/, "");
  const is = (m, p) => request.method === m && path === p;

  try {
    if (is("GET", "/api/config")) {
      const plans = billing.plans;
      const country = String(request.cf?.country || url.searchParams.get("country") || "").toUpperCase();
      const currency = currencyFor(plans, country);
      const view = p => ({ amount: p.price, fee: p.fee, total: p.amount, currency: p.currency });
      return json({
        brand: env.BRAND_NAME || "myartist.page",
        supabaseUrl: supabaseBase(env),
        supabaseAnonKey: env.SUPABASE_ANON_KEY || "",
        botKey: env.TURNSTILE_SITE_KEY || "", // Cloudflare's robot check on sign-up and "Forgot password", once it's set up
        dashboardUrl: env.DASHBOARD_URL || "/dashboard",
        rootDomain: env.ROOT_DOMAIN || "",
        oauth: await oauthProviders(env, fetcher),
        // Google sign-in straight from myartist.page (not through Supabase's address), so Google's screen says
        // "myartist.page" instead of the long supabase.co code. Only on the main site, once GOOGLE_CLIENT_ID is set.
        googleClientId: env.GOOGLE_CLIENT_ID && url.origin === new URL(site).origin ? String(env.GOOGLE_CLIENT_ID).trim() : "",
        country, currency,
        // the price we keep (amount), Paystack's fee added on top (fee), and what the artist pays (total)
        plans: Object.fromEntries(Object.entries(plans).map(([c, set]) => [c, { monthly: view(set.monthly), yearly: view(set.yearly) }])),
        prices: { monthly: view(plans[currency].monthly), yearly: view(plans[currency].yearly) },
        // first month free for new artists: how many days, and the small card check (kobo / cents, refunded at once;
        // null = no card asked for). Card at sign-up: Joshua, 18 Dec 2026.
        free: { days: billing.free.days, check: billing.free.check },
        // public sign-ups paused (owner switch on /beta, default paused): /join shows "Coming soon" without an invite
        signupsOpen: await beta.signupsOpen(),
        // Terms of Service (19 Dec 2026): /join shows the "I agree" box and sends this version back. TERMS_AT_SIGNUP "off" hides it (test worlds).
        terms: termsAtSignup(env) ? TERMS.version : "",
      }, 200, { "Cache-Control": "private, max-age=60" });
    }

    if (is("POST", "/api/checkout")) {
      if (!(await allowed(env, request, "checkout"))) return tooFast();
      const b = await readJson(request);
      if (!(await notRobot(env, request, b.botCheck, fetcher))) return robot(); // security review 18 Dec: no robot sign-ups
      const pageName = b.pageName ? slugify(b.pageName) : "";
      if (pageName && await slugTaken(store, env, pageName)) return json({ error: "That page address is taken. Please try another, or leave it empty." }, 400);
      const args = { email: b.email, fullName: b.fullName, artistName: b.artistName, plan: b.plan, currency: b.currency, country: b.country || request.cf?.country, pageName, claimHash: b.claimHash };
      // Terms of Service (19 Dec 2026): a new artist must tick "I agree" first, and we keep a record of it.
      // Artists who already have an account (renewing, paying after the free month) agree in the dashboard instead.
      // round 3 review: "renew" only skips the box for an email that really has an account, and a failed save stops here
      if (termsAtSignup(env) && !(await store.findAccount({ email: cleanEmail(b.email) }))) {
        if (String(b.terms || "") !== TERMS.version) return json({ error: "Please tick the box to agree to the Terms of Service first.", terms: true }, 400);
        const t = await makeTerms({ store }).accept({ email: cleanEmail(b.email), place: b.invite ? "beta" : "signup", request });
        if (t.error) return json({ error: t.error }, 503);
      }
      // private beta invite link (beta.js): free until the owner ends the beta, no card, no limit for now
      if (b.invite && !b.renew) {
        const inv = await beta.check(b.invite);
        if (!inv.ok) return json({ error: inv.ended ? "The private beta has ended. You can still start with a free month: refresh this page." : "This invite link isn't open any more. You can still start with a free month: refresh this page.", inviteClosed: true }, 400);
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const user = token ? await store.userFromToken(token).catch(() => null) : null;
        const via = user?.id && cleanEmail(user.email) === cleanEmail(b.email) ? user : null;
        const f = await billing.startFree({ ...args, via, beta: true });
        return json(f, f.error ? 400 : 200);
      }
      // public sign-ups paused (Joshua, 16 Dec): no new accounts without the invite link. Artists who already
      // have an account (renewing, paying after their free month) carry on as before.
      const known = await store.findAccount({ email: cleanEmail(b.email) });
      if (!known && !(await beta.signupsOpen())) return json({ error: "We're not open to everyone yet. myartist.page is opening soon.", paused: true }, 403);
      // new artists: first month free (Joshua, 13 Dec). They add a card with a small refunded check (Joshua, 18 Dec),
      // and the plan starts on it when the month ends. Renewing or returning artists pay as before.
      // deleted their page before and are coming back: no second free month, they pay from day one (startCheckout below)
      const freeUsed = !known && !b.renew && billing.free.days > 0 && (await hadFreeMonth(store, b.email));
      if (billing.free.days > 0 && !b.renew && !known && !freeUsed && billing.free.check) {
        const r = await billing.startTrial(args);
        return json(r, r.error ? 400 : 200);
      }
      // CARD_AT_SIGNUP = "off": the free month with just an email, as before
      if (billing.free.days > 0 && !b.renew && !known && !freeUsed) {
        const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const user = token ? await store.userFromToken(token).catch(() => null) : null;
        const via = user?.id && cleanEmail(user.email) === cleanEmail(b.email) ? user : null;
        const f = await billing.startFree({ ...args, via });
        return json(f, f.error ? 400 : 200);
      }
      const r = await billing.startCheckout(args);
      return json(r, r.error ? 400 : 200);
    }

    // private beta: is this invite link open? Only says yes or no, never the code itself
    if (is("GET", "/api/beta")) {
      if (!(await allowed(env, request, "beta"))) return tooFast();
      const r = await beta.check(url.searchParams.get("code"));
      return json({ ok: r.ok, ended: !!r.ended, full: !!r.full });
    }

    // the owner's beta page (web/beta.html): only for an owner account (OWNER_PAGES / OWNER_EMAILS, see beta.js)
    if (path === "/api/owner/beta") {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please log in." }, 401);
      if (!isOwner(acc, env)) return json({ error: "This page is only for the site owner." }, 403);
      if (request.method === "POST") {
        const r = await beta.act((await readJson(request)).action);
        if (r.error) return json(r, 400);
        return json({ ...(await beta.overview()), result: { moved: r.moved || 0, left: r.left || 0, until: r.until || null } });
      }
      if (request.method === "GET") return json(await beta.overview());
    }

    // the owner's dashboard (web/owner.html, owner.js): only for an owner account, like the beta page
    if (path === "/api/owner/shop") {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please log in." }, 401);
      if (!isOwner(acc, env)) return json({ error: "This page is only for the site owner." }, 403);
      const shop = makeShop({ store, paystack, mail, env });
      const pays = makePayouts({ store, paystack, env, mail });
      const both = async () => ({ stores: await shop.storesToCheck(), reports: await shop.openReports(), holds: await pays.holds(), disputes: await pays.disputeCounts() });
      if (is("GET", "/api/owner/shop")) return json(await both());
      if (is("POST", "/api/owner/shop")) {
        const b = await readJson(request);
        const r = b.askProof ? await pays.askProof(String(b.askProof)) : b.refundFans ? await pays.refundFans(String(b.refundFans)) : b.resume ? await pays.resume(String(b.resume)) : b.hold ? await pays.hold(String(b.hold)) : b.store ? await shop.decideStore(String(b.store), !!b.yes, b.reason) : b.report ? await shop.decideReport(String(b.report), b.side, { block: b.block === true, clear: b.clear === true }) : { error: "Unknown button." };
        return r.error ? json(r, 400) : json({ ok: true, ...r, ...(await both()) });
      }
    }
    if (path === "/api/owner" || path === "/api/owner/act" || path === "/api/owner/history" || path === "/api/owner/restore") {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please log in." }, 401);
      if (!isOwner(acc, env)) return json({ error: "This page is only for the site owner." }, 403);
      const owner = makeOwner({ store, env, plans: billing.plans, isOwner, mail, billing });
      if (is("GET", "/api/owner")) return json(await owner.overview());
      if (is("POST", "/api/owner/act")) {
        const b = await readJson(request);
        const r = b.action === "delete"
          ? await makeErase({ store, paystack, mail, env, isOwner }).erase(await store.findAccount({ id: String(b.id || "") }), { by: "owner", why: String(b.why || "") })
          : await owner.act(String(b.id || ""), b.action, { why: String(b.why || ""), note: String(b.note || ""), mistake: b.mistake === true });
        return r.error ? json(r, 400) : json({ ok: true, ...(r.days && { days: r.days }), ...(await owner.overview()) });
      }
      // History on an artist's screen, and "Put this back" (17 Dec 2026)
      if (is("GET", "/api/owner/history")) { const r = await owner.history(String(url.searchParams.get("id") || "")); return json(r, r.error ? 404 : 200); }
      if (is("POST", "/api/owner/restore")) {
        const b = await readJson(request);
        const r = await owner.restore(String(b.id || ""), String(b.version || ""));
        return r.error ? json(r, 400) : json({ ok: true, ...(await owner.history(String(b.id))) });
      }
    }

    // "Claim your name": is this page address free? (front page and sign-up check it while the artist types)
    if (is("GET", "/api/name")) {
      const want = String(url.searchParams.get("name") || "").slice(0, 60);
      const name = slugify(want);
      if (!want.trim() || name === "artist" && !/artist/i.test(want)) return json({ name: "", available: false });
      const free = async n => !(await slugTaken(store, env, n));
      if (await free(name)) return json({ name, available: true });
      if (blockedSlug(name, env)) return json({ name, available: false, reserved: true, suggest: "" });
      let suggest = "";
      for (const n of [`${name}-music`, `${name}-official`, `${name}-2`]) if (await free(n)) { suggest = n; break; }
      return json({ name, available: false, suggest });
    }

    if (is("GET", "/api/confirm")) {
      if (!(await allowed(env, request, "confirm"))) return tooFast();
      const r = await billing.checkPayment(url.searchParams.get("reference"));
      if (r.status !== "paid") return json({ status: r.status });
      const via = await sameLogin(request, store, r.account);
      const m = r.tx?.metadata && typeof r.tx.metadata === "object" ? r.tx.metadata : {};
      // card at sign-up: the welcome screen says "Card saved" and that the check was refunded, not "Payment successful"
      const trial = m.trial === true || m.trial === "true" ? { trial: true, check: planMoney(r.tx.amount, String(r.tx.currency || "NGN").toUpperCase()), freeUntil: r.account.free_until || null, cardSaved: !!r.account.subscription_code } : {};
      return json({ status: "paid", email: r.account.email, ...trial, startHere: await canStartHere(store, r.account, r.tx, Date.now(), via, env) });
    }

    if (is("POST", "/api/claim")) {
      if (!(await allowed(env, request, "claim"))) return tooFast();
      const b = await readJson(request);
      const r = await billing.checkPayment(b.reference);
      if (r.status !== "paid") return json({ error: "We couldn't find this payment. If you were charged, check your email for your sign-in link." }, 400);
      let acc = r.account;
      const via = await sameLogin(request, store, acc);
      if (!(await canStartHere(store, acc, r.tx, Date.now(), via, env))) return json({ error: "You've already signed in with this account. Please sign in.", signIn: true, email: acc.email }, 409);
      // Pen test 2, 18 Dec: paying for an email doesn't prove you own it (Paystack doesn't check). So the sign-in made
      // here only goes to the browser that started this checkout (it keeps a secret whose fingerprint went to Paystack).
      // Anyone else, or another device, uses the link in the email instead.
      if (!via) {
        const want = r.tx.metadata?.claim_hash, got = String(b.claim || "");
        const hash = got ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(got)))].map(x => x.toString(16).padStart(2, "0")).join("") : "";
        if (!want || hash !== want) return json({ error: "Check your email: we've sent you a link to get in.", checkEmail: true, email: acc.email }, 403);
      }
      // signed up with Google or Apple: already signed in, and they log in with Google next time, so no password to set
      if (via) {
        if (acc.user_id !== via.id) acc = await store.updateAccount(acc.id, { user_id: via.id });
        return json({ ok: true, email: acc.email, signedIn: true });
      }
      // a one-time sign-in made here and used straight away by this screen; the dashboard then asks for a password
      const link = await store.createLoginLink(acc.email);
      const userId = link.userId || acc.user_id;
      await store.updateUser(userId, { email_confirm: true, user_metadata: { needs_password: true } });
      if (acc.user_id !== userId) acc = await store.updateAccount(acc.id, { user_id: userId });
      return json({ ok: true, email: acc.email, type: link.type, tokenHash: link.tokenHash });
    }

    if (is("POST", "/api/paystack/webhook")) {
      const raw = await request.text();
      if (!(await validSignature(raw, request.headers.get("x-paystack-signature"), env.PAYSTACK_SECRET_KEY)))
        return json({ error: "bad signature" }, 401);
      const evt = JSON.parse(raw);
      // Chargebacks (pen test 2, 18 Dec): a fan's bank takes a payment back. Refunds and chargebacks come out of the
      // platform's own Paystack balance, so: a merch order freezes that artist's merch payouts (like a problem report),
      // and support is emailed every time with what it was, to sort out by hand.
      if (/^charge\.dispute\.(create|remind)$/.test(evt?.event || "")) {
        const d = evt.data || {}, tx = d.transaction || {}, ref = String(tx.reference || d.transaction_reference || "").slice(0, 100);
        const kind = (tx.metadata && typeof tx.metadata === "object" && tx.metadata.kind) || "unknown";
        const done = ref ? await makeShop({ store, paystack, mail, env }).chargeback(ref, evt.event).catch(e => { console.error("chargeback", e.message); return null; }) : null;
        // pen test 3: a disputed donation stops that artist's payouts too (stolen-card cash-outs)
        const tip = !done ? await makePayouts({ store, paystack, env, mail }).disputed(d).catch(e => { console.error("donation dispute", e.message); return null; }) : null;
        // Joshua, 19 Dec: the 3rd disputed donation for one artist also pauses their page (fans see "coming back soon").
        // The owner page's Restore undoes it, like any pause.
        let pausedNow = false;
        if (tip && tip.count >= DISPUTES_TO_PAUSE) try {
          const before = await store.findAccount({ id: tip.id });
          if (before && before.status !== "locked") {
            const r = await makeOwner({ store, env, plans: billing.plans, isOwner }).act(tip.id, "pause");
            pausedNow = !!r.ok;
            if (pausedNow) try { await mail.pausedForDisputes(tip.email, { name: tip.name, count: tip.count, replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }); } catch (e) { console.error("paused email", e.message); }
          }
        } catch (e) { console.error("dispute pause", e.message); }
        try {
          await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { topic: "Chargeback", email: String(d.customer?.email || tx.customer?.email || ""),
            message: [`Paystack says a payment is being disputed (${evt.event}).`, `Reference: ${ref || "unknown"}`, `Amount: ${(Number(tx.amount || d.refund_amount || 0) / 100).toFixed(2)} ${tx.currency || d.currency || ""}`,
              `What it was: ${kind}`, done ? `Merch order ${done.order}: the artist's merch payouts are frozen until you decide it on the owner page.`
                : tip ? `Donation to ${tip.artist} (${tip.page}): their payouts are STOPPED and they have been emailed. This is dispute number ${tip.count} for them.${pausedNow ? ` Because it's the ${DISPUTES_TO_PAUSE}rd, their PAGE IS PAUSED too (fans see "coming back soon"); Restore on the owner page undoes it.` : ""} ANSWER WITHIN 16 HOURS in Paystack (https://dashboard.paystack.com/#/disputes > Resolve dispute), or Paystack accepts it for you. Then open ${site}/owner and tap Resume payouts on the "Donations stopped" card.`
                : "Nothing was frozen automatically. Please answer the dispute in Paystack (Disputes) with proof before its deadline."].join("\n"), artist: done?.artist || tip?.artist || "" });
        } catch (e) { console.error("chargeback email failed", e.message); }
        return json({ ok: true, chargeback: true });
      }
      if (evt?.event === "charge.success" && evt.data?.metadata?.kind === "tip") {
        const t = await makePayouts({ store, paystack, env }).tipPaid(evt.data);
        if (t.ok && !t.duplicate && (await wantsEmail(store, evt.data.metadata.account_id, "money"))) {
          const a = await store.findAccount({ id: evt.data.metadata.account_id });
          const amount = new Intl.NumberFormat("en-NG", { style: "currency", currency: evt.data.currency, maximumFractionDigits: 0 }).format(Math.floor((Number(evt.data.metadata.gift) || evt.data.amount - Number(evt.data.fees || 0)) / 100)); // the amount the fan gave (they paid the fee on top)
          let firstCheck = false;
          try { firstCheck = !!((await store.getSetting("donation_holds")) || {})[a.id]?.newArtist; } catch {}
          try { await mail.donation(a.email, { name: a.artist_name || a.full_name, amount, fan: evt.data.metadata.fan_name, firstCheck, dashboardUrl: `${site}/dashboard` }); } catch (e) { console.error("donation email failed", e.message); }
        }
        return json({ ok: true, ...t });
      }
      if (evt?.event === "charge.success" && evt.data?.metadata?.kind === "order") {
        const r = await makeShop({ store, paystack, mail, env }).paid(evt.data);
        return json({ ok: true, ...(r.ignored && { ignored: r.ignored }), ...(r.duplicate && { duplicate: true }) });
      }
      if (evt?.event === "charge.success" && evt.data?.metadata?.kind === DOMAIN_KIND) {
        const r = await domains.paid(evt.data);
        return json({ ok: true, ...(r.ignored && { ignored: r.ignored }), ...(r.duplicate && { duplicate: true }) });
      }
      if (evt?.event === "charge.success" && evt.data?.metadata?.kind === "domain-renewal") {
        // yearly renewals we charge ourselves are handled when we charge; this is a "Pay now" after a failed one
        const r = evt.data.metadata.row ? await domains.renewalPaid(evt.data) : { ignored: "renewal handled when charged" };
        return json({ ok: true, ...(r.ignored && { ignored: r.ignored }) });
      }
      const r = await billing.handleEvent(evt);
      // A 500 tells Paystack to send the same news again a little later.
      return json({ ok: !r.retry, ...(r.ignored && { ignored: r.ignored }) }, r.retry ? 500 : 200);
    }

    if (is("POST", "/api/forgot")) {
      const fb = await readJson(request), email = cleanEmail(fb.email);
      if (!(await allowed(env, request, "forgot", email))) return tooFast();
      if (!(await notRobot(env, request, fb.botCheck, fetcher))) return robot();
      const acc = email && (await store.findAccount({ email }));
      if (acc) {
        try {
          const link = await store.createLoginLink(email);
          if (!acc.user_id && link.userId) await store.updateAccount(acc.id, { user_id: link.userId });
          await mail.reset(email, { name: acc.full_name, link: `${site}/set-password?type=${link.type}&token=${encodeURIComponent(link.tokenHash)}` });
        } catch (e) { console.error("forgot failed", e.message); }
      }
      // Same answer either way, so nobody can test which emails have accounts.
      return json({ ok: true });
    }

    // "Delete my page and account" (Settings, 18 Dec 2026, erase.js): straight away, no owner needed
    if (path === "/api/account/delete" && (request.method === "GET" || request.method === "POST")) {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please sign in." }, 401);
      if (!acc) return json({ error: "No account found for this email." }, 404);
      if (as) return json({ error: "Only the artist can delete their own page. Use Delete page on the owner page instead." }, 403);
      const erase = makeErase({ store, paystack, mail, env, isOwner });
      if (isOwner(acc, env)) return json({ error: "This is the site owner's account, so it can't be deleted." }, 403);
      if (request.method === "GET") return json({ ok: true, ...(await erase.waiting(acc)), plan: !!acc.subscription_code });
      if (String((await readJson(request)).confirm || "").trim().toUpperCase() !== "DELETE") return json({ error: "Type DELETE to confirm." }, 400);
      const r = await erase.erase(acc, { by: "artist" });
      return json(r, r.error ? 409 : 200);
    }

    if (is("GET", "/api/me")) {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please sign in." }, 401);
      if (!acc) return json({ error: "No plan found for this email." }, 404);
      // Terms of Service: has this artist agreed to the current version? (the dashboard asks if not; never when the owner views as them)
      const terms = as ? null : (termsAtSignup(env) ? await makeTerms({ store }).status(acc) : null);
      // the owner paused this page (not a missed payment): show why and how to appeal, never a pay button
      let held = null;
      if (acc.status === "locked") { try { const op = (await store.getSetting("owner_paused")) || {}; if (op[acc.id]) held = { why: op[acc.id].why || "other", at: op[acc.id].at || null }; } catch {} }
      // "check payments first": a new artist's first payout waits for the owner's one-time check
      let payoutCheck = false;
      try { const dh = (await store.getSetting("donation_holds")) || {}; payoutCheck = !!dh[acc.id]?.newArtist && !dh[acc.id]?.refundedAt; } catch {}
      return json({ ...accountSummary(acc, env), terms, ...(held && { heldByUs: held }), ...(payoutCheck && { payoutCheck: true }), needsPassword: user.user_metadata?.needs_password === true, ...(isOwner(acc, env) && { owner: true }),
        ...(as && { viewAs: { id: acc.id, name: acc.artist_name || acc.spotify_name || acc.slug || "" }, needsPassword: false }) });
    }

    // "I agree to the new terms" in the dashboard (dashboard/loader.js). Not while the owner is viewing as the artist.
    if (is("POST", "/api/terms/accept")) {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please sign in." }, 401);
      if (!acc) return json({ error: "No plan found for this email." }, 404);
      if (as) return json({ error: "Only the artist can agree to the terms." }, 403);
      const b = await readJson(request);
      if (String(b.version || "") !== TERMS.version) return json({ error: "These terms have changed. Please refresh the page.", stale: true }, 409);
      const r = await makeTerms({ store }).accept({ email: acc.email, accountId: acc.id, place: "dashboard", request });
      return json(r, r.error ? 500 : 200);
    }

    if (is("POST", "/api/onboarding")) {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please sign in." }, 401);
      if (!acc) return json({ error: "No plan found for this email." }, 404);
      const r = await firstPage(env, store, acc, await readJson(request), fetcher);
      if (r.error) return json(r, 400);
      return json({ ...accountSummary(r.account, env), pageUrl: pageUrlFor(r.account.slug, env, url.origin), filled: r.filled });
    }

    // Change their page address ("Your page link" in the beta sign-up, and Settings > Your web address any time,
    // Joshua 18 Dec). If the page has been live, the old address sends fans to the new one for 90 days (worker/moved.js).
    if (is("POST", "/api/page-name")) {
      if (!(await allowed(env, request, "page-name"))) return tooFast();
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please sign in." }, 401);
      if (!acc) return json({ error: "No plan found for this email." }, 404);
      const want = String((await readJson(request)).name || "").slice(0, 60);
      const slug = slugify(want);
      const link = (s, moved) => ({ slug: s, pageUrl: pageUrlFor(s, env, url.origin), liveUrl: acc.custom_domain ? `https://${acc.custom_domain}` : pageUrlFor(s, env, url.origin), moved: moved || null });
      if (slug === acc.slug) return json(link(slug, await movedFrom(store, acc.id)));
      if (!want.trim() || slug.length < 2 || (slug === "artist" && !/artist/i.test(want))) return json({ error: "Please type a name for your link: letters, numbers and dashes." }, 400);
      const taken = { error: "Someone has that one. Try another.", taken: true };
      if (await slugTaken(store, env, slug, acc.id)) return json(taken, 400);
      try { await store.updateAccount(acc.id, { slug }); } catch { return json(taken, 400); } // someone took it a moment ago
      const live = !!(await store.getPage(acc.id))?.live;
      let until = null;
      try { until = await rememberMove(store, { accId: acc.id, from: acc.slug, to: slug, live }); }
      catch (e) { console.error("could not keep the old address forwarding", acc.slug, e.message); }
      return json(link(slug, until ? { slug: acc.slug, until } : null));
    }

    // A Spotify photo passed through our own address, so the dashboard can read its pixels (for the cut-out
    // and the photo colours). Only Spotify's image hosts, only images, at most 5 MB.
    if (is("GET", "/api/img")) {
      if (!(await allowed(env, request, "img"))) return tooFast(); // pen test 3
      let u; try { u = new URL(url.searchParams.get("u") || ""); } catch { return json({ error: "Bad address" }, 400); }
      if (u.protocol !== "https:" || !/^(i\.scdn\.co|mosaic\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com)$/.test(u.hostname)) return json({ error: "Not allowed" }, 400);
      const r = await fetcher(u.toString());
      const type = (r.headers.get("Content-Type") || "").split(";")[0];
      if (!r.ok || !type.startsWith("image/")) return json({ error: "Not found" }, 404);
      const body = await r.arrayBuffer();
      if (body.byteLength > 5 * 1024 * 1024) return json({ error: "Too big" }, 413);
      return new Response(body, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
    }

    // the same look-up as "Add a song", without signing in, to check it on the live system: /api/song-check?link=...&artist=...
    if (is("GET", "/api/song-check")) {
      if (!(await allowed(env, request, "song"))) return tooFast();
      const songs = makeSongs(env, fetcher, makeSpotify(env, fetcher));
      const r = await songs.add(url.searchParams.get("link") || "", { artistName: (url.searchParams.get("artist") || "").slice(0, 80), appleArtist: url.searchParams.get("apple") || "" });
      return json({ ...r, log: songs.log }, 200, { "Cache-Control": "public, max-age=600" });
    }
    if (is("GET", "/api/spotify")) {
      if (url.searchParams.get("links") === "1" && !(await allowed(env, request, "song"))) return tooFast(); // pen test 3: the many-look-ups version
      const ref = parseSpotifyLink(url.searchParams.get("link"));
      if (!ref) return json({ error: "That doesn't look like a Spotify link." }, 400);
      let found = await makeSpotify(env, fetcher).lookup(ref);
      if (!found) return json({ ref, found: null });
      // ?links=1 also shows what Apple Music and Deezer have for this artist (used to check the look-up on the live system)
      const more = url.searchParams.get("links") === "1";
      if (more) found = await withOtherLinks(found, fetcher, { appleArtist: url.searchParams.get("apple") || "" });
      return json({ ref, found: { kind: found.kind, name: found.name, image: found.image, genres: found.genres, releases: (found.releases || []).slice(0, more ? 12 : 6), ...(more && { otherArtist: found.otherArtist, lookupLog: found.lookupLog }) } }, 200, { "Cache-Control": "public, max-age=3600" });
    }

    // --- bookings ---
    if (is("POST", "/api/booking")) {
      const b = await readJson(request);
      if (b["bot-field"] || b.company) return json({ ok: true });
      if (!(await allowed(env, request, "booking"))) return tooFast();
      if (!(await notRobot(env, request, b.botCheck, fetcher))) return robot();
      const { acc } = await accountBySlug(store, url.searchParams.get("slug") || "");
      if (!acc || acc.status === "locked") return json({ error: "This page isn't taking messages right now." }, 404);
      const t = v => String(v ?? "").trim();
      const row = { account_id: acc.id, kind: t(b.kind).slice(0, 30) || "Booking", name: t(b.name).slice(0, 100), email: cleanEmail(b.email).slice(0, 200),
        event_date: t(b.date).slice(0, 40), venue: t(b.venue).slice(0, 160), message: t(b.message).slice(0, 4000), status: "New" };
      if (!row.name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.email) || !row.message) return json({ error: "Please fill in your name, email and message." }, 400);
      // a simple guard against floods: at most 30 messages a day per artist
      if ((await store.countRecentBookings(acc.id, new Date(Date.now() - 86400000).toISOString())) >= 30) return json({ error: "Too many messages today. Please try again tomorrow." }, 429);
      await store.addBooking(row);
      const page = await store.getPage(acc.id);
      const to = cleanEmail(page?.live?.contact?.email) || acc.email;
      if (await wantsEmail(store, acc.id, "booking")) try { await mail.booking(to, { name: acc.artist_name || acc.full_name, from: row.name, email: row.email, kind: row.kind, date: row.event_date, venue: row.venue, message: row.message, dashboardUrl: `${site}/dashboard` }); }
      catch (e) { console.error("booking email failed", e.message); }
      return json({ ok: true });
    }
    // --- registrations for free events (Tours/Events): saved with bookings as kind "Registration", venue = the event's id ---
    if (is("POST", "/api/events/register")) {
      const b = await readJson(request);
      if (b["bot-field"] || b.company) return json({ ok: true });
      if (!(await allowed(env, request, "register", cleanEmail(b.email)))) return tooFast();
      if (!(await notRobot(env, request, b.botCheck, fetcher))) return robot();
      const { acc } = await accountBySlug(store, url.searchParams.get("slug") || "");
      if (!acc || acc.status === "locked") return json({ error: "This page isn't taking registrations right now." }, 404);
      const page = await store.getPage(acc.id);
      const id = String(url.searchParams.get("event") || "");
      const row = [...(page?.live?.events || []), ...(page?.live?.shows || [])].find(r => Array.isArray(r) && r[8] && r[8].id && r[8].id === id);
      const ev = row?.[8];
      if (!ev || ev.paid !== false || !ev.reg) return json({ error: "This event isn't taking registrations." }, 404);
      const name = String(b.name ?? "").trim().slice(0, 100), email = cleanEmail(b.email).slice(0, 200);
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "Please add your name and a valid email address." }, 400);
      if (await store.findRegistration(acc.id, id, email)) return json({ ok: true, already: true });
      const dayAgo = new Date(Date.now() - 86400000).toISOString();
      if ((await store.countRecentBookings(acc.id, dayAgo, "Registration")) >= 1000) return json({ error: "Too many registrations today. Please try again tomorrow." }, 429);
      // pen test 3: at most 5 "You're registered" emails a day to one address, across every artist (no spamming someone's inbox)
      try { if ((await store.countRegistrationsTo(email, dayAgo)) >= 5) return json({ error: "Too many registrations today. Please try again tomorrow." }, 429); } catch (e) { console.error("registration count", e.message); }
      // pen test 2: the event name goes into an email to whatever address was typed, so no web links in it and kept short
      const title = (String(ev.name || row[3] || "").replace(/(https?:\/\/|www\.)\S*|\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\b\S*|[<>]/gi, "").replace(/\s+/g, " ").trim().slice(0, 80)) || "the event";
      await store.addBooking({ account_id: acc.id, kind: "Registration", name, email, event_date: String(row[7] || "").slice(0, 40), venue: id, message: title.slice(0, 200), status: "New" });
      // pen test 3: every bit of the artist's text that goes into this email loses web links too (not just the event name),
      // so a page can't be used to send "your account is locked, log in at ..." emails to strangers
      const plain = (v, n) => String(v || "").replace(/(https?:\/\/|www\.)\S*|\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\b\S*|[<>]/gi, "").replace(/\s+/g, " ").trim().slice(0, n);
      const artist = plain(acc.artist_name || acc.full_name, 60) || "the artist";
      const date = row[7] ? new Date(row[7] + "T12:00:00Z") : null;
      const when = [date && !isNaN(date) ? date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "", plain(ev.time, 20) ? `starts ${plain(ev.time, 20)}` : ""].filter(Boolean).join(", ");
      const where = [plain(row[4], 80), plain(row[3], 60)].filter(Boolean).join(", ");
      try { await mail.registered(email, { artist, event: title, when, where, pageUrl: pageUrlFor(acc.slug, env, site) }); } catch (e) { console.error("registration email failed", e.message); }
      if (await wantsEmail(store, acc.id, "booking")) try {
        const count = (await store.listBookings(acc.id)).filter(r => r.kind === "Registration" && r.venue === id).length;
        await mail.registration(cleanEmail(page?.live?.contact?.email) || acc.email, { name: artist, from: name, email, event: title, count, dashboardUrl: `${site}/dashboard` });
      } catch (e) { console.error("registration email failed", e.message); }
      return json({ ok: true });
    }

    if (is("GET", "/api/bookings") || is("POST", "/api/bookings/status")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      if (request.method === "POST") {
        const b = await readJson(request);
        if (!["New", "Replied"].includes(b.status)) return json({ error: "Unknown status" }, 400);
        await store.updateBooking(acc.id, String(b.id || ""), { status: b.status });
        return json({ ok: true });
      }
      const rows = (await store.listBookings(acc.id)).map(r => ({ id: r.id, kind: r.kind, name: r.name, email: r.email, date: r.event_date, venue: r.venue, message: r.message, status: r.status, when: r.created_at }));
      return json({ count: rows.length, bookings: rows });
    }
    if (is("GET", "/api/page/template")) {
      if (!env.PAGE_TEMPLATE) return new Response("No template", { status: 404 });
      return new Response(env.PAGE_TEMPLATE, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" } });
    }

    // --- the signed-in artist's page ---
    if (path === "/api/page" || path.startsWith("/api/page/")) {
      const { user, acc } = await signedIn(request, store);
      if (!user) return json({ error: "Please sign in." }, 401);
      if (!acc || !acc.slug) return json({ error: "Finish setting up first." }, 404);
      const page = await store.getPage(acc.id);
      const pageUrl = pageUrlFor(acc.slug, env, url.origin);
      // Terms v2: once the new terms start, artists who haven't agreed (old artists, beta testers) must tap
      // "I agree" before saving or publishing again. Fans still see the page; the owner viewing as them isn't blocked.
      if ((is("PUT", "/api/page") || is("POST", "/api/page/publish")) && !as) {
        const t = (termsAtSignup(env) ? await makeTerms({ store }).status(acc) : null);
        if (t && t.mustNow && !t.agreed) return json({ error: "Please agree to the updated Terms of Service first. Refresh the page to see them.", terms: true }, 403);
      }
      if (is("GET", "/api/page")) {
        return json({ slug: acc.slug, pageUrl, liveUrl: acc.custom_domain ? `https://${acc.custom_domain}` : pageUrl, moved: await movedFrom(store, acc.id), locked: acc.status === "locked", draft: page?.draft || null, live: page?.live || null, publishedAt: page?.published_at || null, updatedAt: page?.updated_at || null,
          unpublished: !!page && JSON.stringify(page.draft) !== JSON.stringify(page.live) });
      }
      if (is("PUT", "/api/page")) {
        const r = checkDraft((await readJson(request)).draft, { slug: acc.slug });
        if (r.error) return json(r, 400);
        const saved = await store.savePage(acc.id, { draft: r.site });
        return json({ ok: true, updatedAt: saved?.updated_at, unpublished: JSON.stringify(r.site) !== JSON.stringify(page?.live) });
      }
      if (is("POST", "/api/page/publish")) {
        if (!page?.draft) return json({ error: "There's nothing to publish yet." }, 400);
        // draft goes along too: the database checks the row as a new one before updating it, and draft can't be empty
        const saved = await store.savePage(acc.id, { draft: page.draft, live: page.draft, published_at: new Date().toISOString() });
        // pen test 2: artists paid at their own PayPal/Stripe links get an email whenever those links change, like a bank
        // change, so someone using their login can't quietly send fans' money elsewhere
        const links = s => (Array.isArray(s?.shop?.products) ? s.shop.products : []).map(p => String(p?.link || "")).filter(Boolean);
        const before = links(page.live), after = links(page.draft);
        if (page.draft?.shop?.mode === "links" && after.some(l => !before.includes(l)))
          try { await mail.payLinksChanged(acc.email, { name: acc.full_name || acc.artist_name, links: [...new Set(after)], dashboardUrl: `${site}/dashboard` }); } catch (e) { console.error("pay links email failed", e.message); }
        // a copy for History on the owner's page, so an earlier version can be put back (17 Dec 2026)
        await keepVersion(store, acc.id, page.draft, { byOwner: !!as });
        // paused (not paid): saved as the live version, but fans keep seeing "coming back soon" until they pay (14 Dec)
        return json({ ok: true, pageUrl, publishedAt: saved?.published_at, ...(acc.status === "locked" && { paused: true }) });
      }
      // "Add a song" in Music links: a link to one song from any app; finds it on the other apps (Joshua, 14 Dec)
      if (is("POST", "/api/page/song")) {
        if (!(await allowed(env, request, "song"))) return tooFast();
        const b = await readJson(request);
        const r = await makeSongs(env, fetcher, makeSpotify(env, fetcher)).add(b.link, { artistName: String(b.artist || page?.draft?.name || acc.artist_name || "").slice(0, 80), typedTitle: b.title || "", appleArtist: String(b.apple || page?.draft?.artistPage || "") });
        return json(r, r.error ? 400 : 200);
      }
      if (is("POST", "/api/page/spotify")) {
        if (!page?.draft) return json({ error: "Finish setting up first." }, 400);
        const found = acc.spotify_url ? await withOtherLinks(await makeSpotify(env, fetcher).lookup(acc.spotify_url), fetcher, { appleArtist: page.draft.artistPage }) : null;
        if (!found) return json({ error: acc.spotify_url ? "Spotify didn't answer just now. Please try again in a minute." : "Add your Spotify link first (Music links)." }, 502);
        const draft = { ...page.draft, discography: releasesFromSpotify(found, page.draft.discography) };
        // the Apple Music artist link (Music links), only if the artist hasn't put one in
        if (!draft.artistPage && found.otherArtist?.["Apple Music"]) draft.artistPage = found.otherArtist["Apple Music"];
        if (draft.discography.length) draft.sections = { ...(draft.sections || {}), listen: true };
        await store.savePage(acc.id, { draft });
        return json({ ok: true, draft, count: draft.discography.length });
      }
      if (is("GET", "/api/page/preview")) {
        if (!page?.draft || !env.PAGE_TEMPLATE) return new Response("Nothing to preview yet.", { status: 404 });
        return pageResponse(renderPage(env.PAGE_TEMPLATE, page.draft, { slug: acc.slug, pageUrl, donations: !!acc.payout_subaccount, payoutHeld: await payoutHeldFor(store, acc), ...(await shopOpts(env, store, acc, page.draft, fetcher)), storeOpen: true }), { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
      }
    }

    // --- photos ---
    if (is("POST", "/api/photos")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      if (!env.PHOTOS) return json({ error: "Photo uploads aren't switched on yet." }, 503);
      const type = (request.headers.get("Content-Type") || "").split(";")[0].trim();
      if (!PHOTO_TYPES[type]) return json({ error: "Please choose a JPG, PNG or WebP photo." }, 400);
      const body = await request.arrayBuffer();
      if (body.byteLength > MAX_PHOTO_BYTES) return json({ error: "That photo is too big. Please choose a smaller one." }, 413);
      if (body.byteLength < 100) return json({ error: "That photo looks empty." }, 400);
      const mine = await store.listPhotos(acc.id);
      if (mine.length >= MAX_PHOTOS || mine.reduce((t, p) => t + p.bytes, 0) + body.byteLength > MAX_PHOTO_TOTAL)
        return json({ error: "You've reached the photo limit. Remove some old photos first." }, 413);
      const key = await putPhoto(env, store, acc.id, body, type);
      return json({ key, url: `/media/${key}` });
    }
    if (is("DELETE", "/api/photos")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const key = url.searchParams.get("key") || "";
      if (!key.startsWith(`a/${acc.id}/`)) return json({ error: "Not your photo." }, 403);
      if (await store.removePhoto(acc.id, key)) await env.PHOTOS?.delete(key);
      return json({ ok: true });
    }

    // --- the "Confirm your new bank" link from the email (no sign-in needed: having the email is the proof) ---
    // A fan leaves an artist's mailing list from the link in the artist's emails. Opening only asks; the button removes
    // (email apps that open links by themselves can't take anyone off a list).
    if (path === "/leave" && (request.method === "GET" || request.method === "POST")) {
      const form = request.method === "POST" ? await request.formData().catch(() => null) : null;
      const id = String((form ? form.get("f") : url.searchParams.get("f")) || ""), key = String((form ? form.get("k") : url.searchParams.get("k")) || "");
      if (!form) return bankPage("Leave this mailing list?", ["You won't get any more emails from this artist through myartist.page."], null, null, 200,
        `<form method="post" action="/leave"><input type="hidden" name="f" value="${escHtml(id)}"><input type="hidden" name="k" value="${escHtml(key)}"><button type="submit">Yes, take me off</button></form>`);
      if (!(await allowed(env, request, "join"))) return tooFast();
      const gone = await store.leaveList(id, key).catch(() => false);
      return bankPage(gone ? "You're off the list" : "You're not on this list", [gone ? "We've removed your email from this artist's mailing list. The artist can't add you back without you joining again." : "This link was already used, or the list no longer exists. Either way, you won't get emails from this list."]);
    }
    if (path === "/bank-change" && (request.method === "GET" || request.method === "POST")) {
      const form = request.method === "POST" ? await request.formData().catch(() => null) : null;
      const code = form ? String(form.get("t") || "") : url.searchParams.get("t") || "";
      const c = await openBankChange(env, code);
      const acc = c && (await store.findAccount({ id: c.a }));
      const stale = acc && (acc.payout_account_last4 || "") !== c.cur;
      if (!c || !acc || !acc.payout_subaccount || stale) return bankPage("This link has expired", [stale ? "Your bank was already changed since this email was sent." : `Links to change your bank work once, for ${BANK_LINK_HOURS} hours.`, "Nothing was changed. To try again, open your dashboard: Income, then Donations."], `${site}/dashboard`, "Open your dashboard", 410);
      const to = `${c.b || "Bank"} · ${c.name} · ending ${c.n.slice(-4)}`;
      // Opening the link only shows the change; the button makes it (email apps that open links by themselves can't change anything)
      if (!form) return bankPage("Change your bank?", [`Your payouts will move from the account ending ${acc.payout_account_last4 || "****"} to:`, to],
        null, null, 200, `<form method="post" action="/bank-change"><input type="hidden" name="t" value="${escHtml(code)}"><button type="submit">Yes, change my bank</button></form>
        <p class="small">Didn't ask for this? Don't tap the button. Someone may have your login: set a new password on the <a href="${escHtml(site)}/login">log-in page</a> (Forgot password) and reply to our email.</p>`);
      const r = await makePayouts({ store, paystack, env }).save(acc, { bankCode: c.c, bankName: c.b, accountNumber: c.n, schedule: c.s });
      if (r.error) return bankPage("That didn't work", [r.error, "Nothing was changed. Please try again from your dashboard."], `${site}/dashboard`, "Open your dashboard", 400);
      try { await mail.bankChanged(acc.email, { name: acc.full_name || acc.artist_name, bank: r.bank, accountName: r.accountName, last4: r.last4, first: false, oldLast4: c.cur, dashboardUrl: `${site}/dashboard` }); }
      catch (e) { console.error("bank email failed", e.message); }
      return bankPage("Bank changed", ["From now on your payouts go to:", to], `${site}/dashboard`, "Open your dashboard");
    }

    // --- donations and payouts ---
    if (path.startsWith("/api/payout")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const payouts = makePayouts({ store, paystack, env, isOwner });
      if (is("GET", "/api/payout/banks")) return json({ banks: await payouts.banks() }, 200, { "Cache-Control": "private, max-age=86400" });
      if (is("POST", "/api/payout/check")) { if (!(await allowed(env, request, "bank"))) return tooFast(); const r = await payouts.check(await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("GET", "/api/payout")) return json(payoutSummary(acc));
      if (is("POST", "/api/payout")) {
        const b = await readJson(request);
        // Moving payouts to a DIFFERENT bank only happens once the artist taps the link we email them
        // (to the email they paid with), so someone else using their login can't send their money elsewhere.
        if (b.accountNumber && acc.payout_subaccount) {
          if (!(await allowed(env, request, "bank"))) return tooFast();
          const c = await payouts.check(b);
          if (c.error) return json(c, 400);
          // pen test 2: the bank's name comes from Paystack's list, not from the browser (someone with the login could
          // write "GTBank (no change)" and make the confirmation email look harmless)
          const real = await payouts.banks().then(l => l.find(x => String(x.code) === String(b.bankCode))?.name).catch(() => null);
          b.bankName = real || "Bank code " + String(b.bankCode).slice(0, 10);
          const code = await sealBankChange(env, { a: acc.id, c: String(b.bankCode), b: String(b.bankName || "").slice(0, 80), n: String(b.accountNumber), s: "weekly", name: c.accountName, cur: acc.payout_account_last4 || "" });
          try {
            await mail.confirmBank(acc.email, { name: acc.full_name || acc.artist_name, bank: b.bankName, accountName: c.accountName, last4: String(b.accountNumber).slice(-4), oldLast4: acc.payout_account_last4, hours: BANK_LINK_HOURS, url: `${site}/bank-change?t=${code}` });
          } catch (e) { console.error("bank change email failed", e.message); return json({ error: "We couldn't send the confirmation email. Please try again in a minute." }, 502); }
          return json({ pending: true, accountName: c.accountName, sentTo: hideEmail(acc.email) });
        }
        const first = !acc.payout_subaccount;
        const r = await payouts.save(acc, b);
        if (!r.error && first && b.accountNumber) {
          try { await mail.bankChanged(acc.email, { name: acc.full_name || acc.artist_name, bank: r.bank, accountName: r.accountName, last4: r.last4, first: true, checking: String(env.PAYOUT_CHECK ?? "on").toLowerCase() !== "off" && !isOwner(acc, env), dashboardUrl: `${site}/dashboard` }); }
          catch (e) { console.error("bank email failed", e.message); }
        }
        return json(r, r.error ? 400 : 200);
      }
    }
    // Donations can also start from an artist's page hosted elsewhere (Hannah's Netlify page), listed in TIP_ORIGINS.
    // Those pages get CORS headers, and the fan comes back to that page after paying.
    if (path === "/api/tip" && request.method === "OPTIONS") {
      const cors = tipCors(request, env);
      return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });
    }
    if (is("POST", "/api/tip")) {
      if (!(await allowed(env, request, "tip"))) return json({ error: "That's a lot of tries in a short time. Please wait a minute and try again." }, 429, tipCors(request, env) || {});
      const { acc } = await accountBySlug(store, url.searchParams.get("slug") || "");
      const b = await readJson(request);
      const cors = tipCors(request, env);
      const back = cors ? `${cors["Access-Control-Allow-Origin"]}/?thanks=1#support` : `${pageUrlFor(acc?.slug || "", env, url.origin)}?thanks=1#support`;
      const r = await makePayouts({ store, paystack, env }).startTip(acc, { ...b, returnUrl: back });
      return json(r, r.error ? 400 : 200, cors || {});
    }
    // --- merch orders: fans (by the artist's web name) ---
    if (path === "/api/order" || path.startsWith("/api/order/")) {
      const { acc } = await accountBySlug(store, url.searchParams.get("slug") || "");
      // a paused page takes no new orders or payments, but fans who already paid can still track and report (pen test, 18 Dec)
      if (!acc || (acc.status === "locked" && (is("POST", "/api/order") || is("POST", "/api/order/pay")))) return json({ error: "This store isn't taking orders right now." }, 404);
      const shop = makeShop({ store, paystack, mail, env }), pageUrl = pageUrlFor(acc.slug, env, url.origin);
      // pen test 3: order numbers + emails can't be guessed at speed (track, cancel, report, got, late, said-paid)
      if (/^\/api\/order\/(track|said-paid|cancel|got|report|late)$/.test(path) && !(await allowed(env, request, "order-fan"))) return tooFast();
      if (is("POST", "/api/order")) {
        if (!(await allowed(env, request, "order"))) return tooFast();
        if (String(env.MERCH_CHECKOUT || "").toLowerCase() === "off") return json({ error: "This store isn't taking orders right now." }, 404);
        const page = await store.getPage(acc.id);
        const r = await shop.request(acc, page?.live, await readJson(request), { pageUrl });
        return json(r, r.error ? 400 : 200);
      }
      if (is("GET", "/api/order/view")) { const r = await shop.view(acc, url.searchParams.get("id"), url.searchParams.get("key")); return json(r, r.error ? 404 : 200); }
      if (is("POST", "/api/order/pay")) {
        if (!(await allowed(env, request, "order"))) return tooFast();
        const r = await shop.pay(acc, await readJson(request), { pageUrl });
        return json(r, r.error ? 400 : 200);
      }
      if (is("POST", "/api/order/said-paid")) { const r = await shop.saidPaid(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/order/cancel")) { const r = await shop.cancel(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("GET", "/api/order/status")) return json(await shop.status(acc, url.searchParams.get("reference")));
      if (is("GET", "/api/order/track")) {
        const o = await shop.find(acc, url.searchParams.get("id"), url.searchParams.get("email"), url.searchParams.get("key"));
        // order number + email: open the fan's calm order page (same screen as the email link), not a second tracker (Joshua, 18 Dec)
        if (o && !url.searchParams.get("key") && o.fan_key) return json({ open: { id: o.id, key: o.fan_key } });
        if (o) return json({ order: trackView(o) });
        // not paid yet: the order number + email open their order page instead (the Pay button is there once accepted)
        const open = !url.searchParams.get("key") && await shop.findOpen(acc, url.searchParams.get("id"), url.searchParams.get("email"));
        return open ? json({ open }) : json({ error: "We couldn't find that order. Check the number and the email you ordered with." }, 404);
      }
      // the fan adds photos to a problem report (damaged or wrong item): uploaded from their phone, shrunk first
      if (is("POST", "/api/order/photo")) {
        if (!(await allowed(env, request, "order"))) return tooFast();
        if (!env.PHOTOS) return json({ error: "Photo uploads aren't switched on yet. Please reply to our email with your photos." }, 503);
        const o = await shop.find(acc, url.searchParams.get("id"), url.searchParams.get("email"), url.searchParams.get("key"));
        if (!o) return json({ error: "We couldn't find that order." }, 404);
        if ((o.fan_photos || []).length >= 6) return json({ error: "You can add up to 6 photos." }, 400);
        const type = (request.headers.get("Content-Type") || "").split(";")[0].trim();
        if (!PHOTO_TYPES[type]) return json({ error: "Please choose a JPG, PNG or WebP photo." }, 400);
        const body = await request.arrayBuffer();
        if (body.byteLength > MAX_PHOTO_BYTES) return json({ error: "That photo is too big. Please choose a smaller one." }, 413);
        if (body.byteLength < 100) return json({ error: "That photo looks empty." }, 400);
        const url2 = await putOrderPhoto(env, acc.id, body, type);
        await store.updateOrder(o.id, { fan_photos: [...(o.fan_photos || []), url2] });
        return json({ ok: true, url: url2 });
      }
      if (is("POST", "/api/order/got")) { const b = await readJson(request); const r = await shop.got(acc, b.id, b.email, b.key); return json(r, r.error ? 404 : 200); }
      if (is("POST", "/api/order/report")) { const r = await shop.report(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      // not sent on the promised day: the fan cancels and gets their money back from the artist (18 Dec)
      if (is("POST", "/api/order/late")) { const b = await readJson(request); const r = await shop.late(acc, b); return json(r, r.error ? 400 : 200); }
    }
    // --- merch orders: the signed-in artist ---
    if (path === "/api/orders" || path.startsWith("/api/orders/")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const shop = makeShop({ store, paystack, mail, env });
      if (is("GET", "/api/orders")) return json({ orders: await shop.list(acc) });
      if (is("POST", "/api/orders/ship")) { const r = await shop.ship(acc, await readJson(request), { pageUrl: pageUrlFor(acc.slug, env, url.origin) }); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/orders/answer")) { const r = await shop.answer(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/orders/accept")) { const r = await shop.accept(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/orders/decline")) { const r = await shop.decline(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/orders/paid")) { const r = await shop.markPaid(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/orders/collected")) { const r = await shop.collected(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("GET", "/api/orders/store")) return json({ store: acc.store_status || "", frozen: !!acc.merch_frozen, weekly: !!acc.merch_subaccount, reason: acc.store_reason || "",
        apply: acc.store_apply || null, bank: acc.payout_account_name || "", record: recordOf(await store.listOrders(acc.id)) });
      // the one-time store check form; a product the artist SAVED counts, even before they Publish (Joshua, 19 Dec)
      if (is("POST", "/api/orders/ways")) { const r = await shop.setWays(acc, await readJson(request)); return json(r, r.error ? 400 : 200); }
      if (is("POST", "/api/orders/store")) { const pg = await store.getPage(acc.id); const r = await shop.apply(acc, pg?.live, await readJson(request), pg?.draft); return json(r, r.error ? 400 : 200); }
    }
    if (is("GET", "/api/earnings")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const rows = (await store.listEarnings(acc.id)).map(e => ({ reference: e.reference, kind: e.kind, amount: e.amount, fee: e.fee, net: e.net, currency: e.currency, fan: e.fan_name || e.fan_email, paidAt: e.paid_at }));
      if (url.searchParams.get("format") === "csv") {
        const q = v => `"${(typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" : "")}${String(v ?? "").replace(/"/g, '""')}"`; // a leading = + - @ would run as a formula in Excel (pen test, 18 Dec)
        const csv = ["Date,Type,From,Paid,Paystack fee,You receive,Currency,Reference", ...rows.map(e => [e.paidAt, e.kind, e.fan, e.amount / 100, e.fee / 100, e.net / 100, e.currency, e.reference].map(q).join(","))].join("\r\n");
        return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${acc.slug || "my"}-earnings.csv"`, "Cache-Control": "no-store" } });
      }
      const total = rows.reduce((t, e) => t + e.net, 0);
      return json({ total, currency: rows[0]?.currency || "NGN", count: rows.length, earnings: rows, payout: payoutSummary(acc) });
    }

    // --- mailing list ---
    if (is("POST", "/api/fans/join")) {
      const b = await readJson(request);
      if (b.company || b["bot-field"]) return json({ ok: true }); // the hidden box only robots fill in
      if (!(await allowed(env, request, "join", cleanEmail(b.email)))) return tooFast();
      if (!(await notRobot(env, request, b.botCheck, fetcher))) return robot();
      const email = cleanEmail(b.email);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) return json({ error: "Please check your email address." }, 400);
      const { acc } = await accountBySlug(store, url.searchParams.get("slug") || "");
      if (!acc || acc.status === "locked") return json({ error: "This page isn't taking sign-ups right now." }, 404);
      // Terms v2 round 2: only with the tick, and we keep what they agreed to (UK PECR / US CAN-SPAM / NDPA)
      if (b.consent !== true) return json({ error: "Tick the box to agree, then press Join." }, 400);
      const name = acc.artist_name || acc.spotify_name || acc.full_name || "this artist";
      const added = await store.addFan({ account_id: acc.id, email, source: String(b.page || "page").slice(0, 40),
        consent: { text: `I agree to receive emails from ${name}. Unsubscribe anytime.`, page: acc.slug || "", at: new Date().toISOString() },
        leave_key: [...crypto.getRandomValues(new Uint8Array(24))].map(x => "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 56]).join("") });
      return json({ ok: true, already: !added });
    }
    if (is("GET", "/api/fans")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const leave = f => f.leave_key ? `${site}/leave?f=${f.id}&k=${f.leave_key}` : "";
      const fans = (await store.listFans(acc.id)).map(f => ({ id: f.id, email: f.email, joined: f.created_at, source: f.source, leaveLink: leave(f) }));
      if (url.searchParams.get("format") === "csv") {
        const q = v => `"${(typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? "'" : "")}${String(v ?? "").replace(/"/g, '""')}"`; // a leading = + - @ would run as a formula in Excel (pen test, 18 Dec)
        // each fan's own "Leave this list" link: put it in every email you send them (Terms section 11)
        const csv = ["Email,Joined,Where,Unsubscribe link", ...fans.map(f => [f.email, f.joined, f.source, f.leaveLink].map(q).join(","))].join("\r\n");
        return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${acc.slug || "mailing"}-list.csv"`, "Cache-Control": "no-store" } });
      }
      return json({ count: fans.length, fans });
    }
    if (is("DELETE", "/api/fans")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      await store.removeFan(acc.id, url.searchParams.get("id") || "");
      return json({ ok: true });
    }

    if (is("POST", "/api/support")) {
      if (!(await allowed(env, request, "support"))) return tooFast(); // pen test 2: one login could flood the support inbox
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const b = await readJson(request);
      const message = String(b.message || "").trim().slice(0, 5000);
      if (!message) return json({ error: "Please tell us what happened." }, 400);
      try {
        await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: acc.artist_name || acc.spotify_name || acc.full_name, email: acc.email,
          page: acc.slug ? pageUrlFor(acc.slug, env, url.origin) : "", topic: String(b.topic || "Question").slice(0, 80), message });
      } catch (e) { console.error("support email failed", e.message); return json({ error: "Your message didn't send. Please try again, or email us." }, 502); }
      return json({ ok: true });
    }

    if (is("POST", "/api/billing/card")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      if (!acc.subscription_code) return json({ url: accountSummary(acc, env).payUrl });
      return json({ url: await paystack.manageLink(acc.subscription_code) });
    }

    if (is("POST", "/api/billing/cancel") || is("POST", "/api/billing/restart")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const r = path.endsWith("cancel") ? await billing.cancelPlan(acc) : await billing.restartPlan(acc);
      if (r.error) return json({ error: r.error }, 400);
      return json({ ...(r.account && { me: accountSummary(r.account, env) }), ...(r.url && { url: r.url }) });
    }

    if (path === "/api/domains" || path.startsWith("/api/domains/")) {
      const { user, acc } = await signedIn(request, store);
      if (!user || !acc) return json({ error: "Please sign in." }, 401);
      const body = request.method === "POST" ? await readJson(request) : {};
      const off = () => json({ error: "Buying a domain here isn't switched on yet. Tap Ask for it and we'll do it for you." }, 400);
      const send = r => json(r, r.error ? 400 : 200);
      if (is("GET", "/api/domains")) return json(await domains.status(acc));
      if (is("POST", "/api/domains/confirm")) return json(await domains.confirm(acc, body.reference));
      if (!domains.settings.on) return off();
      if (acc.status === "locked") return json({ error: "Your plan is paused. Renew it first, then you can get a domain." }, 402);
      if (is("GET", "/api/domains/search")) return send(await domains.search(acc, url.searchParams.get("q")));
      if (is("POST", "/api/domains/buy")) return send(await domains.checkout(acc, body.domain));
      if (is("POST", "/api/domains/renew")) return send(await domains.setRenew(acc, body.on === true));
      if (is("POST", "/api/domains/pay-renewal")) return send(await domains.renewCheckout(acc));
    }

    if (is("GET", "/api/site-status")) {
      const { acc } = await accountBySlug(store, url.searchParams.get("slug") || "");
      if (!acc) return json({ live: false, reason: "not found" }, 404);
      return json({ live: acc.status !== "locked", name: acc.artist_name || acc.spotify_name || "" }, 200, { "Cache-Control": "public, max-age=60" });
    }

    if (path.startsWith("/api/")) return json({ error: "Not found" }, 404);

    if (request.method === "GET" && url.pathname.startsWith("/media/")) return servePhoto(env, url.pathname.slice(7));

    // An artist's page: name.ROOT_DOMAIN, /p/name, or a custom domain they connected
    let target = slugFromRequest(url, env);
    // Once pages live at name.ROOT_DOMAIN, an old /p/name link on the main site moves there. That keeps every
    // artist page on its own address, away from the dashboard's login (security review, 17 Dec).
    const root = String(env.ROOT_DOMAIN || "").toLowerCase();
    if (target && root && request.method === "GET" && url.pathname.startsWith("/p/") && !url.hostname.toLowerCase().endsWith(`.${root}`) && !reservedSlug(target.slug))
      return Response.redirect(`https://${target.slug}.${root}${target.rest === "/" ? "/" : target.rest}${url.search}`, 301);
    let acc = target && (await store.findAccount({ slug: target.slug }));
    // an address the artist changed: send fans to the new one (for 90 days, worker/moved.js)
    if (target && !acc && request.method === "GET") {
      const m = await accountBySlug(store, target.slug);
      if (m.movedFrom) return Response.redirect(`${pageUrlFor(m.acc.slug, env, url.origin)}${target.rest === "/" ? "/" : target.rest}${url.search}`, 302);
    }
    if (!target && !isOwnHost(url.hostname, env)) {
      acc = await store.findAccountByDomain(url.hostname.toLowerCase().replace(/^www\./, ""));
      if (acc) target = { slug: acc.slug, rest: url.pathname };
    }
    if (target && request.method === "GET") return servePage(env, store, acc, target, url, fetcher);
  } catch (e) {
    console.error(path, e.stack || e.message);
    return json({ error: "Something went wrong on our side. Please try again in a minute." }, 500);
  }

  return env.ASSETS ? withAppHeaders(await env.ASSETS.fetch(request)) : new Response("Not found", { status: 404 });
}

/** Pen test 2, 18 Dec: our own pages (dashboard, owner, log-in...) can't be shown inside another site's frame (a trick
 *  to make someone click buttons they can't see), aren't guessed as another file type, and are always loaded over https. */
function withAppHeaders(res) {
  if (!res || !/text\/html/i.test(res.headers.get("Content-Type") || "")) return res;
  const out = new Response(res.body, res);
  out.headers.set("X-Frame-Options", "SAMEORIGIN");
  out.headers.set("Content-Security-Policy", "frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
  out.headers.set("X-Content-Type-Options", "nosniff");
  out.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  out.headers.set("Strict-Transport-Security", "max-age=31536000");
  return out;
}

export default {
  fetch: (request, env) => handle(request, env),
  async scheduled(event, env, ctx) {
    // nightly copy of the whole database into R2, last 14 days kept (worker/backup.js). Its own timer, so it has the
    // free plan's 50 outside calls to itself and never slows the daily money check.
    // merch orders: requests nobody answered and accepted orders nobody paid in 24 hours are cancelled (every hour)
    if (event?.cron === ORDERS_CRON) {
      const s = services(env);
      ctx.waitUntil(makeShop({ store: s.store, paystack: s.paystack, mail: s.mail, env }).expireDue().then(r => r.expired.length && console.log("orders expired", r.expired.join(","))).catch(e => console.error("orders check", e.message)));
      return;
    }
    if (event?.cron === BACKUP_CRON) {
      ctx.waitUntil(makeBackup(env).run().then(log => console.log("backup", JSON.stringify(log))).catch(e => console.error("backup failed", e.stack || e.message)));
      return;
    }
    // also keeps Supabase's free plan awake (it pauses after a week with no use)
    const s = services(env);
    // Terms v2: the 30-day "We've updated our terms" email, and no renewal for artists past their date without agreeing
    if (termsAtSignup(env)) ctx.waitUntil(makeTerms({ store: s.store }).daily({ mail: s.mail, billing: s.billing, site: String(env.SITE_URL || "").replace(/\/$/, "") }).then(l => l.length && console.log("terms", l.join("; "))).catch(e => console.error("terms daily", e.message)));
    ctx.waitUntil(s.billing.dailyCheck().then(log => console.log("daily check", log)));
    // payouts are weekly for everyone (18 Dec): artists who had chosen daily are moved over at Paystack too
    // first-payout checks nobody acted on: remind the owner (day 3, 10), release after 10 working days (Terms section 8)
    ctx.waitUntil(makePayouts({ store: s.store, paystack: s.paystack, env, mail: s.mail }).checkDue().then(l => l.length && console.log("payout checks", l.join("; "))).catch(e => console.error("payout checks", e.message)));
    ctx.waitUntil(makePayouts({ store: s.store, paystack: s.paystack, env }).makeAllWeekly().then(r => (r.moved || r.failed) && console.log("weekly payouts", r)).catch(e => console.error("weekly payouts", e.message)));
    // private beta ended with lots of testers: move the ones not moved yet onto their free month
    ctx.waitUntil(s.beta.moveTesters().then(r => r.moved && console.log("beta", r)).catch(e => console.error("beta daily", e.message)));
    // domains: finish set-ups and collect yearly renewals (does nothing until buying domains is set up)
    // backup email: keep the Brevo key alive and warn if it stops working (1st and 15th of the month only)
    ctx.waitUntil(brevoKeepAlive(env).then(log => console.log("brevo", log)).catch(e => console.error("brevo check", e.message)));
    if (s.domains.settings.on) ctx.waitUntil(s.domains.dailyCheck().then(log => console.log("domains", log)).catch(e => console.error("domains daily", e.message)));
  },
};
