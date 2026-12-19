// The owner's dashboard (worker/owner.js, web/owner.html), run with: npm test
// Only the owner sees it; every artist's status; income in naira and dollars; Pause and Restore.
// Nigerian and international artists. Uses the pretend world from e2e-server.mjs (no real accounts, no browser).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { makeWorld } from "./e2e-server.mjs";
import { makeBilling } from "../worker/billing.js";
import { services } from "../worker/index.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const DAY = 86400000, t0 = Date.now(), at = d => new Date(t0 + d * DAY).toISOString();

const w = makeWorld({ port: 8898 });
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30"; w.env.ROOT_DOMAIN = "myartist.page";
const call = async (path, { method = "GET", body, token, as } = {}) => {
  const r = await w.handle(new Request(w.origin + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }), ...(as && { "X-View-As": as }) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const person = (email, acc = {}) => {
  const user = { id: randomUUID(), email, password: "x", token: "tok-" + randomUUID() };
  w.T.users.push(user);
  w.T.accounts.push({ id: randomUUID(), user_id: user.id, email, plan: "monthly", status: "active", onboarded: true, reminders_sent: 0, cancel_at_period_end: false, created_at: at(-20), ...acc });
  return user;
};
const acc = email => w.T.accounts.find(a => a.email === email);
const owner = person("hannah@example.com", { slug: "hannah-aboh", artist_name: "Hannah Aboh", country: "NG", currency: "NGN", plan: "yearly", paid_until: at(300), subscription_code: "SUB_secret_1", created_at: at(-30) });
const ada = person("ada@example.com", { slug: "ada", artist_name: "Ada Okafor", country: "NG", currency: "NGN", paid_until: at(20), subscription_code: "SUB_secret_2" });
person("maya@example.com", { slug: "maya", artist_name: "Maya Brooks", country: "US", currency: "USD", paid_until: at(25), free_until: at(25), created_at: at(-5) });
person("grace@example.com", { slug: "grace", artist_name: "Grace Ekpo", country: "NG", currency: "NGN", beta: true, created_at: at(-1) });
person("tobi@example.com", { slug: "tobi", artist_name: "Tobi Lawal", country: "NG", currency: "NGN", status: "past_due", paid_until: at(-2), grace_until: at(5), subscription_code: "SUB_secret_3" });
person("liam@example.com", { slug: "liam", artist_name: "Liam Carter", country: "GB", currency: "USD", status: "locked", paid_until: at(-4), free_until: at(-4) });
const stranger = w.T.users.find(u => u.email === "ada@example.com");
// payments: what Paystack charged (price + fee); the owner keeps the plan price
w.T.payments.push(
  { reference: "r1", account_id: acc("ada@example.com").id, email: "ada@example.com", plan: "monthly", amount: 517800, currency: "NGN", paid_at: new Date().toISOString() },
  { reference: "r2", account_id: owner.id, email: "hannah@example.com", plan: "yearly", amount: 5086300, currency: "NGN", paid_at: "2026-01-01T10:00:00Z" },
  { reference: "r4", account_id: null, email: "kofi@example.com", plan: "monthly", amount: 521, currency: "USD", paid_at: (() => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15)).toISOString(); })() },
  { reference: "r3", account_id: null, email: "maya@example.com", plan: "yearly", amount: 5203, currency: "USD", paid_at: new Date().toISOString() },
);
w.T.domains.push({ id: 1, account_id: acc("hannah@example.com").id, domain: "hannahaboh.com", price: 3800000, amount: 3900000, currency: "NGN", paid_at: new Date().toISOString(), status: "live", authorization_code: "AUTH_secret" });

// --- only the owner ---
{
  assert.equal((await call("/api/owner")).status, 401);
  assert.equal((await call("/api/owner", { token: stranger.token })).status, 403);
  assert.equal((await call("/api/owner/act", { method: "POST", body: { id: acc("liam@example.com").id, action: "restore" }, token: stranger.token })).status, 403);
  assert.equal(acc("liam@example.com").status, "locked", "a stranger can't restore a page");
  assert.equal((await call("/api/me", { token: owner.token })).owner, true);
  assert.equal((await call("/api/me", { token: stranger.token })).owner, undefined, "artists don't get the Owner button");
  ok("only the owner's account opens the owner dashboard or presses its buttons; only the owner gets the Owner button");
}

// --- every artist with the right status; money in what the owner keeps ---
let D;
{
  D = await call("/api/owner", { token: owner.token });
  assert.equal(D.status, 200);
  const st = Object.fromEntries(D.artists.map(a => [a.email, a.status]));
  assert.deepEqual(st, { "hannah@example.com": "owner", "ada@example.com": "paying", "maya@example.com": "free", "grace@example.com": "beta", "tobi@example.com": "late", "liam@example.com": "paused" });
  assert.equal(D.artists[0].email, "grace@example.com", "newest first");
  assert.equal(D.artists.find(a => a.you).email, "hannah@example.com");
  assert.equal(D.artists.find(a => a.email === "maya@example.com").page, "https://maya.myartist.page");
  assert.equal(D.artists.find(a => a.email === "liam@example.com").byYou, false);
  // the owner's own payments (Hannah's plan and domain here) aren't income (18 Dec 2026)
  assert.deepEqual(D.income.month, { NGN: 500000, USD: 5000 });
  assert.deepEqual(D.income.lastMonth, { NGN: 0, USD: 500 }, "last month, to compare");
  assert.deepEqual(D.income.total, { NGN: 500000, USD: 5500 });
  assert.equal(D.income.latest.length, 3);
  assert.ok(!D.income.latest.some(p => p.what === "Domain hannahaboh.com" || p.who === "Hannah Aboh"), "the owner's own payments are left out");
  const text = JSON.stringify(D);
  for (const secret of ["SUB_secret", "AUTH_secret", "authorization", "subscription"]) assert.ok(!text.includes(secret), `no ${secret} in the owner's data`);
  ok("all artists, Nigerian and international: paying, free month, beta, payment failed, paused; income in naira and dollars after Paystack's fee, without the owner's own payments; no card codes");
}

// --- pause and restore ---
{
  const maya = acc("maya@example.com"), before = { paid_until: maya.paid_until, free_until: maya.free_until };
  let r = await call("/api/owner/act", { method: "POST", body: { id: maya.id, action: "pause" }, token: owner.token });
  assert.equal(r.ok, true); assert.equal(maya.status, "locked");
  const a = r.artists.find(x => x.email === "maya@example.com");
  assert.equal(a.status, "paused"); assert.equal(a.byYou, true);
  assert.equal((await call("/api/site-status?slug=maya")).live, false, "fans see coming back soon");
  r = await call("/api/owner/act", { method: "POST", body: { id: maya.id, action: "restore" }, token: owner.token });
  assert.equal(maya.status, "active"); assert.equal(maya.paid_until, before.paid_until); assert.equal(maya.free_until, before.free_until);
  assert.equal(r.artists.find(x => x.email === "maya@example.com").status, "free", "back to her free month, days unchanged");

  const tobi = acc("tobi@example.com");
  await call("/api/owner/act", { method: "POST", body: { id: tobi.id, action: "pause" }, token: owner.token });
  await call("/api/owner/act", { method: "POST", body: { id: tobi.id, action: "restore" }, token: owner.token });
  assert.equal(tobi.status, "past_due", "payment failed goes back to payment failed");
  ok("Pause hides a page from fans; Restore puts it back exactly as it was (free month days, payment failed)");
}
{
  const liam = acc("liam@example.com");
  const r = await call("/api/owner/act", { method: "POST", body: { id: liam.id, action: "restore" }, token: owner.token });
  assert.equal(liam.status, "active");
  const days = (new Date(liam.paid_until) - Date.now()) / DAY;
  assert.ok(days > 6.9 && days <= 7, "7 free days");
  assert.equal(liam.free_until, liam.paid_until);
  assert.equal(r.artists.find(x => x.email === "liam@example.com").status, "free");
  // the daily check doesn't pause it again straight away, and pauses it once the days run out
  const billing = makeBilling({ ...services(w.env, w.fetcher), env: w.env });
  await billing.dailyCheck();
  assert.equal(liam.status, "active");
  const later = makeBilling({ ...services(w.env, w.fetcher), env: w.env, now: () => new Date(Date.now() + 8 * DAY) });
  await later.dailyCheck();
  assert.equal(liam.status, "locked", "pauses again by itself if still unpaid");
  ok("Restore on a page paused for not paying gives 7 free days, then it pauses again by itself");
}
{
  const r = await call("/api/owner/act", { method: "POST", body: { id: owner.id, action: "pause" }, token: owner.token });
  assert.equal(r.status, 400); assert.equal(acc("hannah@example.com").status, "active");
  assert.equal((await call("/api/owner/act", { method: "POST", body: { id: randomUUID(), action: "pause" }, token: owner.token })).status, 400);
  assert.equal((await call("/api/owner/act", { method: "POST", body: { id: acc("ada@example.com").id, action: "explode" }, token: owner.token })).status, 400);
  assert.equal(acc("ada@example.com").status, "active");
  ok("the owner's own page can't be paused; unknown artists and unknown buttons do nothing");
}
// --- open an artist's dashboard (17 Dec 2026): edit as them, view-only bank, every change recorded, History ---
{
  const a = acc("ada@example.com"), id = a.id, maya = acc("maya@example.com");
  const v1 = { name: "Ada Okafor", bio: { short: "First words" } };
  w.T.pages.set(id, { account_id: id, draft: v1, live: v1, published_at: at(-3) });
  // only the owner, and only with a real artist
  assert.equal((await call("/api/me", { token: stranger.token, as: maya.id })).status, 403, "an artist can't open another artist's dashboard");
  assert.equal((await call("/api/page", { as: id })).status, 401);
  assert.equal((await call("/api/me", { token: owner.token, as: randomUUID() })).status, 404);
  const me = await call("/api/me", { token: owner.token, as: id });
  assert.equal(me.email, "ada@example.com"); assert.equal(me.viewAs.id, id); assert.equal(me.owner, undefined); assert.equal(me.needsPassword, false);
  assert.deepEqual((await call("/api/page", { token: owner.token, as: id })).draft, v1, "the owner sees the artist's own page");
  // edit, save, publish as Ada
  const v2 = { name: "Ada Okafor", bio: { short: "Fixed by the owner" } };
  assert.equal((await call("/api/page", { method: "PUT", body: { draft: v2 }, token: owner.token, as: id })).ok, true);
  await call("/api/page", { method: "PUT", body: { draft: { ...v2, x: 1 } }, token: owner.token, as: id });
  assert.equal(w.T.pages.get(id).draft.bio.short, "Fixed by the owner");
  assert.deepEqual(w.T.pages.get(owner.id)?.draft, undefined, "the owner's own page is untouched");
  await call("/api/page", { method: "PUT", body: { draft: v2 }, token: owner.token, as: id });
  assert.equal((await call("/api/page/publish", { method: "POST", token: owner.token, as: id })).ok, true);
  assert.equal(w.T.pages.get(id).live.bio.short, "Fixed by the owner");
  // view-only: bank, billing, domains, orders, mailing list
  for (const [m, pth] of [["POST", "/api/payout"], ["POST", "/api/billing/cancel"], ["POST", "/api/domains/buy"], ["DELETE", "/api/fans"], ["POST", "/api/orders/ship"], ["POST", "/api/support"]]) {
    const r = await call(pth, { method: m, body: {}, token: owner.token, as: id });
    assert.equal(r.status, 403, `${m} ${pth} is view-only`); assert.match(r.error, /view-only/);
  }
  // History: one line per kind of change (saves within 30 minutes are one line), one copy per Publish
  let h = await call(`/api/owner/history?id=${id}`, { token: owner.token });
  assert.deepEqual(h.log.map(l => l.action), ["Saved changes"]);
  assert.equal(h.versions.length, 1); assert.equal(h.versions[0].byOwner, true); assert.equal(h.versions[0].current, true);
  assert.equal((await call(`/api/owner/history?id=${id}`, { token: stranger.token })).status, 403);
  // Ada publishes something new herself; then the owner puts back his version, and can undo that too
  w.T.pages.set(id, { ...w.T.pages.get(id), draft: { name: "Ada Okafor", bio: { short: "Ada's own" } } });
  await call("/api/page/publish", { method: "POST", token: stranger.token });
  await call("/api/page/publish", { method: "POST", token: stranger.token });
  h = await call(`/api/owner/history?id=${id}`, { token: owner.token });
  assert.equal(h.versions.length, 2, "publishing the same thing twice keeps one copy");
  assert.equal(h.versions[0].byOwner, false);
  const mine = h.versions.find(v => v.byOwner);
  assert.equal((await call("/api/owner/restore", { method: "POST", body: { id, version: mine.id }, token: stranger.token })).status, 403);
  h = await call("/api/owner/restore", { method: "POST", body: { id, version: mine.id }, token: owner.token });
  assert.equal(h.ok, true);
  assert.equal(w.T.pages.get(id).live.bio.short, "Fixed by the owner"); assert.equal(w.T.pages.get(id).draft.bio.short, "Fixed by the owner");
  assert.match(h.versions[0].note, /^Put back the version from/); assert.equal(h.versions[0].current, true);
  const adas = h.versions.find(v => !v.byOwner);
  await call("/api/owner/restore", { method: "POST", body: { id, version: adas.id }, token: owner.token });
  assert.equal(w.T.pages.get(id).live.bio.short, "Ada's own", "undo");
  assert.equal((await call("/api/owner/restore", { method: "POST", body: { id, version: randomUUID() }, token: owner.token })).status, 400);
  assert.equal((await call("/api/owner/restore", { method: "POST", body: { id: maya.id, version: adas.id }, token: owner.token })).status, 400, "a version only goes back to its own artist");
  ok("the owner opens an artist's dashboard and edits, saves and publishes as them; bank, billing and the rest stay view-only; every change is in History and Put this back works (and can be undone)");
}
// --- the owner's own account is free for good (18 Dec 2026: "my test shouldn't be charged") ---
{
  const me = acc("hannah@example.com");
  Object.assign(me, { paid_until: at(-5), status: "past_due", grace_until: at(-1), subscription_code: "SUB_secret_1", subscription_token: "tok1" });
  const billing = makeBilling({ ...services(w.env, w.fetcher), env: w.env });
  const sent = w.T.mail.length;
  await billing.dailyCheck();
  assert.equal(me.status, "active", "never paused");
  assert.equal(me.subscription_code, null, "Paystack renewal switched off");
  assert.ok((w.T.subs || []).some(x => x.off === "SUB_secret_1"));
  assert.ok(!w.T.mail.slice(sent).some(m => m.to === "hannah@example.com"), "no reminder or paused emails to the owner");
  await billing.dailyCheck();
  assert.equal(me.status, "active");
  await billing.handleEvent({ event: "invoice.payment_failed", data: { subscription: { subscription_code: "SUB_secret_1" }, customer: { email: "hannah@example.com" } } });
  assert.equal(me.status, "active", "a failed card never pauses the owner");
  ok("the owner's own account is never charged again (Paystack renewal off), never paused and gets no payment emails");
}
// --- Delete my page and account (18 Dec 2026): the artist deletes straight away; the owner can delete anyone but themselves ---
{
  // a Nigerian artist on a plan, with a page, photos, a fan, a paid order and a payment
  const kemi = person("kemi@example.com", { slug: "kemi", artist_name: "Kemi Ade", country: "NG", currency: "NGN", paid_until: at(20), subscription_code: "SUB_kemi", subscription_token: "tk" });
  const k = acc("kemi@example.com");
  w.T.pages.set(k.id, { account_id: k.id, draft: { bio: { short: "hi" } }, live: { bio: { short: "hi" } } });
  w.T.r2.set(`a/${k.id}/aaaaaaaaaaaaaaaa.webp`, { b: new Uint8Array(4), t: "image/webp" });
  w.T.r2.set(`a/${acc("ada@example.com").id}/bbbbbbbbbbbbbbbb.webp`, { b: new Uint8Array(4), t: "image/webp" });
  w.T.photos.push({ key: `a/${k.id}/aaaaaaaaaaaaaaaa.webp`, account_id: k.id, bytes: 4 });
  w.T.fans.push({ id: 900, account_id: k.id, email: "fan@example.com" });
  w.T.payments.push({ reference: "rk", account_id: k.id, email: "kemi@example.com", plan: "monthly", amount: 517800, currency: "NGN", paid_at: new Date().toISOString() });
  const order = { id: "MAP-KEMI01", reference: "map-kemi01", account_id: k.id, status: "paid", items: [], subtotal: 1, total: 1, currency: "NGN", paid_at: new Date().toISOString(), created_at: new Date().toISOString() };
  w.T.orders.push(order);

  assert.equal((await call("/api/account/delete")).status, 401, "signed out: nothing happens");
  let r = await call("/api/account/delete", { token: kemi.token });
  assert.equal(r.orders, 1); assert.equal(r.plan, true);
  assert.equal((await call("/api/account/delete", { method: "POST", body: {}, token: kemi.token })).status, 400, "must type DELETE");
  r = await call("/api/account/delete", { method: "POST", body: { confirm: "delete" }, token: kemi.token });
  assert.equal(r.status, 409); assert.equal(r.orders, 1);
  assert.ok(acc("kemi@example.com"), "a fan paid for merch that isn't sent: the artist can't delete yet");
  order.sent_at = new Date().toISOString();
  // Terms v2 round 2: a fan's bank can still take the money back, so not within 120 days of a paid order
  r = await call("/api/account/delete", { method: "POST", body: { confirm: "DELETE" }, token: kemi.token });
  assert.equal(r.status, 409); assert.equal(r.recent, 1, "sent, but paid only today");
  order.paid_at = at(-121);
  // the owner, editing as the artist, can't press the artist's own delete
  assert.equal((await call("/api/account/delete", { method: "POST", body: { confirm: "DELETE" }, token: owner.token, as: k.id })).status, 403);
  // the owner's own account can't be deleted
  assert.equal((await call("/api/account/delete", { method: "POST", body: { confirm: "DELETE" }, token: owner.token })).status, 403);
  assert.ok(acc("hannah@example.com"));

  const sent = w.T.mail.length;
  r = await call("/api/account/delete", { method: "POST", body: { confirm: "DELETE" }, token: kemi.token });
  assert.equal(r.status, 200); assert.equal(r.ok, true);
  assert.equal(acc("kemi@example.com"), undefined, "account gone");
  assert.ok(!w.T.users.some(u => u.email === "kemi@example.com"), "login gone, so the same email can sign up again");
  assert.ok(!w.T.pages.has(k.id) && !w.T.fans.some(f => f.account_id === k.id) && !w.T.orders.some(o => o.account_id === k.id), "page and fans gone");
  assert.ok(w.T.orders.some(o => o.id === "MAP-KEMI01" && o.account_id === null), "the order record stays, without the account, for disputes and tax");
  assert.ok(![...w.T.r2.keys()].some(x => x.includes(k.id)), "photos gone from storage");
  assert.ok([...w.T.r2.keys()].some(x => x.includes(acc("ada@example.com").id)), "other artists' photos untouched");
  assert.ok((w.T.subs || []).some(x => x.off === "SUB_kemi"), "plan stopped in Paystack");
  assert.equal(w.T.payments.find(p => p.reference === "rk").account_id, null, "the payment stays in the owner's income");
  assert.ok(w.T.mail.slice(sent).some(m => m.to === "kemi@example.com" && /deleted/.test(m.subject)), "artist gets a 'deleted' email");
  assert.ok(!w.T.mail.slice(sent).some(m => m.to !== "kemi@example.com"), "nothing for the owner to do, so no email to the owner");
  assert.equal((await call("/api/name?name=kemi")).available ?? true, true);
  assert.equal((await call("/api/me", { token: kemi.token })).status, 401, "their old sign-in no longer works");
  // coming back with the same email (any spelling): no second free month, the plan is paid from day one
  assert.ok((w.T.settings.find(x => x.key === "free_used")?.value || {})["kemi@example.com"], "the used free month is remembered");
  const back = await call("/api/checkout", { method: "POST", body: { email: "Kemi+again@example.com", plan: "monthly", currency: "NGN", country: "NG" } });
  assert.equal(back.status, 200); assert.ok(back.url); assert.notEqual(back.trial, true, "no second free month after deleting");
  const fresh = await call("/api/checkout", { method: "POST", body: { email: "newface@example.com", plan: "monthly", currency: "NGN", country: "NG" } });
  assert.equal(fresh.free, true, "a new person still gets the free month");
  assert.ok(!back.free && !back.freeUntil, "no free month without a card either");
  w.env.CARD_AT_SIGNUP = "on"; // card at sign-up (PR 79): the same rule
  const back2 = await call("/api/checkout", { method: "POST", body: { email: "k.emi@example.com".replace(".", ""), plan: "monthly", currency: "NGN", country: "NG" } });
  assert.ok(back2.url && back2.trial !== true, "card at sign-up: still no second free month");
  w.env.CARD_AT_SIGNUP = "off";
  ok("an artist deletes their own page straight away after typing DELETE (not while a paid order is unsent): account, page, photos, fans, login gone, order records kept, plan stopped, email sent; not within 30 days of a paid order");
}
{
  // an international artist with no plan and a page that was never finished: the owner deletes it from the owner page
  const sam = person("sam@example.com", { slug: null, artist_name: "Sam Reed", country: "US", currency: "USD", onboarded: false, free_until: at(10), paid_until: at(10) });
  const s = acc("sam@example.com");
  w.T.orders.push({ id: "MAP-SAM001", reference: "map-sam001", account_id: s.id, status: "paid", items: [], subtotal: 1, total: 1, currency: "USD", paid_at: new Date().toISOString(), created_at: new Date().toISOString() });
  let D2 = await call("/api/owner", { token: owner.token });
  assert.ok(D2.artists.some(a => a.email === "sam@example.com"));
  assert.equal((await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete" }, token: (w.T.users.find(u => u.email === "ada@example.com")).token })).status, 403, "only the owner");
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete" }, token: owner.token });
  assert.equal(D2.status, 400); assert.match(D2.error, /Pick why/, "closures we start need a reason (Terms section 15)");
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete", why: "asked" }, token: owner.token });
  assert.equal(D2.status, 400, "a paid order isn't sent yet: not without fraud"); assert.match(D2.error, /not sent yet/);
  // "Broke our Terms" needs the 14-day warning first (Terms section 15)
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete", why: "terms" }, token: owner.token });
  assert.equal(D2.status, 400); assert.match(D2.error, /closing warning first/);
  const m0 = w.T.mail.length;
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "warn", note: "Your page sells copied songs" }, token: owner.token });
  assert.equal(D2.ok, true); assert.ok(D2.artists.find(a => a.id === s.id).warnedAt, "the owner page shows the warning");
  const wm = w.T.mail.slice(m0).find(m => m.to === "sam@example.com");
  assert.ok(wm && /may be closed/.test(wm.subject) && /copied songs/.test(JSON.stringify(wm)) && /14 days|Download as spreadsheet/.test(JSON.stringify(wm)), "the artist is emailed what's wrong and the 14 days");
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete", why: "terms" }, token: owner.token });
  assert.equal(D2.status, 400); assert.match(D2.error, /in 14 days/, "not before the 14 days are up");
  w.T.settings.find(x => x.key === "close_warnings").value[s.id].at = new Date(Date.now() - 15 * 864e5).toISOString();
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete", why: "terms" }, token: owner.token });
  assert.equal(D2.status, 400); assert.match(D2.error, /not sent yet/, "after 14 days, unsent orders still come first");
  D2 = await call("/api/owner/act", { method: "POST", body: { id: s.id, action: "delete", why: "fraud" }, token: owner.token });
  assert.equal(D2.ok, true);
  assert.equal(acc("sam@example.com"), undefined);
  assert.ok(!w.T.users.some(u => u.id === sam.id));
  assert.ok(!D2.artists.some(a => a.email === "sam@example.com"), "gone from the owner's list");
  assert.equal((await call("/api/owner/act", { method: "POST", body: { id: owner.id, action: "delete" }, token: owner.token })).status, 400);
  assert.ok(acc("hannah@example.com"), "the owner's own account can't be deleted");
  ok("the owner deletes any artist from the owner page (even unfinished ones) with a reason; \"Broke our Terms\" only 14 days after the closing warning; with unsent paid orders only for fraud; never their own account");
}
assert.deepEqual(w.T.errors, []);
console.log(`\n${n} owner dashboard checks passed`);
