// Buying a domain from the dashboard (Settings > Your web address > Get a new domain).
//
// 1. The artist searches. We ask Cloudflare Registrar which names are free and what they cost us.
// 2. They pay us on Paystack first (our yearly price + Paystack's fee on top, like the page plan).
// 3. Only then do we buy the name from Cloudflare Registrar (charged at cost to our Cloudflare card),
//    point it at their page (a Worker custom domain, for name.com and www.name.com) and email them.
//    If buying fails after they paid, Paystack refunds them in full and they get an email.
// 4. Every year, 30 days before it expires, we charge the card they paid with (Paystack charge_authorization).
//    Cloudflare renews it for us by itself (auto_renew). If their card fails three times, they get emails, and
//    support is told to switch off renewal in Cloudflare (Cloudflare's API can't do that yet).
//
// .com.ng names aren't sold by Cloudflare, so those stay a request to support.
//
// Needs (Cloudflare > Workers > Settings > Variables and Secrets):
//   CF_ACCOUNT_ID   our Cloudflare account id
//   CF_API_TOKEN    a token with: Account > Registrar: Edit, Account > Workers Scripts: Edit, Zone > Zone: Edit
// Optional: DOMAINS = "off" switches buying off; DOMAIN_SANDBOX = "on" uses Cloudflare's pretend registrar (no charge);
// DOMAIN_TLDS, DOMAIN_PRICE_NGN / DOMAIN_PRICE_USD (before Paystack's fee, in kobo / cents), DOMAIN_MAX_COST_USD, WORKER_NAME.

import { paidToUs } from "./paystack.js";
import { feeRules, withFee } from "./fees.js";
import { planMoney } from "./billing.js";

const DAY = 86400000;
const CF = "https://api.cloudflare.com/client/v4";
export const DOMAIN_KIND = "domain";
const WORKING = ["buying", "registering", "connecting"];

/** The settings, read once per request. */
export function domainSettings(env) {
  const on = !!(env.CF_API_TOKEN && env.CF_ACCOUNT_ID) && String(env.DOMAINS || "").toLowerCase() !== "off";
  const tlds = String(env.DOMAIN_TLDS || "com,net,org").toLowerCase().split(/[\s,]+/).filter(t => /^[a-z]{2,12}$/.test(t));
  const price = c => Number(env[`DOMAIN_PRICE_${c}`] || { NGN: 3800000, USD: 2500 }[c]);
  return { on, tlds, price, maxCost: Number(env.DOMAIN_MAX_COST_USD || 15), sandbox: String(env.DOMAIN_SANDBOX || "").toLowerCase() === "on" };
}

/** A domain name we'd accept: letters, numbers and dashes, then a dot and an ending. */
export function cleanDomain(v) {
  const d = String(v || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
  return /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.[a-z0-9-]{2,63})+$/.test(d) ? d : "";
}
/** The name part people type ("Hannah Aboh" -> "hannahaboh"). */
export const domainLabel = v => String(v || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\..*$/, "").normalize("NFKD").replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "").slice(0, 50);

export function makeDomains({ store, paystack, mail, env, fetcher = fetch, now = () => new Date() }) {
  const S = domainSettings(env);
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const reg = S.sandbox ? "registrar-sandbox" : "registrar";
  const iso = t => new Date(t).toISOString();

  async function cf(method, path, body, headers = {}) {
    const r = await fetcher(CF + path, {
      method, headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) { const e = new Error(`Cloudflare ${path.split("?")[0]}: ${j.errors?.[0]?.message || r.status}`); e.status = r.status; throw e; }
    return j.result;
  }
  const acct = `/accounts/${env.CF_ACCOUNT_ID}`;

  /** Which currency an artist pays for a domain in: dollars only if their plan is in dollars and dollars are switched on. */
  const currencyOf = acc => {
    const usd = String(env.PLAN_CURRENCIES || "NGN").toUpperCase().includes("USD");
    return usd && String(acc?.currency || "").toUpperCase() === "USD" ? "USD" : "NGN";
  };
  const priceFor = currency => withFee(S.price(currency), feeRules(env, currency), currency === "NGN" ? 100 : 1);
  const tldOf = d => d.split(".").slice(1).join(".");

  /** What the dashboard shows about the artist's own domain (or null). */
  const view = row => row && {
    domain: row.domain, status: row.status, price: row.price, fee: row.amount - row.price, amount: row.amount, currency: row.currency,
    paidAt: row.paid_at, expiresAt: row.expires_at, renew: row.renew !== false, renewFailed: !!row.renew_failed_at, error: row.status === "failed" ? row.error : undefined,
  };

  /** The name's real availability and our cost, straight from the registry. */
  async function check(domains) {
    const res = await cf("POST", `${acct}/${reg}/domain-check`, { domains });
    const list = Array.isArray(res) ? res : res?.domains || [];
    return new Map(list.map(x => [String(x.name || x.domain_name || "").toLowerCase(), x]));
  }
  const affordable = x => {
    const p = x?.pricing || {};
    return Number(p.registration_cost ?? Infinity) <= S.maxCost && Number(p.renewal_cost ?? p.registration_cost ?? Infinity) <= S.maxCost;
  };

  async function current(accountId) {
    const rows = await store.listDomains(accountId);
    return rows.find(r => r.status !== "pending" && r.status !== "failed" && r.status !== "ended") || rows.find(r => r.status === "failed") || null;
  }

  /** Search: up to 5 names with our price, free or taken. */
  async function search(acc, q) {
    const name = domainLabel(q);
    if (!name) return { error: "Type the name you want, for example your artist name." };
    const wanted = [...new Set([...S.tlds.map(t => `${name}.${t}`), `${name}music.com`])].slice(0, 6);
    const found = await check(wanted);
    const currency = currencyOf(acc), p = priceFor(currency);
    const results = [];
    for (const d of wanted) {
      const x = found.get(d);
      const free = !!x?.registrable && affordable(x) && !(await store.findAccountByDomain(d));
      results.push({ domain: d, free, price: p.price, fee: p.fee, amount: p.total, currency, ...(x && !x.registrable && x.reason !== "domain_unavailable" && { reason: x.reason }) });
    }
    // Nigerian names aren't sold by Cloudflare: we take a request instead
    if (String(acc.country || "NG").toUpperCase() === "NG") results.splice(1, 0, { domain: `${name}.com.ng`, ask: true, price: Number(env.DOMAIN_PRICE_NGN_COMNG || 1200000), currency: "NGN" });
    return { results };
  }

  /** Opens Paystack for the first year. Nothing is bought until the payment is confirmed. */
  async function checkout(acc, domain) {
    domain = cleanDomain(domain);
    if (!domain || !S.tlds.includes(tldOf(domain))) return { error: "We can't sell that ending here. Try a .com." };
    const mine = await current(acc.id);
    if (mine && mine.status !== "failed") return { error: `You already have ${mine.domain}. Write to us in Help if you'd like to change it.` };
    const x = (await check([domain])).get(domain);
    if (!x?.registrable || !affordable(x) || (await store.findAccountByDomain(domain))) return { error: `Sorry, ${domain} isn't available. Try another name.` };
    const currency = currencyOf(acc), p = priceFor(currency);
    const reference = `dom-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    await store.addDomain({ account_id: acc.id, domain, status: "pending", reference, price: p.price, amount: p.total, currency, email: acc.email });
    const init = await paystack.initialize({
      email: acc.email, amount: p.total, currency, reference, channels: ["card"],
      callback_url: `${site}/dashboard?domain=paid`,
      metadata: { kind: DOMAIN_KIND, account_id: acc.id, domain, price: p.price, fee: p.fee },
    });
    return { url: init.authorization_url, reference, domain, ...p, currency };
  }

  async function refund(row, why) {
    let refunded = false;
    try { await paystack.refund(row.reference); refunded = true; } catch (e) { console.error("domain refund failed", row.reference, e.message); }
    const updated = await store.updateDomain(row.id, { status: "failed", error: why, updated_at: iso(now()) });
    const acc = await store.findAccount({ id: row.account_id });
    try {
      if (acc) await mail.domainFailed(acc.email, { name: acc.artist_name || acc.full_name, domain: row.domain, refunded, dashboardUrl: `${site}/dashboard` });
      if (!refunded) await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: acc?.artist_name || "", email: acc?.email || row.email, page: "", topic: "Refund a domain by hand",
        message: `We couldn't buy ${row.domain} (${why}) and the automatic refund failed. Please refund Paystack payment ${row.reference} in the Paystack dashboard (Transactions > find it > Refund).` });
    } catch (e) { console.error("domain failure email", e.message); }
    return updated;
  }

  /** Paystack confirmed the first payment (webhook, or the artist coming back to the dashboard). Safe to run twice. */
  async function paid(data) {
    const row = await store.findDomain({ reference: data.reference });
    if (!row) return { ignored: "unknown domain payment" };
    if (row.status !== "pending") return { duplicate: true, domain: view(row) };
    if (!paidToUs(data) || data.status !== "success" || Number(data.amount) < Number(row.amount) || String(data.currency).toUpperCase() !== row.currency) return { ignored: "payment doesn't match" };
    const auth = data.authorization?.reusable ? data.authorization.authorization_code : null;
    // claim it, so two notices at once don't buy it twice
    const claimed = await store.updateDomain(row.id, { status: "buying", paid_at: data.paid_at || data.paidAt || iso(now()), authorization_code: auth, updated_at: iso(now()) }, { onlyIf: "pending" });
    if (!claimed) return { duplicate: true };
    return { domain: view(await buy(claimed)) };
  }

  async function buy(row) {
    try {
      const x = (await check([row.domain])).get(row.domain);
      if (!x?.registrable) return refund(row, "someone else got it first");
      if (!affordable(x)) return refund(row, "the price went up");
      const r = await cf("POST", `${acct}/${reg}/registrations`, { domain_name: row.domain, years: 1, auto_renew: true, privacy_mode: "redaction" }, { Prefer: "respond-async" });
      const next = { status: "registering", updated_at: iso(now()) };
      if (r?.state === "failed" || r?.state === "blocked") return refund(row, r.error?.message || "the registry said no");
      return advance(await store.updateDomain(row.id, next));
    } catch (e) {
      console.error("domain buy", row.domain, e.message);
      // a 4xx from Cloudflare means it won't work if tried again: give the money back
      if (e.status >= 400 && e.status < 500) return refund(row, e.message);
      return store.updateDomain(row.id, { error: e.message, updated_at: iso(now()) }); // network trouble: the next check tries again
    }
  }

  /** Moves a bought domain along: registered -> pointed at the page -> live. Runs when the dashboard asks and once a day. */
  async function advance(row) {
    if (!row) return row;
    try {
      if (row.status === "buying") return buy(row);
      if (row.status === "registering") {
        const st = await cf("GET", `${acct}/${reg}/registrations/${encodeURIComponent(row.domain)}/registration-status`);
        if (st?.state === "succeeded") {
          const exp = st.context?.registration?.expires_at || iso(now().getTime() + 365 * DAY);
          row = await store.updateDomain(row.id, { status: "connecting", expires_at: exp, updated_at: iso(now()) });
        } else if (st?.state === "failed" || st?.state === "blocked") return refund(row, st.error?.message || "the registry said no");
        else if (st?.state === "action_required" && !row.error) {
          await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: "", email: row.email, page: "", topic: "Domain needs a hand",
            message: `Cloudflare needs something before it can finish buying ${row.domain}. Please open Cloudflare > Domain Registration > Manage Domains.` });
          return store.updateDomain(row.id, { error: "action_required", updated_at: iso(now()) });
        }
        if (row.status !== "connecting") return row;
      }
      if (row.status === "connecting") {
        const zones = await cf("GET", `/zones?name=${encodeURIComponent(row.domain)}&account.id=${encodeURIComponent(env.CF_ACCOUNT_ID)}`);
        let zone = Array.isArray(zones) ? zones[0] : null;
        if (!zone) zone = await cf("POST", "/zones", { name: row.domain, account: { id: env.CF_ACCOUNT_ID }, type: "full" });
        for (const hostname of [row.domain, `www.${row.domain}`])
          await cf("PUT", `${acct}/workers/domains`, { hostname, service: env.WORKER_NAME || "my-artiste-page-app", zone_id: zone.id });
        await store.updateAccount(row.account_id, { custom_domain: row.domain });
        row = await store.updateDomain(row.id, { status: "live", zone_id: zone.id, error: null, updated_at: iso(now()) });
        const acc = await store.findAccount({ id: row.account_id });
        try { if (acc) await mail.domainLive(acc.email, { name: acc.artist_name || acc.full_name, domain: row.domain }); } catch (e) { console.error("domain live email", e.message); }
      }
    } catch (e) {
      console.error("domain advance", row.domain, e.message);
      row = await store.updateDomain(row.id, { error: e.message, updated_at: iso(now()) });
    }
    return row;
  }

  /** The dashboard's view, moving things along if they're still being set up. */
  async function status(acc) {
    let row = await current(acc.id);
    if (row && WORKING.includes(row.status) && now().getTime() - new Date(row.updated_at || 0).getTime() > 15000) row = await advance(row);
    return { enabled: S.on, tlds: S.tlds, domain: view(row) };
  }

  /** The artist switches yearly renewal off (or back on). */
  async function setRenew(acc, on) {
    const row = await current(acc.id);
    if (!row || row.status !== "live") return { error: "You don't have a domain from us yet." };
    if (on && !row.authorization_code) return { error: "We don't have a card for this domain. Write to us in Help and we'll sort it." };
    const updated = await store.updateDomain(row.id, { renew: !!on, updated_at: iso(now()) });
    if (!on) await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: acc.artist_name || "", email: acc.email, page: "", topic: "Domain renewal switched off",
      message: `${acc.email} switched off renewal for ${row.domain} (expires ${String(row.expires_at).slice(0, 10)}). Please switch off Auto-renew for it in Cloudflare > Domain Registration > Manage Domains, so we aren't charged.` }).catch(e => console.error(e.message));
    return { domain: view(updated) };
  }

  /** Once a day: finish set-ups that got stuck, and collect next year's payment 30 days before a domain expires. */
  async function dailyCheck() {
    const log = [], t = now().getTime();
    for (const row of await store.domainsByStatus(WORKING)) { const r = await advance(row); log.push(`${row.domain}: ${r?.status}`); }
    for (const row of await store.domainsByStatus(["live"])) {
      if (row.renew === false || !row.expires_at) continue;
      const left = new Date(row.expires_at).getTime() - t;
      // Heads-up 30 days before we charge (Terms v2, 19 Dec 2026): we charge 30 days before it expires, so this goes
      // out about 60 days before. Marked first, once per expiry date; if the mark can't be saved, no email.
      if (left <= 60 * DAY && left > 30 * DAY && row.renew_notice !== String(row.expires_at).slice(0, 10)) {
        try {
          await store.updateDomain(row.id, { renew_notice: String(row.expires_at).slice(0, 10) });
          const acc = await store.findAccount({ id: row.account_id }), p = priceFor(row.currency);
          if (acc) await mail.domainRenewing(acc.email, { name: acc.artist_name || acc.full_name, domain: row.domain,
            date: new Date(new Date(row.expires_at).getTime() - 30 * DAY).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
            amount: planMoney(p.total, row.currency), dashboardUrl: `${String(env.SITE_URL || "").replace(/\/$/, "")}${env.DASHBOARD_URL || "/dashboard"}` });
          log.push(`renewal heads-up ${row.domain}`);
        } catch (e) { console.warn("domain renewal heads-up not sent (run supabase/schema.sql?)", row.domain, e.message); }
        continue;
      }
      if (left > 30 * DAY || left < -30 * DAY) continue;
      if (row.renewed_until && new Date(row.renewed_until) > new Date(row.expires_at)) continue; // already paid for next year
      if (row.renew_failed_at && t - new Date(row.renew_failed_at).getTime() < 3 * DAY) continue; // try again every 3 days
      const acc = await store.findAccount({ id: row.account_id });
      const p = priceFor(row.currency);
      const next = iso(new Date(row.expires_at).getTime() + 365 * DAY);
      let ok = false;
      if (row.authorization_code) try {
        const tx = await paystack.chargeAuthorization({ authorization_code: row.authorization_code, email: row.email, amount: p.total, currency: row.currency,
          reference: `dom-renew-${row.id}-${new Date(row.expires_at).getUTCFullYear()}-${(row.renew_tries || 0) + 1}`, metadata: { kind: "domain-renewal", account_id: row.account_id, domain: row.domain } });
        ok = tx?.status === "success";
      } catch (e) { console.error("domain renewal charge", row.domain, e.message); }
      if (ok) {
        // Cloudflare renews by itself (auto_renew); we move our date on now
        await store.updateDomain(row.id, { renewed_until: next, expires_at: next, renew_failed_at: null, renew_tries: 0, updated_at: iso(now()) });
        log.push(`renewed ${row.domain}`);
        continue;
      }
      const tries = (row.renew_tries || 0) + 1;
      await store.updateDomain(row.id, { renew_failed_at: iso(t), renew_tries: tries, updated_at: iso(now()) });
      try {
        if (acc) await mail.domainRenewFailed(acc.email, { name: acc.artist_name || acc.full_name, domain: row.domain, expires: new Date(row.expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }), dashboardUrl: `${site}/dashboard` });
        if (tries >= 3) await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: acc?.artist_name || "", email: row.email, page: "", topic: "Domain renewal unpaid",
          message: `We couldn't charge ${row.email} for ${row.domain} three times. It expires ${String(row.expires_at).slice(0, 10)}. Switch off Auto-renew for it in Cloudflare > Domain Registration > Manage Domains unless they pay.` });
      } catch (e) { console.error("domain renewal email", e.message); }
      log.push(`renewal failed ${row.domain}`);
    }
    return log;
  }

  /** "Pay now" after a failed renewal: a normal Paystack checkout for one more year. */
  async function renewCheckout(acc) {
    const row = await current(acc.id);
    if (!row || row.status !== "live") return { error: "You don't have a domain from us yet." };
    const p = priceFor(row.currency);
    const init = await paystack.initialize({ email: acc.email, amount: p.total, currency: row.currency, channels: ["card"], callback_url: `${site}/dashboard?domain=renewed`,
      metadata: { kind: "domain-renewal", account_id: acc.id, domain: row.domain, row: row.id } });
    return { url: init.authorization_url };
  }
  /** A renewal paid by hand (from renewCheckout). */
  async function renewalPaid(data) {
    const m = data.metadata || {};
    const row = await store.findDomain({ id: m.row });
    if (!row || row.account_id !== m.account_id || data.status !== "success") return { ignored: "unknown renewal" };
    if (row.last_renewal_ref === data.reference) return { duplicate: true };
    if (!paidToUs(data)) return { ignored: "renewal not paid to us" }; // pen test 2: not paid into the artist's own account
    // pen test, 18 Dec: a year only for a full year's price, in the domain's currency
    if (String(data.currency || "").toUpperCase() !== String(row.currency || "").toUpperCase() || !(+data.amount >= priceFor(row.currency).total)) {
      console.error("domain renewal too small", data.reference, data.amount, data.currency);
      return { ignored: "renewal amount does not match" };
    }
    // pen test 2: each renewal payment counts once, ever (an older one sent again can't add another year)
    try {
      if (!(await store.addPayment({ reference: data.reference, account_id: row.account_id, email: String(data.customer?.email || "renewal").toLowerCase(), plan: null,
        amount: +data.amount, currency: String(data.currency || row.currency).toUpperCase(), paid_at: data.paid_at || data.paidAt || iso(now()) }))) return { duplicate: true };
    } catch (e) { console.error("renewal payment not saved", e.message); return { retry: true }; } // pen test 3: not sure it's new = no year (Paystack sends it again)
    const next = iso(new Date(row.expires_at || now()).getTime() + 365 * DAY);
    await store.updateDomain(row.id, { renewed_until: next, expires_at: next, renew_failed_at: null, renew_tries: 0, renew: true,
      last_renewal_ref: data.reference, authorization_code: data.authorization?.reusable ? data.authorization.authorization_code : row.authorization_code, updated_at: iso(now()) });
    return { ok: true };
  }

  /** The artist came back from Paystack: check the payment ourselves rather than wait for the webhook. */
  async function confirm(acc, reference) {
    if (!/^dom-[a-z0-9]{8,40}$/.test(String(reference || ""))) return status(acc);
    const row = await store.findDomain({ reference });
    if (row && row.account_id === acc.id && row.status === "pending") {
      const tx = await paystack.verify(reference);
      if (tx?.status === "success") await paid(tx);
    }
    return status(acc);
  }

  return { settings: S, search, checkout, paid, advance, status, setRenew, dailyCheck, renewCheckout, renewalPaid, confirm };
}
