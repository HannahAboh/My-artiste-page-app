// Paystack's fee is added ON TOP of the plan price, so the artist pays price + fee and
// we receive the full price. (Joshua, 30 Nov 2026: "the $5 they're paying doesn't include the Paystack charge".)
// 17 Dec 2026: naira prices are picked so price + fee lands on a round total (₦6,000) and are SHOWN as that total
// (PRICES_INCLUDE_FEE in wrangler.toml); dollar prices still show "$4 + fee".
//
// Paystack Nigeria pricing (checked 30 Nov 2026, change in wrangler.toml if Paystack changes it):
//   naira cards and transfers: 1.5% + ₦100, the ₦100 is waived under ₦2,500, the fee is capped at ₦2,000
//   dollar payments:           3.9%
// Amounts here are in the smallest unit (kobo or cents).

export function feeRules(env = {}, currency = "NGN") {
  const c = currency.toUpperCase();
  const num = (k, d) => (env[k] === undefined || env[k] === "" ? d : Number(env[k]));
  if (c === "NGN") return {
    percent: num("FEE_NGN_PERCENT", 1.5),
    flat: num("FEE_NGN_FLAT", 10000),            // ₦100
    flatWaivedUnder: num("FEE_NGN_FLAT_WAIVED_UNDER", 250000), // ₦2,500
    cap: num("FEE_NGN_CAP", 200000),             // ₦2,000
  };
  return {
    percent: num(`FEE_${c}_PERCENT`, 3.9),
    flat: num(`FEE_${c}_FLAT`, 0),
    flatWaivedUnder: 0,
    cap: num(`FEE_${c}_CAP`, Infinity),
  };
}

/** What Paystack takes from a payment of `total`. */
export function paystackFee(total, rules) {
  const flat = total < rules.flatWaivedUnder ? 0 : rules.flat;
  return Math.min(Math.ceil((total * rules.percent) / 100 + flat), rules.cap);
}

/**
 * The amount to charge so that, after Paystack's fee, we still receive `price`.
 * Rounded up to a whole naira / dollar cent amount people can read easily.
 */
export function withFee(price, rules, roundTo = 100) {
  let total = Math.ceil((price + rules.flat) / (1 - rules.percent / 100));
  if (total < rules.flatWaivedUnder) total = Math.ceil(price / (1 - rules.percent / 100));
  if (total - price > rules.cap) total = price + rules.cap;
  total = Math.ceil(total / roundTo) * roundTo;
  while (total - paystackFee(total, rules) < price) total += roundTo;
  return { price, fee: total - price, total };
}
