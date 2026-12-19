// Private beta (Joshua, 15 Dec 2026): ONE invite link. Artists who join through it pay nothing and use everything
// until the owner ends the beta. Then every tester moves onto the normal free month (FREE_DAYS, no card): reminders,
// then the page pauses until they pay, exactly like any other new artist. Everyone else sees the normal sign-up.
//
// The owner runs it from myartist.page/beta (signed in as an owner account, see isOwner):
//   switch the link on or off, make a new link (the old one stops working), see the testers, end the beta.
// Saved in the `settings` table under "beta" (supabase/schema.sql). Testers have accounts.beta = true.
//
// No limit on testers for now (Joshua wants to decide later). To add one: put { limit: 50 } in the saved
// settings (or a BETA_LIMIT variable) and the `full` check below already stops new sign-ups at that number.

import { ownerPageNames } from "./pages.js";

const DAY = 86400000;
const BATCH = 15; // testers moved per request: Cloudflare's free plan allows 50 outside calls per request

/** The page names (and emails) allowed to run the beta page. Default: Hannah's page, the account Joshua logs in with. */
export function isOwner(acc, env) {
  if (!acc) return false;
  const list = s => String(s || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const pages = ownerPageNames(env), emails = list(env.OWNER_EMAILS);
  return (!!acc.slug && pages.includes(String(acc.slug).toLowerCase())) || emails.includes(String(acc.email || "").toLowerCase());
}

const newCode = () => {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789", b = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(b, x => abc[x % abc.length]).join("");
};
const sameCode = (a, b) => {
  a = String(a || ""); b = String(b || "");
  if (!a || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

export function makeBeta({ store, mail, env, now = () => new Date() }) {
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const iso = d => new Date(d).toISOString();
  // when the beta ends, testers get the normal free month (if that's switched off, a week to pay)
  const freeDays = () => { const d = parseInt(env.FREE_DAYS ?? "30", 10) || 0; return d > 0 ? d : 7; };

  /** The saved beta settings. { ready: false } when the database update (schema.sql) hasn't been run yet. */
  async function state() {
    let s;
    try { s = (await store.getSetting("beta")) || {}; }
    catch (e) { console.warn("beta settings not readable (run supabase/schema.sql)", e.message); return { ready: false, open: false }; }
    const limit = Number(s.limit || env.BETA_LIMIT) || null;
    return { ready: true, open: !!s.open && !s.endedAt, code: s.code || "", startedAt: s.startedAt || null, endedAt: s.endedAt || null, moved: s.moved || 0, limit, savedLimit: Number(s.limit) || null };
  }
  const save = async s => { const { ready, limit, savedLimit, ...keep } = s; if (savedLimit) keep.limit = savedLimit; await store.setSetting("beta", keep); return state(); };
  const linkFor = s => (s.code ? `${site}/join?invite=${s.code}` : "");

  /** Public sign-ups (Joshua, 16 Dec): Paused (the default) or Open. While paused, only the invite link makes new
   *  accounts; everyone else sees "Coming soon" on /join and /api/checkout refuses them. Existing artists are never
   *  affected: they log in, pay and renew as usual. Saved in the settings table under "signups". */
  async function signupsOpen() {
    try { return (await store.getSetting("signups"))?.open === true; }
    catch { return false; } // settings table not there yet: stay paused
  }
  async function setSignups(open) { await store.setSetting("signups", { open: !!open, at: iso(now()) }); return signupsOpen(); }

  /** Is this invite code good for a new sign-up right now? */
  async function check(code) {
    const s = await state();
    if (!s.ready || !s.open || !sameCode(code, s.code)) return { ok: false, ended: !!s.endedAt };
    if (s.limit && (await store.betaAccounts(s.limit)).length >= s.limit) return { ok: false, full: true };
    return { ok: true };
  }

  async function testers() {
    try { return await store.betaAccounts(1000); } catch { return []; }
  }

  /** Moves up to BATCH testers onto the normal free month. Runs when the beta ends, and again each day until none are left. */
  async function moveTesters() {
    const s = await state();
    if (!s.ready || !s.endedAt) return { moved: 0, left: 0 };
    const list = await store.betaAccounts(BATCH + 1);
    const until = iso(now().getTime() + freeDays() * DAY);
    let moved = 0, held = null;
    try { held = (await store.getSetting("owner_paused")) || {}; } catch { return { moved: 0, left: list.length }; } // can't tell who's paused: wait (fails closed)
    for (const acc of list.slice(0, BATCH)) {
      // a tester the owner paused stays paused (round 3 review): they move to the free month, but the page stays down
      const pausedByOwner = acc.status === "locked" && !!held[acc.id];
      if (pausedByOwner) { held[acc.id] = { ...held[acc.id], prev: { status: "active", grace_until: null } }; try { await store.setSetting("owner_paused", held); } catch {} }
      await store.updateAccount(acc.id, { beta: false, free_until: until, paid_until: until, status: pausedByOwner ? "locked" : "active", reminders_sent: 0, last_reminder_at: null, grace_until: null });
      try { await mail.betaEnded(acc.email, { name: acc.full_name || acc.artist_name, until, days: freeDays(), site }); }
      catch (e) { console.error("beta ended email", acc.email, e.message); }
      moved++;
    }
    if (moved) await save({ ...s, moved: (s.moved || 0) + moved });
    return { moved, left: Math.max(0, list.length - BATCH), until };
  }

  /** The owner's buttons on /beta. */
  async function act(action) {
    const s = await state();
    if (!s.ready) return { error: "Run the database update first (supabase/schema.sql), then try again." };
    if (action === "signups-open" || action === "signups-pause") { await setSignups(action === "signups-open"); return { state: s }; }
    const t = iso(now());
    if (action === "open") return { state: await save({ ...s, open: true, endedAt: null, code: s.code && !s.endedAt ? s.code : newCode(), startedAt: s.endedAt || !s.startedAt ? t : s.startedAt, moved: s.endedAt ? 0 : s.moved }) };
    if (action === "close") return { state: await save({ ...s, open: false }) };
    if (action === "new-link") return { state: await save({ ...s, code: newCode() }) };
    if (action === "end") {
      const ended = s.endedAt ? s : await save({ ...s, open: false, endedAt: t });
      return { state: ended, ...(await moveTesters()) };
    }
    if (action === "continue") return { state: s, ...(await moveTesters()) };
    return { error: "Unknown button." };
  }

  /** What the owner page shows. */
  async function overview() {
    const s = await state();
    const list = s.ready ? await testers() : [];
    return {
      ready: s.ready, open: s.open, signupsOpen: await signupsOpen(), startedAt: s.startedAt, endedAt: s.endedAt, moved: s.moved, limit: s.limit,
      link: s.endedAt ? "" : linkFor(s),
      freeDays: freeDays(),
      // Resend only emails the owner until the email domain is verified (docs/connect-domain.md)
      // (with BREVO_API_KEY set, Brevo sends what Resend refuses, so emails reach testers either way)
      emailReady: !!env.BREVO_API_KEY || (!!env.EMAIL_FROM && !/@resend\.dev$/i.test(String(env.EMAIL_FROM).replace(/>$/, ""))),
      count: list.length,
      testers: list.slice(0, 200).map(a => ({ name: a.artist_name || a.spotify_name || a.full_name || "", email: a.email, slug: a.slug || "", joined: a.created_at || null })),
    };
  }

  return { state, check, act, overview, moveTesters, linkFor, signupsOpen };
}
