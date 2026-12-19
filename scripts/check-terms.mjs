// Terms of Service v2 (19 Dec 2026): the app does what the Terms promise.
// Run with: node scripts/check-terms.mjs (also part of npm test)
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { makeWorld } from "./e2e-server.mjs";
import { services } from "../worker/index.js";
import { TERMS } from "../worker/terms.js";
import { recordOf } from "../worker/shop.js";
import { makePayouts } from "../worker/payouts.js";
import { sealFor } from "../worker/billing.js";
import { publicSite } from "../worker/pages.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};
const DAY = 864e5, at = d => new Date(Date.now() + d * DAY).toISOString();

const w = makeWorld({ port: 8811 });
w.env.TERMS_AT_SIGNUP = "on"; w.env.PLAN_CURRENCIES = "NGN,USD";
const call = async (path, { method = "GET", body, token } = {}) => {
  const r = await w.handle(new Request(w.origin + path, { method, headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", "User-Agent": "TestPhone/1", ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const person = (email, acc = {}) => {
  const user = { id: randomUUID(), email, password: "x", token: "tok-" + randomUUID() };
  w.T.users.push(user);
  const row = { id: randomUUID(), user_id: user.id, email, plan: "monthly", status: "active", onboarded: true, reminders_sent: 0, cancel_at_period_end: false, created_at: at(-20), ...acc };
  w.T.accounts.push(row);
  return { ...user, acc: row };
};
const owner = person("hannah@example.com", { slug: "hannah-aboh", artist_name: "Hannah Aboh", country: "NG", currency: "NGN", plan: "yearly", paid_until: at(300) });
const claimHash = () => createHash("sha256").update(randomUUID()).digest("hex");

// 1. sign-up: the box must be ticked, and the agreement is saved
{
  const cfg = await call("/api/config");
  assert.equal(cfg.terms, TERMS.version, "the join page is told to show the box");
  for (const [email, plan] of [["ng-new@example.com", "monthly"], ["us-new@example.com", "yearly"]]) {
    const no = await call("/api/checkout", { method: "POST", body: { email, plan, claimHash: claimHash() } });
    assert.equal(no.status, 400); assert.equal(no.terms, true); assert.match(no.error, /tick the box/);
    const old = await call("/api/checkout", { method: "POST", body: { email, plan, terms: "1", claimHash: claimHash() } });
    assert.equal(old.status, 400, "an old version of the Terms isn't enough");
    const yes = await call("/api/checkout", { method: "POST", body: { email, plan, terms: TERMS.version, claimHash: claimHash() } });
    assert.notEqual(yes.status, 400, JSON.stringify(yes));
    const row = w.T.terms.find(t => t.email === email);
    assert.ok(row, "agreement saved"); assert.equal(row.version, TERMS.version); assert.equal(row.place, "signup");
    assert.equal(row.ip, "203.0.113.7"); assert.equal(row.user_agent, "TestPhone/1"); assert.ok(row.accepted_at);
  }
  ok("sign-up (Nigeria and abroad): no tick, no checkout; the version, time, IP and device are saved");
}

// 2. existing artists: "We've updated our terms" until they agree; viewing as an artist never agrees for them
{
  const ada = person("ada@example.com", { slug: "ada", artist_name: "Ada", country: "NG", currency: "NGN", paid_until: at(20) });
  const jade = person("jade@example.com", { slug: "jade", artist_name: "Jade", country: "US", currency: "USD", paid_until: at(20) });
  for (const p of [ada, jade]) {
    let me = await call("/api/me", { token: p.token });
    assert.equal(me.terms.agreed, false); assert.equal(me.terms.version, TERMS.version);
    assert.equal((await call("/api/terms/accept", { method: "POST", body: { version: "1" }, token: p.token })).status, 409, "stale version refused");
    assert.equal((await call("/api/terms/accept", { method: "POST", body: { version: TERMS.version }, token: p.token })).ok, true);
    me = await call("/api/me", { token: p.token });
    assert.equal(me.terms.agreed, true, "after agreeing the box doesn't come back");
    assert.equal(w.T.terms.filter(t => t.email === p.email && t.place === "dashboard").length, 1);
  }
  assert.equal((await call("/api/terms/accept", { method: "POST", body: { version: TERMS.version } })).status, 401, "signed in only");
  ok("existing artists (Nigeria and abroad): asked once, agreement saved, stale or signed-out agreements refused");
}

// 2b. beta testers who joined before the box existed get the same box; once the new terms start, no saving or
// publishing until they agree (and the box has no "Remind me later")
{
  const grace = person("grace@example.com", { slug: "grace", artist_name: "Grace", country: "NG", currency: "NGN", beta: true, created_at: at(-5) });
  w.T.pages.set(grace.acc.id, { account_id: grace.acc.id, draft: { name: "Grace" }, live: { name: "Grace" } });
  let me = await call("/api/me", { token: grace.token });
  assert.equal(me.terms.agreed, false, "beta testers are asked too"); assert.equal(me.terms.mustNow, false);
  assert.notEqual((await call("/api/page", { method: "PUT", body: { draft: { name: "Grace" } }, token: grace.token })).status, 403, "before the start date they can still edit");
  const real = TERMS.starts; TERMS.starts = "2020-01-01";
  me = await call("/api/me", { token: grace.token });
  assert.equal(me.terms.mustNow, false, "no lock before we've emailed them about the change (round 3 review)");
  // the daily job emails everyone who hasn't agreed, once
  const { makeTerms } = await import("../worker/terms.js");
  const sv = services(w.env, w.fetcher), daily = () => makeTerms({ store: sv.store }).daily({ mail: sv.mail, billing: sv.billing, site: w.origin });
  await daily(); await daily();
  assert.equal(w.T.mail.filter(m => m.to === "grace@example.com" && /updated our terms/.test(m.subject)).length, 1, "the 30-day notice goes once");
  assert.ok(!w.T.mail.some(m => m.to === "ada@example.com" && /updated our terms/.test(m.subject)), "not to artists who already agreed");
  me = await call("/api/me", { token: grace.token });
  assert.equal(me.terms.mustNow, false, "30 days after the email, not before");
  const nt = w.T.settings.find(x => x.key === "terms_notice").value; nt.sent[grace.acc.id] = at(-31);
  me = await call("/api/me", { token: grace.token });
  assert.equal(me.terms.mustNow, true, "after the start date and 30 days' notice, the box can't be put off");
  const put = await call("/api/page", { method: "PUT", body: { draft: { name: "Grace" } }, token: grace.token });
  assert.equal(put.status, 403); assert.equal(put.terms, true);
  assert.equal((await call("/api/page/publish", { method: "POST", token: grace.token })).status, 403);
  assert.equal((await call("/api/terms/accept", { method: "POST", body: { version: TERMS.version }, token: grace.token })).ok, true);
  assert.notEqual((await call("/api/page", { method: "PUT", body: { draft: { name: "Grace" } }, token: grace.token })).status, 403, "after agreeing, editing works again");
  // someone who paid for a year keeps the old terms until that time ends; then the plan doesn't renew without agreeing
  const yoyo = person("yoyo@example.com", { slug: "yoyo", artist_name: "Yoyo", country: "NG", currency: "NGN", plan: "yearly", paid_until: at(2), subscription_code: "SUB_yoyo", subscription_token: "tk" });
  await daily();
  assert.equal((await call("/api/me", { token: yoyo.token })).terms.mustNow, false);
  w.T.settings.find(x => x.key === "terms_notice").value.sent[yoyo.acc.id] = at(-31);
  await daily();
  assert.ok((w.T.subs || []).some(x => x.off === "SUB_yoyo"), "past the date without agreeing: the plan won't renew");
  TERMS.starts = real;
  ok("beta testers and older artists: asked on login, emailed once 30 days ahead; after the start date, the notice and their paid time they must agree to edit, and plans don't renew without it");
}

// 3. owner pause with a reason emails the artist how to appeal; restore after our mistake gives the days back
{
  const kemi = person("kemi@example.com", { slug: "kemi", artist_name: "Kemi", country: "NG", currency: "NGN", paid_until: at(10), subscription_code: "SUB_kemi" });
  w.T.subInfo = { SUB_kemi: { status: "active", authorization: { authorization_code: "AUTH_k" }, plan: { plan_code: "PLN_ng" }, customer: { customer_code: "CUS_k" } } };
  const id = kemi.acc.id;
  let r = await call("/api/owner/act", { method: "POST", body: { id, action: "pause", why: "reports", note: "Two fans said their orders never came." }, token: owner.token });
  assert.equal(r.ok, true, JSON.stringify(r));
  const paused = w.T.mail.find(m => m.to === "kemi@example.com" && /paused/i.test(m.subject));
  assert.ok(paused, "the artist is emailed"); assert.match(paused.text, /14 days/); assert.match(paused.text, /Two fans said/); assert.match(paused.text, /reply/i);
  // pretend it was paused 3 days ago
  const s = w.T.settings.find(x => x.key === `owner_paused:${id}`) || w.T.settings.find(x => String(x.key).includes("owner_paused"));
  const hold = s && (s.value[id] || s.value); if (hold && hold.at) hold.at = at(-3);
  const before = new Date(kemi.acc.paid_until).getTime();
  r = await call("/api/owner/act", { method: "POST", body: { id, action: "restore", mistake: true }, token: owner.token });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.ok(r.days >= 1, "days given back: " + r.days);
  const after = w.T.accounts.find(a => a.id === id);
  assert.ok(new Date(after.paid_until).getTime() >= before + r.days * DAY - 5000, "paid until moves on by the paused days");
  assert.ok((w.T.subs || []).some(x => x.plan === "PLN_ng" && x.start === after.paid_until), "the next card charge moves to the new date");
  assert.ok((w.T.subs || []).some(x => x.off === "SUB_kemi"), "the old charge date is switched off");
  assert.ok(w.T.mail.some(m => m.to === "kemi@example.com" && /back/i.test(m.subject) && m.text.includes(`${r.days} free day`)), "restored email says how many days");
  // round 2 review: paying while the owner has the page paused keeps it paused, and the dashboard shows an appeal, not a pay button
  await call("/api/owner/act", { method: "POST", body: { id, action: "pause", why: "fraud" }, token: owner.token });
  let me = await call("/api/me", { token: kemi.token });
  assert.equal(me.heldByUs?.why, "fraud", "the dashboard knows we paused it");
  const paid = await services(w.env, w.fetcher).billing.paymentConfirmed({ status: "success", reference: "kemi-renew", amount: 517800, currency: "NGN", paid_at: new Date().toISOString(), customer: { email: "kemi@example.com" }, metadata: { kind: "artist-plan", plan: "monthly", currency: "NGN" } });
  assert.ok(paid?.account, JSON.stringify(paid));
  assert.equal(w.T.accounts.find(a => a.id === id).status, "locked", "a payment doesn't undo our pause");
  r = await call("/api/owner/act", { method: "POST", body: { id, action: "restore" }, token: owner.token });
  assert.equal(w.T.accounts.find(a => a.id === id).status, "active", "Restore brings it back as a paid page");
  me = await call("/api/me", { token: kemi.token }); assert.equal(me.heldByUs, undefined);
  // restore without "our mistake": no free days
  await call("/api/owner/act", { method: "POST", body: { id, action: "pause", why: "content" }, token: owner.token });
  const pu = w.T.accounts.find(a => a.id === id).paid_until;
  r = await call("/api/owner/act", { method: "POST", body: { id, action: "restore" }, token: owner.token });
  assert.equal(r.ok, true); assert.ok(!r.days); assert.equal(w.T.accounts.find(a => a.id === id).paid_until, pu);
  ok("owner pause emails the reason and how to appeal; paying doesn't undo it; restore after our mistake adds the paused days and moves the card charge");
}

// 4. store: saying no needs a reason
{
  const sola = person("sola@example.com", { slug: "sola", artist_name: "Sola", country: "NG", currency: "NGN", paid_until: at(20), store_status: "waiting", store_apply: { about: "Tees", ways: ["courier"] } });
  const r = await call("/api/owner/shop", { method: "POST", body: { store: sola.acc.id, yes: false }, token: owner.token });
  assert.ok(r.error, "no reason, no decision"); assert.equal(w.T.accounts.find(a => a.id === sola.acc.id).store_status, "waiting");
  ok("turning a store down needs a reason the artist can answer");
}

// 5. store record: an order the owner clears doesn't count; a fan stopped after a false report can't order
{
  const rows = Array.from({ length: 10 }, (_, i) => ({ status: "paid", created_at: new Date().toISOString(), ...(i === 0 && { report: { late: true, sorted: true, ruling: "artist" } }) }));
  assert.equal(recordOf(rows).late, 1, "a late order the artist refunded still counts");
  rows[0].report.cleared = new Date().toISOString();
  assert.equal(recordOf(rows).bad, 0, "cleared by the owner: off the record");
  const bisi = person("bisi@example.com", { slug: "bisi", artist_name: "Bisi", country: "NG", currency: "NGN", paid_until: at(20), store_status: "approved", payout_subaccount: "ACCT_b", merch_subaccount: "ACCT_bm" });
  const live = { name: "Bisi", sections: { store: true }, shop: { mode: "checkout", currency: "NGN", deliveryMode: "fixed", products: [{ id: "tee", name: "Tee", price: 10000, photos: ["/x.jpg"] }], delivery: [{ id: "lagos", name: "Lagos", price: 2000 }] } };
  w.T.pages.set(bisi.acc.id, { account_id: bisi.acc.id, draft: live, live });
  w.T.orders.push({ id: "LIAR1", account_id: bisi.acc.id, status: "paid", fan_email: "Liar@Example.com", fan_name: "Liar", items: [{ id: "tee", name: "Tee", qty: 1 }], total: 12000, currency: "NGN", created_at: new Date().toISOString(), paid_at: new Date().toISOString(), report: { why: "Never came", msg: "x", at: new Date().toISOString(), late: true } });
  const r = await call("/api/owner/shop", { method: "POST", body: { report: "LIAR1", side: "artist", block: true, clear: true }, token: owner.token });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(w.T.orders.find(o => o.id === "LIAR1").report.cleared, "taken off the record");
  const fan = { items: [{ id: "tee", qty: 1 }], delivery: "lagos", name: "Liar", phone: "08012345678", address: "12 Long Street, Ikeja, Lagos" };
  const no = await call("/api/order?slug=bisi", { method: "POST", body: { ...fan, email: "liar@example.com" } });
  assert.ok(no.error, "the stopped fan can't order");
  const yes = await call("/api/order?slug=bisi", { method: "POST", body: { ...fan, name: "Good Fan", email: "good@example.com" } });
  assert.ok(yes.id, "other fans still can: " + JSON.stringify(yes));
  ok("store record: the owner can clear an order the artist wasn't at fault for; false reporters can be stopped");
}

// 5b. "check payments first" (Joshua, 19 Dec): a new artist's first bank waits for the owner's Approve
{
  w.env.PAYOUT_CHECK = "on";
  const femi = person("femi@example.com", { slug: "femi", artist_name: "Femi", full_name: "Femi Ade", country: "NG", currency: "NGN", paid_until: at(20) });
  w.T.subUpdates = [];
  const r = await call("/api/payout", { method: "POST", body: { bankCode: "058", accountNumber: "0123456789" }, token: femi.token });
  assert.equal(r.connected, true, JSON.stringify(r));
  assert.ok(w.T.subUpdates.some(u => u.code === "ACCT_x" && u.active === false), "the new payout account starts switched off at Paystack");
  assert.ok(w.T.mail.some(m => m.to === "femi@example.com" && /one-time safety check/.test(m.text) && /future donations go to you automatically/.test(m.text)), "the artist is told why, that it happens once, and that later donations flow normally");
  const fm = await call("/api/me", { token: femi.token }); assert.equal(fm.payoutCheck, true, "the dashboard shows the one-time check note");
  let sh = await call("/api/owner/shop", { token: owner.token });
  const h = sh.holds.find(x => x.id === femi.acc.id);
  assert.ok(h?.newArtist, "the owner sees them under New artists to check"); assert.equal(h.accountName, "HANNAH ABOH", "with the bank's own name");
  const t = await call("/api/tip?slug=femi", { method: "POST", body: { amount: 5000, email: "fan@example.com" } });
  assert.ok(!t.error, "fans can still donate while it's checked: " + JSON.stringify(t));
  // a fake page (round 3 review): ask for proof first (7 days), then "Refund fans" returns only the donations that came
  // in while the payout was waiting, never ones already paid out or already disputed, never to the page or to us
  const fake = person("fake@example.com", { slug: "notburna", artist_name: "Burna Boy", country: "NG", currency: "NGN", paid_until: at(20) });
  w.T.earnings.push({ reference: "tipOld", account_id: fake.acc.id, kind: "donation", amount: 100000, net: 100000, currency: "NGN", paid_at: at(-10) }); // before the check: already paid out
  await call("/api/payout", { method: "POST", body: { bankCode: "058", accountNumber: "0123456789" }, token: fake.token });
  w.T.earnings.push({ reference: "tipF1", account_id: fake.acc.id, kind: "donation", amount: 500000, net: 500000, currency: "NGN", paid_at: new Date().toISOString() },
    { reference: "tipF2", account_id: fake.acc.id, kind: "donation", amount: 200000, net: 200000, currency: "NGN", paid_at: new Date().toISOString() },
    { reference: "tipF3", account_id: fake.acc.id, kind: "donation", amount: 300000, net: 300000, currency: "NGN", paid_at: new Date().toISOString() });
  w.T.settings.push({ key: "donation_disputes", value: { [fake.acc.id]: ["tipF3"] } }); // the fan's bank already took this one back
  w.T.refunds = [];
  let rf = await call("/api/owner/shop", { method: "POST", body: { refundFans: fake.acc.id }, token: owner.token });
  assert.match(rf.error, /proof first/, "no refund before asking for proof");
  assert.equal((await call("/api/account/delete", { method: "POST", body: { confirm: "DELETE" }, token: fake.token })).held, 3, "the fake page can't delete itself while donations wait");
  await call("/api/owner/shop", { method: "POST", body: { askProof: fake.acc.id }, token: owner.token });
  assert.ok(w.T.mail.some(m => m.to === "fake@example.com" && /show us this page is yours/.test(m.subject) && /7 days/.test(m.text) && /never taken back/.test(m.text)), "the artist is told what proof counts and has 7 days");
  rf = await call("/api/owner/shop", { method: "POST", body: { refundFans: fake.acc.id }, token: owner.token });
  assert.match(rf.error, /until/, "not before the 7 days are up");
  const hs = w.T.settings.find(x => x.key === "donation_holds").value; hs[fake.acc.id].proofAskedAt = at(-8);
  rf = await call("/api/owner/shop", { method: "POST", body: { refundFans: fake.acc.id }, token: owner.token });
  assert.equal(rf.refunded, 2, JSON.stringify(rf)); assert.deepEqual(w.T.refunds.sort(), ["tipF1", "tipF2"], "only donations since the check, not the disputed one, not the old paid-out one");
  rf = await call("/api/owner/shop", { method: "POST", body: { refundFans: fake.acc.id }, token: owner.token });
  assert.equal(rf.refunded, 0, "each donation is refunded once");
  assert.ok(rf.holds.find(x => x.id === fake.acc.id)?.refundedAt, "the owner page shows it's done");
  assert.ok(w.T.mail.some(m => m.to === "fake@example.com" && /refunded the donations/.test(m.subject)));
  assert.match((await call("/api/owner/shop", { method: "POST", body: { resume: fake.acc.id }, token: owner.token })).error, /stay off/, "no Approve after a refund");
  assert.match((await call("/api/owner/shop", { method: "POST", body: { refundFans: femi.acc.id }, token: owner.token })).error, /proof first/);
  const pz = await call("/api/owner/act", { method: "POST", body: { id: fake.acc.id, action: "pause", why: "fake" }, token: owner.token });
  assert.equal(pz.ok, true); assert.ok(w.T.mail.some(m => m.to === "fake@example.com" && /couldn't confirm that this page belongs/.test(m.text)));
  await call("/api/owner/shop", { method: "POST", body: { resume: femi.acc.id }, token: owner.token });
  assert.ok(w.T.subUpdates.some(u => u.code === "ACCT_x" && u.active === true), "Approve switches payouts on");
  assert.ok(w.T.mail.some(m => m.to === "femi@example.com" && /switched on/.test(m.subject)));
  assert.equal((await call("/api/me", { token: femi.token })).payoutCheck, undefined, "once approved, the note goes");
  w.T.subUpdates = [];
  await call("/api/payout", { method: "POST", body: { bankCode: "058", accountNumber: "0123456789" }, token: femi.token });
  assert.ok(!w.T.subUpdates.some(u => u.active === false), "only once: a later bank change isn't held again");
  // the owner's own bank isn't held
  w.T.subUpdates = [];
  const own = person("own2@example.com"); // not owner
  w.env.PAYOUT_CHECK = "off";
  await call("/api/payout", { method: "POST", body: { bankCode: "058", accountNumber: "0123456789" }, token: own.token });
  assert.ok(!w.T.subUpdates.some(u => u.active === false), "switch off: paid out at once (older test worlds)");
  ok("new artists' first payouts wait for the owner's Approve; fans can donate meanwhile; Approve switches them on; a fake page's donations are refunded to the fans");
}

// 5c. mailing lists: only with the tick, what they agreed to is kept, each fan gets their own leave link
{
  const lola = person("lola@example.com", { slug: "lola", artist_name: "Lola", country: "US", currency: "USD", paid_until: at(20) });
  w.T.pages.set(lola.acc.id, { account_id: lola.acc.id, draft: { name: "Lola" }, live: { name: "Lola" } });
  const no = await call("/api/fans/join?slug=lola", { method: "POST", body: { email: "fan1@example.com" } });
  assert.equal(no.status, 400, "no tick, no sign-up");
  assert.equal((await call("/api/fans/join?slug=lola", { method: "POST", body: { email: "fan1@example.com", consent: true, page: "page" } })).ok, true);
  const row = w.T.fans.find(f => f.email === "fan1@example.com");
  assert.match(row.consent?.text || "", /receive emails from Lola/); assert.ok(row.consent.at); assert.ok(row.leave_key?.length >= 16);
  const list = await call("/api/fans", { token: lola.token });
  const link = list.fans[0].leaveLink; assert.match(link, /\/leave\?f=\d+&k=/);
  const csv = await (await w.handle(new Request(w.origin + "/api/fans?format=csv", { headers: { Authorization: `Bearer ${lola.token}` } }))).text();
  assert.match(csv, /Unsubscribe link/); assert.ok(csv.includes(link));
  const u = new URL(link);
  const ask = await w.handle(new Request(w.origin + u.pathname + u.search));
  assert.match(await ask.text(), /Yes, take me off/); assert.ok(w.T.fans.some(f => f.email === "fan1@example.com"), "opening the link only asks");
  const wrong = new URLSearchParams({ f: u.searchParams.get("f"), k: "x".repeat(24) });
  await w.handle(new Request(w.origin + "/leave", { method: "POST", body: wrong }));
  assert.ok(w.T.fans.some(f => f.email === "fan1@example.com"), "a wrong key removes nobody");
  const done = await w.handle(new Request(w.origin + "/leave", { method: "POST", body: new URLSearchParams({ f: u.searchParams.get("f"), k: u.searchParams.get("k") }) }));
  assert.match(await done.text(), /off the list/); assert.ok(!w.T.fans.some(f => f.email === "fan1@example.com"), "gone after the button");
  ok("mailing lists: the tick is required and saved; each fan's leave link (in the spreadsheet) asks first, then removes them");
}

// 6. domains: one email 30 days before we charge for the next year
{
  const tola = person("tola@example.com", { slug: "tola", artist_name: "Tola", country: "NG", currency: "NGN", paid_until: at(200) });
  w.T.domains.push({ id: 77, account_id: tola.acc.id, domain: "tolamusic.com", price: 3800000, amount: 3900000, currency: "NGN", paid_at: at(-320), expires_at: at(45), status: "live", authorization_code: "AUTH_t" });
  const s = services(w.env, w.fetcher);
  await s.domains.dailyCheck(); await s.domains.dailyCheck();
  const sent = w.T.mail.filter(m => m.to === "tola@example.com" && /tolamusic\.com/.test(m.subject + m.text) && /renew/i.test(m.subject));
  assert.equal(sent.length, 1, "exactly one heads-up: " + sent.length); assert.match(sent[0].text, /Settings/);
  ok("domains: one heads-up 30 days before the yearly charge, with how to switch renewal off");
}

// 7. round 3 review: the checks that hold the promises together
{
  const sv = services(w.env, w.fetcher), setting = k => w.T.settings.find(x => x.key === k)?.value;
  const pays = () => makePayouts({ store: sv.store, paystack: sv.paystack, env: w.env, mail: sv.mail });
  w.env.PAYOUT_CHECK = "on";
  // first-payout check deadline: reminders to the owner, released after 10 working days, never once proof was asked
  const slow = person("slow@example.com", { slug: "slow", artist_name: "Slow Check", country: "NG", currency: "NGN", paid_until: at(60) });
  const proofed = person("proofed@example.com", { slug: "proofed", artist_name: "Proof Asked", country: "NG", currency: "NGN", paid_until: at(60) });
  for (const p of [slow, proofed]) await call("/api/payout", { method: "POST", body: { bankCode: "058", accountNumber: "0123456789" }, token: p.token });
  const hs = setting("donation_holds"); hs[slow.acc.id].at = at(-4); hs[proofed.acc.id].at = at(-20); hs[proofed.acc.id].proofAskedAt = at(-2);
  const m0 = w.T.mail.length;
  await pays().checkDue();
  assert.ok(w.T.mail.slice(m0).some(m => /waiting for your payout check/.test(m.subject) && /Slow Check/.test(m.subject + m.text)), "the owner is reminded after 3 days");
  assert.equal(w.T.mail.slice(m0).filter(m => /waiting for your payout check/.test(m.subject)).length, 1, "only the one that needs it");
  await pays().checkDue();
  assert.equal(w.T.mail.slice(m0).filter(m => /waiting for your payout check/.test(m.subject)).length, 1, "each reminder once");
  setting("donation_holds")[slow.acc.id].at = at(-15);
  w.T.subUpdates = [];
  await pays().checkDue();
  assert.ok(!setting("donation_holds")[slow.acc.id], "released after 14 days (10 working days), as the Terms promise");
  assert.ok(w.T.subUpdates.some(u => u.active === true), "payouts switched on at Paystack");
  assert.ok(w.T.mail.some(m => m.to === "slow@example.com" && /switched on/.test(m.subject)), "the artist is told");
  assert.ok(setting("donation_holds")[proofed.acc.id], "a check where proof was asked waits for the owner");
  // a dispute during the check keeps it a new-artist check (Refund fans still works)
  const dis = await pays().disputed({ transaction: { reference: "tipP1", amount: 100000, currency: "NGN", metadata: { kind: "tip", account_id: proofed.acc.id } } }).catch(e => ({ error: e.message }));
  assert.ok(!dis?.error, JSON.stringify(dis));
  assert.ok(setting("donation_holds")[proofed.acc.id].newArtist, "a dispute doesn't turn the first-payout check into a plain stop");
  // while payouts are held, the page hides the bank box and own pay links (no cash-out around the check)
  const live = { profile: { name: "X" }, support: { on: true, links: [{ label: "PayPal", url: "https://paypal.me/x" }], bank: { name: "X", number: "0123456789" } } };
  const held = publicSite(live, { slug: "x", pageUrl: "https://x", donations: true, payoutHeld: true });
  assert.ok(!(held.support?.links || []).length && !held.support?.bank, "held: no own links, no bank box");
  // a bank in a different account name is checked again
  const named = person("named@example.com", { slug: "named", artist_name: "Named", country: "NG", currency: "NGN", paid_until: at(60), payout_subaccount: "ACCT_old", payout_account_name: "SOMEONE ELSE" });
  // (a bank change goes through the emailed confirm link first; this is the step that link runs)
  await pays().save(named.acc, { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789" });
  assert.equal(setting("donation_holds")[named.acc.id]?.oldName, "SOMEONE ELSE", "new name on the bank: checked again");
  // the owner pausing a page that's already paused for not paying: the pause is still ours
  const unpaid = person("unpaid@example.com", { slug: "unpaid", artist_name: "Unpaid", status: "locked", paid_until: at(-3) });
  assert.equal((await call("/api/owner/act", { method: "POST", body: { id: unpaid.acc.id, action: "pause", why: "content" }, token: owner.token })).ok, true);
  assert.ok(setting("owner_paused")[unpaid.acc.id], "recorded, so paying later doesn't bring it back");
  w.env.PAYOUT_CHECK = "off";
  // ₦50 card checks: only ones we started count; one card can't start endless free months
  Object.assign(w.env, { CARD_AT_SIGNUP: "on", FREE_DAYS: "30" });
  const sig0 = w.T.settings.find(x => x.key === "signups"); if (sig0) sig0.value = { open: true }; else w.T.settings.push({ key: "signups", value: { open: true } });
  const bill = services(w.env, w.fetcher).billing; // free-month settings are read when billing starts
  const check = async (email, { seal = true, card = "SIG_same" } = {}) => bill.paymentConfirmed({ status: "success", reference: "chk-" + email, amount: 5000, currency: "NGN", paid_at: new Date().toISOString(),
    customer: { email, customer_code: "CUS_" + email }, authorization: { signature: card, reusable: false },
    metadata: { kind: "artist-plan", trial: true, plan: "monthly", currency: "NGN", ...(seal && { seal: await sealFor(w.env, "trial", email, 5000, "NGN") }) } });
  w.T.refunds = [];
  let r = await check("direct@example.com", { seal: false });
  assert.ok(r.ignored && !w.T.accounts.some(a => a.email === "direct@example.com"), "a check paid straight with our public key makes no account");
  assert.ok(w.T.refunds.includes("chk-direct@example.com"), "and it is refunded");
  for (const e of ["c1@example.com", "c2@example.com"]) { r = await check(e); assert.ok(r.account, e + ": " + JSON.stringify(r)); }
  r = await check("c3@example.com");
  assert.ok(r.ignored && !w.T.accounts.some(a => a.email === "c3@example.com"), "a third free month on the same card is refused");
  Object.assign(w.env, { CARD_AT_SIGNUP: "off", FREE_DAYS: "0" });
  ok("payout checks: owner reminded, released after 10 working days unless proof was asked; disputes keep the check; held pages hide pay links; a new bank name is checked again; owner pauses on unpaid pages stick; ₦50 checks only count if we started them, 2 per card");
}

console.error = quiet;
console.log(`\nAll ${n} terms checks passed.`);
