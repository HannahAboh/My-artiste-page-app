// Donations and payouts for artists in Nigeria.
// Joshua never holds artist money: each artist has a Paystack "subaccount" tied to their own bank account.
// A fan's donation is charged through our Paystack account but split 100% to the artist's subaccount,
// and Paystack pays it into their bank. Paystack support (18 Dec 2026): NGN split payouts always go the next working day, whatever settlement_schedule says; we still set weekly (harmless). (Weekly for everyone since 18 Dec 2026: Paystack can only take a
// chargeback from an artist's share before it's paid out, so the week gives time to catch one. "daily" from older
// dashboards is treated as weekly.) Paystack's fee is paid by the subaccount (bearer: subaccount), so nothing is
// taken from or owed by us. The fan pays the fee ON TOP (Joshua, 19 Dec 2026): a ₦2,000 donation is charged as
// ₦2,000 + Paystack's fee, so the artist still receives the full ₦2,000 (see fees.js, same sum as the plan price).
//
// Fans pick any amount: the preset buttons or "Custom amount". No payment links per amount.

const MIN = { NGN: 10000 };         // ₦100 smallest donation (in kobo)
const MAX = { NGN: 500000000 };     // ₦5,000,000 largest
import { paidToArtist } from "./paystack.js";
import { feeRules, withFee } from "./fees.js";
export const TIP_CURRENCIES = ["NGN"]; // USD joins once Paystack approves dollars

export const SCHEDULES = { daily: "weekly", weekly: "weekly" };

export function payoutSummary(acc) {
  if (!acc?.payout_subaccount) return { connected: false };
  return {
    connected: true,
    bank: acc.payout_bank, accountName: acc.payout_account_name, last4: acc.payout_account_last4,
    schedule: "weekly",
  };
}

/** PAYOUT_CHECK = "off" (test worlds) pays new artists without the owner's Approve. Live default: on. */
const payoutCheck = env => String(env.PAYOUT_CHECK ?? "on").toLowerCase() !== "off";

export function makePayouts({ store, paystack, env, mail = null, isOwner = null }) {
  const isOwnerAcc = acc => !!(isOwner && isOwner(acc, env));
  return {
    async banks() {
      const list = await paystack.banks("nigeria");
      return (list || []).filter(b => b.active !== false && !b.is_deleted && (!b.currency || b.currency === "NGN")).map(b => ({ name: b.name, code: b.code }));
    },

    /** Checks an account number and returns the name on it, so the artist can see it's right. */
    async check({ bankCode, accountNumber }) {
      if (!/^\d{10}$/.test(String(accountNumber || ""))) return { error: "Account numbers in Nigeria have 10 digits." };
      if (!/^[0-9A-Za-z-]{2,12}$/.test(String(bankCode || ""))) return { error: "Please choose your bank." };
      try {
        const r = await paystack.resolveAccount(accountNumber, bankCode);
        return { accountName: r.account_name };
      } catch { return { error: "We couldn't find that account. Check the number and the bank." }; }
    },

    /** Saves the artist's bank: creates their Paystack subaccount the first time, updates it after. */
    async save(acc, { bankCode, bankName, accountNumber }) {
      const schedule = "weekly";
      // pen test 2: the bank's name from Paystack's own list, never the name typed in the browser
      if (accountNumber) bankName = (await this.banks().catch(() => [])).find(x => String(x.code) === String(bankCode))?.name || bankName;
      // only changing Daily/Weekly on a bank that's already connected
      if (!accountNumber && acc.payout_subaccount) {
        await paystack.updateSubaccount(acc.payout_subaccount, { settlement_schedule: SCHEDULES[schedule] });
        return payoutSummary(await store.updateAccount(acc.id, { payout_schedule: schedule }));
      }
      const c = await this.check({ bankCode, accountNumber });
      if (c.error) return c;
      const body = {
        business_name: String(acc.artist_name || acc.spotify_name || acc.full_name || acc.email).slice(0, 100),
        settlement_bank: bankCode, account_number: accountNumber,
        percentage_charge: 0, // we keep nothing from donations
        primary_contact_email: acc.email, primary_contact_name: acc.full_name || undefined,
        settlement_schedule: SCHEDULES[schedule],
      };
      const sub = acc.payout_subaccount ? await paystack.updateSubaccount(acc.payout_subaccount, body) : await paystack.createSubaccount(body);
      // merch money has its own subaccount (paid out weekly, see shop.js): it follows the new bank too
      if (acc.merch_subaccount) try {
        await paystack.updateSubaccount(acc.merch_subaccount, { business_name: `${body.business_name.slice(0, 80)} merch`, settlement_bank: bankCode, account_number: accountNumber, settlement_schedule: "weekly" });
      } catch (e) { console.error("merch subaccount bank change failed", e.message); }
      // Joshua, 19 Dec ("check payments first"): a NEW artist's first bank waits for the owner's Approve. Fans can
      // donate at once; the money waits at Paystack (subaccount inactive) until the owner taps Approve payouts.
      // Stops someone pasting a famous artist's Spotify link, adding their own bank and cashing out.
      if (!acc.payout_subaccount && sub.subaccount_code && payoutCheck(env) && !isOwnerAcc(acc)) {
        try {
          await paystack.updateSubaccount(sub.subaccount_code, { active: false });
          const holds = (await store.getSetting("donation_holds").catch(() => null)) || {};
          holds[acc.id] = { artist: acc.artist_name || acc.spotify_name || acc.full_name || acc.email, page: acc.slug || "", newArtist: true, accountName: c.accountName || "", spotify: acc.spotify_url || acc.spotify_id || "", amount: 0, currency: "NGN", at: new Date().toISOString() };
          await store.setSetting("donation_holds", holds);
        } catch (e) { console.error("new artist payout check not set", acc.email, e.message); }
      }
      const updated = await store.updateAccount(acc.id, {
        payout_subaccount: sub.subaccount_code || acc.payout_subaccount,
        payout_bank: bankName || sub.settlement_bank || null, payout_bank_code: bankCode,
        payout_account_name: c.accountName, payout_account_last4: accountNumber.slice(-4), payout_schedule: schedule,
      });
      return payoutSummary(updated);
    },

    /** Once: artists who chose daily before 18 Dec are moved to weekly at Paystack too (from the daily timer). */
    async makeAllWeekly() {
      const list = (await store.accountsWithBank()).filter(a => a.payout_schedule !== "weekly");
      const moved = [], failed = [];
      for (const a of list.slice(0, 40)) {
        try { await paystack.updateSubaccount(a.payout_subaccount, { settlement_schedule: "weekly" }); await store.updateAccount(a.id, { payout_schedule: "weekly" }); moved.push(a.id); }
        catch (e) { failed.push(a.id); console.error("weekly payouts", a.id, e.message); }
      }
      return { moved: moved.length, failed: failed.length, left: Math.max(0, list.length - 40) };
    },

    /** A fan's donation: a Paystack checkout for exactly the amount they picked or typed. */
    async startTip(acc, { amount, currency = "NGN", email, name, returnUrl }) {
      currency = String(currency).toUpperCase();
      if (!acc || acc.status === "locked" || !acc.payout_subaccount) return { error: "This artist isn't taking donations right now." };
      if (!TIP_CURRENCIES.includes(currency)) return { error: "Donations in this currency aren't available yet." };
      const minor = Math.round(Number(amount) * 100);
      if (!Number.isFinite(minor) || minor < MIN[currency]) return { error: `The smallest donation is ₦${MIN[currency] / 100}.` };
      if (minor > MAX[currency]) return { error: "That's more than we can take in one go." };
      const mail = String(email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mail)) return { error: "Please add your email for the receipt." };
      // Pen test 3, 19 Dec: stolen cards. A fraudster can open a page, add their own bank and "donate" to themselves;
      // Paystack pays them the next working day and a chargeback later comes out of the platform's balance. So each
      // artist can take at most TIP_DAILY_MAX naira in donations in 24 hours (default ₦1,000,000), and a donation
      // dispute stops their payouts (index.js). Real fans almost never come near this.
      const dayMax = Math.round((Number(env.TIP_DAILY_MAX) > 0 ? Number(env.TIP_DAILY_MAX) : 1000000) * 100);
      try {
        const since = Date.now() - 864e5;
        const today = (await store.listEarnings(acc.id)).filter(e => e.kind === "donation" && new Date(e.paid_at).getTime() > since).reduce((t, e) => t + (Number(e.amount) || 0), 0);
        if (today + minor > dayMax) return { error: "This artist can't take more donations today. Please try again tomorrow." };
      } catch (e) { console.error("donation day total not checked", e.message); }
      // the fan pays Paystack's fee on top, so the artist receives the whole amount they picked
      const { total, fee } = withFee(minor, feeRules(env, currency), 100);
      let init;
      try { init = await paystack.initialize({
        email: mail, amount: total, currency,
        subaccount: acc.payout_subaccount, bearer: "subaccount",
        callback_url: returnUrl,
        metadata: { kind: "tip", account_id: acc.id, slug: acc.slug, fan_name: String(name || "").slice(0, 80), gift: minor, fee_added: fee },
      }); } catch (e) { console.error("donation checkout failed", acc.slug, e.message); return { error: "This artist isn't taking donations right now." }; }
      return { url: init.authorization_url, reference: init.reference, amount: minor / 100, fee: fee / 100, total: total / 100 };
    },

    /** A fan's bank disputed a donation (pen test 3, 19 Dec): stop this artist's payouts at Paystack until the owner
     *  has looked at it, so a stolen-card cash-out stops at the first chargeback. Returns the artist, or null. */
    async disputed(data) {
      const tx = data?.transaction || {};
      let meta = tx.metadata; if (typeof meta === "string") try { meta = JSON.parse(meta); } catch { meta = {}; }
      meta = meta && typeof meta === "object" ? meta : {};
      const ref = String(tx.reference || data?.transaction_reference || "").slice(0, 100);
      // whose donation: our own record of the payment first (Paystack's dispute news may leave the notes out)
      const earned = ref ? await store.findEarning(ref).catch(() => null) : null;
      if (earned && earned.kind !== "donation") return null;
      const id = earned?.account_id || (meta.kind === "tip" ? meta.account_id : null);
      if (!id) return null;
      const acc = await store.findAccount({ id: String(id) });
      if (!acc?.payout_subaccount) return null;
      await paystack.updateSubaccount(acc.payout_subaccount, { active: false });
      const artist = acc.artist_name || acc.full_name || acc.email;
      // remembered for the owner page's "Donations stopped" card and its Resume button (settings "donation_holds")
      try {
        const holds = (await store.getSetting("donation_holds")) || {};
        var already = !!holds[acc.id];
        holds[acc.id] = { artist, page: acc.slug || "", ref, amount: Number(tx.amount) || 0, currency: tx.currency || "NGN", at: new Date().toISOString() };
        await store.setSetting("donation_holds", holds);
      } catch (e) { console.error("donation hold not saved", e.message); }
      // the artist is told straight away, kindly: it may not be their fault at all
      const site = String(env.SITE_URL || "").replace(/\/$/, ""), amt = `${tx.currency === "USD" ? "$" : "₦"}${Math.round((Number(tx.amount) || 0) / 100).toLocaleString("en-NG")}`;
      if (mail && !already) try { await mail.payoutsStopped(acc.email, { name: acc.full_name || artist, amount: amt, dashboardUrl: `${site}/dashboard`, replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }); } catch (e) { console.error("payouts stopped email", e.message); }
      // how many different donations to this artist have been disputed, ever (3 pauses the page, index.js)
      let count = 1;
      try {
        const all = (await store.getSetting("donation_disputes")) || {};
        const refs = new Set(all[acc.id] || []); if (ref) refs.add(ref);
        all[acc.id] = [...refs].slice(-50); count = refs.size || 1;
        await store.setSetting("donation_disputes", all);
      } catch (e) { console.error("dispute count not saved", e.message); }
      return { artist, page: acc.slug || "", subaccount: acc.payout_subaccount, id: acc.id, email: acc.email, name: acc.full_name || artist, count };
    },

    /** The owner taps "Stop payouts" on an artist's screen (something looks shady, no dispute needed; Joshua 19 Dec). */
    async hold(accountId) {
      const acc = await store.findAccount({ id: String(accountId || "") });
      if (!acc?.payout_subaccount) return { error: "This artist has no bank connected, so there are no payouts to stop." };
      const holds = (await store.getSetting("donation_holds").catch(() => null)) || {};
      if (holds[acc.id]) return { ok: true };
      await paystack.updateSubaccount(acc.payout_subaccount, { active: false });
      const artist = acc.artist_name || acc.full_name || acc.email;
      holds[acc.id] = { artist, page: acc.slug || "", byYou: true, amount: 0, currency: "NGN", at: new Date().toISOString() };
      await store.setSetting("donation_holds", holds);
      if (mail) try { await mail.payoutsStopped(acc.email, { name: acc.full_name || artist, amount: "", dashboardUrl: `${String(env.SITE_URL || "").replace(/\/$/, "")}/dashboard`, replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }); } catch (e) { console.error("payouts stopped email", e.message); }
      return { ok: true };
    },

    /** How many donations to each artist have been disputed, ever (owner page). */
    async disputeCounts() {
      const all = (await store.getSetting("donation_disputes").catch(() => null)) || {};
      return Object.fromEntries(Object.entries(all).map(([id, refs]) => [id, (refs || []).length]));
    },

    /** Artists whose payouts a donation dispute stopped (owner page). */
    async holds() {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      return Object.entries(h).map(([id, x]) => ({ id, ...x })).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    },

    /** The owner decides a new page is fake ("Refund fans"): every donation it received goes back to the fan's card
     *  through Paystack. The money never reaches the fake page, and never us. Payouts stay off. */
    async refundFans(accountId) {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      const acc = await store.findAccount({ id: String(accountId || "") });
      if (!acc || !h[acc.id]) return { error: "Stop this artist's payouts first, so nothing leaves Paystack." };
      const done = new Set(h[acc.id].refunded || []);
      const tips = ((await store.listEarnings(acc.id).catch(() => [])) || []).filter(e => e.kind === "donation" && !done.has(e.reference));
      let ok = 0, failed = 0;
      for (const t of tips) {
        try { await paystack.refund(t.reference); done.add(t.reference); ok++; }
        catch (e) { if (/already|fully refunded/i.test(e.message)) done.add(t.reference); else { failed++; console.error("refund fan", t.reference, e.message); } }
      }
      h[acc.id] = { ...h[acc.id], refunded: [...done], refundedAt: new Date().toISOString() };
      await store.setSetting("donation_holds", h);
      return { ok: true, refunded: ok, failed };
    },

    /** The owner taps Resume: the artist's payouts start again at Paystack. */
    async resume(accountId) {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      const acc = await store.findAccount({ id: String(accountId || "") });
      if (!acc || !h[acc.id]) return { error: "That artist's payouts aren't stopped." };
      if (acc.payout_subaccount) await paystack.updateSubaccount(acc.payout_subaccount, { active: true });
      const h0 = h[acc.id];
      delete h[acc.id];
      await store.setSetting("donation_holds", h);
      if (mail) try { await mail.payoutsResumed(acc.email, { name: acc.full_name || acc.artist_name, first: !!h0?.newArtist, dashboardUrl: `${String(env.SITE_URL || "").replace(/\/$/, "")}/dashboard` }); } catch (e) { console.error("payouts resumed email", e.message); }
      return { ok: true };
    },

    /** Paystack confirmed a donation: add it to the artist's Earnings. Safe to run twice. */
    async tipPaid(data) {
      const meta = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
      if (meta.kind !== "tip" || data.status !== "success") return { ignored: "not a donation" };
      const acc = await store.findAccount({ id: meta.account_id });
      if (!acc) return { ignored: "unknown artist" };
      // pen test 2: a donation only shows if the money really went to this artist's account
      if (!paidToArtist(data, [acc.payout_subaccount])) return { ignored: "not paid to this artist" };
      const fee = Number(data.fees || data.fees_split?.paystack || 0);
      const added = await store.addEarning({
        reference: data.reference, account_id: acc.id, kind: "donation",
        amount: data.amount, fee, net: data.amount - fee, currency: data.currency,
        fan_email: String(data.customer?.email || "").toLowerCase(), fan_name: meta.fan_name || null,
        paid_at: data.paid_at || data.paidAt || new Date().toISOString(),
      });
      return { ok: true, duplicate: !added };
    },
  };
}
