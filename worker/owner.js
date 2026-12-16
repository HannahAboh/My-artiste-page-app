// The owner's dashboard (Joshua, 15 Dec 2026): myartist.page/owner, only for an owner account (isOwner in beta.js).
// Every artist with their status, money in naira and dollars, and Pause page / Restore page buttons.
//
//   status shown    from the accounts table
//   Beta            beta = true (free until the owner ends the beta)
//   Paused          status = locked (fans see "coming back soon"); "paused by you" when the owner pressed Pause
//   Payment failed  status = past_due (the page stays up until grace_until, then pauses by itself)
//   Free month      active, in the free month and no card yet
//   Paying          active otherwise
//
// Pause: status = locked. What it was before is kept in the settings table under "owner_paused", so Restore puts
// it back exactly. If the artist pays while paused, the normal payment code makes the page live again.
// Restore a page that paused because it wasn't paid: RESTORE_DAYS free days (default 7), then the usual
// reminder email and it pauses again by itself if they still haven't paid.

const DAY = 86400000;

export function makeOwner({ store, env, plans, isOwner, now = () => new Date() }) {
  const iso = d => new Date(d).toISOString();
  const restoreDays = () => Math.max(1, parseInt(env.RESTORE_DAYS ?? "7", 10) || 7);
  const root = String(env.ROOT_DOMAIN || "").trim();
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const pageUrl = slug => (slug ? (root ? `https://${slug}.${root}` : `${site}/p/${slug}`) : "");

  async function pausedList() {
    try { return (await store.getSetting("owner_paused")) || {}; } catch { return {}; }
  }

  function kind(a, t) {
    if (a.status === "locked") return "paused";
    if (a.beta) return "beta";
    if (a.status === "past_due") return "late";
    if (a.free_until && !a.subscription_code && new Date(a.free_until).getTime() >= new Date(a.paid_until || 0).getTime()) return "free";
    return "paying";
  }

  /** What we keep from one payment: the plan price (Paystack's fee was added on top for the artist). */
  function kept(p) {
    const cur = String(p.currency || "").toUpperCase(), plan = plans?.[cur]?.[p.plan];
    return plan && p.amount >= plan.price ? plan.price : Number(p.amount) || 0;
  }

  async function overview() {
    const t = now().getTime();
    const [accounts, payments, domains, paused] = await Promise.all([
      store.allAccounts(), store.allPayments(), store.paidDomains().catch(() => []), pausedList(),
    ]);
    const byId = new Map(accounts.map(a => [a.id, a]));
    const artists = accounts.map(a => {
      const k = kind(a, t);
      return {
        id: a.id, name: a.artist_name || a.spotify_name || a.full_name || a.slug || a.email, email: a.email, slug: a.slug || "",
        page: pageUrl(a.slug), country: a.country || "", currency: a.currency || "", plan: a.plan, status: k,
        joined: a.created_at || null, paidUntil: a.paid_until || null, freeUntil: a.free_until || null, graceUntil: a.grace_until || null,
        byYou: k === "paused" && !!paused[a.id], pausedAt: paused[a.id]?.at || null, you: isOwner(a, env), onboarded: !!a.onboarded,
      };
    }).sort((x, y) => String(y.joined || "").localeCompare(String(x.joined || "")));
    // money: plan payments and domains, in what we keep
    const money = [
      ...payments.map(p => ({ who: byId.get(p.account_id)?.artist_name || byId.get(p.account_id)?.spotify_name || p.email, what: p.plan === "yearly" ? "Yearly plan" : p.plan === "monthly" ? "Monthly plan" : "Page plan", amount: kept(p), currency: String(p.currency || "").toUpperCase(), at: p.paid_at })),
      ...domains.map(d => ({ who: byId.get(d.account_id)?.artist_name || byId.get(d.account_id)?.spotify_name || d.email || "", what: `Domain ${d.domain}`, amount: Number(d.price) || 0, currency: String(d.currency || "").toUpperCase(), at: d.paid_at })),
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

  /** Pause or Restore one artist's page. */
  async function act(id, action) {
    const acc = id && (await store.findAccount({ id }));
    if (!acc) return { error: "That artist wasn't found. Refresh the page and try again." };
    if (isOwner(acc, env)) return { error: "This is your own account, so it can't be paused from here." };
    const paused = await pausedList();
    if (action === "pause") {
      if (acc.status === "locked") return { ok: true };
      await store.updateAccount(acc.id, { status: "locked" });
      paused[acc.id] = { at: iso(now()), prev: { status: acc.status, grace_until: acc.grace_until || null } };
      await store.setSetting("owner_paused", paused);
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
      await store.updateAccount(acc.id, patch);
      if (mine) { delete paused[acc.id]; await store.setSetting("owner_paused", paused); }
      return { ok: true };
    }
    return { error: "Unknown button." };
  }

  return { overview, act };
}
