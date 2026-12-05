// Safety checks for cancelling a plan from the dashboard and buying a domain there (5 Dec 2026). Run with: npm test
// Everything is pretend (see e2e-server.mjs): Supabase, Paystack, Cloudflare and email.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { makeWorld } from "./e2e-server.mjs";
import { cleanDomain, domainLabel } from "../worker/domains.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};

/** A world with one signed-in, active artist. */
const worlds = [];
function artist({ name = "Tems Solo", country = "NG", currency = "NGN", env = {} } = {}) {
  const w = makeWorld({ port: 8801 }); worlds.push(w);
  Object.assign(w.env, env);
  const token = "tok-" + randomUUID(), email = domainLabel(name) + "@example.com";
  const user = { id: randomUUID(), email, password: "x", token };
  w.T.users.push(user);
  const acc = { id: randomUUID(), user_id: user.id, email, full_name: name, artist_name: name, slug: domainLabel(name), plan: "monthly", currency, country, status: "active",
    onboarded: true, paid_until: new Date(Date.now() + 20 * 864e5).toISOString(), subscription_code: "SUB_" + email, subscription_token: "tok", cancel_at_period_end: false, reminders_sent: 0 };
  w.T.accounts.push(acc);
  w.T.pages.set(acc.id, { account_id: acc.id, draft: { name, slug: acc.slug }, live: { name, slug: acc.slug } });
  const call = (path, { method = "GET", body, host } = {}) => w.handle(new Request((host ? `https://${host}` : w.origin) + path, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  const j = async (path, o) => { const r = await call(path, o); return { status: r.status, ...(await r.json()) }; };
  const webhook = async data => {
    const raw = JSON.stringify({ event: "charge.success", data });
    const sig = createHmac("sha512", "sk_test_harness").update(raw).digest("hex");
    return (await w.handle(new Request(`${w.origin}/api/paystack/webhook`, { method: "POST", headers: { "x-paystack-signature": sig }, body: raw }))).json();
  };
  return { w, acc, call, j, webhook, email };
}

// --- domain names ---
{
  assert.equal(cleanDomain(" https://www.HannahAboh.com/x "), "hannahaboh.com");
  assert.equal(cleanDomain("-bad.com"), ""); assert.equal(cleanDomain("nodot"), ""); assert.equal(cleanDomain("a b.com"), "");
  assert.equal(domainLabel("Ọlá & The Band"), "olatheband");
  ok("domain names are cleaned up, and artist names with accents become a plain name");
}

// --- cancel and restart the plan from Settings ---
{
  const a = artist();
  let r = await a.j("/api/billing/cancel", { method: "POST" });
  assert.equal(r.status, 200);
  assert.equal(r.me.endsAtPeriodEnd, true);
  assert.deepEqual(a.w.T.subs, [{ off: a.acc.subscription_code }], "Paystack is told to stop charging");
  assert.equal(a.acc.status, "active", "the page stays live until the paid time runs out");
  assert.match(a.w.T.mail.at(-1).subject, /plan is cancelled/);
  assert.match(a.w.T.mail.at(-1).text, /stays live until/);
  r = await a.j("/api/billing/cancel", { method: "POST" });
  assert.equal(a.w.T.subs.length, 1, "cancelling twice doesn't call Paystack twice");
  r = await a.j("/api/billing/restart", { method: "POST" });
  assert.equal(r.me.endsAtPeriodEnd, false);
  assert.deepEqual(a.w.T.subs.at(-1), { on: a.acc.subscription_code }, "the same plan starts again");
  // ran out already: restarting means paying again
  await a.j("/api/billing/cancel", { method: "POST" });
  a.acc.paid_until = new Date(Date.now() - 864e5).toISOString();
  r = await a.j("/api/billing/restart", { method: "POST" });
  assert.match(r.url, /\/join\?plan=monthly/);
  ok("cancel in Settings stops Paystack, keeps the page up until the paid date and emails; restart turns it back on (or pays again once it has run out)");
}

// --- buying a domain: switched off until Cloudflare is set up ---
{
  const a = artist({ env: { CF_API_TOKEN: "" } });
  const st = await a.j("/api/domains");
  assert.equal(st.enabled, false);
  assert.equal((await a.j("/api/domains/search?q=tems")).status, 400);
  ok("domain buying stays off (the 'ask us' form shows) until the Cloudflare key is added");
}

// --- buying a domain, start to finish, for several artists ---
for (const name of ["Tems Solo", "Ọlá & The Band", "Very Busy Artist With A Long Name That Goes On"]) {
  const a = artist({ name });
  const label = domainLabel(name);
  // search
  const s = await a.j(`/api/domains/search?q=${encodeURIComponent(name)}`);
  const by = Object.fromEntries(s.results.map(x => [x.domain, x]));
  assert.equal(by[`${label}.com`].free, true);
  assert.equal(by[`${label}.com`].price, 3800000, "₦38,000 a year");
  assert.equal(by[`${label}.com`].amount, by[`${label}.com`].price + by[`${label}.com`].fee, "Paystack's fee on top");
  assert.equal(by[`${label}.org`].free, false, "names that cost us more than $15 are never offered");
  assert.equal(by[`${label}.com.ng`].ask, true, ".com.ng is a request to us");
  // pay
  const b = await a.j("/api/domains/buy", { method: "POST", body: { domain: `${label}.com` } });
  assert.equal(b.status, 200);
  const tx = a.w.T.tx.get(b.reference);
  assert.equal(tx.metadata.kind, "domain"); assert.equal(tx.amount, b.total); assert.deepEqual(tx.channels, ["card"]);
  assert.equal(a.w.T.cf.filter(c => c.p.endsWith("/registrations")).length, 0, "nothing is bought before they pay");
  assert.equal((await a.j("/api/domains")).domain, null, "an unpaid checkout isn't shown as theirs");
  // Paystack confirms: we buy it, then point it at their page
  await a.w.pay(b.reference);
  const reg = a.w.T.cf.find(c => c.p.endsWith("/registrations"));
  assert.deepEqual([reg.body.domain_name, reg.body.auto_renew, reg.body.years], [`${label}.com`, true, 1]);
  let d = a.w.T.domains.find(x => x.reference === b.reference);
  assert.equal(d.status, "registering");
  assert.equal(d.authorization_code, "AUTH_" + b.reference, "their card is kept for next year");
  // the same news twice never buys twice
  await a.w.pay(b.reference);
  assert.equal(a.w.T.cf.filter(c => c.p.endsWith("/registrations")).length, 1);
  // the dashboard asks for news: registered -> pointed at the page -> live
  d.updated_at = new Date(Date.now() - 60000).toISOString();
  const st = await a.j("/api/domains");
  assert.equal(st.domain.status, "live");
  assert.deepEqual(a.w.T.cf.filter(c => c.p.endsWith("/workers/domains")).map(c => c.body.hostname), [`${label}.com`, `www.${label}.com`]);
  assert.equal(a.acc.custom_domain, `${label}.com`);
  assert.ok(a.w.T.mail.some(m => m.subject === `${label}.com is yours`));
  // fans can open it
  a.w.T.pages.get(a.acc.id).live = { ...a.w.T.pages.get(a.acc.id).live, name };
  for (const host of [`${label}.com`, `www.${label}.com`]) {
    const r = await a.call("/", { host });
    assert.equal(r.status, 200, host);
    assert.match(await r.text(), new RegExp(`"siteUrl":"https://${label}\\.com"`), "the page knows its own address");
  }
  // one domain at a time
  assert.match((await a.j("/api/domains/buy", { method: "POST", body: { domain: `${label}music.com` } })).error, /already have/);
  // someone else can't buy it now
  const other = artist({ name: "Someone Else" });
  other.w.T.domains.push(...a.w.T.domains); other.w.T.accounts.push(a.acc);
  assert.match((await other.j("/api/domains/buy", { method: "POST", body: { domain: `${label}.com` } })).error, /isn't available/);
  ok(`${name}: search, pay, buy, point at the page and go live at ${label}.com (and www)`);
}

// --- coming back from Paystack before the webhook arrives ---
{
  const a = artist();
  const b = await a.j("/api/domains/buy", { method: "POST", body: { domain: "temssolo.com" } });
  await a.w.pay(b.reference, { webhook: false });
  const r = await a.j("/api/domains/confirm", { method: "POST", body: { reference: b.reference } });
  assert.ok(["registering", "connecting", "live"].includes(r.domain.status));
  ok("coming back from Paystack checks the payment straight away, without waiting for Paystack's notice");
}

// --- someone else got it first: full refund ---
{
  const a = artist();
  const b = await a.j("/api/domains/buy", { method: "POST", body: { domain: "temssolo.com" } });
  a.w.T.cfTaken.add("temssolo.com");
  await a.w.pay(b.reference);
  assert.deepEqual(a.w.T.refunds, [b.reference]);
  const st = await a.j("/api/domains");
  assert.equal(st.domain.status, "failed");
  assert.ok(a.w.T.mail.some(m => /couldn't get temssolo\.com/.test(m.subject) && /refunded your payment in full/.test(m.text)));
  assert.equal(a.w.T.cf.filter(c => c.p.endsWith("/registrations")).length, 0, "nothing was bought");
  // and they can try another name
  assert.equal((await a.j("/api/domains/buy", { method: "POST", body: { domain: "temssolomusic.com" } })).status, 200);
  ok("if the name is gone by the time they pay, they get a full refund and an email, and can pick another");
}

// --- renewals ---
{
  const a = artist();
  const b = await a.j("/api/domains/buy", { method: "POST", body: { domain: "temssolo.com" } });
  await a.w.pay(b.reference);
  const d = a.w.T.domains[0]; d.updated_at = "2000-01-01"; await a.j("/api/domains");
  const run = () => import("../worker/domains.js").then(async ({ makeDomains }) => {
    const { makeStore } = await import("../worker/store.js"), { makePaystack } = await import("../worker/paystack.js"), { makeMail } = await import("../worker/mail.js");
    return makeDomains({ store: makeStore(a.w.env, a.w.fetcher), paystack: makePaystack(a.w.env, a.w.fetcher), mail: makeMail(a.w.env, a.w.fetcher), env: a.w.env, fetcher: a.w.fetcher }).dailyCheck();
  });
  await run();
  assert.equal((a.w.T.charges || []).length, 0, "no charge while it's more than 30 days away");
  const exp = new Date(Date.now() + 20 * 864e5).toISOString(); d.expires_at = exp;
  await run();
  assert.equal(a.w.T.charges.length, 1);
  assert.deepEqual([a.w.T.charges[0].authorization_code, a.w.T.charges[0].amount], ["AUTH_" + b.reference, b.total], "next year is charged on the same card, same price");
  assert.ok(new Date(d.expires_at) > new Date(exp));
  await run();
  assert.equal(a.w.T.charges.length, 1, "charged once a year only");
  // a declined card: emails, tries again 3 days later, then tells support to stop the Cloudflare renewal
  d.expires_at = new Date(Date.now() + 25 * 864e5).toISOString(); d.renewed_until = null; a.w.T.cardDeclined = true;
  await run();
  assert.ok(a.w.T.mail.some(m => /didn't go through/.test(m.subject)));
  assert.equal((await a.j("/api/domains")).domain.renewFailed, true, "the dashboard shows Pay now");
  await run(); assert.equal(a.w.T.charges.length, 2, "not again the same day");
  for (let i = 0; i < 2; i++) { d.renew_failed_at = new Date(Date.now() - 4 * 864e5).toISOString(); await run(); }
  assert.ok(a.w.T.mail.some(m => /Domain renewal unpaid/.test(m.subject)));
  // Pay now after a failed renewal
  const p = await a.j("/api/domains/pay-renewal", { method: "POST" });
  const ref = new URL(p.url).searchParams.get("reference");
  a.w.T.cardDeclined = false; await a.w.pay(ref);
  assert.equal(d.renew_failed_at, null); assert.equal(d.renew_tries, 0);
  // switch renewal off: support is told to switch it off in Cloudflare too
  const off = await a.j("/api/domains/renew", { method: "POST", body: { on: false } });
  assert.equal(off.domain.renew, false);
  assert.ok(a.w.T.mail.some(m => /renewal switched off/i.test(m.subject)));
  d.renewed_until = null; d.renew_failed_at = null; const before = a.w.T.charges.length; await run();
  assert.equal(a.w.T.charges.length, before, "no charge once renewal is off");
  ok("yearly renewal: charged 30 days before on the same card, once; a declined card gets emails and Pay now; switching it off stops charges");
}

assert.deepEqual(worlds.flatMap(w => w.T.errors), [], "no unknown calls to Supabase, Paystack or Cloudflare");
console.error = quiet;
console.log(`\nAll ${n} cancel and domain checks passed.`);
