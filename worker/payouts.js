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
import { sealFor } from "./billing.js";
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
/** How long a new artist has to send proof that the page is theirs before the owner can refund the waiting donations. */
export const PROOF_DAYS = 7;
// first-payout check deadline (Terms section 8): reminders to the owner, then released after 14 days (10 working days)
export const CHECK_REMIND_DAYS = [3, 10], CHECK_RELEASE_DAYS = 14;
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
      // Joshua, 19 Dec ("check payments first"): a NEW artist's first bank waits for the owner's Approve. Fans can
      // donate at once; the money waits at Paystack (subaccount inactive) until the owner taps Approve payouts.
      // Stops someone pasting a famous artist's Spotify link, adding their own bank and cashing out.
      // Round 3 review: the hold is saved BEFORE Paystack is touched (fails closed), a bank whose account NAME changes
      // is checked again, and every later save keeps a held account switched off.
      let hs;
      try { hs = (await store.getSetting("donation_holds")) || {}; }
      catch { if (payoutCheck(env)) return { error: "We couldn't connect your bank just now. Please try again in a minute." }; hs = {}; }
      const nameChanged = !!acc.payout_subaccount && !!acc.payout_account_name && String(acc.payout_account_name).trim().toUpperCase() !== String(c.accountName || "").trim().toUpperCase();
      const mustCheck = payoutCheck(env) && !isOwnerAcc(acc) && (!acc.payout_subaccount || nameChanged) && !hs[acc.id];
      if (mustCheck) {
        hs[acc.id] = { artist: acc.artist_name || acc.spotify_name || acc.full_name || acc.email, email: acc.email || "", page: acc.slug || "", newArtist: true, accountName: c.accountName || "", ...(nameChanged && { oldName: acc.payout_account_name }), amount: 0, currency: "NGN", at: new Date().toISOString() };
        await store.setSetting("donation_holds", hs);
      }
      const held = !!hs[acc.id];
      if (held) body.active = false;
      body.bank_code = bankCode; // Paystack's update calls the bank field bank_code; create uses settlement_bank
      let sub;
      try {
        sub = acc.payout_subaccount ? await paystack.updateSubaccount(acc.payout_subaccount, body) : await paystack.createSubaccount(body);
        // a new subaccount may ignore "active" on create: switch it off straight after
        if (held && !acc.payout_subaccount && sub?.subaccount_code) await paystack.updateSubaccount(sub.subaccount_code, { business_name: body.business_name, active: false });
      } catch (e) {
        console.error("bank save", acc.email, e.message);
        if (sub?.subaccount_code) await store.updateAccount(acc.id, { payout_subaccount: sub.subaccount_code }).catch(() => {});
        return { error: "We couldn't finish connecting your bank just now. Please try again in a minute." };
      }
      // merch money has its own subaccount (paid out weekly, see shop.js): it follows the new bank too
      if (acc.merch_subaccount) try {
        await paystack.updateSubaccount(acc.merch_subaccount, { business_name: `${body.business_name.slice(0, 80)} merch`, settlement_bank: bankCode, bank_code: bankCode, account_number: accountNumber, settlement_schedule: "weekly", ...(held && { active: false }) });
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
      const seal = await sealFor(env, "tip", acc.id, mail, total, currency);
      try { init = await paystack.initialize({
        email: mail, amount: total, currency,
        subaccount: acc.payout_subaccount, bearer: "subaccount",
        callback_url: returnUrl,
        metadata: { kind: "tip", account_id: acc.id, slug: acc.slug, fan_name: String(name || "").slice(0, 80), gift: minor, fee_added: fee, ...(seal && { seal }) },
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
        // keep what was there (a new artist's first-payout check must survive a dispute; round 3 review)
        const was = holds[acc.id] || {};
        holds[acc.id] = { ...was, artist, page: acc.slug || "", ref, amount: Number(tx.amount) || 0, currency: tx.currency || "NGN", at: was.at || new Date().toISOString(), disputedAt: new Date().toISOString() };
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

    /** Step 1 when a new page looks fake (round 3 review): email the artist what proof we accept and give them 7 days.
     *  Only after that can the owner send the waiting donations back to the fans. */
    async askProof(accountId) {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      const acc = await store.findAccount({ id: String(accountId || "") });
      if (!acc || !h[acc.id]?.newArtist) return { error: "This only works for a new artist whose first payout is waiting for your check." };
      if (h[acc.id].proofAskedAt) return { ok: true };
      h[acc.id] = { ...h[acc.id], proofAskedAt: new Date().toISOString() };
      await store.setSetting("donation_holds", h);
      if (mail) try { await mail.proofNeeded(acc.email, { name: acc.full_name || acc.artist_name, artist: acc.artist_name || acc.spotify_name || "", days: PROOF_DAYS, dashboardUrl: `${String(env.SITE_URL || "").replace(/\/$/, "")}/dashboard`, replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }); } catch (e) { console.error("proof email", e.message); }
      return { ok: true };
    },

    /** Step 2 ("Refund fans"), 7+ days after asking for proof with none accepted: the donations that came in WHILE the
     *  first payout was waiting go back to each fan's card through Paystack. Never money already paid out, never a
     *  donation whose fan's bank already disputed it, and never to the page or to us. Payouts stay off for good. */
    async refundFans(accountId) {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      const id = String(accountId || ""), hold = h[id];
      if (!hold?.newArtist) return { error: "Refund fans only works for a new artist whose first payout is waiting for your check." };
      if (!hold.proofAskedAt) return { error: "Ask them for proof first. They get 7 days to send it." };
      if (Date.now() - new Date(hold.proofAskedAt).getTime() < PROOF_DAYS * 864e5) return { error: `They have until ${new Date(new Date(hold.proofAskedAt).getTime() + PROOF_DAYS * 864e5).toLocaleDateString("en-GB", { day: "numeric", month: "long" })} to send proof.` };
      const done = new Set(hold.refunded || []);
      const disputedRefs = new Set(((await store.getSetting("donation_disputes").catch(() => null)) || {})[id] || []);
      const since = new Date(hold.at || 0).getTime();
      const tips = ((await store.listEarnings(id).catch(() => [])) || [])
        .filter(e => e.kind === "donation" && !done.has(e.reference) && !disputedRefs.has(e.reference) && new Date(e.paid_at || 0).getTime() >= since);
      let ok = 0, failed = 0;
      for (const t of tips) {
        try { await paystack.refund(t.reference); done.add(t.reference); ok++; }
        catch (e) { if (/already|fully refunded/i.test(e.message)) done.add(t.reference); else { failed++; console.error("refund fan", t.reference, e.message); } }
      }
      h[id] = { ...hold, refunded: [...done], ...(!failed && { refundedAt: new Date().toISOString() }) };
      await store.setSetting("donation_holds", h);
      const acc = await store.findAccount({ id });
      if (mail && acc && ok) try { await mail.fansRefunded(acc.email, { name: acc.full_name || acc.artist_name, count: ok, replyTo: env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com" }); } catch (e) { console.error("refunded email", e.message); }
      return { ok: true, refunded: ok, failed };
    },

    /** Donations still waiting in a hold that haven't gone back to fans (a delete must wait for these). */
    async waitingRefs(accountId) {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      const hold = h[accountId]; if (!hold) return 0;
      const done = new Set(hold.refunded || []), since = new Date(hold.at || 0).getTime();
      return ((await store.listEarnings(accountId).catch(() => [])) || []).filter(e => e.kind === "donation" && !done.has(e.reference) && new Date(e.paid_at || 0).getTime() >= since).length;
    },

    /** The owner taps Resume: the artist's payouts start again at Paystack. */
    async resume(accountId) {
      const h = (await store.getSetting("donation_holds").catch(() => null)) || {};
      const acc = await store.findAccount({ id: String(accountId || "") });
      if (!acc || !h[acc.id]) return { error: "That artist's payouts aren't stopped." };
      if (h[acc.id].refundedAt || (h[acc.id].refunded || []).length) return { error: "You've refunded this page's fans, so its payouts stay off." };
      if (acc.payout_subaccount) await paystack.updateSubaccount(acc.payout_subaccount, { business_name: String(acc.artist_name || acc.full_name || acc.email).slice(0, 100), active: true });
      // a store approved during the check started frozen: it opens too, unless a fan's problem report is open
      if (acc.merch_subaccount && acc.merch_frozen && !((await store.openReports(acc.id).catch(() => [1])) || []).length) {
        try { await paystack.updateSubaccount(acc.merch_subaccount, { business_name: `${String(acc.artist_name || acc.full_name || "").slice(0, 80)} merch`, active: true }); await store.updateAccount(acc.id, { merch_frozen: false }); } catch (e) { console.error("merch unfreeze on approve", e.message); }
      }
      const h0 = h[acc.id];
      delete h[acc.id];
      await store.setSetting("donation_holds", h);
      if (mail) try { await mail.payoutsResumed(acc.email, { name: acc.full_name || acc.artist_name, first: !!h0?.newArtist, dashboardUrl: `${String(env.SITE_URL || "").replace(/\/$/, "")}/dashboard` }); } catch (e) { console.error("payouts resumed email", e.message); }
      return { ok: true };
    },

    /** Daily (Terms section 8: "If we haven't decided within 10 working days, we release it, unless we've told you
     *  what's missing"). A new artist's first-payout check that the owner hasn't acted on: a reminder to the owner on
     *  day 3 and day 10, and on day 14 (10 working days) the payouts are released, as if the owner tapped Approve.
     *  Checks where the owner asked for proof (or refunded fans) are left alone: the owner decides those. */
    async checkDue({ now = new Date() } = {}) {
      if (!payoutCheck(env)) return [];
      let h; try { h = (await store.getSetting("donation_holds")) || {}; } catch { return []; }
      const log = [], to = env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", site = String(env.SITE_URL || "").replace(/\/$/, "");
      for (const [id, x] of Object.entries(h)) {
        if (!x?.newArtist || x.proofAskedAt || x.refundedAt || (x.refunded || []).length || x.disputedAt) continue;
        const age = (now.getTime() - new Date(x.at || now).getTime()) / 864e5;
        if (age >= CHECK_RELEASE_DAYS) {
          const r = await this.resume(id).catch(e => ({ error: e.message }));
          log.push(`${id} ${r.error ? "release failed: " + r.error : "released"}`);
          if (!r.error && mail) try { await mail.support(to, { topic: "Payout check released by itself", email: x.email || "", artist: x.artist || "",
            message: `Nobody checked this new artist's first payout within 10 working days, so it was released, as our Terms promise. Their donations now go to their bank. Bank name: ${x.accountName || "not given"}. If the page looks fake, pause it from ${site}/owner.` }); } catch {}
          continue;
        }
        const due = CHECK_REMIND_DAYS.filter(d => age >= d && !(x.reminded || []).includes(d));
        if (!due.length) continue;
        h[id] = { ...x, reminded: [...(x.reminded || []), ...due] };
        await store.setSetting("donation_holds", h);
        log.push(`${id} reminded ${due.join(",")}`);
        if (mail) try { await mail.support(to, { topic: "New artist waiting for your payout check", email: x.email || "", artist: x.artist || "",
          message: `This new artist's first payout has waited ${Math.floor(age)} days for your check. Bank name: ${x.accountName || "not given"}. Open ${site}/owner, then tap Approve payouts, or Looks fake: ask for proof. If you do nothing, it's released by itself ${CHECK_RELEASE_DAYS - Math.floor(age)} days from now.` }); } catch {}
      }
      return log;
    },

    /** Paystack confirmed a donation: add it to the artist's Earnings. Safe to run twice. */
    async tipPaid(data) {
      const meta = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
      if (meta.kind !== "tip" || data.status !== "success") return { ignored: "not a donation" };
      const acc = await store.findAccount({ id: meta.account_id });
      if (!acc) return { ignored: "unknown artist" };
      // pen test 2: a donation only shows if the money really went to this artist's account
      if (!paidToArtist(data, [acc.payout_subaccount])) return { ignored: "not paid to this artist" };
      // round 3 review: flag donations we didn't start (paid straight on Paystack with our public key, skipping the
      // daily limit). The money is real and the artist's, so it's still recorded.
      const want = await sealFor(env, "tip", acc.id, data.customer?.email, data.amount, String(data.currency || "").toUpperCase());
      if (want && meta.seal !== want) console.error("donation we didn't start", data.reference, acc.slug);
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
