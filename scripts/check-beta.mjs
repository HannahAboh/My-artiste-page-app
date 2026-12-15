// Private beta invite link (worker/beta.js), run with: npm test
// One link, no limit, free until the owner ends the beta, then the normal free month. Nigerian and international artists.
// Uses the pretend world from e2e-server.mjs (no real accounts, no browser).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { makeWorld } from "./e2e-server.mjs";
import { services } from "../worker/index.js";
import { makeBilling } from "../worker/billing.js";
import { isOwner } from "../worker/beta.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const DAY = 86400000;

const w = makeWorld({ port: 8899 });
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30";
const call = async (path, { method = "GET", body, token } = {}) => {
  const r = await w.handle(new Request(w.origin + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
const person = (email, acc = {}) => {
  const user = { id: randomUUID(), email, password: "x", token: "tok-" + randomUUID() };
  w.T.users.push(user);
  if (acc) w.T.accounts.push({ id: randomUUID(), user_id: user.id, email, plan: "monthly", status: "active", onboarded: true, reminders_sent: 0, cancel_at_period_end: false, created_at: new Date().toISOString(), ...acc });
  return user;
};
const owner = person("hannah.aboh5@example.com", { slug: "hannah-aboh", paid_until: "2027-01-02T00:00:00Z" });
const stranger = person("someone@example.com", { slug: "someone", paid_until: "2027-01-02T00:00:00Z" });
const acc = email => w.T.accounts.find(a => a.email === email);

// --- only the owner can open the beta page ---
{
  assert.equal((await call("/api/owner/beta")).status, 401);
  assert.equal((await call("/api/owner/beta", { token: stranger.token })).status, 403);
  assert.equal((await call("/api/owner/beta", { method: "POST", body: { action: "open" }, token: stranger.token })).status, 403);
  assert.ok(isOwner({ slug: "hannah-aboh" }, {}) && !isOwner({ slug: "x" }, {}) && isOwner({ slug: "x", email: "J@x.co" }, { OWNER_EMAILS: "j@x.co" }));
  // before the database update: the page says so, and nobody can use an invite
  const keep = w.T.settings; w.T.settings = null; w.T.errors.length = 0;
  const r = await call("/api/owner/beta", { token: owner.token });
  assert.equal(r.ready, false);
  assert.equal((await call("/api/beta?code=anything")).ok, false);
  w.T.settings = keep; w.T.errors.length = 0;
  ok("only the owner's account can see or change the beta; before the database update it says so");
}

// --- turn the link on, testers join free (Nigerian + international, email and Google) ---
let code;
{
  let r = await call("/api/owner/beta", { token: owner.token });
  assert.equal(r.ready, true); assert.equal(r.open, false); assert.equal(r.startedAt, null); assert.equal(r.link, "");
  r = await call("/api/owner/beta", { method: "POST", body: { action: "open" }, token: owner.token });
  assert.equal(r.open, true); assert.match(r.link, /\/join\?invite=[a-z0-9]{10}$/);
  assert.equal(r.limit, null, "no limit for now");
  assert.equal(r.emailReady, true);
  code = r.link.split("invite=")[1];
  assert.equal((await call(`/api/beta?code=${code}`)).ok, true);
  assert.equal((await call("/api/beta?code=wrongwrong")).ok, false);
  // the answer never includes the code
  assert.ok(!JSON.stringify(await call("/api/beta?code=wrongwrong")).includes(code));

  for (const [email, country, currency] of [["ada@example.com", "NG", "NGN"], ["jo@example.com", "US", "USD"], ["li@example.co.uk", "GB", "USD"]]) {
    const j = await call("/api/checkout", { method: "POST", body: { email, plan: "monthly", country, invite: code, pageName: email.split("@")[0] } });
    assert.equal(j.status, 200, JSON.stringify(j)); assert.ok(j.beta && j.checkEmail);
    const a = acc(email);
    assert.deepEqual([a.beta, a.status, a.paid_until, a.free_until ?? null, a.currency], [true, "active", null, null, currency]);
    const m = w.T.mail.filter(x => x.to === email);
    assert.equal(m.length, 1); assert.match(m[0].text, /private beta/); assert.match(m[0].text, /set-password/);
  }
  // Google sign-up through the link: straight to the Spotify step
  const g = person("temi@gmail.com", null);
  const gj = await call("/api/checkout", { method: "POST", body: { email: "temi@gmail.com", plan: "monthly", country: "NG", invite: code }, token: g.token });
  assert.ok(gj.url.endsWith("/welcome?free=1&beta=1")); assert.equal(acc("temi@gmail.com").user_id, g.id);
  // an email that already has a page logs in instead
  assert.equal((await call("/api/checkout", { method: "POST", body: { email: "ada@example.com", plan: "monthly", invite: code } })).signIn, true);
  // the tester's account says beta, and the daily check never pauses a tester
  const me = await call("/api/me", { token: g.token });
  assert.equal(me.beta, true); assert.equal(me.freeUntil, null);
  const later = makeBilling({ ...services(w.env, w.fetcher), env: w.env, now: () => new Date(Date.now() + 90 * DAY) });
  await later.dailyCheck();
  assert.ok(["ada@example.com", "jo@example.com", "temi@gmail.com"].every(e => acc(e).status === "active"));
  r = await call("/api/owner/beta", { token: owner.token });
  assert.equal(r.count, 4); assert.ok(r.testers.some(t => t.slug === "ada"));
  ok("invite link: Nigerian, US and UK artists join with no card and no end date; Google goes straight in; testers are never paused during the beta");
}

// --- off switch, new link, normal sign-up unchanged ---
{
  let r = await call("/api/owner/beta", { method: "POST", body: { action: "close" }, token: owner.token });
  assert.equal(r.open, false);
  assert.equal((await call(`/api/beta?code=${code}`)).ok, false);
  const shut = await call("/api/checkout", { method: "POST", body: { email: "late@example.com", plan: "monthly", invite: code } });
  assert.equal(shut.status, 400); assert.equal(shut.inviteClosed, true); assert.equal(acc("late@example.com"), undefined);
  // everyone else: the normal free month, as before
  const normal = await call("/api/checkout", { method: "POST", body: { email: "late@example.com", plan: "monthly", country: "NG" } });
  assert.ok(normal.free && normal.freeUntil && !normal.beta); assert.ok(!acc("late@example.com").beta);
  // back on: same link works again; a new link makes the old one stop
  r = await call("/api/owner/beta", { method: "POST", body: { action: "open" }, token: owner.token });
  assert.equal(r.link.split("invite=")[1], code);
  r = await call("/api/owner/beta", { method: "POST", body: { action: "new-link" }, token: owner.token });
  const code2 = r.link.split("invite=")[1];
  assert.notEqual(code2, code);
  assert.equal((await call(`/api/beta?code=${code}`)).ok, false); assert.equal((await call(`/api/beta?code=${code2}`)).ok, true);
  code = code2;
  ok("the off switch closes the link (testers keep their access); a new link stops the old one; everyone else gets the normal free month");
}

// --- ending the beta: every tester moves to the normal free month (in batches), then the usual rules apply ---
{
  for (let i = 0; i < 18; i++) assert.equal((await call("/api/checkout", { method: "POST", body: { email: `t${i}@example.com`, plan: "monthly", country: i % 2 ? "US" : "NG", invite: code } })).status, 200);
  // a tester who pays during the beta becomes a normal paying artist
  const paid = await services(w.env, w.fetcher).billing.paymentConfirmed({ status: "success", reference: "beta-pay", amount: 720900, currency: "NGN", paid_at: new Date().toISOString(), customer: { email: "t0@example.com" }, metadata: { kind: "artist-plan", plan: "monthly", currency: "NGN" } });
  assert.equal(paid.account.beta, false); assert.ok(new Date(paid.account.paid_until) > new Date(Date.now() + 30 * DAY));
  let r = await call("/api/owner/beta", { token: owner.token });
  assert.equal(r.count, 21);
  const before = w.T.mail.length;
  r = await call("/api/owner/beta", { method: "POST", body: { action: "end" }, token: owner.token });
  assert.ok(r.endedAt); assert.equal(r.open, false); assert.equal(r.link, "");
  assert.equal(r.result.moved, 15); assert.equal(r.result.left, 6);
  r = await call("/api/owner/beta", { method: "POST", body: { action: "continue" }, token: owner.token });
  assert.equal(r.result.moved, 6); assert.equal(r.result.left, 0); assert.equal(r.count, 0); assert.equal(r.moved, 21);
  assert.equal(w.T.mail.length - before, 21);
  assert.ok(w.T.mail.slice(before).every(m => /beta has ended/.test(m.subject) && /30 more days/.test(m.text)));
  const a = acc("ada@example.com");
  assert.equal(a.beta, false); assert.equal(a.status, "active"); assert.equal(a.free_until, a.paid_until);
  assert.ok(Math.abs(new Date(a.free_until) - (Date.now() + 30 * DAY)) < 60000);
  assert.equal(acc("t0@example.com").paid_until, paid.account.paid_until, "the tester who paid is left alone");
  // the link now says the beta has ended
  const g = await call(`/api/beta?code=${code}`); assert.equal(g.ok, false); assert.equal(g.ended, true);
  assert.equal((await call("/api/checkout", { method: "POST", body: { email: "x@example.com", plan: "monthly", invite: code } })).inviteClosed, true);
  // from here it's the normal free month: reminders, then the page pauses on day 30 until they pay
  const at = d => makeBilling({ ...services(w.env, w.fetcher), env: w.env, now: () => new Date(Date.now() + d * DAY + 3600e3) });
  await at(20).dailyCheck();
  assert.ok(w.T.mail.some(m => m.to === "ada@example.com" && /left|days/i.test(m.subject + m.text) && m !== w.T.mail[before]));
  await at(30).dailyCheck();
  assert.equal(acc("ada@example.com").status, "locked"); assert.equal(acc("jo@example.com").status, "locked");
  assert.equal(acc("t0@example.com").status, "active");
  ok("ending the beta moves all testers (15 at a time) onto a 30-day free month with an email; then reminders and the pause work as normal");
}

// --- a new beta later starts fresh ---
{
  const r = await call("/api/owner/beta", { method: "POST", body: { action: "open" }, token: owner.token });
  assert.equal(r.open, true); assert.equal(r.endedAt, null); assert.equal(r.moved, 0);
  assert.notEqual(r.link.split("invite=")[1], code);
  ok("Start a new beta makes a fresh link");
}

assert.deepEqual(w.T.errors, []);
console.log(`\n${n} private beta checks passed`);
