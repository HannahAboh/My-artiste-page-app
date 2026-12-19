// The owner's dashboard (Joshua, 15 Dec 2026): myartist.page/owner, only for an owner account (isOwner in beta.js).
// Every artist with their status, money in naira and dollars, and Pause page / Restore page buttons.
//
//   status shown    from the accounts table
//   Beta            beta = true (free until the owner ends the beta)
//   Paused          status = locked (fans see "coming back soon"); "paused by you" when the owner pressed Pause
//   Payment failed  status = past_due (the page stays up until grace_until, then pauses by itself)
//   Free month      active, in the free month (with a card saved for when it ends, or no card yet)
//   Paying          active otherwise
//
// Pause: status = locked. What it was before is kept in the settings table under "owner_paused", so Restore puts
// it back exactly. If the artist pays while paused, the normal payment code makes the page live again.
// Restore a page that paused because it wasn't paid: RESTORE_DAYS free days (default 7), then the usual
// reminder email and it pauses again by itself if they still haven't paid.
//
// Open an artist's dashboard (Joshua, 17 Dec 2026): the owner opens /dashboard?as=<artist id>. The dashboard
// sends the header X-View-As on every /api/ call; the server checks the signed-in person is the owner and then
// answers as that artist (see viewAs in index.js). Only the writes in VIEW_AS_WRITES are allowed (page, photos,
// bookings); bank details, billing, domains, orders and the mailing list stay view-only. Every change is written
// to owner_log, and every Publish keeps a copy in page_versions so History can put an earlier version back.

const DAY = 86400000;
// Terms section 15: closing for breaking the Terms needs a warning and 14 days to answer (erase.js checks it)
export const CLOSE_WARNINGS = "close_warnings", CLOSE_NOTICE_DAYS = 14;

/** What the owner may change while editing as an artist, and how it shows in History ("" = shown as a version). */
export const VIEW_AS_WRITES = {
  "PUT /api/page": "Saved changes",
  "POST /api/page/publish": "",
  "POST /api/page/song": "Added a song",
  "POST /api/page/spotify": "Updated songs from Spotify",
  // photos aren't a line of their own: the dashboard prepares them by itself (cut-outs), and a new photo shows as "Saved changes"
  "POST /api/photos": "",
  "DELETE /api/photos": "",
  "POST /api/bookings/status": "Updated a booking request",
};

/** Same settings? (the database may keep keys in another order) */
const stable = v => Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",")}}` : JSON.stringify(v ?? null);
export const samePage = (a, b) => stable(a) === stable(b);

/** Keeps a copy of a published page (newest 30 per artist). Never stops a Publish if it fails (for example before the database update). */
export async function keepVersion(store, accountId, live, { byOwner = false, note = "" } = {}, keep = 30) {
  if (!live) return null;
  try {
    const last = await store.latestVersion(accountId);
    if (last && samePage(last.live, live)) return null;
    const v = await store.addVersion({ account_id: accountId, live, by_owner: byOwner, note: note || null });
    const all = await store.versions(accountId, 100);
    await store.deleteVersions(all.slice(keep).map(r => r.id));
    return v;
  } catch (e) { console.error("page version not kept:", e.message); return null; }
}

/** Notes a change the owner made as an artist. The same change again within 30 minutes is one line. */
export async function logOwner(store, accountId, action, at = new Date()) {
  if (!action) return;
  try {
    const [last] = await store.ownerLog(accountId, 1);
    if (last && last.action === action && at - new Date(last.created_at) < 30 * 60000) return;
    await store.addOwnerLog({ account_id: accountId, action });
  } catch (e) { console.error("owner log not kept:", e.message); }
}

export function makeOwner({ store, env, plans, isOwner, mail = null, billing = null, now = () => new Date() }) {
  const iso = d => new Date(d).toISOString();
  const restoreDays = () => Math.max(1, parseInt(env.RESTORE_DAYS ?? "7", 10) || 7);
  const root = String(env.ROOT_DOMAIN || "").trim();
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const pageUrl = slug => (slug ? (root ? `https://${slug}.${root}` : `${site}/p/${slug}`) : "");

  async function pausedList() {
    try { return (await store.getSetting("owner_paused")) || {}; } catch { return {}; }
  }
  // "We'll close your account in 14 days" warnings (Terms section 15, round 3 review): { [account id]: { at, note } }
  async function warnList() {
    try { return (await store.getSetting(CLOSE_WARNINGS)) || {}; } catch { return {}; }
  }

  function kind(a, t) {
    if (isOwner(a, env)) return "owner"; // free for good, never paused (18 Dec 2026), not counted as an artist
    if (a.status === "locked") return "paused";
    if (a.beta) return "beta";
    if (a.status === "past_due") return "late";
    if (a.free_until && !a.subscription_code && new Date(a.free_until).getTime() >= new Date(a.paid_until || 0).getTime()) return "free";
    // card at sign-up (18 Dec): still in the free month, card saved for when it ends
    if (a.free_until && a.subscription_code && !a.cancel_at_period_end && new Date(a.free_until).getTime() > t) return "free";
    return "paying";
  }

  /** What we keep from one payment: the plan price (Paystack's fee was added on top for the artist). */
  function kept(p) {
    const cur = String(p.currency || "").toUpperCase(), plan = plans?.[cur]?.[p.plan];
    return plan && p.amount >= plan.price ? plan.price : Number(p.amount) || 0;
  }

  async function overview() {
    const t = now().getTime();
    const [accounts, payments, domains, paused, warned] = await Promise.all([
      store.allAccounts(), store.allPayments(), store.paidDomains().catch(() => []), pausedList(), warnList(),
    ]);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const artists = accounts.map(a => {
      const k = kind(a, t);
      return {
        id: a.id, name: a.artist_name || a.spotify_name || a.full_name || a.slug || a.email, email: a.email, slug: a.slug || "",
        page: pageUrl(a.slug), country: a.country || "", currency: a.currency || "", plan: a.plan, status: k,
        joined: a.created_at || null, card: !!a.subscription_code, paidUntil: a.paid_until || null, freeUntil: a.free_until || null, graceUntil: a.grace_until || null,
        byYou: k === "paused" && !!paused[a.id], pausedAt: paused[a.id]?.at || null, you: isOwner(a, env), onboarded: !!a.onboarded,
        warnedAt: warned[a.id]?.at || null, // closing warning sent (Terms section 15): delete for "Broke our Terms" 14 days after
        bank: !!a.payout_subaccount, // Nigerian artists with payouts (owner can stop / resume them, 19 Dec)
      };
    }).sort((x, y) => String(y.joined || "").localeCompare(String(x.joined || "")));
    // money: plan payments and domains, in what we keep. The owner's own account (and its test payments) isn't
    // income, so it's left out (Joshua, 18 Dec 2026: "nobody has paid yet").
    const mine = accounts.filter(a => isOwner(a, env)), mineIds = new Set(mine.map(a => a.id)), mineEmails = new Set(mine.map(a => String(a.email || "").toLowerCase()));
    const notMine = r => !mineIds.has(r.account_id) && !mineEmails.has(String(r.email || "").toLowerCase());
    const money = [
      // the sign-up card check (plan "card-check") is refunded straight away, so it is not income
      ...payments.filter(notMine).filter(p => p.plan !== "card-check").map(p => ({ who: byId.get(p.account_id)?.artist_name || byId.get(p.account_id)?.spotify_name || p.email, what: p.plan === "yearly" ? "Yearly plan" : p.plan === "monthly" ? "Monthly plan" : "Page plan", amount: kept(p), currency: String(p.currency || "").toUpperCase(), at: p.paid_at })),
      ...domains.filter(notMine).map(d => ({ who: byId.get(d.account_id)?.artist_name || byId.get(d.account_id)?.spotify_name || d.email || "", what: `Domain ${d.domain}`, amount: Number(d.price) || 0, currency: String(d.currency || "").toUpperCase(), at: d.paid_at })),
    ].filter(m => m.at && m.amount > 0).sort((x, y) => String(y.at).localeCompare(String(x.at)));
    const month = iso(now()).slice(0, 7);
    const sum = (list, cur) => list.filter(m => m.currency === cur).reduce((s, m) => s + m.amount, 0);
    const thisMonth = money.filter(m => String(m.at).slice(0, 7) === month);
    const d = now(), prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const lastMonth = money.filter(m => String(m.at).slice(0, 7) === prev);
    return {
      artists, restoreDays: restoreDays(),
      income: {
        month: { NGN: sum(thisMonth, "NGN"), USD: sum(thisMonth, "USD") },
        lastMonth: { NGN: sum(lastMonth, "NGN"), USD: sum(lastMonth, "USD") },
        total: { NGN: sum(money, "NGN"), USD: sum(money, "USD") },
        latest: money.slice(0, 30),
      },
    };
  }

  const PAUSE_WHY = new Set(["reports", "fraud", "fake", "content", "copyright", "other"]);
  const dash = () => `${String(env.SITE_URL || "").replace(/\/$/, "")}${env.DASHBOARD_URL || "/dashboard"}`;
  const support = () => env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com";

  /**
   * Pause or Restore one artist's page. Terms section 14 (19 Dec 2026): when the owner picks a reason (why), the
   * artist is emailed what was paused, why, and how to appeal. Restoring emails them it's back; mistake = the pause
   * was ours, so the paused days are added to their plan free (billing.addFreeDays moves their next card charge too).
   * The automatic pause after 3 disputed donations (index.js) passes no why: it sends its own email.
   */
  async function act(id, action, { why = "", note = "", mistake = false } = {}) {
    const acc = id && (await store.findAccount({ id }));
    if (!acc) return { error: "That artist wasn't found. Refresh the page and try again." };
    if (isOwner(acc, env)) return { error: "This is your own account, so it can't be paused from here." };
    const paused = await pausedList();
    if (action === "pause") {
      // already locked (unpaid): still record OUR pause, so paying later doesn't bring it back (round 3 review)
      if (acc.status === "locked" && paused[acc.id]) return { ok: true };
      if (acc.status !== "locked") await store.updateAccount(acc.id, { status: "locked" });
      paused[acc.id] = { at: iso(now()), prev: { status: acc.status, grace_until: acc.grace_until || null }, ...(PAUSE_WHY.has(why) && { why }) };
      await store.setSetting("owner_paused", paused);
      if (mail && PAUSE_WHY.has(why)) {
        try { await mail.pagePaused(acc.email, { name: acc.full_name, why, note: String(note || "").slice(0, 600), dashboardUrl: dash(), replyTo: support() }); }
        catch (e) { console.error("page paused email", acc.email, e.message); }
      }
      return { ok: true };
    }
    // Terms section 15: before closing an account for breaking the Terms (not fraud), tell the artist and give them
    // 14 days to answer or fix it. Delete with "Broke our Terms" only works 14 days after this.
    if (action === "warn") {
      const warned = await warnList();
      warned[acc.id] = { at: iso(now()), note: String(note || "").slice(0, 600) };
      await store.setSetting(CLOSE_WARNINGS, warned);
      if (mail?.closeWarning) {
        try { await mail.closeWarning(acc.email, { name: acc.full_name, note: String(note || "").slice(0, 600), by: new Date(now().getTime() + CLOSE_NOTICE_DAYS * 864e5), dashboardUrl: dash(), replyTo: support() }); }
        catch (e) { console.error("closing warning email", acc.email, e.message); }
      }
      return { ok: true };
    }
    if (action === "unwarn") {
      const warned = await warnList();
      if (warned[acc.id]) { delete warned[acc.id]; await store.setSetting(CLOSE_WARNINGS, warned); }
      return { ok: true };
    }
    if (action === "restore") {
      if (acc.status !== "locked") { delete paused[acc.id]; await store.setSetting("owner_paused", paused); return { ok: true }; }
      const mine = paused[acc.id];
      let patch;
      const stillPaid = acc.paid_until && new Date(acc.paid_until) > now();
      if (mine && (stillPaid || mine.prev?.status === "past_due" || acc.beta)) {
        // the owner paused it: put it back as it was
        patch = { status: mine.prev?.status === "past_due" ? "past_due" : "active", grace_until: mine.prev?.grace_until || null };
      } else {
        // it paused because it wasn't paid (or its time ran out while paused): a few free days to pay
        const until = iso(now().getTime() + restoreDays() * DAY);
        patch = { status: "active", paid_until: until, grace_until: null, reminders_sent: 0, last_reminder_at: null, cancel_at_period_end: false, ...(!acc.subscription_code && { free_until: until }) };
      }
      let fresh = await store.updateAccount(acc.id, patch);
      // our mistake: the days it was paused come back free (whole days, at least 1)
      let days = 0;
      if (mistake && mine?.at && billing) {
        days = Math.max(1, Math.ceil((now() - new Date(mine.at)) / DAY));
        try { fresh = (await billing.addFreeDays(fresh || { ...acc, ...patch }, days)).account || fresh; } catch (e) { console.error("free days", acc.email, e.message); days = 0; }
      }
      if (mine) { delete paused[acc.id]; await store.setSetting("owner_paused", paused); }
      if (mail && mine) {
        try { await mail.pageRestored(acc.email, { name: acc.full_name, days, dashboardUrl: dash(), replyTo: support() }); }
        catch (e) { console.error("page restored email", acc.email, e.message); }
      }
      return { ok: true, days };
    }
    return { error: "Unknown button." };
  }

  const day = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" });

  /** History on the owner's artist screen: published versions (newest first) and what the owner changed. */
  async function history(id) {
    const acc = id && (await store.findAccount({ id }));
    if (!acc) return { error: "That artist wasn't found. Refresh the page and try again." };
    let versions, log;
    try { [versions, log] = await Promise.all([store.versions(id), store.ownerLog(id)]); }
    catch { return { needsDb: true, versions: [], log: [] }; }
    const page = await store.getPage(id);
    // paid merch orders not sent yet: the Delete question warns about them (18 Dec 2026)
    const openOrders = await store.listOrders(id, { paidOnly: true }).then(l => (l || []).filter(o => !o.sent_at && !o.closed).length, () => 0);
    return {
      openOrders,
      publishedAt: page?.published_at || null,
      unpublished: !!page?.live && !samePage(page.draft, page.live),
      versions: versions.map((v, i) => ({ id: v.id, at: v.created_at, byOwner: !!v.by_owner, note: v.note || "", current: i === 0 && !!page?.live })),
      log: log.map(l => ({ action: l.action, at: l.created_at })),
    };
  }

  /** "Put this back": makes an earlier version the live page (and the dashboard's copy). What was there is kept first, so it can be undone. */
  async function restore(id, versionId) {
    const acc = id && (await store.findAccount({ id }));
    if (!acc) return { error: "That artist wasn't found. Refresh the page and try again." };
    const v = versionId && (await store.getVersion(id, versionId).catch(() => null));
    if (!v) return { error: "That version wasn't found. Refresh the page and try again." };
    const page = await store.getPage(id);
    if (page?.draft && page.live && !samePage(page.draft, page.live)) await keepVersion(store, id, page.draft, { note: "Changes that weren't published yet" });
    if (page?.live) await keepVersion(store, id, page.live, { note: "What fans saw before you put an earlier version back" });
    await store.savePage(id, { draft: v.live, live: v.live, published_at: iso(now()) });
    await store.addVersion({ account_id: id, live: v.live, by_owner: true, note: `Put back the version from ${day(v.created_at)}` });
    return { ok: true };
  }

  return { overview, act, history, restore };
}
