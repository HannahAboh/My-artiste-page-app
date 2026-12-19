// Artist pages on the live system: each artist has a draft (what they're editing in the dashboard)
// and a live copy (what fans see). Publishing copies the draft to live.

import { render, PRESETS } from "./render.js";
import { starterSite } from "./starter.js";
import { publicShop } from "./shop.js";

export const MAX_SETTINGS_BYTES = 300000; // about 300 KB of text: far more than any page needs; photos are stored separately
const SECTION_KEYS = ["videos", "listen", "release", "tour", "store", "support", "mailingList", "booking"];
const HEX = /^#[0-9a-f]{6}$/i;
const cur = c => (/^[A-Za-z]{3}$/.test(String(c || "")) ? String(c).toUpperCase() : "NGN");
const RESERVED = new Set(["www", "app", "api", "admin", "dashboard", "mail", "email", "help", "support", "join", "login", "media", "static", "assets", "p", "blog", "status",
  // our own pages and words a fake "official" page could hide behind (security review, 17 Dec)
  "owner", "beta", "account", "start", "welcome", "privacy", "terms", "set-password", "coming-soon", "billing", "pay",
  "payment", "payments", "secure", "security", "verify", "myartist", "myartistpage", "staff", "team", "official"]);

export const reservedSlug = s => RESERVED.has(String(s || "").toLowerCase());
/** The page names that make an account the site owner (beta.js isOwner). Default: Hannah's page, the account Joshua logs in with. */
export const ownerPageNames = env => String(env?.OWNER_PAGES ?? "hannah-aboh").toLowerCase().split(/[\s,]+/).filter(Boolean);
/** A page name nobody new may take: our own words, and the owner's page names (owner rights come with those, so if the
 *  owner's page ever changed its name, a stranger could otherwise sign up as "hannah-aboh" and get the owner pages). Pen test, 18 Dec. */
export const blockedSlug = (s, env) => reservedSlug(s) || (env?.OWNER_PAGES_CLAIMABLE !== "yes" && ownerPageNames(env).includes(String(s || "").toLowerCase()));
// (OWNER_PAGES_CLAIMABLE is only set by the pretend test worlds, which start with no owner account and build Hannah's page from scratch.)

/** Links fans can tap must be web, email or phone links. Anything else (like javascript:) is emptied. */
function safeString(v, key) {
  const t = v.trim().toLowerCase().replace(/[\s\u0000-\u001f]+/g, "");
  if (/^(javascript|vbscript|file):/.test(t)) return "";
  if (t.startsWith("data:") && !/^data:image\/(png|jpe?g|webp|gif|avif);base64,/.test(t)) return "";
  return v.length > 20000 && key !== "lyrics" ? v.slice(0, 20000) : v;
}
// The dashboard's own notes (site.dash: bank name shown, amounts, colours, merch drafts...) are drawn straight into the
// dashboard, including when the owner opens an artist's dashboard. Pen test 2, 18 Dec: an artist could hide a script in
// them that ran in the OWNER's browser. These characters are never needed there, so they're taken out.
const dashSafe = v => v.replace(/[<>"`]/g, "");
function clean(v, key = "", depth = 0, dash = false) {
  if (depth > 12) return null;
  if (typeof v === "string") { const t = safeString(v, key); return dash ? dashSafe(t) : t; }
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "boolean" || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 200).map(x => clean(x, key, depth + 1, dash));
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 200)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[dash ? dashSafe(k) : k] = clean(x, k, depth + 1, dash || (depth === 0 && k === "dash"));
    }
    return out;
  }
  return null;
}

/**
 * Checks settings sent from the dashboard. Returns { site } or { error } in plain words.
 * Settings the artist can't change (their web name, the old colour-editor code) are put back.
 */
export function checkDraft(input, { slug }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Those page settings look broken. Please refresh and try again." };
  if (JSON.stringify(input).length > MAX_SETTINGS_BYTES) return { error: "That's too much text for one page. Try shortening the bio or lyrics." };
  const base = starterSite({ slug });
  const site = { ...base, ...clean(input) };
  site.slug = slug;
  site.hostCode = "";
  if (typeof site.name !== "string" || !site.name.trim()) return { error: "Your page needs a name." };
  site.name = site.name.trim().slice(0, 80);
  site.sections = { ...base.sections, ...(site.sections && typeof site.sections === "object" ? site.sections : {}) };
  for (const k of SECTION_KEYS) site.sections[k] = site.sections[k] === true;
  for (const k of ["bio", "support", "socials", "share", "release", "contact", "mailingList", "merchProtection", "joinApps", "bandsintown", "stats", "images"])
    site[k] = { ...base[k], ...(site[k] && typeof site[k] === "object" && !Array.isArray(site[k]) ? site[k] : {}) };
  for (const k of ["text", "facts"]) if (!Array.isArray(site.bio[k])) site.bio[k] = [];
  for (const k of ["discography", "songs", "shows", "events", "merch", "platforms"]) if (!Array.isArray(site[k])) site[k] = base[k] || [];
  // Amounts and currency codes are numbers and three letters only: they are shown on buttons on the page
  if (Array.isArray(site.support.amounts)) site.support.amounts = site.support.amounts.map(Number).filter(n => Number.isFinite(n) && n > 0).slice(0, 12);
  if (site.support.currency != null) site.support.currency = cur(site.support.currency);
  if (site.shop && typeof site.shop === "object" && site.shop.currency != null) site.shop.currency = cur(site.shop.currency);
  const t = site.theme;
  if (!(typeof t === "string" && PRESETS[t]) && !(t && typeof t === "object" && ["background", "text", "main", "accent"].every(k => HEX.test(t[k] || "")))) site.theme = "classic";
  return { site };
}

/** The live settings as fans get them: the page's own address, and the mailing list saving to our database. */
export function publicSite(live, { slug, pageUrl, donations = false, payoutHeld = false, merchCheckout = false, orders = [], fx = null, botKey = "", storeOpen = true, sendWays = [] }) {
  const site = structuredClone(live);
  // Artists with a connected bank take donations of any amount through our checkout (see payouts.js)
  if (site.support && typeof site.support === "object") {
    site.support.checkout = donations && String(site.support.currency || "NGN").toUpperCase() === "NGN" ? `/api/tip?slug=${encodeURIComponent(slug)}` : "";
    // round 3 review: while the owner holds this artist's payouts (first-payout check, dispute, Stop payouts, frozen
    // store), only our own checkout shows: no own pay links and no "send a bank transfer" box that would skip the hold
    if (payoutHeld) { delete site.support.links; delete site.support.bank; }
    // each own pay link must really be that service (round 3 review): no look-alike payment pages
    const OWN = { stripe: /(^|\.)stripe\.com$/, paypal: /(^|\.)paypal\.(me|com)$/, cashapp: /(^|\.)cash\.app$/, kofi: /(^|\.)ko-fi\.com$/ };
    if (site.support.links && typeof site.support.links === "object") for (const [k, u] of Object.entries(site.support.links)) {
      let ok = false; try { const x = new URL(String(u)); ok = x.protocol === "https:" && !!OWN[k] && OWN[k].test(x.hostname.toLowerCase()); } catch {}
      if (!ok) delete site.support.links[k];
    }
  }
  site.slug = slug;
  site.hostCode = "";
  site.siteUrl = pageUrl;
  site.mailingList = { ...(site.mailingList || {}), endpoint: `/api/fans/join?slug=${encodeURIComponent(slug)}` };
  site.contact = { ...(site.contact || {}), endpoint: `/api/booking?slug=${encodeURIComponent(slug)}` };
  site.registerEndpoint = `/api/events/register?slug=${encodeURIComponent(slug)}`;
  site.botKey = botKey; // Cloudflare's robot check for the fan forms, once it's set up (security.js)
  delete site.dash; // the dashboard's own notes stay private
  // The Store: artists with a connected bank sell through our checkout (shop.js) once they have products and a way
  // to deliver them. Otherwise it only shows for artists using their own pay links on every product.
  // Artists outside Nigeria sell with their own Stripe or PayPal link on each product (mode "links"): fans see the
  // same product view, and Buy opens the artist's link. They pay the artist directly, in the artist's own currency.
  // Pen test, 18 Dec: an artist paid through Paystack (bank connected) always sells through our checkout, so a stolen
  // login can't quietly switch the store to "pay at this link" and send fans' money somewhere else.
  if (donations && site.shop && typeof site.shop === "object" && site.shop.mode === "links") site.shop.mode = "checkout";
  const links = site.shop?.mode === "links";
  // A store only opens once the owner has checked it, and pauses while a problem report is open (storeOpen).
  // Both kinds take orders through /api/order: the fan orders first and pays once the artist accepts (17 Dec).
  const shop = site.shop && storeOpen && (links || merchCheckout) ? publicShop(site, orders, { endpoint: "/api/order", sendWays }) : null;
  if (shop && links && shop.products.length) site.shop = shop;
  else if (shop && shop.products.length && shop.delivery.length) site.shop = { ...shop, ...(fx && shop.currency === "NGN" && { fx }) };
  else {
    delete site.shop;
    if (site.sections && Array.isArray(site.merch) && site.merch.some(m => !m.href || m.href === "#")) site.sections.store = false;
  }
  return site;
}

/** The finished page HTML for fans. */
export function renderPage(template, live, opts) {
  return render(template, publicSite(live, opts));
}

/** Where an artist's page lives: name.domain once the domain is set up, until then /p/name on the Cloudflare address. */
export function pageUrlFor(slug, env, origin = "") {
  if (env.ROOT_DOMAIN) return `https://${slug}.${env.ROOT_DOMAIN}`;
  return `${String(env.SITE_URL || origin).replace(/\/$/, "")}/p/${slug}`;
}

/** The artist web name in a request: name.domain, a connected custom domain (looked up by the caller), or /p/name. */
export function slugFromRequest(url, env) {
  const host = url.hostname.toLowerCase();
  const root = String(env.ROOT_DOMAIN || "").toLowerCase();
  if (root && host.endsWith(`.${root}`)) {
    const sub = host.slice(0, -(root.length + 1));
    if (sub && !sub.includes(".") && !reservedSlug(sub)) return { slug: sub, rest: url.pathname };
    return null;
  }
  const m = url.pathname.match(/^\/p\/([a-z0-9]+(?:-[a-z0-9]+)*)(\/.*)?$/);
  if (m) return { slug: m[1], rest: m[2] || "/" };
  return null;
}
