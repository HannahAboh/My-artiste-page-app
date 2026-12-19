// Terms of Service acceptance (Joshua, 19 Dec 2026).
// Nigeria's consumer rules (FCCPC draft regulations 2026) and courts abroad only count a clear yes: a box the person
// ticks, or a button that says "I agree". Carrying on using the site is NOT agreeing. So:
//   - new artists tick "I agree to the Terms" before the sign-up button (web/join.html sends terms: TERMS.version);
//   - artists who signed up under an older version see "We've updated our terms" in the dashboard (dashboard/loader.js)
//     and tap "I agree to the new terms". Until TERMS.starts they can tap "Remind me later"; after it, the box stays.
//   - each yes is saved in the terms_acceptances table: email, version, where, time, IP and browser. That's the proof.
// To publish a new version: change web/terms.html (version + date + "Changes to this page"), then bump version and
// set starts at least 30 days ahead, so artists get the notice the terms promise.

export const TERMS = { version: "2", starts: "2027-01-18" };

const PLACES = new Set(["signup", "beta", "dashboard"]);
const DAY = 864e5, NOTICE_DAYS = 30, NOTICE_KEY = "terms_notice";

export function makeTerms({ store, now = () => new Date() }) {
  /** Save one "I agree". Returns { ok } or { error }. */
  async function accept({ email, accountId = null, place, request }) {
    const e = String(email || "").trim().toLowerCase();
    if (!e) return { error: "No email to save the agreement against." };
    const h = request?.headers;
    const row = {
      email: e, account_id: accountId || null, version: TERMS.version, place: PLACES.has(place) ? place : "dashboard",
      ip: String(h?.get("CF-Connecting-IP") || h?.get("X-Forwarded-For") || "").split(",")[0].trim().slice(0, 64) || null,
      user_agent: String(h?.get("User-Agent") || "").slice(0, 300) || null,
      accepted_at: now().toISOString(),
    };
    try { await store.addTermsAcceptance(row); return { ok: true }; }
    catch (err) { console.error("terms acceptance not saved", e, err.message); return { error: "We couldn't save that just now. Please try again.", needsDb: /terms_acceptances|relation|does not exist|schema cache/i.test(err.message) }; }
  }

  /** When this artist must have agreed (round 3 review, §18): never before TERMS.starts, never less than 30 days after
   *  we emailed them about the change, and not before the end of the time they've already paid for. */
  function lockDate(acc, notice) {
    const starts = new Date(TERMS.starts + "T00:00:00+01:00").getTime();
    const sent = notice?.sent?.[acc.id] ? new Date(notice.sent[acc.id]).getTime() + NOTICE_DAYS * DAY : Infinity; // no email yet: no lock
    const paid = acc.paid_until ? new Date(acc.paid_until).getTime() : 0;
    return Math.max(starts, sent, paid);
  }

  /** For the dashboard: has this artist agreed to the current version? null if the table isn't there yet (no box). */
  async function status(acc) {
    if (!acc?.email) return null;
    let agreed, notice;
    try { agreed = await store.termsAccepted(String(acc.email).toLowerCase(), TERMS.version); notice = await store.getSetting(NOTICE_KEY).catch(() => null); }
    catch (err) { console.error("terms status", err.message); return null; }
    // artists who signed up on v2 itself agreed already; for everyone else the lock waits for the notice + paid time
    const lock = lockDate(acc, notice);
    return { version: TERMS.version, starts: new Date(Math.max(new Date(TERMS.starts + "T00:00:00+01:00").getTime(), Number.isFinite(lock) ? lock : 0)).toISOString().slice(0, 10), agreed: !!agreed, mustNow: Number.isFinite(lock) && now().getTime() >= lock };
  }

  /** Once a day: email "We've updated our terms" to every artist who hasn't agreed (once each, a batch a day, so the
   *  free email limit holds); and when an artist's lock date has passed without agreeing, their plan doesn't renew. */
  async function daily({ mail, billing, site, batch = 60 }) {
    const log = [];
    let notice = (await store.getSetting(NOTICE_KEY).catch(() => null)) || {};
    if (notice.version !== TERMS.version) notice = { version: TERMS.version, sent: {} };
    const all = (await store.allAccounts().catch(() => [])) || [];
    let sent = 0;
    for (const acc of all) {
      if (!acc.email || acc.status === "deleted") continue;
      const agreed = await store.termsAccepted(String(acc.email).toLowerCase(), TERMS.version).catch(() => true);
      if (agreed) continue;
      if (!notice.sent[acc.id] && sent < batch) {
        notice.sent[acc.id] = now().toISOString(); await store.setSetting(NOTICE_KEY, notice); // marked first: never twice
        const when = new Date(lockDate(acc, notice)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
        try { await mail.termsUpdated(acc.email, { name: acc.full_name || acc.artist_name, date: when, termsUrl: `${site}/terms`, dashboardUrl: `${site}/dashboard` }); sent++; }
        catch (e) { console.error("terms notice", acc.email, e.message); }
        continue;
      }
      // past their date, still not agreed: the plan ends at the end of the paid time instead of renewing
      if (notice.sent[acc.id] && now().getTime() >= lockDate(acc, notice) - 3 * DAY && acc.subscription_code && !acc.cancel_at_period_end && acc.status === "active" && billing?.cancelPlan) {
        try { const full = (await store.findAccount({ id: acc.id })) || acc; const r = await billing.cancelPlan(full); if (!r.error) log.push(`terms: no renewal for ${acc.email}`); } catch (e) { console.error("terms no-renew", acc.email, e.message); }
      }
    }
    if (sent) log.push(`terms notice to ${sent}`);
    return log;
  }

  return { accept, status, daily, lockDate };
}
