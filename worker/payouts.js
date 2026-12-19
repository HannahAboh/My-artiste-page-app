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

export function makePayouts({ store, paystack, env }) {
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
      // the fan pays Paystack's fee on top, so the artist receives the whole amount they picked
      const { total, fee } = withFee(minor, feeRules(env, currency), 100);
      const init = await paystack.initialize({
        email: mail, amount: total, currency,
        subaccount: acc.payout_subaccount, bearer: "subaccount",
        callback_url: returnUrl,
        metadata: { kind: "tip", account_id: acc.id, slug: acc.slug, fan_name: String(name || "").slice(0, 80), gift: minor, fee_added: fee },
      });
      return { url: init.authorization_url, reference: init.reference, amount: minor / 100, fee: fee / 100, total: total / 100 };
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
