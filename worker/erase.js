// Deleting an artist's page and account for good (Joshua, 18 Dec 2026).
//
// Two ways in, the same steps:
//   - the artist: dashboard Settings > "Delete my page and account" (types DELETE to confirm), POST /api/account/delete
//   - the owner:  owner page > an artist > "Delete page" (asks first), POST /api/owner/act { action: "delete" }
//
// What happens, in this order:
//   1. their plan stops in Paystack, so they're never charged again
//   2. every photo they stored (R2 folder a/<account id>/) is removed
//   3. the account row goes; the database removes their page, versions, fans, bookings, domains list and owner
//      notes with it (on delete cascade). Payments, merch orders and donations stay, without the account (on delete
//      set null), for disputes, chargebacks and tax (Terms v2 "What carries on after closing"). Payout accounts are switched off.
//   4. their login goes, so the same email can sign up again from scratch, and the page name is free again
//      (but without a second free month: the email is remembered in settings "free_used", see hadFreeMonth)
//   5. an email to the artist saying it's done
//
// The artist can't delete while a fan has paid for merch that hasn't been sent, a problem report or dispute is open,
// or within 120 days of a paid order or donation (a fan's bank can still take it back). The owner can still delete,
// with a reason ("asked", "fraud", "terms"), except with paid orders not sent yet (unless fraud), and for "terms"
// only 14 days after the closing warning (owner.js "warn", Terms section 15).

import { emailKey } from "./billing.js";
import { CLOSE_WARNINGS, CLOSE_NOTICE_DAYS } from "./owner.js";

/** Settings key for emails whose account was deleted after its free month started: coming back means paying
 *  from day one, so deleting and signing up again can't give a second free month (keeps the pen test 2 rule). */
export const FREE_USED = "free_used";
/** No deleting within this many days of the last paid order or donation: card disputes can come this late. */
export const KEEP_DAYS = 120;

/** True if this email (however it's spelled) already had a free month on an account that was later deleted. */
export async function hadFreeMonth(store, email) {
  const k = emailKey(email);
  if (!k) return false;
  try { return !!((await store.getSetting(FREE_USED)) || {})[k]; } catch { return false; }
}

export function makeErase({ store, paystack, mail, env, isOwner }) {
  /** Paid merch orders not sent yet, and open problem reports: these stop an artist deleting by themselves. */
  async function waiting(acc) {
    let orders = 0, reports = 0, recent = 0, disputes = 0, held = 0;
    // Terms v2 rounds 2-3: a fan's bank can dispute a card payment for up to about 120 days, so no deleting within
    // KEEP_DAYS of the last paid order or donation
    const since = Date.now() - KEEP_DAYS * 864e5;
    try {
      const paid = await store.listOrders(acc.id, { paidOnly: true });
      orders = (paid || []).filter(o => !o.sent_at && !o.closed).length;
      recent = (paid || []).filter(o => o.paid_at && new Date(o.paid_at).getTime() > since).length;
      reports = (await store.openReports(acc.id)).length;
    } catch {} // no merch tables yet: nothing waiting
    let earn = [];
    try { earn = (await store.listEarnings(acc.id)) || []; } catch {}
    recent += earn.filter(e => e.kind === "donation" && e.paid_at && new Date(e.paid_at).getTime() > since).length;
    try {
      const h = ((await store.getSetting("donation_holds")) || {})[acc.id];
      if (h && !h.newArtist) disputes = 1;
      // donations waiting in a hold that haven't gone back to fans: deleting would strand them (round 3 review)
      if (h) { const done = new Set(h.refunded || []), from = new Date(h.at || 0).getTime(); held = earn.filter(e => e.kind === "donation" && !done.has(e.reference) && new Date(e.paid_at || 0).getTime() >= from).length; }
    } catch { disputes = 1; } // can't read the holds: fail closed
    if (acc.merch_frozen) disputes = 1;
    return { orders, reports, recent, disputes, held };
  }

  async function removePhotos(accountId) {
    if (!env.PHOTOS?.list) return 0;
    let cursor, n = 0;
    do {
      const list = await env.PHOTOS.list({ prefix: `a/${accountId}/`, cursor });
      for (const o of list.objects || []) { await env.PHOTOS.delete(o.key); n++; }
      cursor = list.truncated ? list.cursor : undefined;
    } while (cursor);
    return n;
  }

  /** Deletes everything. { by: "artist" | "owner" }. Returns { ok } or { error, orders, reports }. */
  async function erase(acc, { by = "artist", why = "" } = {}) {
    if (!acc) return { error: "That account wasn't found. Refresh the page and try again." };
    if (isOwner(acc, env)) return { error: "This is the site owner's account, so it can't be deleted." };
    if (by === "artist") {
      const w = await waiting(acc);
      if (w.orders || w.reports || w.recent || w.disputes || w.held) return { error: "waiting", ...w };
    } else {
      const w = await waiting(acc);
      // donations waiting for the first-payout check must go somewhere first: Approve, or Refund fans
      if (w.held) return { error: `${acc.artist_name || "This artist"} has ${w.held} donation${w.held > 1 ? "s" : ""} waiting in a payout check. Approve their payouts or refund the fans first, so the money isn't stuck.` };
      // the reason is required for closures we start (Terms section 15): they asked us, fraud, or broke our Terms
      if (!["asked", "fraud", "terms"].includes(why)) return { error: "Pick why you're deleting this account." };
      // "Broke our Terms": only after we've warned them and given them 14 days to answer or fix it
      if (why === "terms") {
        let w0 = null;
        try { w0 = ((await store.getSetting(CLOSE_WARNINGS)) || {})[acc.id]; } catch {}
        const left = w0 ? Math.ceil((new Date(w0.at).getTime() + CLOSE_NOTICE_DAYS * 864e5 - Date.now()) / 864e5) : null;
        if (!w0) return { error: `Send ${acc.artist_name || "them"} the closing warning first (the "Warn: close in 14 days" button). Our Terms give them 14 days to answer or fix it.` };
        if (left > 0) return { error: `You warned ${acc.artist_name || "them"} on ${new Date(w0.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}. You can delete for "Broke our Terms" in ${left} day${left === 1 ? "" : "s"}, if they haven't fixed it.` };
      }
      // paid orders not sent yet must be sent or refunded first, unless it's fraud
      if (why !== "fraud" && w.orders) return { error: `${acc.artist_name || "This artist"} has ${w.orders} paid order${w.orders > 1 ? "s" : ""} not sent yet. Ask them to send or refund ${w.orders > 1 ? "them" : "it"} first, or pick "Payments with stolen cards" if it's fraud.` };
    }
    if (acc.subscription_code) {
      try { await paystack.disableSubscription(acc.subscription_code, acc.subscription_token); }
      catch (e) { console.error("plan not stopped on delete:", e.message); return { error: "We couldn't stop your plan with Paystack just now, so nothing was deleted. Please try again in a minute." }; }
    }
    try { await removePhotos(acc.id); } catch (e) { console.error("photos not removed on delete:", e.message); }
    // remember the free month was used (see FREE_USED) before the account, and its free_key, are gone
    try {
      const k = acc.free_key || emailKey(acc.email);
      if (k) { const used = (await store.getSetting(FREE_USED)) || {}; used[k] = new Date().toISOString(); await store.setSetting(FREE_USED, used); }
    } catch (e) { console.error("free month not remembered on delete:", e.message); }
    await store.deleteAccount(acc.id);
    // only now that it's gone: their Paystack payout accounts stop taking money (the records of what was paid stay)
    for (const code of [acc.payout_subaccount, acc.merch_subaccount].filter(Boolean)) {
      try { await paystack.updateSubaccount(code, { active: false, business_name: String(acc.artist_name || acc.full_name || acc.email || "Closed").slice(0, 100) }); } catch (e) { console.error("subaccount not switched off on delete:", e.message); }
    }
    if (acc.user_id) { try { await store.deleteUser(acc.user_id); } catch (e) { console.error("login not removed on delete:", e.message); } }
    try {
      const paused = (await store.getSetting("owner_paused")) || {};
      if (paused[acc.id]) { delete paused[acc.id]; await store.setSetting("owner_paused", paused); }
    } catch {}
    try {
      const warned = (await store.getSetting(CLOSE_WARNINGS)) || {};
      if (warned[acc.id]) { delete warned[acc.id]; await store.setSetting(CLOSE_WARNINGS, warned); }
    } catch {}
    const reason = by === "owner" && ["fraud", "terms", "asked"].includes(why) ? why : "";
    try { await mail.pageDeleted?.(acc.email, { name: acc.artist_name || acc.full_name, byOwner: by === "owner", why: reason, ...(["fraud", "terms"].includes(reason) && { replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }) }); }
    catch (e) { console.error("deleted email not sent:", e.message); }
    return { ok: true };
  }

  return { erase, waiting };
}
