// Talks to Paystack (https://paystack.com/docs/api). Needs PAYSTACK_SECRET_KEY.

const API = "https://api.paystack.co";

export function makePaystack(env, fetcher = fetch) {
  const key = env.PAYSTACK_SECRET_KEY;
  async function call(method, path, body) {
    if (!key) throw new Error("PAYSTACK_SECRET_KEY is not set");
    const r = await fetcher(API + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.status === false) { const e = new Error(`Paystack ${path}: ${j.message || r.status}`); e.status = r.ok ? 400 : r.status; throw e; }
    return j.data;
  }
  return {
    initialize: body => call("POST", "/transaction/initialize", body),
    verify: ref => call("GET", `/transaction/verify/${encodeURIComponent(ref)}`),
    disableSubscription: (code, token) => call("POST", "/subscription/disable", { code, token }),
    enableSubscription: (code, token) => call("POST", "/subscription/enable", { code, token }),
    // domains: a full refund if buying fails, and next year's charge on the card they paid with
    refund: reference => call("POST", "/refund", { transaction: reference }),
    chargeAuthorization: body => call("POST", "/transaction/charge_authorization", body),
    // --- artist payouts (subaccounts): fans pay through our Paystack account, Paystack pays the artist directly ---
    banks: (country = "nigeria") => call("GET", `/bank?country=${encodeURIComponent(country)}&perPage=100`),
    resolveAccount: (number, bankCode) => call("GET", `/bank/resolve?account_number=${encodeURIComponent(number)}&bank_code=${encodeURIComponent(bankCode)}`),
    createSubaccount: body => call("POST", "/subaccount", body),
    updateSubaccount: (code, body) => call("PUT", `/subaccount/${encodeURIComponent(code)}`, body),
    fetchSubaccount: code => call("GET", `/subaccount/${encodeURIComponent(code)}`),
    // the subscription itself: next_payment_date is the day Paystack will next charge the card
    // card at sign-up: the plan, booked on a saved card, first charge on start_date (the end of the free month)
    createSubscription: body => call("POST", "/subscription", body),
    fetchSubscription: code => call("GET", `/subscription/${encodeURIComponent(code)}`),
    manageLink: code => call("GET", `/subscription/${encodeURIComponent(code)}/manage/link`).then(d => d.link),
    /** Finds our plan by name, or makes it the first time. Returns the plan code. */
    async findOrCreatePlan(p) {
      for (let page = 1; page <= 5; page++) {
        const list = await call("GET", `/plan?perPage=100&page=${page}`);
        const hit = (list || []).find(x => x.name === p.name && x.interval === p.interval && x.amount === p.amount && x.currency === p.currency && !x.is_deleted && !x.is_archived);
        if (hit) return hit.plan_code;
        if (!list || list.length < 100) break;
      }
      const made = await call("POST", "/plan", { name: p.name, interval: p.interval, amount: p.amount, currency: p.currency, description: "My Artiste Page plan" });
      return made.plan_code;
    },
  };
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");

/** True when the webhook really came from Paystack (signed with our secret key). */
export async function validSignature(rawBody, signature, secret) {
  if (!signature || !secret) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(rawBody)));
  const sig = String(signature).toLowerCase();
  if (mac.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < mac.length; i++) diff |= mac.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

// Where a payment's money went (pen test, 18 Dec). Anyone can start a Paystack payment with our PUBLIC key and choose
// its split, so a plan or domain payment only counts if it stayed with us, and a donation or order only if it went to
// that artist's own account. Paystack sends `subaccount` ({} when there's none) on charges; if it ever doesn't, we can't
// tell, and the old checks (amount, currency, our own reference) still apply.
const splitTo = data => {
  if (!data || typeof data !== "object" || !("subaccount" in data)) return null;
  const s = data.subaccount;
  return typeof s === "string" ? s : (s && s.subaccount_code) || "";
};
const multiSplit = data => !!(data && data.split && typeof data.split === "object" && Object.keys(data.split).length && (data.split.subaccounts || data.split.split_code));
/** True if the money came to the platform's own account (not split away to anyone). */
export const paidToUs = data => !splitTo(data) && !multiSplit(data);
/** True if the money went to one of these artist subaccounts (or Paystack didn't say). */
export const paidToArtist = (data, subs) => { const s = splitTo(data); return !multiSplit(data) && (s === null || (!!s && subs.filter(Boolean).includes(s))); };
