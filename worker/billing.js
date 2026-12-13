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
import { reservedSlug as isReserved } from "./pages.js";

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
 * Free first month (Joshua, 13 Dec 2026): every new artist adds a card and pays nothing today.
 * Paystack has no built-in free trial, so (as Paystack's own help page suggests) we check the card with a tiny
 * amount, give it straight back (refund), and start the subscription with its first charge FREE_DAYS later.
 * FREE_DAYS = "0" switches it off. One free month per email and per card.
 */
export function freeSettings(env) {
  const days = Math.max(0, parseInt(env.FREE_DAYS ?? "30", 10) || 0);
  const check = { NGN: Number(env.CARD_CHECK_NGN || 10000), USD: Number(env.CARD_CHECK_USD || 200) }; // ₦100 / $2 (Paystack: lower amounts fail on some cards), refunded straight away
  return { days, check };
}

// Prices before the Paystack fee, in kobo / cents. ₦7,000 and ₦70,000 = $5 and $50 at about ₦1,400 to $1.
const DEFAULT_PRICES = { NGN: { MONTHLY: 700000, YEARLY: 7000000 }, USD: { MONTHLY: 500, YEARLY: 5000 } };

/** Which currency an artist pays in: naira in Nigeria, dollars elsewhere when dollars are switched on. */
export function currencyFor(plans, country) {
  const have = Object.keys(plans);
  if (String(country || "").toUpperCase() === "NG" && have.includes("NGN")) return "NGN";
  return have.includes("USD") ? "USD" : have[0];
}

export const cleanEmail = e => String(e || "").trim().toLowerCase();
const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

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

  async function sendLogin(acc, kind) {
    try {
      const link = await store.createLoginLink(acc.email);
      if (link.userId && link.userId !== acc.user_id) acc = await store.updateAccount(acc.id, { user_id: link.userId });
      await mail[kind](acc.email, { name: acc.full_name, link: loginUrl(link), site, freeUntil: acc.free_until && new Date(acc.free_until) > now() ? acc.free_until : null });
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
    if (!slug || slug === "artist" || isReserved(slug)) return acc;
    try {
      const taken = await store.findAccount({ slug });
      if (taken && taken.id !== acc.id) return acc;
      return (await store.updateAccount(acc.id, { slug })) || acc;
    } catch (e) {
      console.error("could not keep page name", slug, e.message);
      return acc;
    }
  }

  /** Step 1: the artist picks a plan and is sent to Paystack's secure payment page. */
  async function startCheckout({ email, fullName, artistName, plan, currency, country, pageName }) {
    email = cleanEmail(email);
    if (!validEmail(email)) return { error: "Please check your email address." };
    currency = String(currency || "").toUpperCase();
    if (!plans[currency]) currency = currencyFor(plans, country);
    if (!plans[currency][plan]) return { error: "Please pick monthly or yearly." };
    const p = plans[currency][plan];
    const existing = await store.findAccount({ email });
    // Paying again for the plan they already have makes no sense; switching monthly <-> yearly is fine:
    // the new plan starts today and the old one is stopped once Paystack confirms the new one (subscriptionCreated).
    if (existing && existing.status === "active" && !existing.cancel_at_period_end && new Date(existing.paid_until) > now() && existing.plan === plan)
      return { error: `This email already has an active ${plan} plan. Sign in instead.`, signIn: true };
    const code = (await codes())[`${currency}:${plan}`];
    const common = { country: String(country || "").toUpperCase().slice(0, 2), full_name: String(fullName || "").slice(0, 80), artist_name: String(artistName || "").slice(0, 80), page_name: pageName ? slugify(pageName) : "" };
    // brand-new artist: first month free. We only check the card today (tiny amount, refunded), no plan charge.
    if (!existing && free.days > 0) {
      const check = free.check[currency] || free.check.USD;
      const init = await paystack.initialize({
        email, amount: check, currency, callback_url: `${site}/welcome`, channels: ["card"],
        metadata: { kind: PLAN_KIND, trial: true, free_days: free.days, plan, currency, price: p.price, fee: p.fee, ...common },
      });
      return { url: init.authorization_url, reference: init.reference, price: p.price, fee: p.fee, amount: p.amount, currency, freeDays: free.days, today: 0 };
    }
    const init = await paystack.initialize({
      email,
      amount: p.amount,
      currency,
      plan: code,
      callback_url: `${site}/welcome`,
      channels: ["card"],
      metadata: { kind: PLAN_KIND, plan, currency, price: p.price, fee: p.fee, country: String(country || "").toUpperCase().slice(0, 2), full_name: String(fullName || "").slice(0, 80), artist_name: String(artistName || "").slice(0, 80), page_name: pageName ? slugify(pageName) : "" },
    });
    return { url: init.authorization_url, reference: init.reference, price: p.price, fee: p.fee, amount: p.amount, currency };
  }

  /** A payment Paystack has confirmed. Creates or revives the account. Safe to run twice. */
  async function paymentConfirmed(data) {
    if (data.status && data.status !== "success") return { ignored: "not successful" };
    const meta = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
    const planCode = typeof data.plan === "string" ? data.plan : data.plan?.plan_code || data.plan_object?.plan_code;
    const found = splitKey(await planFromCode(planCode)) || (meta.kind === PLAN_KIND ? splitKey(`${String(meta.currency || data.currency || "").toUpperCase()}:${meta.plan}`) : null);
    if (!found) return { ignored: "not an artist plan payment" };
    const { plan, currency } = found;
    if (meta.trial && !planCode) return freeMonthStarted(data, found, meta);
    const email = cleanEmail(data.customer?.email);
    const paidAt = data.paid_at || data.paidAt || data.transaction_date || iso(now());
    const until = iso(new Date(paidAt).getTime() + plans[currency][plan].days * DAY);

    let acc = await store.findAccount({ email });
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

    const wasDown = acc.status !== "active";
    acc = await store.updateAccount(acc.id, {
      plan, currency, status: "active", paid_until: later(acc.paid_until && new Date(acc.paid_until) > now() ? acc.paid_until : null, until),
      grace_until: null, reminders_sent: 0, last_reminder_at: null,
      paystack_customer: data.customer?.customer_code || acc.paystack_customer,
    });
    await store.linkPayment(data.reference, acc.id);
    if (!acc.slug) acc = await keepPageName(acc, meta.page_name);
    if (!acc.user_id) acc = await sendLogin(acc, "welcome");
    else if (wasDown) await mail.restored(acc.email, { name: acc.full_name, site });
    return { account: acc, revived: wasDown };
  }

  // One free month per card: a private note in R2 (never public), named by a hash of Paystack's card signature.
  const cardKey = async sig => "trials/" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(sig))))].map(b => b.toString(16).padStart(2, "0")).join("");
  async function cardHadFreeMonth(sig) {
    if (!sig || !env.PHOTOS) return false;
    try { return !!(await env.PHOTOS.get(await cardKey(sig))); } catch { return false; }
  }
  async function rememberCard(sig, email) {
    if (!sig || !env.PHOTOS) return;
    try { await env.PHOTOS.put(await cardKey(sig), email, { httpMetadata: { contentType: "text/plain" } }); } catch (e) { console.error("could not note free-month card", e.message); }
  }

  /** The card check for a free first month went through: make the account, start the plan later, give the check back. */
  async function freeMonthStarted(data, { plan, currency }, meta) {
    const email = cleanEmail(data.customer?.email);
    const auth = data.authorization || {};
    let acc = await store.findAccount({ email });
    const fresh = await store.addPayment({ reference: data.reference, account_id: acc?.id || null, email, plan: "card-check", amount: data.amount, currency: data.currency, paid_at: data.paid_at || data.paidAt || iso(now()) });
    if (!fresh && acc) return { account: acc, duplicate: true };

    // free only for a brand-new email AND a card that hasn't had a free month before; otherwise the plan starts today
    const isFree = !acc && !(await cardHadFreeMonth(auth.signature));
    const days = Number(meta.free_days) || free.days;
    const start = isFree ? new Date(now().getTime() + days * DAY)
      : new Date(Math.max(now().getTime() + 3600e3, acc?.paid_until ? new Date(acc.paid_until).getTime() : 0));

    let created = false;
    if (!acc) {
      acc = await store.createAccount({
        email, plan, currency, country: meta.country || null, status: "active", paid_until: iso(start),
        full_name: meta.full_name || null, artist_name: meta.artist_name || null,
        paystack_customer: data.customer?.customer_code || null,
      });
      created = true;
    } else {
      acc = await store.updateAccount(acc.id, { plan, currency, status: "active", paid_until: iso(start), grace_until: null, paystack_customer: data.customer?.customer_code || acc.paystack_customer });
    }
    await store.linkPayment(data.reference, acc.id);
    if (isFree) {
      await rememberCard(auth.signature, email);
      // the dashboard shows "First month free" until this date (needs the free_until column; sign-up works without it)
      try { acc = (await store.updateAccount(acc.id, { free_until: iso(start) })) || acc; } catch (e) { console.warn("free_until not saved (run supabase/schema.sql)", e.message); }
    }

    // Paystack charges the plan by itself from `start`, on the same card
    let planOn = false;
    if (auth.authorization_code && auth.reusable !== false) {
      try {
        await paystack.createSubscription({ customer: data.customer?.customer_code || email, plan: (await codes())[`${currency}:${plan}`], authorization: auth.authorization_code, start_date: iso(start) });
        planOn = true;
      } catch (e) { console.error("could not start plan after card check", email, e.message); }
    } else console.error("card can't be charged again, plan not started", email);
    // the card check goes straight back (if the plan couldn't start, the usual reminder emails ask them to pay when the month ends)
    try { await paystack.refund(data.reference); } catch (e) { console.error("card check refund failed", data.reference, e.message); }

    if (!acc.slug) acc = await keepPageName(acc, meta.page_name);
    if (created || !acc.user_id) acc = await sendLogin(acc, "welcome");
    return { account: acc, created, free: isFree, planOn };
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
      paid_until: later(acc.paid_until, data.next_payment_date || null),
    });
    return { account: updated };
  }

  async function paymentFailed(data) {
    const acc = await findBySubscription(data);
    if (!acc) return { ignored: "unknown account" };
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
    const wasDown = acc.status !== "active";
    const updated = await store.updateAccount(acc.id, {
      status: "active", grace_until: null, reminders_sent: 0, last_reminder_at: null,
      paid_until: later(acc.paid_until, data.subscription?.next_payment_date || null),
    });
    if (wasDown) await mail.restored(acc.email, { name: acc.full_name, site });
    return { account: updated };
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
    if (!tx || tx.status !== "success") return { status: tx?.status === "abandoned" || tx?.status === "failed" ? "failed" : "pending" };
    const r = await paymentConfirmed(tx);
    if (r.ignored || !r.account) return { status: "unknown" };
    return { status: "paid", account: r.account, tx };
  }
  async function confirmReference(reference) {
    const r = await checkPayment(reference);
    return r.status === "paid" ? { status: "paid", email: r.account.email } : { status: r.status };
  }

  /** Runs once a day: reminders, grace periods and locking. */
  async function dailyCheck() {
    const t = now().getTime();
    const log = [];
    for (const acc of await store.accountsByStatus("past_due")) {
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
      if (!acc.paid_until) continue;
      const over = t - new Date(acc.paid_until).getTime();
      if (acc.cancel_at_period_end && over >= 0) {
        await store.updateAccount(acc.id, { status: "locked" });
        await mail.ended(acc.email, { name: acc.full_name, payUrl: renewUrl(acc), site });
        log.push(`ended ${acc.email}`);
      } else if (!acc.cancel_at_period_end && over >= 2 * DAY) {
        // The renewal never came through (and no failure news either): treat it as a failed payment.
        log.push(`overdue ${acc.email}`);
        await paymentFailed({ subscription_code: acc.subscription_code, customer: { email: acc.email } });
      }
    }
    return log;
  }

  return { plans, free, startCheckout, handleEvent, confirmReference, checkPayment, dailyCheck, paymentConfirmed, renewUrl, cancelPlan, restartPlan };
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
    graceUntil: acc.grace_until,
    endsAtPeriodEnd: !!acc.cancel_at_period_end,
    onboarded: !!acc.onboarded,
    spotifyUrl: acc.spotify_url,
    currency: acc.currency || null,
    payUrl: `${site}/join?plan=${acc.plan}&currency=${acc.currency || ""}&email=${encodeURIComponent(acc.email)}&renew=1`,
  };
}
