// The money rules for artist plans, in one place.
// Nothing in here talks to the internet directly: the store (Supabase), paystack and mail
// helpers are handed in, so the rules can be tested without real accounts.
//
// Life of an account:
//   pays on Paystack  ->  account created, "set your password" email
//   renews by itself  ->  Paystack charges the card each month or year, we push paid_until forward
//   renewal fails     ->  past_due: reminder emails, page stays live for GRACE_DAYS
//   still unpaid      ->  locked: page shows "coming back soon", dashboard shows a pay-now screen
//   pays again        ->  active, everything comes back

import { feeRules, withFee } from "./fees.js";
import { paidToUs } from "./paystack.js";
import { isOwner } from "./beta.js";
import { blockedSlug } from "./pages.js";
import { slugTaken } from "./moved.js";
import { hadFreeMonth } from "./erase.js";

const DAY = 86400000;

export const PLAN_KIND = "artist-plan"; // marks our own checkouts, so fan tips and merch sales are ignored

/**
 * The page plans, one set per currency. Each plan's `price` is what we keep; Paystack's fee is
 * added on top (see fees.js), so the artist pays `amount` = price + fee.
 * PLAN_CURRENCIES lists the currencies on offer, for example "NGN" or "NGN,USD" (once Paystack approves dollars).
 */
export function planSettings(env) {
  const list = String(env.PLAN_CURRENCIES || "NGN").toUpperCase().split(/[\s,]+/).filter(Boolean);
  const out = {};
  for (const currency of list) {
    const priceOf = k => Number(env[`PRICE_${currency}_${k}`] || (DEFAULT_PRICES[currency] || DEFAULT_PRICES.USD)[k]);
    const rules = feeRules(env, currency);
    const make = (key, interval, days, label) => {
      const f = withFee(priceOf(key.toUpperCase()), rules, currency === "NGN" ? 100 : 1);
      return { key, interval, days, currency, price: f.price, fee: f.fee, amount: f.total, name: `Artist page, ${label} (${currency})` };
    };
    out[currency] = { monthly: make("monthly", "monthly", 31, "monthly"), yearly: make("yearly", "annually", 366, "yearly") };
  }
  return out;
}

/**
 * Free first month (Joshua, 13 Dec 2026): every new artist starts with just their email (or Google/Apple), no card.
 * Their page is live for FREE_DAYS (30). Reminder emails go out with 10 and 3 days left; when the month is over the
 * page pauses (fans see "coming back soon") and the dashboard waits until they pay. Paying brings everything back.
 * One free month per email. FREE_DAYS = "0" switches it off (new artists pay at sign-up, as before).
 */
export function freeSettings(env) {
  const days = Math.max(0, parseInt(env.FREE_DAYS ?? "30", 10) || 0);
  return { days, remindAt: [10, 3], check: cardCheck(env) }; // remindAt: days left when the reminder emails go out
}

/**
 * Card at sign-up (Joshua, 18 Dec 2026): every new artist adds a card, and the first month stays free.
 * Paystack only saves a card after a real payment with the bank's code, so we take the smallest amount Paystack
 * allows (₦50, or $2 in dollars), refund it straight away, and book the plan to start on the card the day the free
 * month ends (Paystack's own free-trial method). CARD_AT_SIGNUP = "off" goes back to the free month with no card.
 * Returns the check amounts in kobo / cents, or null when it's off.
 */
export const CHECK_PLAN = "card-check"; // how the check shows in the payments table (not income: it's refunded)
export function cardCheck(env) {
  if (String(env.CARD_AT_SIGNUP ?? "on").toLowerCase() === "off") return null;
  return { NGN: 5000, USD: 200 };
}

/**
 * Renewal heads-up (Joshua, 17 Dec 2026): before Paystack charges a paying artist's card again, they get one short
 * email saying the date and the amount, with a link to change the card or cancel. Monthly plans: 3 days before.
 * Yearly plans: 7 days before and again 3 days before. Each email goes out once per renewal.
 */
export const RENEW_NOTICE = { monthly: [3], yearly: [30, 7, 3] }; // yearly 30 days too (Terms v2, California and FCCPC draft rules on yearly renewals)

/** A Paystack transaction that went through. The sign-up card check counts even once we've refunded it
 *  (Paystack then calls it "reversed"). */
export function paidTx(tx) {
  if (!tx) return false;
  if (tx.status === "success") return true;
  const m = tx.metadata && typeof tx.metadata === "object" ? tx.metadata : {};
  return tx.status === "reversed" && m.kind === PLAN_KIND && (m.trial === true || m.trial === "true");
}

/** 517800, "NGN" -> "₦5,178"; 521, "USD" -> "$5.21" */
export const planMoney = (minor, currency = "NGN") =>
  new Intl.NumberFormat(currency === "NGN" ? "en-NG" : "en-US", { style: "currency", currency, maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);

// Prices before the Paystack fee, in kobo / cents (Joshua, 17 Dec 2026): ₦5,000 / $5 a month,
// ₦50,000 / $50 a year (10 months, so 2 months free). The fee is added on top, so we receive the full price.
const DEFAULT_PRICES = { NGN: { MONTHLY: 500000, YEARLY: 5000000 }, USD: { MONTHLY: 500, YEARLY: 5000 } };

/** Which currency an artist pays in: naira in Nigeria, dollars elsewhere when dollars are switched on. */
export function currencyFor(plans, country) {
  const have = Object.keys(plans);
  if (String(country || "").toUpperCase() === "NG" && have.includes("NGN")) return "NGN";
  return have.includes("USD") ? "USD" : have[0];
}

export const cleanEmail = e => String(e || "").trim().toLowerCase();
const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

/** The same person's email however it's spelled: lowercase, no "+anything" before the @, and for Gmail no dots. */
export function emailKey(e) {
  let [u, d] = cleanEmail(e).split("@");
  if (!u || !d) return "";
  u = u.replace(/\+.*$/, "");
  if (d === "googlemail.com") d = "gmail.com";
  if (d === "gmail.com") u = u.replace(/\./g, "");
  return `${u}@${d}`;
}
export function slugify(name) {
  return String(name || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .replace(/^(.{40}).*$/, (_, a) => a.replace(/-[^-]*$/, "")).replace(/-+$/, "") || "artist"; // long names stop at a whole word
}

/** Reads a Spotify artist or podcast link. Returns { type, id, url } or null. */
export function parseSpotify(input) {
  const s = String(input || "").trim();
  let m = s.match(/^spotify:(artist|show):([A-Za-z0-9]{22})$/);
  if (!m) m = s.match(/^(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(artist|show)\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i);
  if (!m) return null;
  const type = m[1].toLowerCase();
  return { type, id: m[2], url: `https://open.spotify.com/${type}/${m[2]}` };
}

/** Round 3 review: a seal on payments WE started (HMAC of the email and amount with our Paystack secret). Someone
 *  using our public Paystack key straight can't make one, so their ₦50 card checks are refunded and ignored. */
export async function sealFor(env, ...parts) {
  const key = String(env?.PAYSTACK_SECRET_KEY || env?.SEAL_KEY || "");
  if (!key) return "";
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(parts.map(x => String(x ?? "").toLowerCase()).join("|")));
  return [...new Uint8Array(sig)].slice(0, 16).map(b => b.toString(16).padStart(2, "0")).join("");
}
// one card (Paystack's authorization.signature) can start at most this many free months
export const CHECKS_PER_CARD = 2, CARD_CHECKS = "card_checks";

export function makeBilling({ store, paystack, mail, env, now = () => new Date() }) {
  const plans = planSettings(env);
  const free = freeSettings(env);
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const graceDays = Number(env.GRACE_DAYS || 7);
  const iso = d => new Date(d).toISOString();
  const later = (a, b) => (!a ? b : !b ? a : new Date(a) > new Date(b) ? a : b);

  const renewUrl = acc => `${site}/join?plan=${acc.plan}&currency=${acc.currency || ""}&email=${encodeURIComponent(acc.email)}&renew=1`;
  const loginUrl = link => `${site}/set-password?type=${link.type}&token=${encodeURIComponent(link.tokenHash)}`;

  // Paystack plan codes: made once in Paystack by this code, then remembered. Keyed "NGN:monthly".
  let planCodes = null;
  async function codes() {
    if (planCodes) return planCodes;
    const found = {};
    for (const [cur, set] of Object.entries(plans))
      for (const p of Object.values(set))
        found[`${cur}:${p.key}`] = env[`PAYSTACK_PLAN_${cur}_${p.key.toUpperCase()}`] || (await paystack.findOrCreatePlan(p));
    return (planCodes = found);
  }
  /** "NGN:monthly" for one of our plan codes, or null. */
  async function planFromCode(code) {
    if (!code) return null;
    const c = await codes();
    return Object.keys(c).find(k => c[k] === code) || null;
  }
  const splitKey = k => { const [currency, plan] = String(k || "").split(":"); return plans[currency]?.[plan] ? { currency, plan } : null; };

  async function sendLogin(acc, kind, extra = {}) {
    try {
      const link = await store.createLoginLink(acc.email);
      if (link.userId && link.userId !== acc.user_id) acc = await store.updateAccount(acc.id, { user_id: link.userId });
      await mail[kind](acc.email, { name: acc.full_name, link: loginUrl(link), site, beta: !!acc.beta, freeUntil: acc.free_until && new Date(acc.free_until) > now() ? acc.free_until : null, ...extra });
    } catch (e) {
      console.error("could not send login email", acc.email, e.message);
    }
    return acc;
  }

  /** The page address they claimed on the front page / sign-up ("Claim your name", Joshua 13 Dec 2026).
   *  It becomes theirs once they've paid. If someone else took it first, or it's a reserved word,
   *  nothing changes and their artist name is used later, as before. Never stops the payment going through. */
  async function keepPageName(acc, name) {
    const slug = name ? slugify(name) : "";
    if (!slug || slug === "artist" || blockedSlug(slug, env)) return acc;
    try {
      if (await slugTaken(store, env, slug, acc.id)) return acc;
      return (await store.updateAccount(acc.id, { slug })) || acc;
    } catch (e) {
      console.error("could not keep page name", slug, e.message);
      return acc;
    }
  }

  /** Step 1: the artist picks a plan and is sent to Paystack's secure payment page. */
  async function startCheckout({ email, fullName, artistName, plan, currency, country, pageName, claimHash }) {
    email = cleanEmail(email);
    if (!validEmail(email)) return { error: "Please check your email address." };
    currency = String(currency || "").toUpperCase();
    if (!plans[currency]) currency = currencyFor(plans, country);
    if (!plans[currency][plan]) return { error: "Please pick monthly or yearly." };
    const p = plans[currency][plan];
    const existing = await store.findAccount({ email });
    // Paying again for the plan they already have makes no sense; switching monthly <-> yearly is fine:
    // the new plan starts today and the old one is stopped once Paystack confirms the new one (subscriptionCreated).
    const inFreeMonth = existing && existing.free_until && !existing.subscription_code;
    if (existing && !inFreeMonth && existing.status === "active" && !existing.cancel_at_period_end && new Date(existing.paid_until) > now() && existing.plan === plan)
      return { error: `This email already has an active ${plan} plan. Sign in instead.`, signIn: true };
    const code = (await codes())[`${currency}:${plan}`];
    const init = await paystack.initialize({
      email,
      amount: p.amount,
      currency,
      plan: code,
      callback_url: `${site}/welcome`,
      channels: ["card"],
      metadata: { kind: PLAN_KIND, plan, currency, price: p.price, fee: p.fee, country: String(country || "").toUpperCase().slice(0, 2), full_name: String(fullName || "").slice(0, 80), artist_name: String(artistName || "").slice(0, 80), page_name: pageName ? slugify(pageName) : "",
        // pen test 2: only the browser that started this payment can use the "Payment successful" screen to get in
        ...(/^[0-9a-f]{64}$/.test(String(claimHash || "")) && { claim_hash: String(claimHash) }) },
    });
    return { url: init.authorization_url, reference: init.reference, price: p.price, fee: p.fee, amount: p.amount, currency };
  }

  /**
   * Card at sign-up, step 1: the new artist goes to Paystack's secure page for the small card check
   * (see cardCheck). Nothing else is charged today; the plan starts on that card when the free month ends.
   */
  async function startTrial({ email, fullName, artistName, plan, currency, country, pageName, claimHash }) {
    email = cleanEmail(email);
    if (!validEmail(email)) return { error: "Please check your email address." };
    currency = String(currency || "").toUpperCase();
    if (!plans[currency]) currency = currencyFor(plans, country);
    if (!plans[currency][plan]) plan = "monthly";
    if (await store.findAccount({ email })) return { error: "This email already has a page. Log in instead.", signIn: true };
    // pen test 2: one free month per person, however they spell their email
    try { const fkey = emailKey(email); if (fkey && (await store.findAccount({ free_key: fkey }))) return { error: "This email already had a free month. Log in instead.", signIn: true }; } catch (e) { console.warn("free_key not checked (run supabase/schema.sql)", e.message); }
    const amount = free.check[currency] || free.check.NGN;
    const seal = await sealFor(env, "trial", email, amount, currency);
    const init = await paystack.initialize({
      email, amount, currency,
      callback_url: `${site}/welcome`,
      channels: ["card"],
      metadata: { kind: PLAN_KIND, trial: true, ...(seal && { seal }), plan, currency, country: String(country || "").toUpperCase().slice(0, 2), full_name: String(fullName || "").slice(0, 80), artist_name: String(artistName || "").slice(0, 80), page_name: pageName ? slugify(pageName) : "",
        ...(/^[0-9a-f]{64}$/.test(String(claimHash || "")) && { claim_hash: String(claimHash) }) }, // pen test 2: see /api/claim
    });
    return { url: init.authorization_url, reference: init.reference, trial: true, check: amount, currency };
  }

  /** A new account in its free month (with or without a card). */
  async function newFreeAccount({ email, plan, currency, country, fullName, artistName, pageName, userId, beta = false, customer = null, holdName = false }) {
    const until = beta ? null : iso(now().getTime() + free.days * DAY);
    let acc = await store.createAccount({
      email, plan, currency, country: String(country || "").toUpperCase().slice(0, 2) || null, status: "active", paid_until: until,
      full_name: String(fullName || "").slice(0, 80) || null, artist_name: String(artistName || "").slice(0, 80) || null,
      ...(userId && { user_id: userId }), ...(beta && { beta: true }), ...(customer && { paystack_customer: customer }),
    });
    // "First month free" labels and the reminder emails use this (needs the free_until column; sign-up works without it)
    if (!beta) try { acc = (await store.updateAccount(acc.id, { free_until: until })) || acc; } catch (e) { console.warn("free_until not saved (run supabase/schema.sql)", e.message); acc.free_until = until; }
    // pen test 2: remembered so one person gets one free month, however they spell their email
    const fkey = emailKey(email);
    if (fkey) try { acc = (await store.updateAccount(acc.id, { free_key: fkey })) || acc; } catch (e) { console.warn("free_key not saved (run supabase/schema.sql)", e.message); }
    // security 18 Dec: an email nobody has proven yet can't grab a page address. The wanted name waits in want_slug
    // and becomes theirs on their first sign-in (firstPage in index.js), if nobody proven took it first.
    if (holdName && pageName) {
      try { acc = (await store.updateAccount(acc.id, { want_slug: slugify(pageName) })) || acc; } catch (e) { console.warn("want_slug not saved (run supabase/schema.sql)", e.message); }
      return acc;
    }
    return keepPageName(acc, pageName ? slugify(pageName) : "");
  }

  /** Why a new free month can't start for this email (null = it can). Same rules as /api/checkout. */
  async function trialBlocked(email) {
    let open = false;
    try { open = (await store.getSetting("signups"))?.open === true; } catch {}
    if (!open) return "public sign-ups are paused";
    try { const fkey = emailKey(email); if (fkey && (await store.findAccount({ free_key: fkey }))) return "this person already had a free month"; } catch {}
    try { if (await hadFreeMonth(store, email)) return "this email already had a free month"; } catch {}
    return null;
  }

  /**
   * Card at sign-up, step 2: the card check went through. Makes the account (free month starts today), books the
   * plan on that card for the day the free month ends, and refunds the check. Safe to run twice.
   * If the card can't be saved for later (rare), the account still gets its free month, like before cards were asked for.
   */
  async function trialConfirmed(data, meta) {
    const email = cleanEmail(data.customer?.email);
    const currency = String(meta.currency || data.currency || "").toUpperCase();
    const plan = plans[currency]?.[meta.plan] ? meta.plan : "monthly";
    if (!plans[currency]) return { ignored: "unknown currency" };
    if (!free.check) return { ignored: "no card check at sign-up" }; // CARD_AT_SIGNUP off (pen test 3: was a crash)
    // pen test 2: the card check must have come to us (we refund it from our own balance), in full
    if (!paidToUs(data) || String(data.currency || "").toUpperCase() !== currency || !(+data.amount >= (free.check[currency] || free.check.NGN))) return { ignored: "card check doesn't match" };
    let acc = await store.findAccount({ email });
    const fresh = await store.addPayment({ reference: data.reference, account_id: acc?.id || null, email, plan: CHECK_PLAN, amount: data.amount, currency: data.currency || currency, paid_at: data.paid_at || data.paidAt || iso(now()) });
    if (!fresh && acc) return { account: acc, duplicate: true, trial: true };
    if (!acc) {
      // Round 3 review: only card checks WE started (sealed in startTrial) make accounts. A check paid straight on
      // Paystack with our public key (card testing with stolen cards) is refunded and ignored. And one card can
      // start at most CHECKS_PER_CARD free months.
      const refundOut = async why => {
        try { await paystack.refund(data.reference); } catch (e) { if (!/already|fully refunded/i.test(e.message)) console.error("blocked card check refund failed", data.reference, e.message); }
        console.error("card check outside the rules", data.reference, why);
        return { ignored: why };
      };
      const want = await sealFor(env, "trial", email, data.amount, String(data.currency || currency).toUpperCase());
      if (want && meta.seal !== want) return refundOut("card check we didn't start");
      const sigKey = String(data.authorization?.signature || "");
      if (sigKey) {
        let cards = {}; try { cards = (await store.getSetting(CARD_CHECKS)) || {}; } catch {}
        const seen = (cards[sigKey] || []).filter(e => e !== email);
        if (seen.length >= CHECKS_PER_CARD) return refundOut("this card already started free months");
        cards[sigKey] = [...seen, email].slice(-5);
        try { await store.setSetting(CARD_CHECKS, cards); } catch {}
      }
      // Pen test 3, 19 Dec: someone can pay the card check straight on Paystack with our public key, skipping /api/checkout.
      // So the sign-up rules are checked again here: public sign-ups open, and one free month per person.
      const why = await trialBlocked(email);
      if (why) {
        try { await paystack.refund(data.reference); } catch (e) { if (!/already|fully refunded/i.test(e.message)) console.error("blocked card check refund failed", data.reference, e.message); }
        console.error("card check outside the rules", data.reference, why);
        return { ignored: why };
      }
      acc = await newFreeAccount({ email, plan, currency, country: meta.country, fullName: meta.full_name, artistName: meta.artist_name, pageName: meta.page_name, customer: data.customer?.customer_code || null, holdName: true });
      await store.linkPayment(data.reference, acc.id);
    }
    // book the plan on this card for the day the free month ends
    const auth = data.authorization || {};
    if (!acc.subscription_code && auth.reusable && auth.authorization_code && acc.free_until) {
      try {
        const sub = await paystack.createSubscription({ customer: data.customer?.customer_code || email, plan: (await codes())[`${currency}:${plan}`], authorization: auth.authorization_code, start_date: iso(acc.free_until) });
        if (sub?.subscription_code) acc = (await store.updateAccount(acc.id, { subscription_code: sub.subscription_code, subscription_token: sub.email_token || null, cancel_at_period_end: false })) || acc;
      } catch (e) { console.error("could not book the plan on the card", email, e.message); }
    }
    // and give the check straight back
    let refunded = false;
    try { await paystack.refund(data.reference); refunded = true; }
    catch (e) {
      if (/already|fully refunded/i.test(e.message)) refunded = true;
      else {
        console.error("card check refund failed", data.reference, e.message);
        try { await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: acc.artist_name || "", email, page: acc.slug || "", topic: "Refund a card check by hand",
          message: `The automatic refund of the sign-up card check failed (${e.message}). Please refund Paystack payment ${data.reference} in the Paystack dashboard (Transactions > find it > Refund).` }); } catch {}
      }
    }
    const check = planMoney(data.amount, String(data.currency || currency).toUpperCase());
    if (!acc.user_id) acc = await sendLogin(acc, "welcome", { card: !!acc.subscription_code, check, price: planMoney(plans[currency][plan].amount, currency), plan });
    return { account: acc, created: fresh, trial: true, refunded, check };
  }

  /** A payment Paystack has confirmed. Creates or revives the account. Safe to run twice. */
  async function paymentConfirmed(data) {
    if (data.status && data.status !== "success") return { ignored: "not successful" };
    const meta = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
    if (meta.kind === PLAN_KIND && (meta.trial === true || meta.trial === "true")) return trialConfirmed(data, meta);
    const planCode = typeof data.plan === "string" ? data.plan : data.plan?.plan_code || data.plan_object?.plan_code;
    const byCode = splitKey(await planFromCode(planCode));
    const found = byCode || (meta.kind === PLAN_KIND ? splitKey(`${String(meta.currency || data.currency || "").toUpperCase()}:${meta.plan}`) : null);
    if (!found) return { ignored: "not an artist plan payment" };
    const { plan, currency } = found;
    // Pen test 2, 18 Dec: the money must have come to us. Otherwise an artist pays "the plan" into their OWN Paystack
    // account (their subaccount code is theirs to read) and gets a year for the price of Paystack's fee.
    if (!paidToUs(data)) { console.error("plan payment split away", data.reference); return { ignored: "plan payment went to a subaccount" }; }
    // Pen test, 18 Dec: a payment with no plan code of ours is only a plan payment if the full price was paid, in the
    // plan's currency. Otherwise anyone with our public Paystack key could pay ₦100 with "artist-plan" written on it
    // and get a year. (With our plan code, Paystack itself charges the plan's price.)
    if (!byCode && (String(data.currency || "").toUpperCase() !== currency || !(+data.amount >= plans[currency][plan].amount))) {
      console.error("plan payment too small", data.reference, data.amount, data.currency);
      return { ignored: "amount does not match the plan" };
    }
    const email = cleanEmail(data.customer?.email);
    const paidAt = data.paid_at || data.paidAt || data.transaction_date || iso(now());
    let acc = await store.findAccount({ email });
    // paid before the free month ran out: the paid time starts when the free time ends, so no free days are lost
    const from = acc?.free_until && new Date(acc.free_until) > new Date(paidAt) ? acc.free_until : paidAt;
    const until = iso(new Date(from).getTime() + plans[currency][plan].days * DAY);
    const fresh = await store.addPayment({ reference: data.reference, account_id: acc?.id || null, email, plan, amount: data.amount, currency: data.currency, paid_at: paidAt });
    if (!fresh && acc) return { account: acc, duplicate: true };

    if (!acc) {
      acc = await store.createAccount({
        email, plan, currency, country: meta.country || null, status: "active", paid_until: until,
        full_name: meta.full_name || null, artist_name: meta.artist_name || null,
        paystack_customer: data.customer?.customer_code || null,
      });
      await store.linkPayment(data.reference, acc.id);
      acc = await keepPageName(acc, meta.page_name);
      acc = await sendLogin(acc, "welcome");
      return { account: acc, created: true };
    }

    const held = await ownerHeld(acc);
    const wasDown = acc.status !== "active" && !held;
    acc = await store.updateAccount(acc.id, {
      plan, currency, status: held ? "locked" : "active", paid_until: later(acc.paid_until && new Date(acc.paid_until) > now() ? acc.paid_until : null, until),
      grace_until: null, reminders_sent: 0, last_reminder_at: null,
      paystack_customer: data.customer?.customer_code || acc.paystack_customer,
      ...(acc.beta && { beta: false }), // a beta tester who pays is a paying artist from now on
    });
    await store.linkPayment(data.reference, acc.id);
    if (!acc.slug) acc = await keepPageName(acc, meta.page_name);
    if (!acc.user_id) acc = await sendLogin(acc, "welcome");
    else if (wasDown) await mail.restored(acc.email, { name: acc.full_name, site });
    return { account: acc, revived: wasDown };
  }

  /**
   * Free first month: makes the account straight away, no payment. `via` = already signed in with Google/Apple as
   * this email (then they carry on to the Spotify step); otherwise we email them a link to get in, which also proves
   * the email is theirs. One free month per email: an email that already has an account signs in instead.
   */
  async function startFree({ email, fullName, artistName, plan, currency, country, pageName, via, beta = false }) {
    email = cleanEmail(email);
    if (!validEmail(email)) return { error: "Please check your email address." };
    currency = String(currency || "").toUpperCase();
    if (!plans[currency]) currency = currencyFor(plans, country);
    if (!plans[currency][plan]) plan = "monthly";
    if (await store.findAccount({ email })) return { error: "This email already has a page. Log in instead.", signIn: true };
    // pen test 2: one free month per person, not per spelling of their email (joe+2@gmail.com, j.o.e@gmail.com...)
    const fkey = emailKey(email);
    if (!beta) try { if (fkey && (await store.findAccount({ free_key: fkey }))) return { error: "This email already had a free month. Log in instead.", signIn: true }; } catch (e) { console.warn("free_key not checked (run supabase/schema.sql)", e.message); }
    // private beta (beta.js): free with no end date until the owner ends the beta, so no paid_until and no free_until yet
    const acc = await newFreeAccount({ email, plan, currency, country, fullName, artistName, pageName, userId: via?.id, beta, holdName: !via?.id });
    const until = acc.free_until || null;
    const done = beta ? { free: true, beta: true } : { free: true, freeUntil: until };
    if (via?.id) return { ...done, url: `${site}/welcome?free=1${beta ? "&beta=1" : ""}` };
    await sendLogin(acc, "welcome");
    return { ...done, checkEmail: true, email };
  }

  async function findBySubscription(data) {
    const code = data.subscription_code || data.subscription?.subscription_code;
    return (code && (await store.findAccount({ subscription_code: code }))) ||
      (await store.findAccount({ email: cleanEmail(data.customer?.email) }));
  }

  async function subscriptionCreated(data) {
    const found = splitKey(await planFromCode(data.plan?.plan_code));
    if (!found) return { ignored: "not an artist plan" };
    const acc = await store.findAccount({ email: cleanEmail(data.customer?.email) });
    // Paystack sometimes sends this before the payment news. Say "try again" so Paystack resends it.
    if (!acc) return { retry: true };
    if (acc.subscription_code && acc.subscription_code !== data.subscription_code) {
      // They paid again with a new card (for example from a reminder email): stop the old plan so it never charges twice.
      try { await paystack.disableSubscription(acc.subscription_code, acc.subscription_token); }
      catch (e) { console.error("could not stop old subscription", acc.subscription_code, e.message); }
    }
    const updated = await store.updateAccount(acc.id, {
      subscription_code: data.subscription_code,
      subscription_token: data.email_token,
      plan: found.plan, currency: found.currency,
      cancel_at_period_end: false,
      // pen test 2, 18 Dec: no extra time from the subscription news itself; time comes only from a payment that
      // reached us (charge.success / invoice), so a subscription paid into someone's own account gives nothing
    });
    return { account: (await rememberChargeDate(updated, data.next_payment_date)) || updated };
  }

  /** Pen test, 18 Dec: news about a subscription that isn't this account's current one (an old plan, an old retry) changes nothing. */
  const otherPlan = (acc, data) => { const code = data.subscription_code || data.subscription?.subscription_code; return !!(acc.subscription_code && code && code !== acc.subscription_code); };

  async function paymentFailed(data) {
    const acc = await findBySubscription(data);
    if (!acc) return { ignored: "unknown account" };
    if (otherPlan(acc, data)) return { ignored: "not the current plan" };
    if (isOwner(acc, env)) return { ignored: "the owner's own account never pays" };
    if (acc.status !== "active") return { account: acc };
    const updated = await store.updateAccount(acc.id, {
      status: "past_due", grace_until: iso(now().getTime() + graceDays * DAY),
      reminders_sent: 1, last_reminder_at: iso(now()),
    });
    await mail.paymentFailed(acc.email, { name: acc.full_name, payUrl: renewUrl(acc), days: graceDays, site });
    return { account: updated };
  }

  async function subscriptionStopped(data, why) {
    const acc = await findBySubscription(data);
    if (!acc || acc.subscription_code !== (data.subscription_code || data.subscription?.subscription_code)) return { ignored: "not the current plan" };
    // The page stays live until the time already paid for runs out; the daily check locks it after that.
    return { account: await store.updateAccount(acc.id, { cancel_at_period_end: true }), why };
  }

  /** A renewal Paystack has collected (sent alongside, or instead of, the payment news). */
  async function invoicePaid(data) {
    if (!(data.paid === true || data.status === "success")) return { ignored: "invoice not paid" };
    const acc = await findBySubscription(data);
    if (!acc) return { ignored: "unknown account" };
    if (otherPlan(acc, data)) return { ignored: "not the current plan" };
    // pen test 2: the renewal money must have come to us (a subscription can be split to someone's own account)
    const ref = data.transaction?.reference;
    if (ref) { const tx = await paystack.verify(ref).catch(() => null); if (tx && !paidToUs(tx)) return { ignored: "renewal went to a subaccount" }; }
    const held = await ownerHeld(acc);
    const wasDown = acc.status !== "active" && !held;
    const updated = await store.updateAccount(acc.id, {
      status: held ? "locked" : "active", grace_until: null, reminders_sent: 0, last_reminder_at: null,
      paid_until: later(acc.paid_until, data.subscription?.next_payment_date || null),
    });
    if (wasDown) await mail.restored(acc.email, { name: acc.full_name, site });
    return { account: (await rememberChargeDate(updated, data.subscription?.next_payment_date)) || updated };
  }

  /**
   * The day Paystack will next charge the card, for the renewal heads-up email. Saved on its own, so that if the
   * new columns aren't in the database yet (schema.sql not re-run) nothing else stops working.
   */
  async function rememberChargeDate(acc, date) {
    if (!acc || !date || isNaN(new Date(date)) || (acc.next_charge_at && new Date(acc.next_charge_at).getTime() === new Date(date).getTime())) return null;
    try { return await store.updateAccount(acc.id, { next_charge_at: iso(date) }); }
    catch (e) { console.warn("next_charge_at not saved (run supabase/schema.sql)", e.message); return null; }
  }

  /** Paystack makes the next invoice about 3 days before it charges: it carries the exact charge date. */
  async function invoiceCreated(data) {
    const acc = await findBySubscription(data);
    if (!acc) return { ignored: "unknown account" };
    return { account: (await rememberChargeDate(acc, data.subscription?.next_payment_date)) || acc };
  }

  /**
   * Daily: "Your plan renews on DATE for AMOUNT". Only for artists with a Paystack plan that is still set to renew.
   * If we don't know the next charge date yet (or it has passed), we ask Paystack, a few accounts per day at most.
   */
  async function renewalHeadsUp(acc, t, budget, log) {
    let when = acc.next_charge_at, amount = null;
    if ((!when || new Date(when).getTime() <= t) && budget.asks > 0) {
      budget.asks--;
      try {
        const sub = await paystack.fetchSubscription(acc.subscription_code);
        // "non-renewing"/"cancelled"/"complete" = no charge coming; "attention" = the last charge failed (those emails handle it)
        if (!sub || sub.status !== "active") return;
        when = sub.next_payment_date || null;
        amount = Number(sub.amount) || null;
        if (when) await rememberChargeDate(acc, when);
      } catch (e) { console.error("could not ask Paystack for the next charge date", acc.email, e.message); return; }
    }
    if (!when) return;
    const left = Math.ceil((new Date(when).getTime() - t) / DAY);
    if (left < 1) return;
    const due = (RENEW_NOTICE[acc.plan] || RENEW_NOTICE.monthly).filter(d => left <= d).sort((a, b) => a - b)[0];
    if (!due) return;
    const day = iso(when).slice(0, 10), [sentDay, sentStage] = String(acc.renew_notice || "").split(":");
    if (sentDay === day && Number(sentStage) <= due) return; // this one (or a later one) already went out
    // mark it first: if that can't be saved, send nothing (better no email than the same email every day)
    try { await store.updateAccount(acc.id, { renew_notice: `${day}:${due}` }); }
    catch (e) { console.warn("renew_notice not saved (run supabase/schema.sql)", e.message); return; }
    const currency = acc.currency || "NGN", plan = plans[currency]?.[acc.plan];
    const minor = plan?.amount || amount;
    await mail.renewing(acc.email, {
      name: acc.full_name, date: when, days: left, plan: acc.plan,
      amount: minor ? planMoney(minor, currency) : null, accountUrl: `${site}/account`, site,
    });
    log.push(`renewal heads-up ${acc.email} (${left} days, ${day})`);
  }

  async function cardsExpiring(list) {
    for (const item of Array.isArray(list) ? list : []) {
      const acc = await findBySubscription(item);
      if (acc && acc.status === "active") await mail.cardExpiring(acc.email, { name: acc.full_name, site, accountUrl: `${site}/account` });
    }
    return { ok: true };
  }

  /** Paystack's news, sent to /api/paystack/webhook (the signature is checked before this). */
  async function handleEvent(evt) {
    const d = evt?.data || {};
    switch (evt?.event) {
      case "charge.success": return paymentConfirmed(d);
      case "subscription.create": return subscriptionCreated(d);
      case "invoice.payment_failed": return paymentFailed(d);
      case "invoice.update": return invoicePaid(d);
      case "invoice.create": return invoiceCreated(d);
      case "subscription.not_renew": return subscriptionStopped(d, "not_renew");
      case "subscription.disable": return subscriptionStopped(d, "disabled");
      case "subscription.expiring_cards": return cardsExpiring(d);
      default: return { ignored: evt?.event || "no event" };
    }
  }

  /**
   * Cancel from the dashboard (Settings > Plan). Paystack stops charging straight away; the page stays live
   * until the time already paid for runs out, then the daily check pauses it.
   */
  async function cancelPlan(acc) {
    if (acc.status !== "active") return { error: "Your plan isn't active, so there's nothing to cancel." };
    if (acc.cancel_at_period_end) return { account: acc };
    if (acc.subscription_code) {
      try { await paystack.disableSubscription(acc.subscription_code, acc.subscription_token); }
      catch (e) {
        // already off at Paystack is fine; anything else and we must not say "cancelled"
        if (!/not active|already|cancel/i.test(e.message)) { console.error("cancel failed", acc.email, e.message); return { error: "Paystack didn't answer. Please try again in a minute." }; }
      }
    }
    const updated = await store.updateAccount(acc.id, { cancel_at_period_end: true });
    try { await mail.planCancelled(acc.email, { name: acc.full_name, until: acc.paid_until, payUrl: renewUrl(acc), site }); } catch (e) { console.error("cancel email", e.message); }
    return { account: updated };
  }

  /**
   * Free days back after a pause that was our mistake (Terms section 14, Joshua 19 Dec 2026). The paid-up date moves
   * on by `days`; if Paystack charges their card on a plan, that plan is booked again on the same card so the next
   * charge moves by the same days (Paystack can't move a charge date, so: stop the old one, start a new one).
   * Returns { account, moved } or { error }. If Paystack won't rebook, the days still count here and support is told.
   */
  /** The owner paused this page (worker/owner.js "owner_paused"): paying keeps the plan going but must NOT bring the
   *  page back (round 2 review, 19 Dec). The pause remembers "active" so Restore puts it back as a paid page. */
  async function ownerHeld(acc) {
    if (!acc || acc.status !== "locked") return false;
    let paused;
    try { paused = (await store.getSetting("owner_paused")) || {}; } catch { return true; } // can't tell: keep it paused (fails closed)
    const mine = paused[acc.id];
    if (!mine) return false;
    try { paused[acc.id] = { ...mine, prev: { status: "active", grace_until: null } }; await store.setSetting("owner_paused", paused); } catch {}
    return true;
  }

  async function addFreeDays(acc, days) {
    days = Math.max(0, Math.min(366, Math.round(Number(days) || 0)));
    if (!acc || !days) return { account: acc, moved: false };
    const later = d => iso(Math.max(new Date(d || 0).getTime(), now().getTime()) + days * DAY);
    const patch = { paid_until: later(acc.paid_until) };
    if (acc.free_until && new Date(acc.free_until) > now()) patch.free_until = later(acc.free_until);
    let moved = false;
    if (acc.subscription_code && !acc.cancel_at_period_end) {
      try {
        const sub = await paystack.fetchSubscription(acc.subscription_code);
        const auth = sub?.authorization?.authorization_code, plan = sub?.plan?.plan_code, customer = sub?.customer?.customer_code || acc.email;
        if (!auth || !plan) throw new Error("no saved card or plan on the subscription");
        const fresh = await paystack.createSubscription({ customer, plan, authorization: auth, start_date: patch.paid_until });
        if (!fresh?.subscription_code) throw new Error("Paystack didn't return a new subscription");
        try { await paystack.disableSubscription(acc.subscription_code, acc.subscription_token); } catch (e) { if (!/not active|already|cancel/i.test(e.message)) throw e; }
        Object.assign(patch, { subscription_code: fresh.subscription_code, subscription_token: fresh.email_token || null, renew_notice: null });
        moved = true;
      } catch (e) {
        console.error("free days: next charge not moved", acc.email, e.message);
        try { await mail.support(env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", { artist: acc.artist_name || acc.spotify_name || "", email: acc.email, page: acc.slug || "", topic: "Move a charge date by hand", message: `We added ${days} free days to ${acc.email}'s plan (now paid until ${patch.paid_until.slice(0, 10)}), but Paystack wouldn't move their next card charge: ${e.message}. Please check their subscription in Paystack.` }); } catch {}
      }
    }
    return { account: await store.updateAccount(acc.id, patch), moved };
  }

  /** Changed their mind before the plan ran out: Paystack starts charging again on the same date. */
  async function restartPlan(acc) {
    if (!acc.cancel_at_period_end) return { account: acc };
    const stillPaid = acc.status === "active" && acc.paid_until && new Date(acc.paid_until) > now();
    if (stillPaid && acc.subscription_code) {
      try {
        await paystack.enableSubscription(acc.subscription_code, acc.subscription_token);
        return { account: await store.updateAccount(acc.id, { cancel_at_period_end: false }) };
      } catch (e) { console.error("restart failed", acc.email, e.message); }
    }
    // the plan has run out (or Paystack won't restart it): pay again on the normal page
    return { url: renewUrl(acc) };
  }

  /** Back from Paystack (the welcome page asks right after payment, so the artist doesn't wait for the webhook): checks the payment with Paystack itself, and makes sure the account exists. */
  async function checkPayment(reference) {
    if (!/^[A-Za-z0-9._=-]{3,100}$/.test(String(reference || ""))) return { status: "unknown" };
    let tx;
    try { tx = await paystack.verify(reference); }
    catch (e) { if (e.status >= 500 || !e.status) throw e; return { status: "unknown" }; } // Paystack doesn't know this reference
    if (!tx || !paidTx(tx)) return { status: tx?.status === "abandoned" || tx?.status === "failed" ? "failed" : "pending" };
    const r = await paymentConfirmed({ ...tx, status: "success" });
    if (r.ignored || !r.account) return { status: "unknown" };
    return { status: "paid", account: r.account, tx };
  }
  async function confirmReference(reference) {
    const r = await checkPayment(reference);
    return r.status === "paid" ? { status: "paid", email: r.account.email } : { status: r.status };
  }

  /**
   * The site owner's own account (Joshua, 18 Dec 2026: "my test shouldn't be charged"): free for good. Paystack's
   * renewal is switched off (once; tried again the next day if Paystack doesn't answer), and the page is never paused.
   */
  async function ownerFree(acc, log) {
    const patch = {};
    if (acc.subscription_code) {
      try { await paystack.disableSubscription(acc.subscription_code, acc.subscription_token); patch.subscription_code = null; }
      catch (e) { if (/not active|already|cancel|not found/i.test(e.message)) patch.subscription_code = null; else console.error("owner renewal not switched off", e.message); }
    }
    if (acc.status !== "active") Object.assign(patch, { status: "active", grace_until: null });
    if (acc.cancel_at_period_end || acc.reminders_sent) Object.assign(patch, { cancel_at_period_end: false, reminders_sent: 0 });
    if (Object.keys(patch).length) { await store.updateAccount(acc.id, patch); log.push(`owner kept free ${acc.email}`); }
  }

  /** Runs once a day: reminders, grace periods and locking. */
  async function dailyCheck() {
    const t = now().getTime();
    const log = [], budget = { asks: 10 }; // at most 10 questions to Paystack per day (the free plan allows 50 web calls per run)
    for (const acc of [...await store.accountsByStatus("past_due"), ...await store.accountsByStatus("locked"), ...await store.accountsByStatus("active")]) {
      if (isOwner(acc, env)) await ownerFree(acc, log);
    }
    for (const acc of await store.accountsByStatus("past_due")) {
      if (isOwner(acc, env)) continue;
      if (acc.grace_until && t >= new Date(acc.grace_until).getTime()) {
        await store.updateAccount(acc.id, { status: "locked" });
        await mail.paused(acc.email, { name: acc.full_name, payUrl: renewUrl(acc), site });
        log.push(`locked ${acc.email}`);
      } else if (acc.reminders_sent < 3 && (!acc.last_reminder_at || t - new Date(acc.last_reminder_at).getTime() >= 2 * DAY)) {
        const days = Math.max(1, Math.ceil((new Date(acc.grace_until).getTime() - t) / DAY));
        await store.updateAccount(acc.id, { reminders_sent: acc.reminders_sent + 1, last_reminder_at: iso(t) });
        await mail.reminder(acc.email, { name: acc.full_name, payUrl: renewUrl(acc), days, site });
        log.push(`reminded ${acc.email}`);
      }
    }
    for (const acc of await store.accountsByStatus("active")) {
      if (!acc.paid_until || isOwner(acc, env)) continue;
      const over = t - new Date(acc.paid_until).getTime();
      // free first month, not paid yet: reminders with 10 and 3 days left, then the page pauses until they pay
      if (acc.free_until && !acc.subscription_code && new Date(acc.free_until).getTime() >= new Date(acc.paid_until).getTime()) {
        if (over >= 0) {
          await store.updateAccount(acc.id, { status: "locked" });
          await mail.freeEnded(acc.email, { name: acc.full_name, payUrl: renewUrl(acc), site });
          log.push(`free month over ${acc.email}`);
          continue;
        }
        const left = Math.ceil(-over / DAY), due = free.remindAt.filter(d => left <= d).length;
        if (due > (acc.reminders_sent || 0)) {
          await store.updateAccount(acc.id, { reminders_sent: due, last_reminder_at: iso(t) });
          await mail.freeEnding(acc.email, { name: acc.full_name, payUrl: renewUrl(acc), days: left, until: acc.paid_until, site });
          log.push(`free month reminder ${acc.email} (${left} days left)`);
        }
        continue;
      }
      // free month with a card saved (card at sign-up, 18 Dec): reminders with 10 and 3 days left saying when we'll
      // charge and how much, with the way to cancel (card rules: at least 7 days' notice before a trial's first charge)
      if (acc.free_until && acc.subscription_code && !acc.cancel_at_period_end && new Date(acc.free_until).getTime() > t) {
        const left = Math.ceil((new Date(acc.free_until).getTime() - t) / DAY), due = free.remindAt.filter(d => left <= d).length;
        if (due > (acc.reminders_sent || 0)) {
          await store.updateAccount(acc.id, { reminders_sent: due, last_reminder_at: iso(t) });
          const currency = acc.currency || "NGN", p = plans[currency]?.[acc.plan];
          await mail.trialEnding(acc.email, { name: acc.full_name, days: left, date: acc.free_until, plan: acc.plan, amount: p ? planMoney(p.amount, currency) : null, accountUrl: `${site}/account`, site });
          log.push(`free month (card saved) reminder ${acc.email} (${left} days left)`);
        }
        continue;
      }
      if (acc.cancel_at_period_end && over >= 0) {
        await store.updateAccount(acc.id, { status: "locked" });
        // cancelled during the free month (card at sign-up): it's the free month that ended, nothing was ever charged
        const inFree = acc.free_until && new Date(acc.free_until).getTime() >= new Date(acc.paid_until).getTime();
        await mail[inFree ? "freeEnded" : "ended"](acc.email, { name: acc.full_name, payUrl: renewUrl(acc), site });
        log.push(`ended ${acc.email}`);
      } else if (!acc.cancel_at_period_end && over >= 2 * DAY) {
        // The renewal never came through (and no failure news either): treat it as a failed payment.
        log.push(`overdue ${acc.email}`);
        await paymentFailed({ subscription_code: acc.subscription_code, customer: { email: acc.email } });
      } else if (!acc.cancel_at_period_end && acc.subscription_code) {
        try { await renewalHeadsUp(acc, t, budget, log); } catch (e) { console.error("renewal heads-up", acc.email, e.message); }
      }
    }
    return log;
  }

  return { plans, free, startFree, startTrial, startCheckout, handleEvent, confirmReference, checkPayment, dailyCheck, paymentConfirmed, renewUrl, cancelPlan, restartPlan, addFreeDays };
}

/** What the artist's own pages and dashboard need to know about their account. */
export function accountSummary(acc, env, now = new Date()) {
  if (!acc) return null;
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  return {
    email: acc.email,
    fullName: acc.full_name,
    artistName: acc.artist_name || acc.spotify_name,
    slug: acc.slug,
    plan: acc.plan,
    status: acc.status,
    locked: acc.status === "locked",
    paidUntil: acc.paid_until,
    // first month free: no charge until this date
    freeUntil: acc.free_until && new Date(acc.free_until) > now ? acc.free_until : null,
    // card at sign-up: a card is saved and the plan starts on it when the free month ends
    cardSaved: !!acc.subscription_code,
    // the free month ran out and they haven't paid yet (dashboard says "Your free month has ended")
    freeEnded: !!(acc.free_until && new Date(acc.free_until) <= now && !acc.subscription_code),
    // private beta tester: free until the owner ends the beta (then the normal free month starts)
    beta: !!acc.beta,
    graceUntil: acc.grace_until,
    endsAtPeriodEnd: !!acc.cancel_at_period_end,
    onboarded: !!acc.onboarded,
    spotifyUrl: acc.spotify_url,
    currency: acc.currency || null,
    country: acc.country || null,
    payUrl: `${site}/join?plan=${acc.plan}&currency=${acc.currency || ""}&email=${encodeURIComponent(acc.email)}&renew=1`,
  };
}
