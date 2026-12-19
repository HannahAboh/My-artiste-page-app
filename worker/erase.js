// Deleting an artist's page and account for good (Joshua, 18 Dec 2026).
//
// Two ways in, the same steps:
//   - the artist: dashboard Settings > "Delete my page and account" (types DELETE to confirm), POST /api/account/delete
//   - the owner:  owner page > an artist > "Delete page" (asks first), POST /api/owner/act { action: "delete" }
//
// What happens, in this order:
//   1. their plan stops in Paystack, so they're never charged again
//   2. every photo they stored (R2 folder a/<account id>/) is removed
//   3. the account row goes; the database removes their page, versions, fans, orders, bookings, earnings,
//      domains list and owner notes with it (on delete cascade). Payments stay (without the account) so income totals don't change.
//   4. their login goes, so the same email can sign up again from scratch, and the page name is free again
//      (but without a second free month: the email is remembered in settings "free_used", see hadFreeMonth)
//   5. an email to the artist saying it's done
//
// The artist can't delete while a fan has paid for merch that hasn't been sent, or a problem report is open:
// the fan's money is already with the artist, so the order must be sent or refunded first. The owner can still delete.

import { emailKey } from "./billing.js";

/** Settings key for emails whose account was deleted after its free month started: coming back means paying
 *  from day one, so deleting and signing up again can't give a second free month (keeps the pen test 2 rule). */
export const FREE_USED = "free_used";

/** True if this email (however it's spelled) already had a free month on an account that was later deleted. */
export async function hadFreeMonth(store, email) {
  const k = emailKey(email);
  if (!k) return false;
  try { return !!((await store.getSetting(FREE_USED)) || {})[k]; } catch { return false; }
}

export function makeErase({ store, paystack, mail, env, isOwner }) {
  /** Paid merch orders not sent yet, and open problem reports: these stop an artist deleting by themselves. */
  async function waiting(acc) {
    let orders = 0, reports = 0;
    try {
      const paid = await store.listOrders(acc.id, { paidOnly: true });
      orders = (paid || []).filter(o => !o.sent_at && !o.closed).length;
      reports = (await store.openReports(acc.id)).length;
    } catch {} // no merch tables yet: nothing waiting
    return { orders, reports };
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
      if (w.orders || w.reports) return { error: "waiting", ...w };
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
    if (acc.user_id) { try { await store.deleteUser(acc.user_id); } catch (e) { console.error("login not removed on delete:", e.message); } }
    try {
      const paused = (await store.getSetting("owner_paused")) || {};
      if (paused[acc.id]) { delete paused[acc.id]; await store.setSetting("owner_paused", paused); }
    } catch {}
    const reason = by === "owner" && ["fraud", "terms"].includes(why) ? why : "";
    try { await mail.pageDeleted?.(acc.email, { name: acc.artist_name || acc.full_name, byOwner: by === "owner", why: reason, ...(reason && { replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }) }); }
    catch (e) { console.error("deleted email not sent:", e.message); }
    return { ok: true };
  }

  return { erase, waiting };
}
