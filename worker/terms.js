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

  /** For the dashboard: has this artist agreed to the current version? null if the table isn't there yet (no box). */
  async function status(acc) {
    if (!acc?.email) return null;
    let agreed;
    try { agreed = await store.termsAccepted(String(acc.email).toLowerCase(), TERMS.version); }
    catch (err) { console.error("terms status", err.message); return null; }
    const mustNow = now() >= new Date(TERMS.starts + "T00:00:00+01:00");
    return { version: TERMS.version, starts: TERMS.starts, agreed: !!agreed, mustNow };
  }

  return { accept, status };
}
