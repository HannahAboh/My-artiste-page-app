// Safety checks for plans and payments, run with: npm test
// Uses pretend versions of Supabase, Paystack and email, so no real accounts are touched.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { makeBilling, parseSpotify, slugify, accountSummary } from "../worker/billing.js";
import { validSignature } from "../worker/paystack.js";
import { handle } from "../worker/index.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const DAY = 86400000;

function world(start = "2026-12-01T09:00:00Z", { freeDays = "0" } = {}) {
  let clock = new Date(start).getTime();
  const accounts = [], payments = new Map(), sent = [], disabled = [], users = new Set();
  let id = 0;
  const settings = {}; // the real store has a settings table (owner pauses, card checks...)
  const store = {
    async getSetting(k) { return settings[k] ?? null; },
    async setSetting(k, v) { settings[k] = JSON.parse(JSON.stringify(v)); },
    async findAccount(f) { const [[k, v]] = Object.entries(f); return v == null || v === "" ? null : accounts.find(a => a[k] === v) || null; },
    async accountsByStatus(s) { return accounts.filter(a => a.status === s).map(a => ({ ...a })); },
    async createAccount(row) { const a = { id: `acc${++id}`, user_id: null, reminders_sent: 0, cancel_at_period_end: false, onboarded: false, ...row }; accounts.push(a); return { ...a }; },
    async updateAccount(aid, patch) { const a = accounts.find(x => x.id === aid); Object.assign(a, patch); return { ...a }; },
    async addPayment(row) { if (payments.has(row.reference)) return false; payments.set(row.reference, row); return true; },
    async linkPayment(ref, aid) { payments.get(ref).account_id = aid; },
    async createLoginLink(email) { const type = users.has(email) ? "recovery" : "invite"; users.add(email); return { type, tokenHash: `hash-${email}`, userId: `user-${email}` }; },
  };
  const paystack = {
    async findOrCreatePlan(p) { return p.currency === "USD" ? `PLN_${p.key}` : `PLN_${p.currency}_${p.key}`; },
    async initialize(body) { return { authorization_url: `https://checkout.paystack.com/x?plan=${body.plan}`, reference: "ref-init", body }; },
    async verify(ref) { return payments.has(ref) || ref === "ref-paid" ? { status: "success", reference: ref, amount: 500, currency: "USD", paid_at: new Date(clock).toISOString(), plan: "PLN_monthly", customer: { email: "ada@example.com" }, metadata: { kind: "artist-plan", plan: "monthly" } } : { status: "abandoned" }; },
    async disableSubscription(code) { disabled.push(code); },
    async createSubscription(body) { subs.push(body); return { subscription_code: "SUB_T" }; },
    async refund(ref) { refunds.push(ref); },
    async fetchSubscription(code) { asked.push(code); return subInfo[code] || null; },
  };
  const subInfo = {}, asked = [];
  const subs = [], refunds = [], r2 = new Map();
  const mail = new Proxy({}, { get: (_, kind) => async (to, data) => { sent.push({ kind, to, ...data }); } });
  const env = { SITE_URL: "https://myartistepage.com", PLAN_CURRENCIES: "NGN,USD", PRICE_USD_MONTHLY: "500", PRICE_USD_YEARLY: "5000", GRACE_DAYS: "7", FREE_DAYS: freeDays,
    PHOTOS: { async get(k) { return r2.get(k) || null; }, async put(k, v) { r2.set(k, v); } } };
  const billing = makeBilling({ store, paystack, mail, env, now: () => new Date(clock) });
  return { billing, accounts, payments, sent, disabled, env, subs, refunds, r2, subInfo, asked, store, tick: days => { clock += days * DAY; }, now: () => clock };
}

const charge = (over = {}) => ({
  event: "charge.success",
  data: { status: "success", reference: "ref1", amount: 500, currency: "USD", paid_at: "2026-12-01T09:00:00Z",
    customer: { email: "Ada@Example.com", customer_code: "CUS_1" }, plan: { plan_code: "PLN_monthly" },
    metadata: { kind: "artist-plan", plan: "monthly", full_name: "Ada Okafor", artist_name: "Ada" }, ...over },
});
const subCreate = (code = "SUB_1", email = "ada@example.com") => ({
  event: "subscription.create",
  data: { subscription_code: code, email_token: `tok-${code}`, next_payment_date: "2027-01-01T09:00:00Z", plan: { plan_code: "PLN_monthly" }, customer: { email } },
});

// --- checkout ---
{
  const w = world();
  const r = await w.billing.startCheckout({ email: " Ada@Example.com ", fullName: "Ada", plan: "monthly", currency: "USD" });
  assert.match(r.url, /PLN_monthly/);
  // the Paystack fee is added on top of the price (Joshua, 30 Nov)
  assert.deepEqual([r.price, r.fee, r.amount, r.currency], [500, 21, 521, "USD"]);
  const ng = await w.billing.startCheckout({ email: "b@b.co", fullName: "B", plan: "monthly", country: "NG" });
  assert.deepEqual([ng.price, ng.fee, ng.amount, ng.currency], [500000, 17800, 517800, "NGN"]);
  assert.match(ng.url, /PLN_NGN_monthly/);
  assert.equal((await w.billing.startCheckout({ email: "nope", plan: "monthly" })).error, "Please check your email address.");
  assert.ok((await w.billing.startCheckout({ email: "a@b.co", plan: "weekly" })).error);
  ok("checkout sends the artist to Paystack with the right plan and currency, fee on top, and rejects bad input");
}

// --- payment creates the account once, sends one welcome email ---
{
  const w = world();
  const r = await w.billing.handleEvent(charge());
  assert.ok(r.created);
  assert.equal(w.accounts.length, 1);
  const a = w.accounts[0];
  assert.equal(a.email, "ada@example.com");
  assert.equal(a.status, "active");
  assert.equal(a.user_id, "user-ada@example.com");
  assert.equal(a.full_name, "Ada Okafor");
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].kind, "welcome");
  assert.equal(w.sent[0].link, "https://myartistepage.com/set-password?type=invite&token=hash-ada%40example.com");
  await w.billing.handleEvent(charge()); // Paystack sends the same news twice
  assert.equal(w.accounts.length, 1);
  assert.equal(w.sent.length, 1);
  // the welcome page confirming the same payment changes nothing either
  assert.deepEqual(await w.billing.confirmReference("ref1"), { status: "paid", email: "ada@example.com" });
  assert.equal(w.sent.length, 1);
  ok("a confirmed payment creates the account and one set-password email, even if reported twice");
}

// --- fan tips and merch on the same Paystack account are ignored ---
{
  const w = world();
  const r = await w.billing.handleEvent(charge({ plan: {}, metadata: { kind: "tip" }, reference: "tip1" }));
  assert.ok(r.ignored);
  assert.equal(w.accounts.length, 0);
  assert.ok((await w.billing.handleEvent(charge({ status: "failed" }))).ignored);
  ok("payments that aren't artist plans never create accounts");
}

// --- subscription news, and the order Paystack sends it in ---
{
  const w = world();
  const early = await w.billing.handleEvent(subCreate());
  assert.ok(early.retry, "subscription before payment asks Paystack to resend");
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate());
  assert.equal(w.accounts[0].subscription_code, "SUB_1");
  assert.equal(new Date(w.accounts[0].paid_until).getTime(), new Date("2027-01-01T09:00:00Z").getTime()); // the time comes from the payment itself
  ok("the subscription is saved, even when Paystack's news arrives out of order");
}

// --- renewal fails: reminders, grace period, lock, then payment brings it back ---
{
  const w = world();
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate());
  w.tick(31);
  await w.billing.handleEvent({ event: "invoice.payment_failed", data: { subscription: { subscription_code: "SUB_1" }, customer: { email: "ada@example.com" } } });
  const a = w.accounts[0];
  assert.equal(a.status, "past_due");
  assert.equal(w.sent.at(-1).kind, "paymentFailed");
  assert.equal(w.sent.at(-1).payUrl, "https://myartistepage.com/join?plan=monthly&currency=USD&email=ada%40example.com&renew=1");
  assert.equal(accountSummary(a, w.env).locked, false, "page stays live during the grace period");

  w.tick(1); await w.billing.dailyCheck();
  assert.equal(w.sent.filter(s => s.kind === "reminder").length, 0, "no reminder the very next day");
  w.tick(1); await w.billing.dailyCheck();
  assert.equal(w.sent.at(-1).kind, "reminder");
  assert.equal(w.sent.at(-1).days, 5);
  w.tick(2); await w.billing.dailyCheck();
  assert.equal(w.sent.filter(s => s.kind === "reminder").length, 2);
  w.tick(2); await w.billing.dailyCheck();
  assert.equal(w.sent.filter(s => s.kind === "reminder").length, 2, "at most three emails before the lock");
  w.tick(1); await w.billing.dailyCheck();
  assert.equal(a.status, "locked");
  assert.equal(w.sent.at(-1).kind, "paused");
  assert.equal(accountSummary(a, w.env).locked, true);

  // they pay again with a new card from the email
  await w.billing.handleEvent(charge({ reference: "ref2", paid_at: new Date(w.now()).toISOString() }));
  assert.equal(a.status, "active");
  assert.equal(a.grace_until, null);
  assert.equal(w.sent.at(-1).kind, "restored");
  await w.billing.handleEvent(subCreate("SUB_2"));
  assert.deepEqual(w.disabled, ["SUB_1"], "the old plan is stopped so it never charges twice");
  assert.equal(a.subscription_code, "SUB_2");
  ok("failed renewal: email, page live for 7 days, reminders, lock, and paying brings it back");
}

// --- a renewal reported only as a paid invoice still counts ---
{
  const w = world();
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate());
  w.tick(31);
  await w.billing.handleEvent({ event: "invoice.payment_failed", data: { subscription: { subscription_code: "SUB_1" }, customer: { email: "ada@example.com" } } });
  await w.billing.handleEvent({ event: "invoice.update", data: { paid: true, status: "success", subscription: { subscription_code: "SUB_1", next_payment_date: "2027-02-01T09:00:00Z" }, customer: { email: "ada@example.com" } } });
  assert.equal(w.accounts[0].status, "active");
  assert.equal(w.accounts[0].paid_until, "2027-02-01T09:00:00Z");
  w.tick(10); await w.billing.dailyCheck();
  assert.equal(w.accounts[0].status, "active");
  ok("a renewal paid on a retry clears the reminders and keeps the page live");
}

// --- renewal heads-up: "Your plan renews on DATE for AMOUNT", once per renewal (17 Dec 2026) ---
{
  // international artist, monthly in dollars: one email 3 days before each charge
  const w = world();
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate()); // Paystack: next charge 1 Jan 2027
  assert.equal(w.accounts[0].next_charge_at, "2027-01-01T09:00:00.000Z");
  const heads = () => w.sent.filter(s => s.kind === "renewing");
  for (let d = 0; d < 27; d++) { w.tick(1); await w.billing.dailyCheck(); }
  assert.equal(heads().length, 0, "nothing until 3 days before");
  w.tick(1); await w.billing.dailyCheck(); // 29 Dec
  assert.equal(heads().length, 1);
  assert.deepEqual([heads()[0].to, heads()[0].days, heads()[0].amount, heads()[0].plan, heads()[0].date, heads()[0].accountUrl],
    ["ada@example.com", 3, "$5.21", "monthly", "2027-01-01T09:00:00.000Z", "https://myartistepage.com/account"]);
  w.tick(1); await w.billing.dailyCheck(); w.tick(1); await w.billing.dailyCheck();
  assert.equal(heads().length, 1, "sent once, not every day");
  assert.equal(w.asked.length, 0, "Paystack wasn't asked: the date came with the subscription news");
  // 1 Jan: Paystack charges, then sends the paid invoice with the next date
  w.tick(1);
  await w.billing.handleEvent(charge({ reference: "ref-renew1", paid_at: new Date(w.now()).toISOString() }));
  await w.billing.handleEvent({ event: "invoice.update", data: { paid: true, status: "success", subscription: { subscription_code: "SUB_1", next_payment_date: "2027-02-01T09:00:00Z" }, customer: { email: "ada@example.com" } } });
  for (let d = 0; d < 28; d++) { w.tick(1); await w.billing.dailyCheck(); } // to 29 Jan
  assert.equal(heads().length, 2, "next month's heads-up goes out too");
  assert.equal(heads()[1].date, "2027-02-01T09:00:00.000Z");
  assert.equal(w.accounts[0].status, "active");
  assert.equal(w.sent.filter(s => !["welcome", "renewing"].includes(s.kind)).length, 0, "no other emails");
  ok("monthly (US, dollars): one heads-up 3 days before each renewal with date and amount");
}
{
  // Nigerian artist, yearly in naira: 7 days before and 3 days before
  const w = world();
  await w.billing.handleEvent(charge({ amount: 5086300, currency: "NGN", plan: { plan_code: "PLN_NGN_yearly" }, metadata: { kind: "artist-plan", plan: "yearly", currency: "NGN", full_name: "Tolu Ade" } }));
  await w.billing.handleEvent({ event: "subscription.create", data: { subscription_code: "SUB_NG", email_token: "t", next_payment_date: "2027-12-01T09:00:00Z", plan: { plan_code: "PLN_NGN_yearly" }, customer: { email: "ada@example.com" } } });
  const heads = () => w.sent.filter(s => s.kind === "renewing");
  w.tick(360); await w.billing.dailyCheck(); // 26 Nov 2027, 5 days left
  assert.equal(heads().length, 1);
  assert.deepEqual([heads()[0].days, heads()[0].amount, heads()[0].plan], [5, `₦${(w.billing.plans.NGN.yearly.amount / 100).toLocaleString("en-NG")}`, "yearly"], "the 7-day one (late start = sent at 5 days)");
  w.tick(1); await w.billing.dailyCheck();
  assert.equal(heads().length, 1);
  w.tick(1); await w.billing.dailyCheck(); // 3 days left
  assert.equal(heads().length, 2);
  assert.equal(heads()[1].days, 3);
  w.tick(1); await w.billing.dailyCheck();
  assert.equal(heads().length, 2);
  // a fresh yearly account gets the 7-day one exactly at 7 days
  const w2 = world();
  await w2.billing.handleEvent(charge({ amount: 5086300, currency: "NGN", plan: { plan_code: "PLN_NGN_yearly" }, metadata: { kind: "artist-plan", plan: "yearly", currency: "NGN" } }));
  await w2.billing.handleEvent({ event: "subscription.create", data: { subscription_code: "SUB_NG", email_token: "t", next_payment_date: "2027-12-01T09:00:00Z", plan: { plan_code: "PLN_NGN_yearly" }, customer: { email: "ada@example.com" } } });
  for (let d = 0; d < 365; d++) { w2.tick(1); await w2.billing.dailyCheck(); }
  assert.deepEqual(w2.sent.filter(s => s.kind === "renewing").map(s => s.days), [30, 7, 3]);
  ok("yearly (Nigeria, naira): heads-up 30, 7 and 3 days before, each once");
}
{
  // accounts from before this change have no saved date: the daily check asks Paystack, a few a day
  const w = world();
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate());
  delete w.accounts[0].next_charge_at;
  w.subInfo.SUB_1 = { status: "active", amount: 521, next_payment_date: "2027-01-01T09:00:00Z" };
  await w.billing.dailyCheck();
  assert.equal(w.asked.length, 1);
  assert.equal(w.accounts[0].next_charge_at, "2027-01-01T09:00:00.000Z", "remembered, so Paystack isn't asked every day");
  w.tick(1); await w.billing.dailyCheck();
  assert.equal(w.asked.length, 1);
  w.tick(27); await w.billing.dailyCheck();
  assert.equal(w.sent.filter(s => s.kind === "renewing").length, 1);
  // Paystack's invoice news (about 3 days before) also carries the date
  const w2 = world();
  await w2.billing.handleEvent(charge());
  await w2.billing.handleEvent(subCreate());
  await w2.billing.handleEvent({ event: "invoice.create", data: { paid: false, subscription: { subscription_code: "SUB_1", next_payment_date: "2027-01-03T09:00:00Z" }, customer: { email: "ada@example.com" } } });
  assert.equal(w2.accounts[0].next_charge_at, "2027-01-03T09:00:00.000Z");
  assert.equal(w2.accounts[0].status, "active");
  ok("unknown charge date: asked from Paystack once and remembered; invoice news updates it");
}
{
  // no heads-up when nothing will be charged
  const none = async (setup, why) => {
    const w = world();
    await w.billing.handleEvent(charge());
    await w.billing.handleEvent(subCreate());
    await setup(w);
    for (let d = 0; d < 30; d++) { w.tick(1); await w.billing.dailyCheck(); }
    assert.equal(w.sent.filter(s => s.kind === "renewing").length, 0, why);
  };
  await none(async w => { await w.billing.cancelPlan(w.accounts[0]); }, "cancelled plan");
  await none(async w => { await w.billing.handleEvent({ event: "subscription.not_renew", data: { subscription_code: "SUB_1", customer: { email: "ada@example.com" } } }); }, "set to not renew at Paystack");
  await none(async w => { delete w.accounts[0].next_charge_at; w.subInfo.SUB_1 = { status: "non-renewing", next_payment_date: "2027-01-01T09:00:00Z" }; }, "Paystack says non-renewing");
  // database without the new columns (schema.sql not re-run): no email at all rather than one every day
  await none(async w => { const up = w.store.updateAccount; w.store.updateAccount = async (id, p) => { if ("renew_notice" in p) throw new Error('column "renew_notice" does not exist'); return up(id, p); }; }, "renew_notice can't be saved");
  // free month (no card yet) and beta testers: no Paystack plan, so only the free-month emails
  const w = world("2026-12-01T09:00:00Z", { freeDays: "30" });
  await w.billing.startFree({ email: "free@example.com", plan: "monthly", country: "NG" });
  for (let d = 0; d < 29; d++) { w.tick(1); await w.billing.dailyCheck(); }
  assert.equal(w.sent.filter(s => s.kind === "renewing").length, 0);
  assert.deepEqual(w.sent.filter(s => s.kind === "freeEnding").map(s => s.days), [10, 3], "free-month reminders unchanged");
  ok("no heads-up for cancelled plans, plans set not to renew, free months, or a database without the new columns");
}

// --- a missing renewal (no news at all from Paystack) is caught by the daily check ---
{
  const w = world();
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate());
  w.tick(33); await w.billing.dailyCheck();
  assert.equal(w.accounts[0].status, "past_due");
  ok("if a renewal silently never arrives, the daily check starts the grace period");
}

// --- cancelling: live until the paid time runs out, then locked ---
{
  const w = world();
  await w.billing.handleEvent(charge());
  await w.billing.handleEvent(subCreate());
  await w.billing.handleEvent({ event: "subscription.not_renew", data: { subscription_code: "SUB_1", customer: { email: "ada@example.com" } } });
  w.tick(20); await w.billing.dailyCheck();
  assert.equal(w.accounts[0].status, "active");
  w.tick(12); await w.billing.dailyCheck();
  assert.equal(w.accounts[0].status, "locked");
  assert.equal(w.sent.at(-1).kind, "ended");
  ok("a cancelled plan stays live until the end of the paid month, then pauses");
}

// --- yearly renewal moves the date a year on ---
{
  const w = world();
  await w.billing.handleEvent(charge({ plan: { plan_code: "PLN_yearly" }, metadata: { kind: "artist-plan", plan: "yearly" } }));
  const until = new Date(w.accounts[0].paid_until).getTime() - new Date("2026-12-01T09:00:00Z").getTime();
  assert.equal(until / DAY, 366);
  assert.equal(w.accounts[0].plan, "yearly");
  ok("yearly plans are paid up for a year");
}

// --- webhook signature ---
{
  const body = JSON.stringify({ event: "charge.success", data: {} });
  const sig = createHmac("sha512", "sk_test_abc").update(body).digest("hex");
  assert.equal(await validSignature(body, sig, "sk_test_abc"), true);
  assert.equal(await validSignature(body, sig, "sk_test_other"), false);
  assert.equal(await validSignature(body + " ", sig, "sk_test_abc"), false);
  assert.equal(await validSignature(body, "", "sk_test_abc"), false);
  const res = await handle(new Request("https://x.test/api/paystack/webhook", { method: "POST", body, headers: { "x-paystack-signature": "nope" } }), { PAYSTACK_SECRET_KEY: "sk_test_abc" }, () => { throw new Error("no network in tests"); });
  assert.equal(res.status, 401);
  ok("only messages really signed by Paystack are accepted");
}

// --- Spotify links and web names ---
{
  assert.deepEqual(parseSpotify("https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf?si=abc"), { type: "artist", id: "5YKklNWFgD4II8iXeaXGjf", url: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" });
  assert.equal(parseSpotify("open.spotify.com/intl-fr/show/4rOoJ6Egrf8K2IrywzwOMk").type, "show");
  assert.equal(parseSpotify("spotify:artist:5YKklNWFgD4II8iXeaXGjf").id, "5YKklNWFgD4II8iXeaXGjf");
  assert.equal(parseSpotify("https://open.spotify.com/track/5YKklNWFgD4II8iXeaXGjf"), null);
  assert.equal(parseSpotify("https://evil.com/open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"), null);
  assert.equal(slugify("Hannah Aboh"), "hannah-aboh");
  assert.equal(slugify("Beyoncé & Jay"), "beyonce-and-jay");
  assert.equal(slugify("!!!"), "artist");
  ok("Spotify artist and podcast links are read correctly; web names are clean");
}

// --- public settings never include secret keys ---
{
  const env = { SUPABASE_URL: "https://p.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "SECRET1", PAYSTACK_SECRET_KEY: "SECRET2", RESEND_API_KEY: "SECRET3" };
  const res = await handle(new Request("https://x.test/api/config"), env, () => { throw new Error("no network"); });
  const text = await res.text();
  assert.ok(!/SECRET/.test(text));
  const pub = JSON.parse(text);
  assert.equal(pub.prices.monthly.amount, 500000);
  assert.equal(pub.prices.monthly.total, 517800);
  ok("the public settings never reveal a secret key");
}

// --- first month free (Joshua, 13 Dec 2026): no card; reminders; page pauses after 30 days until they pay ---
for (const [label, country, currency, code] of [["Nigerian", "NG", "NGN", "PLN_NGN_monthly"], ["international", "US", "USD", "PLN_monthly"]]) {
  const w = world("2026-12-01T09:00:00Z", { freeDays: "30" });
  const r = await w.billing.startFree({ email: " Ada@Example.com ", plan: "monthly", country, pageName: "ada", fullName: "Ada Okafor" });
  assert.ok(r.free && r.checkEmail);
  assert.equal(r.freeUntil, "2026-12-31T09:00:00.000Z");
  const a = () => w.accounts[0];
  // security 18 Dec: the name waits (want_slug) until they prove the email by signing in
  assert.deepEqual([a().status, a().currency, a().slug || null, a().want_slug, a().paid_until, a().free_until], ["active", currency, null, "ada", "2026-12-31T09:00:00.000Z", "2026-12-31T09:00:00.000Z"]);
  assert.equal(w.sent.length, 1); assert.equal(w.sent[0].kind, "welcome"); assert.equal(w.sent[0].freeUntil, "2026-12-31T09:00:00.000Z", "welcome email: free until");
  assert.equal(w.subs.length + w.refunds.length, 0, "no card, no Paystack");
  assert.equal(accountSummary(a(), w.env, new Date(w.now())).freeUntil, a().free_until);
  // one free month per email
  assert.equal((await w.billing.startFree({ email: "ada@example.com", plan: "monthly", country })).signIn, true);
  // reminders with 10 and 3 days left, once each
  const kinds = () => w.sent.map(m => m.kind);
  w.tick(19); await w.billing.dailyCheck(); assert.deepEqual(kinds(), ["welcome"]);
  w.tick(1); await w.billing.dailyCheck(); await w.billing.dailyCheck(); assert.deepEqual(kinds(), ["welcome", "freeEnding"]);
  assert.equal(w.sent[1].days, 10);
  w.tick(7); await w.billing.dailyCheck(); await w.billing.dailyCheck(); assert.deepEqual(kinds(), ["welcome", "freeEnding", "freeEnding"]);
  assert.equal(w.sent[2].days, 3);
  assert.equal(a().status, "active");
  // day 30: the page pauses (no grace period) and they get one email
  w.tick(3); await w.billing.dailyCheck(); await w.billing.dailyCheck();
  assert.equal(a().status, "locked");
  assert.deepEqual(kinds(), ["welcome", "freeEnding", "freeEnding", "freeEnded"]);
  assert.match(w.sent[3].payUrl, /renew=1/);
  // they pay: everything comes back, normal renewals from then on
  await w.billing.handleEvent(charge({ reference: "pay1", currency, amount: 517800, paid_at: new Date(w.now()).toISOString(), plan: { plan_code: code }, customer: { email: "ada@example.com", customer_code: "CUS_1" }, metadata: {} }));
  assert.equal(a().status, "active");
  assert.ok(new Date(a().paid_until) > new Date("2027-01-30T00:00:00Z"));
  assert.equal(accountSummary(a(), w.env, new Date(w.now())).freeUntil, null);
  ok(`${label} artists: first month free with no card, reminders on day 20 and 27, page pauses on day 30, paying brings it back`);
}
{
  // paying during the free month keeps the free days, and checkout lets them pay early
  const w = world("2026-12-01T09:00:00Z", { freeDays: "30" });
  await w.billing.startFree({ email: "ada@example.com", plan: "monthly", country: "NG" });
  const early = await w.billing.startCheckout({ email: "ada@example.com", plan: "monthly", country: "NG" });
  assert.match(early.url, /PLN_NGN_monthly/);
  w.tick(5);
  await w.billing.handleEvent(charge({ reference: "pay2", currency: "NGN", amount: 517800, paid_at: new Date(w.now()).toISOString(), plan: { plan_code: "PLN_NGN_monthly" }, customer: { email: "ada@example.com", customer_code: "CUS_1" }, metadata: {} }));
  assert.equal(w.accounts[0].paid_until, "2027-01-31T09:00:00.000Z", "31 paid days start after the free month");
  await w.billing.handleEvent(subCreate("SUB_9"));
  w.tick(40); await w.billing.dailyCheck();
  assert.equal(w.accounts[0].status, "active", "a paying artist is never paused by the free-month rule");
  // Google/Apple sign-up: no email needed, straight to the Spotify step
  const g = await w.billing.startFree({ email: "g@example.com", plan: "monthly", country: "US", via: { id: "user-g" } });
  assert.ok(g.url.endsWith("/welcome?free=1")); assert.equal(w.accounts[1].user_id, "user-g");
  // FREE_DAYS = 0: no free month
  assert.equal(world("2026-12-01T09:00:00Z", { freeDays: "0" }).billing.free.days, 0);
  ok("paying early keeps the free days; paying artists are never paused; Google/Apple go straight in; FREE_DAYS 0 switches it off");
}

console.log(`\nAll ${n} billing checks passed.`);
