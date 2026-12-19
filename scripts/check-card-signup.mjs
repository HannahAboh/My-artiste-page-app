// Card at sign-up with the first month still free (Joshua, 18 Dec 2026), run with: npm test
// New artists add a card through a small Paystack check (₦50, or $2 in dollars) that is refunded straight away; the plan
// is booked on that card to start the day the free month ends. Nigerian and international artists.
// Uses the pretend world from e2e-server.mjs (no real accounts, no browser).
import assert from "node:assert/strict";
import { randomUUID, createHmac, createHash } from "node:crypto";
import { makeWorld } from "./e2e-server.mjs";
import { services } from "../worker/index.js";
import { makeBilling } from "../worker/billing.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const DAY = 86400000;

const w = makeWorld({ port: 8898 });
w.env.INSTANT_CLAIM = "on"; // the instant sign-in after the card check (a switch since pen test 3, off by default)
Object.assign(w.env, { PLAN_CURRENCIES: "NGN,USD", FREE_DAYS: "30", CARD_AT_SIGNUP: "on" });
// like join.html (pen test 2): each checkout keeps a secret in this "browser", and the payment screen sends it back
const claims = new Map();
const call = async (path, { method = "GET", body, token } = {}) => {
  let secret = "";
  if (path === "/api/checkout" && body && !("claimHash" in body)) { secret = randomUUID(); body = { ...body, claimHash: createHash("sha256").update(secret).digest("hex") }; }
  if (path === "/api/claim" && body && !("claim" in body) && claims.has(body.reference)) body = { ...body, claim: claims.get(body.reference) };
  const r = await w.handle(new Request(w.origin + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined }));
  const out = { status: r.status, ...(await r.json().catch(() => ({}))) };
  if (secret && out.reference) claims.set(out.reference, secret);
  return out;
};
const acc = email => w.T.accounts.find(a => a.email === email);
const mailTo = email => w.T.mail.filter(m => m.to === email);
const subsFor = email => (w.T.subs || []).filter(s => s.customer === "CUS_" + email);
const webhook = async (event, data) => {
  const raw = JSON.stringify({ event, data }), sig = createHmac("sha512", "sk_test_harness").update(raw).digest("hex");
  return w.handle(new Request(`${w.origin}/api/paystack/webhook`, { method: "POST", headers: { "x-paystack-signature": sig, "Content-Type": "application/json" }, body: raw }));
};
// public sign-ups open in the test world; make sure
w.T.settings = [{ key: "signups", value: { open: true } }];

// --- the sign-up page learns about the card check ---
{
  const c = await call("/api/config?country=NG");
  assert.equal(c.free.days, 30);
  assert.deepEqual(c.free.check, { NGN: 5000, USD: 200 });
  ok("config: first month free (30 days) and the card check amounts (₦50 / $2)");
}

// --- Nigerian artist: ₦50 check, refunded, plan booked for the end of the free month ---
const ng = "ada@example.com";
let ngRef;
{
  const r = await call("/api/checkout", { method: "POST", body: { email: ng, plan: "monthly", country: "NG", pageName: "ada-sings" } });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.trial, true); assert.ok(r.url); assert.ok(!r.checkEmail, "no account before the card is added");
  ngRef = r.reference;
  const tx = w.T.tx.get(ngRef);
  assert.equal(tx.amount, 5000); assert.equal(tx.currency, "NGN"); assert.ok(!tx.plan, "the check itself is not the plan");
  assert.deepEqual(tx.channels, ["card"]);
  assert.equal(acc(ng), undefined);
  await w.pay(ngRef);
  const a = acc(ng);
  assert.ok(a, "account made once the card check went through");
  // pen test 3: the page name waits (want_slug) until the email is proven by a sign-in
  assert.equal(a.status, "active"); assert.equal(a.slug || a.want_slug, "ada-sings"); assert.equal(a.currency, "NGN");
  assert.ok(Math.abs(new Date(a.free_until) - (Date.now() + 30 * DAY)) < 60000, "free for 30 days");
  assert.equal(a.paid_until, a.free_until);
  // plan booked on the card, first charge the day the free month ends
  const s = subsFor(ng);
  assert.equal(s.length, 1); assert.equal(new Date(s[0].start).getTime(), new Date(a.free_until).getTime());
  assert.equal(s[0].plan, "PLN_monthly_NGN");
  assert.equal(a.subscription_code, "SUB_" + w.T.subs.length);
  // the check was refunded straight away, and it isn't income
  assert.ok((w.T.refunds || []).includes(ngRef));
  const pay = w.T.payments.find(p => p.reference === ngRef);
  assert.equal(pay.plan, "card-check"); assert.equal(pay.amount, 5000);
  // welcome email: free month, card saved, check refunded
  const m = mailTo(ng).at(-1);
  assert.match(m.text, /first month is free/i); assert.match(m.text, /card you added/); assert.match(m.text, /refunded the ₦50 card check/);
  assert.match(m.text, /₦5,178 a month/);
  ok("Nigerian artist: ₦50 card check (card only), account + free month made when it goes through, plan booked to start on the free month's last day, ₦50 refunded, welcome email says so");
}

// --- back on our site: "Card saved", sign in there and then ---
{
  const r = await call(`/api/confirm?reference=${ngRef}`);
  assert.equal(r.status, "paid"); assert.equal(r.trial, true); assert.equal(r.check, "₦50"); assert.equal(r.cardSaved, true); assert.equal(r.startHere, true);
  assert.ok(r.freeUntil);
  // Paystack calls a refunded payment "reversed": the screen must still work
  w.T.tx.get(ngRef).status = "reversed";
  const again = await call(`/api/confirm?reference=${ngRef}`);
  assert.equal(again.status, "paid"); assert.equal(again.startHere, true);
  const claim = await call("/api/claim", { method: "POST", body: { reference: ngRef } });
  assert.equal(claim.ok, true, JSON.stringify(claim));
  // a refunded payment that isn't a card check never counts
  const other = await call("/api/checkout", { method: "POST", body: { email: "someone-else@example.com", plan: "monthly", country: "NG", renew: true } });
  w.T.tx.get(other.reference).status = "reversed";
  assert.notEqual((await call(`/api/confirm?reference=${other.reference}`)).status, "paid");
  ok("welcome screen: \"Card saved\", ₦50 refunded, signs in straight away (also once Paystack shows the check as reversed); other reversed payments don't count");
}

// --- the same news twice changes nothing ---
{
  const subs = w.T.subs.length, refunds = w.T.refunds.length, mails = w.T.mail.length;
  const t = w.T.tx.get(ngRef); t.status = "success";
  await w.pay(ngRef);
  assert.equal(w.T.subs.length, subs); assert.equal(w.T.refunds.length, refunds); assert.equal(w.T.mail.length, mails);
  assert.equal(w.T.accounts.filter(a => a.email === ng).length, 1);
  // Paystack's own "subscription made" news for the same plan keeps it (never switches it off)
  const code = acc(ng).subscription_code;
  const r = await webhook("subscription.create", { subscription_code: code, email_token: "tok", plan: { plan_code: "PLN_monthly_NGN" }, customer: { email: ng }, next_payment_date: acc(ng).free_until });
  assert.equal(r.status, 200);
  assert.equal(acc(ng).subscription_code, code); assert.ok(!w.T.subs.some(s => s.off === code));
  ok("Paystack's news twice: one account, one plan, one refund, one email; its own \"subscription made\" news keeps the plan");
}

// --- international artist: $2 check ---
const us = "jo@example.com";
{
  const r = await call("/api/checkout", { method: "POST", body: { email: us, plan: "yearly", country: "US" } });
  assert.equal(r.trial, true);
  const tx = w.T.tx.get(r.reference);
  assert.equal(tx.amount, 200); assert.equal(tx.currency, "USD");
  await w.pay(r.reference);
  const a = acc(us);
  assert.equal(a.currency, "USD"); assert.equal(a.plan, "yearly");
  assert.equal(subsFor(us)[0].plan, "PLN_annually_USD");
  assert.ok(w.T.refunds.includes(r.reference));
  assert.match(mailTo(us).at(-1).text, /refunded the \$2 card check/);
  assert.match(mailTo(us).at(-1).text, /\$52\.03 a year/);
  const c = await call(`/api/confirm?reference=${r.reference}`);
  assert.equal(c.check, "$2");
  ok("international artist: $2 card check in dollars, yearly plan booked in dollars, refunded, emails in dollars");
}

// --- Google sign-up: same card check, then straight to the Spotify step ---
{
  const user = { id: randomUUID(), email: "temi@gmail.com", password: "x", token: "tok-" + randomUUID() };
  w.T.users.push(user);
  const r = await call("/api/checkout", { method: "POST", body: { email: user.email, plan: "monthly", country: "NG" }, token: user.token });
  assert.equal(r.trial, true); assert.ok(r.url, "Google sign-ups add a card too");
  await w.pay(r.reference);
  const c = await call(`/api/confirm?reference=${r.reference}`, { token: user.token });
  assert.equal(c.startHere, true);
  const claim = await call("/api/claim", { method: "POST", body: { reference: r.reference }, token: user.token });
  assert.equal(claim.signedIn, true);
  assert.equal(acc(user.email).user_id, user.id);
  ok("Google sign-up: same card check, then already signed in on the Spotify step");
}

// --- a card Paystack can't charge later: still gets the free month, like before cards were asked for ---
{
  const r = await call("/api/checkout", { method: "POST", body: { email: "once@example.com", plan: "monthly", country: "NG" } });
  const t = w.T.tx.get(r.reference); t.status = "success"; t.paid_at = new Date().toISOString();
  const raw = { reference: t.reference, status: "success", amount: t.amount, currency: "NGN", paid_at: t.paid_at, customer: { email: t.email, customer_code: "CUS_" + t.email }, metadata: t.metadata, authorization: { authorization_code: "AUTH_x", reusable: false } };
  await webhook("charge.success", raw);
  const a = acc("once@example.com");
  assert.ok(a && a.free_until); assert.ok(!a.subscription_code); assert.equal(subsFor("once@example.com").length, 0);
  assert.ok(w.T.refunds.includes(r.reference));
  assert.match(mailTo("once@example.com").at(-1).text, /Pay any time before then/);
  ok("a card that can't be saved for later: account still gets its free month (pay before it ends, as before), check still refunded");
}

// --- refund fails: the support inbox is told to refund by hand, the artist still gets in ---
{
  const keep = w.fetcher;
  const r = await call("/api/checkout", { method: "POST", body: { email: "norefund@example.com", plan: "monthly", country: "NG" } });
  const orig = w.env;
  const failing = async (u, init) => (String(u).endsWith("/refund") ? new Response(JSON.stringify({ status: false, message: "Refund failed" }), { status: 400 }) : keep(u, init));
  const b = makeBilling({ ...services(w.env, failing), env: orig });
  const t = w.T.tx.get(r.reference); t.status = "success"; t.paid_at = new Date().toISOString();
  const res = await b.checkPayment(r.reference);
  assert.equal(res.status, "paid");
  assert.ok(acc("norefund@example.com").subscription_code);
  assert.ok(w.T.mail.some(m => /Refund a card check by hand/.test(m.subject + m.text) && m.text.includes(r.reference)));
  ok("if the automatic refund fails, the support inbox gets the payment to refund by hand; the artist still gets in");
}

// --- reminders 10 and 3 days before the first charge, no pause at the end ---
{
  const at = d => makeBilling({ ...services(w.env, w.fetcher), env: w.env, now: () => new Date(Date.now() + d * DAY + 3600e3) });
  const before = mailTo(ng).length;
  await at(5).dailyCheck();
  assert.equal(mailTo(ng).length, before, "nothing early on");
  await at(20).dailyCheck();
  let m = mailTo(ng).at(-1);
  assert.equal(mailTo(ng).length, before + 1);
  assert.match(m.subject, /10 days left of your free month/);
  assert.match(m.text, /₦5,178/); assert.match(m.text, /card you added/); assert.match(m.text, /Cancel any time before then/);
  assert.ok(m.text.includes("/account"), "link to change card or cancel");
  await at(21).dailyCheck();
  assert.equal(mailTo(ng).length, before + 1, "once each");
  await at(27).dailyCheck();
  m = mailTo(ng).at(-1);
  assert.match(m.subject, /3 days left of your free month/);
  // the free month ends: Paystack charges the card; the page is never paused for it
  await at(30).dailyCheck();
  assert.equal(acc(ng).status, "active");
  assert.ok(!mailTo(ng).some(x => /free month has ended/i.test(x.subject)));
  // the first real charge (Paystack, on the day): the page is paid for another month after the free one
  const freeUntil = acc(ng).free_until;
  await webhook("charge.success", { reference: "first-" + randomUUID(), status: "success", amount: 517800, currency: "NGN", paid_at: freeUntil, plan: "PLN_monthly_NGN", customer: { email: ng, customer_code: "CUS_" + ng } });
  assert.ok(new Date(acc(ng).paid_until) - new Date(freeUntil) >= 30 * DAY);
  ok("emails 10 and 3 days before the first charge (amount, card, how to cancel), once each; no pause at the end; the first charge pays for the next month");
}

// --- cancelled during the free month: never charged, page pauses when the free month ends ---
{
  const a = acc(us);
  const r = await makeBilling({ ...services(w.env, w.fetcher), env: w.env }).cancelPlan(a);
  assert.ok(!r.error);
  assert.ok(w.T.subs.some(s => s.off === a.subscription_code), "Paystack told to stop the plan");
  const at = d => makeBilling({ ...services(w.env, w.fetcher), env: w.env, now: () => new Date(Date.now() + d * DAY + 3600e3) });
  const before = mailTo(us).length;
  await at(20).dailyCheck();
  assert.ok(!mailTo(us).slice(before).some(m => /charge/i.test(m.text)), "no 'we'll charge' email after cancelling");
  await at(367).dailyCheck();
  assert.equal(acc(us).status, "locked");
  assert.match(mailTo(us).at(-1).subject, /free month has ended/i);
  ok("cancelled during the free month: Paystack stops the plan, no charge emails, page pauses at the end with the free-month-ended email");
}

// --- the owner's money list leaves the card checks out; the artist list shows them as Free month with a card ---
{
  const owner = { id: randomUUID(), email: "hannah.aboh5@example.com", password: "x", token: "tok-" + randomUUID() };
  w.T.users.push(owner);
  const fr = await call("/api/checkout", { method: "POST", body: { email: "fresh@example.com", plan: "monthly", country: "NG" } });
  await w.pay(fr.reference);
  w.T.accounts.push({ id: randomUUID(), user_id: owner.id, email: owner.email, slug: "hannah-aboh", plan: "monthly", status: "active", onboarded: true, paid_until: "2027-06-01T00:00:00Z", reminders_sent: 0, cancel_at_period_end: false, created_at: new Date().toISOString() });
  const o = await call("/api/owner", { token: owner.token });
  assert.equal(o.status, 200, JSON.stringify(o).slice(0, 200));
  const list = JSON.stringify(o);
  const latest = o.income?.latest || [];
  assert.ok(Array.isArray(o.income?.latest), JSON.stringify(Object.keys(o)));
  assert.ok(latest.some(m => m.what === "Monthly plan"), "the real first charge counts");
  assert.ok(!latest.some(m => /check/i.test(m.what) || m.amount === 50 || m.amount === 2), JSON.stringify(latest));
  const g = (o.artists || []).find(x => x.email === "fresh@example.com");
  assert.equal(g.status, "free"); assert.equal(g.card, true);
  assert.ok(list.length > 0);
  ok("owner dashboard: card checks aren't counted as money; artists in the free month show as Free month with their card saved");
}

// --- beta invite link: still no card; switched off: free month with just an email, as before ---
{
  w.T.settings.push({ key: "beta", value: { open: true, code: "abcdefghij", started: new Date().toISOString() } });
  const inv = await call("/api/checkout", { method: "POST", body: { email: "tester@example.com", plan: "monthly", country: "NG", invite: "abcdefghij" } });
  assert.equal(inv.status, 200, JSON.stringify(inv)); { assert.ok(inv.checkEmail || inv.url?.includes("welcome?free=1"), JSON.stringify(inv)); assert.ok(!inv.trial); }
  w.env.CARD_AT_SIGNUP = "off";
  const c = await call("/api/config?country=NG");
  assert.equal(c.free.check, null);
  const r = await call("/api/checkout", { method: "POST", body: { email: "nocard@example.com", plan: "monthly", country: "NG" } });
  assert.equal(r.checkEmail, true); assert.ok(!r.trial);
  w.env.CARD_AT_SIGNUP = "on";
  ok("beta invite link stays card-free; CARD_AT_SIGNUP = off goes back to the free month with just an email");
}

if (w.T.errors.length) { console.error(w.T.errors); process.exit(1); }
console.log(`\nAll ${n} card sign-up checks passed.`);
