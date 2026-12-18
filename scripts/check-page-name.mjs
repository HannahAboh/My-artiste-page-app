// Changing the page address any time (Settings > Your web address > Change, Joshua 18 Dec 2026), run with: npm test
// The old address sends fans to the new one for 90 days and nobody else can take it then. Nigerian and international artists.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { makeWorld } from "./e2e-server.mjs";
import { accountBySlug, slugTaken, MOVED_KEY } from "../worker/moved.js";
import { services } from "../worker/index.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const DAY = 864e5;
const w = makeWorld({ port: 8897 });
const store = services(w.env, w.fetcher).store;
const call = async (path, { method = "GET", body, token, host } = {}) => {
  const r = await w.handle(new Request((host || w.origin) + path, { method, redirect: "manual", headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, location: r.headers.get("Location"), ...(await r.clone().json().catch(() => ({}))) };
};
const person = (email, acc) => {
  const user = { id: randomUUID(), email, password: "x", token: "tok-" + randomUUID() };
  w.T.users.push(user);
  w.T.accounts.push({ id: randomUUID(), user_id: user.id, email, plan: "monthly", status: "active", onboarded: true, reminders_sent: 0, cancel_at_period_end: false, paid_until: "2027-06-01T00:00:00Z", created_at: new Date().toISOString(), ...acc });
  return user;
};
const acc = email => w.T.accounts.find(a => a.email === email);
const goLive = a => w.T.pages.set(a.id, { account_id: a.id, draft: { name: a.artist_name, bio: {} }, live: { name: a.artist_name, bio: {} } });

for (const [email, from, name, country] of [["ada@gmail.com", "adabello1994", "Ada Bello", "NG"], ["jade@gmail.com", "jrivers-music22", "Jade Rivers", "US"]]) {
  const t = person(email, { slug: from, artist_name: name, country, currency: country === "NG" ? "NGN" : "USD" });
  const a = acc(email); goLive(a);
  const other = person(`other-${country}@example.com`, { slug: `taken-${country.toLowerCase()}`, artist_name: "Other" });

  // the name check: free, taken (with a suggestion), reserved
  assert.equal((await call(`/api/name?name=${encodeURIComponent(name)}`)).available, true);
  let r = await call(`/api/name?name=taken-${country.toLowerCase()}`);
  assert.equal(r.available, false); assert.ok(r.suggest);
  r = await call("/api/name?name=admin"); assert.equal(r.reserved, true);
  // can't take someone else's, a reserved word, or nothing
  assert.equal((await call("/api/page-name", { method: "POST", body: { name: `taken-${country.toLowerCase()}` }, token: t.token })).taken, true);
  assert.equal((await call("/api/page-name", { method: "POST", body: { name: "owner" }, token: t.token })).status, 400);
  assert.equal((await call("/api/page-name", { method: "POST", body: { name: "!" }, token: t.token })).status, 400);
  assert.equal(a.slug, from);

  // change it while the page is live
  r = await call("/api/page-name", { method: "POST", body: { name }, token: t.token });
  const to = name.toLowerCase().replace(" ", "-");
  assert.equal(r.status, 200); assert.equal(r.slug, to); assert.equal(a.slug, to);
  assert.equal(r.moved.slug, from); assert.ok(Math.abs(Date.parse(r.moved.until) - Date.now() - 90 * DAY) < 60000);
  // the dashboard learns about it
  r = await call("/api/page", { token: t.token });
  assert.equal(r.slug, to); assert.equal(r.moved.slug, from);

  // a fan opening the old address lands on the new one (any path, query kept)
  r = await call(`/p/${from}`); assert.equal(r.status, 302); assert.equal(r.location, `${w.origin}/p/${to}/`);
  r = await call(`/p/${from}/?ref=ig`); assert.equal(r.location, `${w.origin}/p/${to}/?ref=ig`);
  // fans' buttons on the old address (mailing list, donations, bookings) still find the artist
  assert.equal((await accountBySlug(store, from)).acc.id, a.id);
  // nobody else can take the old address while it forwards
  assert.equal((await call(`/api/name?name=${from}`)).available, false);
  assert.equal((await call("/api/page-name", { method: "POST", body: { name: from }, token: other.token })).taken, true);
  assert.equal(await slugTaken(store, w.env, from, other_id(other)), true);

  // changing again: only the latest old address forwards, the one before is free again
  r = await call("/api/page-name", { method: "POST", body: { name: `${to}-music` }, token: t.token });
  assert.equal(r.moved.slug, to);
  assert.equal((await call(`/p/${from}`)).status !== 302, true, "the first old address no longer forwards");
  assert.equal((await call(`/api/name?name=${from}`)).available, true);
  // and they can go back to their own old one
  r = await call("/api/page-name", { method: "POST", body: { name: to }, token: t.token });
  assert.equal(r.status, 200); assert.equal(a.slug, to); assert.equal(r.moved.slug, `${to}-music`);
  ok(`${country} artist changes a live page's address; the old one forwards fans and is kept from others for 90 days`);
}
function other_id(u) { return w.T.accounts.find(a => a.user_id === u.id).id; }

// after 90 days the old address stops forwarding and anyone can take it
{
  const m = await store.getSetting(MOVED_KEY);
  const [old] = Object.keys(m); m[old].until = new Date(Date.now() - DAY).toISOString(); await store.setSetting(MOVED_KEY, m);
  assert.equal((await call(`/api/name?name=${old}`)).available, true);
  assert.notEqual((await call(`/p/${old}`)).status, 302);
  ok("after 90 days the old address is free for anyone");
}

// a page that was never published frees its old name straight away (no fan can have it)
{
  const t = person("new@gmail.com", { slug: "newperson1990", artist_name: "New Person" });
  const r = await call("/api/page-name", { method: "POST", body: { name: "new-person" }, token: t.token });
  assert.equal(r.status, 200); assert.equal(r.moved, null);
  assert.equal((await call("/api/name?name=newperson1990")).available, true);
  ok("pages never published don't hold on to their old name");
}

// their own .com keeps working and stays the link shown to fans
{
  const t = person("dom@example.com", { slug: "dom-artist", artist_name: "Dom", custom_domain: "domartist.com" });
  goLive(acc("dom@example.com"));
  const r = await call("/api/page-name", { method: "POST", body: { name: "dom-sings" }, token: t.token });
  assert.equal(r.liveUrl, "https://domartist.com"); assert.match(r.pageUrl, /dom-sings/);
  ok("an artist's own domain is untouched by an address change");
}

// sign-up without Spotify: the address comes from the artist name, not the email
{
  const t = person("fromgmail.name123@gmail.com", { slug: null, onboarded: false, artist_name: null });
  const r = await call("/api/onboarding", { method: "POST", body: { skip: true, artistName: "Temi Sings" }, token: t.token });
  assert.equal(r.slug, "temi-sings");
  ok("no-Spotify sign-ups get an address from the artist name they type");
}

assert.deepEqual(w.T.errors, []);
console.log(`\n${n} page address checks passed`);
