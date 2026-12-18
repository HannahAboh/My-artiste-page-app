// Merch orders (Joshua, 3 Dec 2026; pay after the artist accepts, 17 Dec 2026).
//
// 1. A fan fills a cart on the artist's page and places an order. Nothing is paid yet: the order is "requested".
// 2. The artist accepts it within 24 hours (and says how they'll send it), or declines it. Declining costs nobody
//    anything, so an out-of-stock item never needs a refund. Requests nobody answers become "expired".
// 3. The fan gets a "pay now" link and pays within 24 hours, or cancels first (again, nothing to refund).
//    Nigerian artists: Paystack, split 100% to the artist's own merch subaccount (bearer: subaccount), so Paystack
//    pays the artist directly and Joshua never holds artist money. Merch money is paid out weekly, so there's time
//    to sort out a problem before it leaves Paystack.
//    Artists elsewhere: the fan pays with the artist's own PayPal/Stripe link, and the artist taps "I've been paid".
// 4. The artist sends it ("Mark as sent", with proof). Buyer and seller protection work as before: a problem report
//    freezes the artist's merch payouts (or pauses their store) until it's sorted.
//
// Prices, stock and delivery fees always come from the artist's LIVE page settings on the server, never from what
// the fan's browser sends. Stores only open to fans after the owner approves them (store_status "approved").

import { paidToArtist } from "./paystack.js";
import { pageUrlFor } from "./pages.js";
import { trackLink, trackPaste } from "./couriers.js";

const MIN = { NGN: 10000 };          // ₦100 smallest order (in kobo)
const MAX = { NGN: 500000000 };      // ₦5,000,000 largest
export const SHOP_CURRENCIES = ["NGN"]; // USD joins once Paystack approves dollars
const MAX_QTY = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const CODE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I, so fans can read it out
const code = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => CODE[b % CODE.length]).join("");
const day = t => (t ? String(t).slice(0, 10) : "");
export const WAIT_HOURS = 24;                    // to accept or decline, and then to pay
const HOUR = 3600000;
// how long after "Mark as sent" an order counts as delivered if the fan says nothing (Joshua, 18 Dec): Bolt / inDrive
// travel inside one city (1 day); riders, local delivery and pickup 3 days; couriers 21 days (or when tracking says delivered).
// The fan can still report a problem up to 3 days after that.
export const AUTO_DAYS = { bolt: 1, rider: 3, pickup: 3, courier: 21 };
export const REPORT_GRACE_DAYS = 3;
const autoDaysOf = method => AUTO_DAYS[method] || AUTO_DAYS.courier;
const REMIND_HOURS = 6; // remind the artist when this many hours are left to answer
export const SEND_WAYS = ["courier", "bolt", "rider", "pickup"]; // bolt = Bolt Send / inDrive (Nigeria)
/** Orders that hold stock: paid ones, and accepted ones waiting to be paid. */
export const HOLDS_STOCK = ["paid", "accepted", "pending"];
/** Pay links typed for one order must be a real payment site (pen test, 18 Dec: any https page could be a fake card form). */
const PAY_HOSTS = /(^|\.)(paypal\.me|paypal\.com|stripe\.com|cash\.app|ko-fi\.com|venmo\.com|revolut\.me|monzo\.me|wise\.com|square\.link|squareup\.com|gumroad\.com|selar\.co|flutterwave\.com|paystack\.com|paystack\.shop)$/i;
const payHost = u => { try { return PAY_HOSTS.test(new URL(u).hostname); } catch { return false; } };
/** Can fans order from this artist? Approved by the owner, and not paused because of an open problem. */
export const storeOpen = acc => !!acc && acc.store_status === "approved" && !acc.merch_frozen && acc.status !== "locked";

/** The store as the artist set it up in their live page settings. */
export function shopOf(site) {
  const s = site?.shop;
  if (!s || typeof s !== "object") return null;
  const products = (Array.isArray(s.products) ? s.products : []).filter(p => p && p.id && p.name && +p.price > 0).map(p => ({
    id: str(p.id, 40), name: str(p.name, 80), price: Math.round(+p.price), desc: str(p.desc, 300),
    options: (Array.isArray(p.options) ? p.options : []).map(o => str(o, 30)).filter(Boolean).slice(0, 30),
    photos: (Array.isArray(p.photos) ? p.photos : []).filter(x => typeof x === "string").slice(0, 5),
    stock: p.stock === null || p.stock === undefined || p.stock === "" ? null : Math.max(0, Math.round(+p.stock) || 0),
    stockAt: str(p.stockAt, 40), soldOut: !!p.soldOut,
    link: /^https:\/\/\S+$/.test(String(p.link || "")) ? String(p.link).slice(0, 500) : "",
  })).filter(p => s.mode !== "links" || p.link);
  const delivery = (Array.isArray(s.delivery) ? s.delivery : []).filter(d => d && d.id && d.name && !d.each && d.id !== "deliver").map(d => ({
    id: str(d.id, 40), name: str(d.name, 60), price: Math.max(0, Math.round(+d.price || 0)), pickup: !!d.pickup, note: str(d.note, 80),
  }));
  // "each": the artist adds the delivery price to each order when they accept it (it depends on where the fan lives);
  // "fixed": one price per delivery option, set in advance. Stores set up before December 2026 with priced options stay "fixed".
  const deliveryMode = s.deliveryMode === "each" || s.deliveryMode === "fixed" ? s.deliveryMode : delivery.some(d => !d.pickup) ? "fixed" : "each";
  return { mode: s.mode === "links" ? "links" : "checkout", currency: String(s.currency || "NGN").toUpperCase(), products, delivery, deliveryMode };
}
/** The delivery choices a fan sees: "Delivery to you" (price added later) plus any pickup, or the artist's fixed options. */
export const EACH_DELIVERY = { id: "deliver", name: "Delivery to you", price: 0, pickup: false, each: true };
export const fanDelivery = shop => (shop.deliveryMode === "each" ? [EACH_DELIVERY, ...shop.delivery.filter(d => d.pickup).map(d => ({ ...d, price: 0 }))] : shop.delivery);
/** Do two names match? (the name an artist typed and the name on their bank account) */
export function namesMatch(a, b) {
  const w = x => String(x || "").toLowerCase().replace(/[^a-z\u00c0-\u024f ]/g, " ").split(/\s+/).filter(t => t.length > 1);
  const A = w(a), B = w(b);
  if (!A.length || !B.length) return false;
  const [short, long] = A.length <= B.length ? [A, B] : [B, A];
  return short.length >= 2 && short.every(t => long.includes(t));
}
export const STORE_WAYS = ["bolt", "courier", "rider", "local", "pickup"];

/** Units sold of each product since the artist last typed its stock number. */
export function soldSince(products, orders) {
  const sold = {};
  for (const o of orders || []) {
    if (!HOLDS_STOCK.includes(o.status)) continue;
    const at = o.paid_at || o.accepted_at;
    for (const it of o.items || []) {
      const p = products.find(x => x.id === it.id);
      if (!p || p.stock === null) continue;
      if (p.stockAt && at && at < p.stockAt) continue;
      sold[it.id] = (sold[it.id] || 0) + (+it.qty || 0);
    }
  }
  return sold;
}
/** How many of a product fans can still buy (Infinity when the artist didn't set a number). */
export const leftOf = (p, sold) => (p.soldOut ? 0 : p.stock === null ? Infinity : Math.max(0, p.stock - (sold[p.id] || 0)));

/** The page's store as fans get it: what's left of each product, and where to send orders. */
export function publicShop(site, orders, { endpoint }) {
  const shop = shopOf(site);
  if (!shop) return null;
  const sold = soldSince(shop.products, orders);
  return {
    ...(shop.mode === "links" && { mode: "links" }), currency: shop.currency, endpoint,
    delivery: fanDelivery(shop), deliveryMode: shop.deliveryMode,
    products: shop.products.map(p => { const left = leftOf(p, sold); return { id: p.id, name: p.name, price: p.price, desc: p.desc, options: p.options, photos: p.photos, left: left === Infinity ? null : left, soldOut: left === 0, ...(shop.mode === "links" && { link: p.link }) }; }),
  };
}

const money = (minor, currency = "NGN") => new Intl.NumberFormat("en-NG", { style: "currency", currency, maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100).replace(/^US\$/, "$");
export const itemsText = items => (items || []).map(i => `${i.name}${i.option ? ` (${i.option})` : ""}${i.qty > 1 ? ` ×${i.qty}` : ""}`).join(", ");

/** What the fan's tracking panel shows (no address or phone: the order number + email is all they typed). */
export function trackView(o) {
  const sh = o.ship || {};
  return {
    id: o.id, item: itemsText(o.items), amount: money(o.total, o.currency), paid: day(o.paid_at),
    sent: day(o.sent_at), method: sh.method || "", courier: sh.courier || "", tracking: sh.tracking || "",
    riderName: sh.riderName || "", riderPhone: sh.riderPhone || "", pickupNote: sh.note || "", courierDelivered: sh.courierDelivered || "",
    got: !!o.got_at, reported: !!o.report, collected: day(sh.collectedAt), ready: sh.method === "pickup" && !sh.collectedAt,
    trip: sh.trip || "", driver: sh.driver || "", plate: sh.plate || "",
    autoDays: autoDaysOf(sh.method), trackLink: sh.method === "courier" ? trackLink(sh) : "", trackPaste: sh.method === "courier" && trackPaste(sh), photo: sh.method !== "courier" && sh.photo ? sh.photo : "",
  };
}

/** What the fan sees on their order page (opened with the secret link from their email). */
export function fanView(o, acc) {
  return {
    id: o.id, status: o.status === "pending" ? "accepted" : o.status, items: o.items, item: itemsText(o.items), total: o.total, currency: o.currency,
    amount: money(o.total, o.currency), subtotal: o.subtotal, deliveryFee: o.delivery_fee, delivery: o.delivery?.name || "", pickup: !!o.delivery?.pickup, feeLater: !!o.delivery?.each && o.status === "requested",
    answerBy: o.answer_by, payBy: o.pay_by, acceptedAt: o.accepted_at, paidAt: o.paid_at, plan: o.plan || "",
    payMode: o.pay_mode || "paystack", payLink: o.pay_mode === "link" && ["accepted", "pending"].includes(o.status) ? o.pay_link || "" : "", artist: acc ? (acc.artist_name || acc.spotify_name || acc.full_name || "") : "",
    closed: o.closed ? { by: o.closed.by, why: o.closed.why || "", at: o.closed.at } : null,
    ...(o.status === "paid" && { track: trackView(o) }),
  };
}

/** What the artist sees in Earnings > Orders. */
export function artistView(o) {
  return {
    id: o.id, reference: o.reference, items: o.items, item: itemsText(o.items), delivery: o.delivery,
    subtotal: o.subtotal, deliveryFee: o.delivery_fee, total: o.total, currency: o.currency,
    name: o.fan_name, email: o.fan_email, phone: o.fan_phone, address: o.address, note: o.note,
    paidAt: o.paid_at, ship: o.ship || null, sentAt: o.sent_at, gotAt: o.got_at, report: o.report || null,
    status: o.status === "pending" ? "accepted" : o.status, createdAt: o.created_at, answerBy: o.answer_by, payBy: o.pay_by,
    acceptedAt: o.accepted_at, plan: o.plan || "", payMode: o.pay_mode || "paystack", closed: o.closed || null,
  };
}

export function makeShop({ store, paystack, mail, env, now = () => new Date() }) {
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const support = env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com";
  const artistName = acc => acc.artist_name || acc.spotify_name || acc.full_name || "the artist";
  const log = (what, e) => console.error(what, e?.message || e);
  const iso = t => new Date(t).toISOString();
  const later = h => iso(now().getTime() + h * HOUR);
  const pageOf = acc => (acc?.slug ? pageUrlFor(acc.slug, env, site) : site);
  const orderLink = (acc, o) => `${pageOf(acc)}?order=${o.id}&key=${o.fan_key}`;
  // the artist can send the fan's order page link themselves (WhatsApp, text or copy), in case the email doesn't arrive (18 Dec)
  const forArtist = (acc, o) => ({ ...artistView(o), payUrl: ["accepted", "pending"].includes(o.status) && o.fan_key ? orderLink(acc, o) : "" });
  const artistMail = async acc => { try { return (await store.getPage(acc.id))?.live?.contact?.email || acc.email; } catch { return acc.email; } };
  const wantsMail = async acc => { try { return (await store.getPage(acc.id))?.draft?.dash?.notify?.order !== false; } catch { return true; } };
  const deliveryLine = o => (o.delivery?.pickup ? `Pick up${o.delivery.name ? ` (${o.delivery.name})` : ""}` : `${o.delivery?.name || "Delivery"} to ${o.address}`);
  const WAYS = { courier: "by courier", bolt: "with Bolt Send or inDrive", rider: "with a dispatch rider", pickup: "for pickup" };
  const safely = async (what, fn) => { try { await fn(); } catch (e) { log(what, e); } };
  const mine = async (acc, id) => { const o = await store.findOrder({ id: str(id, 20).toUpperCase() }); return o && acc && o.account_id === acc.id ? o : null; };
  const fanOrder = async (acc, id, key) => { const o = await mine(acc, id); return o && o.fan_key && str(key, 40) === o.fan_key ? o : null; };

  /** Freeze or unfreeze an artist's merch money: their merch subaccount stops (Paystack keeps what's waiting) and the store pauses. */
  async function freeze(acc, on) {
    if (!acc || !!acc.merch_frozen === on) return;
    // pen test, 18 Dec: stores with no separate merch subaccount are paid into the donations one, so that's the one to stop
    const sub = acc.merch_subaccount || acc.payout_subaccount;
    if (sub) await safely("merch subaccount " + (on ? "freeze" : "unfreeze"), () =>
      paystack.updateSubaccount(sub, { business_name: String(artistName(acc)).slice(0, 100), active: !on }));
    await store.updateAccount(acc.id, { merch_frozen: on });
  }

  return {
    /** A fan's bank disputed (charged back) an order payment: treat it like a problem report, so the artist's merch
     *  money stops leaving Paystack until the owner decides (pen test 2, 18 Dec). */
    async chargeback(reference, what) {
      const o = reference && (await store.findOrder({ reference: str(reference, 60) }));
      if (!o || o.status !== "paid") return null;
      if (!o.report || o.report.sorted) await store.updateOrder(o.id, { report: { why: "Chargeback", msg: `The fan's bank disputed this payment (${what}).`, at: iso(now()), photos: 0, photoUrls: [] } });
      const acc = await store.findAccount({ id: o.account_id });
      await safely("chargeback freeze", () => freeze(acc, true));
      return { order: o.id, artist: acc ? artistName(acc) : "" };
    },
    /** A fan's order: checks it against the live settings and saves it as a request. Nothing is paid yet. */
    async request(acc, live, body, { pageUrl }) {
      if (!acc || !storeOpen(acc)) return { error: "This store isn't taking orders right now." };
      const shop = shopOf(live);
      if (!shop || live.sections?.store === false || !shop.products.length) return { error: "This store isn't taking orders right now." };
      const links = shop.mode === "links" && !acc.payout_subaccount; // pen test, 18 Dec: a Paystack store stays on Paystack
      if (!links && !acc.payout_subaccount) return { error: "This store isn't taking orders right now." };
      if (!links && !SHOP_CURRENCIES.includes(shop.currency)) return { error: "Orders in this currency aren't available yet." };
      const lines = Array.isArray(body.items) ? body.items.slice(0, 30) : [];
      if (!lines.length) return { error: "Your cart is empty." };
      if (links && lines.length > 1) return { error: "Please order one product at a time from this store." };
      const sold = soldSince(shop.products, await store.listOrders(acc.id, { statuses: HOLDS_STOCK }));
      const items = [];
      for (const l of lines) {
        const p = shop.products.find(x => x.id === String(l.id || ""));
        if (!p) return { error: "Something in your cart isn't for sale any more. Please refresh the page." };
        const qty = Math.floor(+l.qty || 0), option = str(l.option, 30);
        if (qty < 1 || qty > MAX_QTY) return { error: "Please check how many you'd like." };
        if (p.options.length && !p.options.includes(option)) return { error: `Please choose a size for ${p.name}.` };
        const same = items.find(i => i.id === p.id && i.option === (p.options.length ? option : ""));
        if (same) same.qty += qty; else items.push({ id: p.id, name: p.name, option: p.options.length ? option : "", qty, price: p.price });
      }
      for (const p of shop.products) {
        const want = items.filter(i => i.id === p.id).reduce((t, i) => t + i.qty, 0), left = leftOf(p, sold);
        if (want > left) return { error: left ? `Sorry, only ${left} ${p.name} left. Please change your cart.` : `Sorry, ${p.name} just sold out.` };
      }
      const del = fanDelivery(shop).find(d => d.id === String(body.delivery || ""));
      if (!del && (!links || shop.delivery.length)) return { error: shop.delivery.length ? "Please choose how you'd like to get it." : "This store isn't taking orders right now." };
      const pickup = !!del?.pickup;
      const name = str(body.name, 100), email = str(body.email, 200).toLowerCase(), phone = str(body.phone, 30), address = pickup ? "" : str(body.address, 400);
      if (!name) return { error: "Please add your name." };
      if (!EMAIL.test(email)) return { error: "Please check your email address." };
      if (phone.replace(/\D/g, "").length < 7) return { error: "Please add a phone number, so the delivery can reach you." };
      if (!pickup && address.length < 8) return { error: "Please add your full delivery address." };
      const subtotal = items.reduce((t, i) => t + i.price * i.qty, 0) * 100, fee = (del?.price || 0) * 100, total = subtotal + fee;
      if (!links && total < MIN[shop.currency]) return { error: "The smallest order is ₦100." };
      if (!links && total > MAX[shop.currency]) return { error: "That's more than we can take in one go. Please split it into smaller orders." };
      const id = `MAP-${code(6)}`, o = await store.addOrder({
        id, reference: `${id}-${code(6)}`.toLowerCase(), account_id: acc.id, status: "requested", items,
        delivery: del ? { id: del.id, name: del.name, price: del.price, pickup: del.pickup, ...(del.each && { each: true }) } : null,
        subtotal, delivery_fee: fee, total, currency: shop.currency,
        fan_name: name, fan_email: email, fan_phone: phone, address, note: str(body.note, 300),
        fan_key: code(16), answer_by: later(WAIT_HOURS), pay_mode: links ? "link" : "paystack",
        ...(links && { pay_link: shop.products.find(p => p.id === items[0].id)?.link || "" }),
      });
      const row = o || { id };
      const artist = artistName(acc), link = `${pageUrl}?order=${id}&key=${row.fan_key || ""}`;
      await safely("order requested email (fan)", () => mail.orderRequested(email, { name, artist, id, items: itemsText(items), total: money(total, shop.currency), url: link, hours: WAIT_HOURS }));
      if (await wantsMail(acc)) await safely("order request email (artist)", async () => mail.orderRequest(await artistMail(acc), { name: acc.full_name || artist, id, items: itemsText(items), total: money(total, shop.currency),
        fan: name, address: pickup ? "They'll pick it up from you" : address, hours: WAIT_HOURS, dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(id)}` }));
      return { ok: true, id, key: row.fan_key, email, status: "requested", answerBy: row.answer_by };
    },

    /** The fan's order page (the link in their emails). */
    async view(acc, id, key) {
      const o = await fanOrder(acc, id, key);
      return o ? { order: fanView(o, acc) } : { error: "We couldn't find that order. Use the link in your email." };
    },

    /** The artist accepts: they have it and say how they'll send it. The fan gets a "pay now" link for the next 24 hours. */
    async accept(acc, b) {
      const o = await mine(acc, b.id);
      if (!o) return { error: "We couldn't find that order." };
      if (o.status !== "requested") return { error: o.status === "accepted" ? "You've already accepted this order." : "This order can't be accepted any more." };
      if (o.answer_by && new Date(o.answer_by) < now()) return { error: "The 24 hours to answer have passed, so this order was cancelled." };
      const plan = SEND_WAYS.includes(b.plan) ? b.plan : "courier";
      // still in stock? (other orders may have been paid since)
      const live = (await store.getPage(acc.id))?.live, shop = shopOf(live);
      if (shop) {
        const sold = soldSince(shop.products, await store.listOrders(acc.id, { statuses: HOLDS_STOCK }));
        for (const p of shop.products) {
          const want = (o.items || []).filter(i => i.id === p.id).reduce((t, i) => t + i.qty, 0);
          if (want && want > leftOf(p, sold)) return { error: `You don't have enough ${p.name} left for this order. Add more stock in Merch, or decline it.` };
        }
      }
      // the delivery price: typed by the artist now (it depends on the fan's address), or their fixed price, which they can change
      let fee = o.delivery_fee || 0;
      const typed = b.fee !== undefined && b.fee !== null && String(b.fee).trim() !== "";
      if (typed) {
        const f = Math.round(parseFloat(String(b.fee).replace(/[^0-9.]/g, "")) * 100);
        if (!(f >= 0)) return { error: "Check the delivery price." };
        fee = f;
      } else if (o.delivery?.each) return { error: "Add the delivery price for this order." };
      if (o.delivery?.pickup && !typed) fee = 0;
      const total = (o.subtotal || 0) + fee;
      if (o.pay_mode !== "link" && total > (MAX[o.currency] || Infinity)) return { error: "That delivery price makes the order too big for one payment." };
      // artists paid through their own link: a link for this order's total (PayPal.me takes the amount in the link)
      let payLink = o.pay_link || "";
      if (o.pay_mode === "link") {
        const own = /^https:\/\/\S+$/.test(str(b.payLink, 500)) && payHost(str(b.payLink, 500)) ? str(b.payLink, 500) : "";
        const pp = /^https:\/\/(www\.)?paypal\.me\/([A-Za-z0-9_.-]+)\/?$/i.exec(String(payLink).replace(/\/[0-9.]+[A-Z]{0,3}\/?$/i, ""));
        payLink = own || (pp ? `https://paypal.me/${pp[2]}/${(total / 100).toFixed(total % 100 ? 2 : 0)}${o.currency}` : payLink);
      }
      const at = iso(now()), updated = await store.updateOrder(o.id, { status: "accepted", accepted_at: at, pay_by: later(WAIT_HOURS), plan,
        delivery_fee: fee, total, ...(o.delivery && { delivery: { ...o.delivery, price: fee / 100 } }), ...(o.pay_mode === "link" && { pay_link: payLink }) }, { onlyIf: "requested" });
      if (!updated) return { error: "This order can't be accepted any more." };
      const artist = artistName(acc);
      await safely("order accepted email", () => mail.orderAccepted(o.fan_email, { name: o.fan_name, artist, id: o.id, items: itemsText(o.items), total: money(total, o.currency),
        itemsTotal: money(o.subtotal || 0, o.currency), delivery: o.delivery?.pickup ? "" : money(fee, o.currency),
        how: WAYS[plan], url: orderLink(acc, o), hours: WAIT_HOURS, link: o.pay_mode === "link" }));
      return { ok: true, order: forArtist(acc, updated) };
    },

    /** The artist declines (out of stock, can't deliver there...). The fan hasn't paid, so nothing is refunded. */
    async decline(acc, b) {
      const o = await mine(acc, b.id);
      if (!o) return { error: "We couldn't find that order." };
      const why = str(b.why, 80) || "Out of stock";
      const updated = await store.updateOrder(o.id, { status: "declined", closed: { by: "artist", why, at: iso(now()) } }, { onlyIf: ["requested", "accepted"] });
      if (!updated) return { error: "This order can't be declined any more." };
      await safely("order declined email", () => mail.orderDeclined(o.fan_email, { name: o.fan_name, artist: artistName(acc), id: o.id, items: itemsText(o.items), why, url: pageOf(acc) }));
      return { ok: true, order: artistView(updated) };
    },

    /** The fan cancels before paying. Nothing to refund. */
    async cancel(acc, b) {
      const o = await fanOrder(acc, b.id, b.key);
      if (!o) return { error: "We couldn't find that order. Use the link in your email." };
      if (o.status === "paid") return { error: "This order is already paid, so it can't be cancelled here. If something's wrong, report a problem." };
      const updated = await store.updateOrder(o.id, { status: "cancelled", closed: { by: "fan", why: "The fan cancelled it", at: iso(now()) } }, { onlyIf: ["requested", "accepted"] });
      if (!updated) return { error: "This order can't be cancelled any more." };
      if (await wantsMail(acc)) await safely("order cancelled email", async () => mail.orderCancelled(await artistMail(acc), { name: acc.full_name || artistName(acc), fan: o.fan_name, id: o.id, items: itemsText(o.items), dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(o.id)}` }));
      return { ok: true, order: fanView(updated, acc) };
    },

    /** The fan pays an accepted order: Paystack for Nigerian artists, the artist's own link for the rest. */
    async pay(acc, b, { pageUrl }) {
      const o = await fanOrder(acc, b.id, b.key);
      if (!o) return { error: "We couldn't find that order. Use the link in your email." };
      if (o.status === "paid") return { error: "This order is already paid." };
      if (!["accepted", "pending"].includes(o.status)) return { error: o.status === "requested" ? `${artistName(acc)} hasn't accepted this order yet. We'll email you when they do.` : "This order was cancelled, so it can't be paid." };
      if (o.pay_by && new Date(o.pay_by) < now()) return { error: "The 24 hours to pay have passed, so this order was cancelled." };
      if (o.pay_mode === "link") return { url: o.pay_link || "", link: true };
      if (!acc.payout_subaccount || acc.merch_frozen) return { error: "This store isn't taking payments right now." };
      // a new reference for each try, so a fan who closed Paystack can open it again
      const reference = `${o.id}-${code(6)}`.toLowerCase();
      await store.updateOrder(o.id, { reference, status: "pending" }, { onlyIf: ["accepted", "pending"] });
      const init = await paystack.initialize({
        email: o.fan_email, amount: o.total, currency: o.currency, reference,
        subaccount: acc.merch_subaccount || acc.payout_subaccount, bearer: "subaccount",
        callback_url: `${pageUrl}?order=${o.id}&key=${o.fan_key}`,
        metadata: { kind: "order", account_id: acc.id, order_id: o.id, slug: acc.slug, fan_name: o.fan_name,
          custom_fields: [{ display_name: "Order", variable_name: "order", value: o.id }, { display_name: "Items", variable_name: "items", value: itemsText(o.items).slice(0, 200) }] },
      });
      return { url: init.authorization_url, id: o.id, reference };
    },

    /** Paystack says an order was paid (webhook or a status check). Safe to run twice. */
    async paid(data) {
      const meta = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
      if (meta.kind !== "order" || data.status !== "success") return { ignored: "not an order" };
      let o = await store.findOrder({ reference: data.reference }), older = false;
      // Pen test, 18 Dec: a fan who tapped Pay twice and finished on the FIRST Paystack tab (or a bank transfer that
      // landed later) paid with an older reference. Find the order by its number instead, but only if the money went to
      // this artist's own Paystack account, so a payment made anywhere else can't mark someone's order as paid.
      if (!o && meta.order_id) {
        const byId = await store.findOrder({ id: str(meta.order_id, 20).toUpperCase() }).catch(() => null);
        const owner = byId && byId.account_id === meta.account_id ? await store.findAccount({ id: byId.account_id }).catch(() => null) : null;
        const sub = typeof data.subaccount === "string" ? data.subaccount : data.subaccount?.subaccount_code || "";
        if (owner && sub && [owner.merch_subaccount, owner.payout_subaccount].filter(Boolean).includes(sub) && String(data.reference || "").startsWith(byId.id.toLowerCase() + "-")) { o = byId; older = true; }
      }
      if (!o) return { ignored: "unknown order" };
      if (o.status === "paid") return { ok: true, duplicate: true, order: o };
      if (!older) { // pen test 2: the money must have gone to this artist's own account
        const artist = await store.findAccount({ id: o.account_id }).catch(() => null);
        if (artist && !paidToArtist(data, [artist.merch_subaccount, artist.payout_subaccount])) return { ignored: "not paid to this artist" };
      }
      if (+data.amount !== +o.total || String(data.currency).toUpperCase() !== o.currency) {
        log("order amount mismatch", `${o.id}: paid ${data.amount} ${data.currency}, expected ${o.total} ${o.currency}`);
        return { ignored: "amount mismatch" };
      }
      const paidAt = data.paid_at || data.paidAt || new Date().toISOString();
      // a fan whose Paystack page was still open after the order was cancelled, declined or ran out has paid all the same:
      // the order goes ahead (the artist is told, and sends it or refunds), so the money never goes unseen (pen test, 18 Dec: declined was missing)
      const updated = await store.updateOrder(o.id, { status: "paid", paid_at: paidAt, ...(older && { reference: data.reference }) }, { onlyIf: ["accepted", "pending", "cancelled", "expired", "declined"] });
      if (!updated) return { ok: true, duplicate: true, order: o };
      return this.afterPaid(updated, { fee: Number(data.fees || data.fees_split?.paystack || 0), paidAt });
    },

    /** After any payment: the earnings line and the emails ("send it out" to the artist, a receipt to the fan). */
    async afterPaid(o, { fee = 0, paidAt }) {
      if (o.pay_mode !== "link") await store.addEarning({ reference: o.reference, account_id: o.account_id, kind: "order", amount: o.total, fee, net: o.total - fee,
        currency: o.currency, fan_email: o.fan_email, fan_name: o.fan_name, paid_at: paidAt });
      const acc = await store.findAccount({ id: o.account_id });
      const artist = acc ? artistName(acc) : "the artist";
      await safely("order receipt email", () => mail.orderReceipt(o.fan_email, { name: o.fan_name, artist, id: o.id, items: itemsText(o.items), total: money(o.total, o.currency),
        delivery: deliveryLine(o), trackUrl: acc ? orderLink(acc, o) : site }));
      if (acc && (await wantsMail(acc))) await safely("new order email", async () => mail.newOrder(await artistMail(acc), { name: acc.full_name || artist, id: o.id, items: itemsText(o.items), total: money(o.total, o.currency),
        fan: o.fan_name, phone: o.fan_phone, address: o.delivery?.pickup ? "They'll pick it up from you" : o.address, note: o.note, dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(o.id)}` }));
      return { ok: true, order: { ...o, status: "paid", paid_at: paidAt } };
    },

    /** Artists paid through their own PayPal/Stripe link: they tap "I've been paid" once the money is there. */
    async markPaid(acc, b) {
      const o = await mine(acc, b.id);
      if (!o) return { error: "We couldn't find that order." };
      if (o.pay_mode !== "link") return { error: "Paystack tells us about this payment by itself." };
      const paidAt = iso(now()), updated = await store.updateOrder(o.id, { status: "paid", paid_at: paidAt }, { onlyIf: ["accepted", "pending", "expired"] });
      if (!updated) return { error: "This order can't be marked as paid." };
      await this.afterPaid(updated, { paidAt });
      return { ok: true, order: artistView(updated) };
    },

    /** The fan's page asks, after Paystack sends them back. Checks with Paystack if the webhook hasn't come yet. */
    async status(acc, reference) {
      const o = reference && (await store.findOrder({ reference: str(reference, 60) }));
      if (!o || !acc || o.account_id !== acc.id) return { status: "unknown" };
      if (o.status === "paid") return { status: "paid", id: o.id, email: o.fan_email };
      try {
        const v = await paystack.verify(o.reference);
        if (v?.status === "success") { const r = await this.paid(v); if (r.ok) return { status: "paid", id: o.id, email: o.fan_email }; }
        if (v?.status === "failed" || v?.status === "reversed") return { status: "failed", id: o.id };
      } catch (e) { log("order verify failed", e); }
      return { status: "pending", id: o.id, email: o.fan_email };
    },

    /** The hourly check: requests nobody answered and accepted orders nobody paid in 24 hours are cancelled. */
    async expireDue() {
      const t = iso(now()), done = [];
      for (const [status, field, why] of [["requested", "answer_by", "The artist didn't answer in time"], ["accepted", "pay_by", "It wasn't paid in time"], ["pending", "pay_by", "It wasn't paid in time"]]) {
        let rows = [];
        try { rows = await store.dueOrders(status, field, t); } catch (e) { log("due orders", e); continue; }
        for (const o of rows) {
          // a Paystack payment may have gone through without the webhook reaching us: ask before cancelling
          if (status === "pending") try { const v = await paystack.verify(o.reference); if (v?.status === "success") {
            const r = await this.paid(v);
            if (!r.ignored) continue;
            // pen test 2: a payment that doesn't match the order (wrong amount, or not to this artist) used to keep the order
            // "pending" for ever, holding its stock. Now the order closes and support is told, to refund it in Paystack.
            await safely("odd payment email", () => mail.orderProblem(support, { why: `Payment for ${o.id} didn't match the order (${r.ignored})`, msg: "The order was closed. Please check it in Paystack and refund it if needed.",
              details: [`Reference ${o.reference}: ${v.amount} ${v.currency}, expected ${o.total} ${o.currency}`], replyTo: o.fan_email }));
          } } catch (e) { log("verify before expiring", e); }
          const updated = await store.updateOrder(o.id, { status: "expired", closed: { by: "time", why, at: t } }, { onlyIf: status });
          if (!updated) continue;
          done.push(o.id);
          const acc = await store.findAccount({ id: o.account_id }), artist = acc ? artistName(acc) : "the artist";
          await safely("order expired email (fan)", () => mail.orderExpired(o.fan_email, { name: o.fan_name, artist, id: o.id, items: itemsText(o.items), unanswered: status === "requested", url: acc ? pageOf(acc) : site }));
          if (acc && (await wantsMail(acc))) await safely("order expired email (artist)", async () => mail.orderExpiredArtist(await artistMail(acc), { name: acc.full_name || artist, fan: o.fan_name, id: o.id, items: itemsText(o.items), unanswered: status === "requested", dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(o.id)}` }));
        }
      }
      // a reminder to the artist when about 6 hours are left to answer (once per order)
      const reminded = [];
      try {
        for (const o of await store.dueOrders("requested", "answer_by", iso(now().getTime() + REMIND_HOURS * 3600e3))) {
          if (o.reminded_at || new Date(o.answer_by) <= now()) continue;
          const upd = await store.updateOrder(o.id, { reminded_at: t }, { onlyIf: "requested" });
          if (!upd) continue;
          const acc = await store.findAccount({ id: o.account_id });
          if (!acc || !(await wantsMail(acc))) continue;
          const h = Math.max(1, Math.round((new Date(o.answer_by) - now()) / 3600e3));
          await safely("order reminder email", async () => mail.orderRemind(await artistMail(acc), { name: acc.full_name || artistName(acc), id: o.id, items: itemsText(o.items), fan: o.fan_name, left: `${h} hour${h > 1 ? "s" : ""}`, dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(o.id)}` }));
          reminded.push(o.id);
        }
      } catch (e) { log("order reminders", e); }
      return { expired: done, reminded };
    },

    /** Track an order: the order number and the email it was paid with (or the secret key from the email link). */
    async find(acc, id, email, key) {
      const o = await store.findOrder({ id: str(id, 20).toUpperCase() });
      if (!o || !acc || o.account_id !== acc.id || o.status !== "paid") return null;
      if (key ? (!o.fan_key || str(key, 40) !== o.fan_key) : o.fan_email !== str(email, 200).toLowerCase()) return null;
      return o;
    },
    /** "Track your order" for an order not paid yet: the order number and email open the fan's order page (with Pay once accepted). */
    async findOpen(acc, id, email) {
      const o = await store.findOrder({ id: str(id, 20).toUpperCase() });
      if (!o || !acc || o.account_id !== acc.id || o.status === "paid" || o.status === "failed" || !o.fan_key) return null;
      return o.fan_email === str(email, 200).toLowerCase() ? { id: o.id, key: o.fan_key } : null;
    },
    async got(acc, id, email, key) {
      const o = await this.find(acc, id, email, key);
      if (!o) return { error: "We couldn't find that order." };
      if (!o.got_at) await store.updateOrder(o.id, { got_at: new Date().toISOString() });
      return { ok: true };
    },
    async report(acc, b) {
      const o = await this.find(acc, b.id, b.email, b.key);
      if (!o) return { error: "We couldn't find that order." };
      const why = str(b.why, 60), msg = str(b.message, 2000);
      if (!why) return { error: "Choose what's wrong." };
      if (msg.length < 10) return { error: "Tell us a little more about what happened." };
      if (o.report && !o.report.sorted) return { ok: true, already: true };
      // too late? 3 days after it counted as delivered (by the courier's tracking, or the wait for its delivery type)
      const done = o.ship?.courierDelivered ? new Date(o.ship.courierDelivered + "T23:59:59Z") : o.ship?.collectedAt ? new Date(o.ship.collectedAt) : o.ship?.method === "pickup" ? null : o.sent_at ? new Date(new Date(o.sent_at).getTime() + autoDaysOf(o.ship?.method) * 864e5) : null;
      if (done && now() > new Date(done.getTime() + REPORT_GRACE_DAYS * 864e5)) return { error: "It's too late to report a problem with this order. Please contact the artist directly." };
      const fresh = await store.findOrder({ id: o.id }).catch(() => null), photoUrls = (fresh?.fan_photos || o.fan_photos || []).slice(0, 6);
      const report = { why, msg, at: new Date().toISOString(), photos: photoUrls.length || Math.max(0, Math.min(10, +b.photos || 0)), photoUrls };
      await store.updateOrder(o.id, { report });
      const artist = artistName(acc), details = [`Order ${o.id} from ${artist}`, `Items: ${itemsText(o.items)}`, `Paid: ${money(o.total, o.currency)} on ${day(o.paid_at)}`,
        `Buyer: ${o.fan_name} (${o.fan_email})`, `Sent: ${o.sent_at ? `${day(o.sent_at)} · ${o.ship?.method || ""} ${o.ship?.courier || ""} ${o.ship?.tracking || ""}`.trim() : "not yet"}`,
        ...photoUrls.map((u, i) => `Fan's photo ${i + 1}: ${site}${u}`)];
      try { await mail.orderProblem(support, { why, msg, details, replyTo: o.fan_email }); } catch (e) { log("report email (support) failed", e); }
      try { await mail.orderProblemArtist(acc.email, { name: acc.full_name || artist, fan: o.fan_name, id: o.id, why, msg, dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(o.id)}` }); } catch (e) { log("report email (artist) failed", e); }
      try { await mail.reportReceived(o.fan_email, { name: o.fan_name, id: o.id, artist, photos: report.photos > 0 && !photoUrls.length, replyTo: support }); } catch (e) { log("report email (fan) failed", e); }
      // buyer protection: the artist's merch money stays with Paystack (and the store pauses) until it's sorted
      await safely("freeze merch payouts", () => freeze(acc, true));
      return { ok: true };
    },

    // --- the artist's side (signed in) ---
    async list(acc) {
      // everything except carts that never got past Paystack in the old flow
      return (await store.listOrders(acc.id)).filter(o => o.status !== "failed").map(o => forArtist(acc, o));
    },
    /** "Mark as sent": how it was sent. The fan gets an "on its way" email the first time. */
    async ship(acc, b, { pageUrl }) {
      const o = await store.findOrder({ id: str(b.id, 20) });
      if (!o || o.account_id !== acc.id || o.status !== "paid") return { error: "We couldn't find that order." };
      const method = SEND_WAYS.includes(b.method) ? b.method : "";
      if (!method) return { error: "Choose how you sent it." };
      const ship = method === "courier" ? { method, courier: str(b.courier, 60), tracking: str(b.tracking, 60), link: /^https:\/\/\S+$/.test(str(b.link, 300)) ? str(b.link, 300) : "" }
        : method === "rider" ? { method, riderName: str(b.riderName, 60), riderPhone: str(b.riderPhone, 30) }
        : method === "bolt" ? { method, trip: /^https?:\/\/\S+$/.test(str(b.trip, 300)) ? str(b.trip, 300) : "", driver: str(b.driver, 60), plate: str(b.plate, 20) }
        : { method, note: str(b.note, 120) };
      // proof of delivery for every way of sending (door photo, finished-trip or courier "delivered" screenshot, pickup photo), optional, added now or later
      const ph = str(b.photo, 200);
      if (new RegExp(`^/media/a/${acc.id}/[0-9a-f]{16}\\.(webp|jpg|png|avif)$`).test(ph)) ship.photo = ph;
      if (method === "rider" && (!ship.riderName || !ship.riderPhone)) return { error: "Add your rider's name and phone number." };
      if (method === "bolt" && (!ship.driver || !ship.plate)) return { error: "Add the driver's name and plate number." };
      const first = !o.sent_at, sentAt = o.sent_at || new Date().toISOString();
      ship.at = day(sentAt);
      const updated = await store.updateOrder(o.id, { ship: { ...(o.ship || {}), ...ship }, sent_at: sentAt });
      if (first) try {
        const how = method === "rider" ? `with a dispatch rider, ${ship.riderName} (${ship.riderPhone})` : method === "pickup" ? `ready for you to pick up${ship.note ? `: ${ship.note}` : ""}`
          : method === "bolt" ? `with Bolt Send or inDrive: driver ${ship.driver}, plate ${ship.plate}${ship.trip ? `. Follow the trip: ${ship.trip}` : ""}`
          : `by courier${ship.courier ? ` (${ship.courier})` : ""}${ship.tracking ? `, tracking number ${ship.tracking}` : ""}${trackLink(ship) ? `. Track it here: ${trackLink(ship)}` : ""}`;
        await mail.orderSent(o.fan_email, { name: o.fan_name, artist: artistName(acc), id: o.id, items: itemsText(o.items), how, pickup: method === "pickup", trackUrl: o.fan_key ? `${pageUrl}?order=${o.id}&key=${o.fan_key}` : `${pageUrl}?order=${o.id}` });
      } catch (e) { log("order sent email failed", e); }
      return { ok: true, order: artistView(updated || { ...o, ship, sent_at: sentAt }) };
    },
    /** Pickup orders: after the meet-up the artist marks it collected, with an optional photo of the handover. */
    async collected(acc, b) {
      const o = await store.findOrder({ id: str(b.id, 20) });
      if (!o || o.account_id !== acc.id || o.status !== "paid") return { error: "We couldn't find that order." };
      if (o.ship?.method !== "pickup") return { error: "Only pickup orders are marked as collected." };
      const ph = str(b.photo, 200), ship = { ...o.ship, collectedAt: o.ship.collectedAt || iso(now()) };
      if (new RegExp(`^/media/a/${acc.id}/[0-9a-f]{16}\\.(webp|jpg|png|avif)$`).test(ph)) ship.photo = ph;
      const updated = await store.updateOrder(o.id, { ship });
      return { ok: true, order: artistView(updated || { ...o, ship }) };
    },
    /** The artist answers a problem report with proof (tracking number, a photo, a note), or marks it sorted. */
    async answer(acc, b) {
      const o = await store.findOrder({ id: str(b.id, 20) });
      if (!o || o.account_id !== acc.id || !o.report) return { error: "We couldn't find that report." };
      if (b.sorted) {
        // Pen test, 18 Dec: the artist saying "sorted" no longer unfreezes their own payouts (they could do it the moment
        // a fan reported, and the money left before anyone looked). It goes to the owner, who confirms it in /owner
        // ("Delivered / sorted" there unfreezes), after checking with the fan.
        if (o.report.sorted) return { ok: true };
        await store.updateOrder(o.id, { report: { ...o.report, artistSorted: new Date().toISOString(), ...(b.refunded && { refunded: true }) } });
        await safely("artist says sorted email", () => mail.orderProblem(support, { why: `${artistName(acc)} says ${o.id} is sorted`, msg: "Please check with the fan, then decide it in the owner page (myartist.page/owner). Merch payouts stay frozen until then.",
          details: [`Fan: ${o.fan_name} (${o.fan_email})`, `Fan's report: ${o.report.why}: ${o.report.msg}`, b.refunded ? "Artist says they refunded the fan." : ""].filter(Boolean), replyTo: acc.email }));
        return { ok: true, waiting: true };
      }
      // pen test 2: the photo must be one of their own uploads (it's shown as a link on the owner page)
      const ph = str(b.photo, 200), proof = { tracking: str(b.tracking, 60), photo: new RegExp(`^/media/a/${acc.id}/[0-9a-f]{16}\\.(webp|jpg|png|avif)$`).test(ph) ? ph : "", note: str(b.note, 1000), at: new Date().toISOString() };
      if (!proof.tracking && !proof.photo) return { error: "Add a tracking number or a photo." };
      await store.updateOrder(o.id, { report: { ...o.report, proof } });
      try {
        await mail.orderProblem(support, { why: `Proof from ${artistName(acc)} for ${o.id}`, msg: proof.note || "(no note)",
          details: [`Tracking: ${proof.tracking || "none"}`, proof.photo ? `Photo: ${site}${proof.photo}` : "No photo", `Fan's report: ${o.report.why}: ${o.report.msg}`], replyTo: acc.email });
      } catch (e) { log("proof email failed", e); }
      return { ok: true };
    },

    // --- the owner (myartist.page/owner) ---
    /** Stores waiting for a check, with what we know about each. */
    async storesToCheck() {
      const rows = await store.storesWaiting();
      return Promise.all(rows.map(async a => {
        const live = (await store.getPage(a.id).catch(() => null))?.live, shop = shopOf(live);
        const ap = a.store_apply || {};
        return { id: a.id, name: artistName(a), email: a.email, slug: a.slug || "", page: a.slug ? pageOf(a) : "", country: a.country || "",
          links: shop?.mode === "links", products: shop?.products.length || 0, bank: a.payout_account_name || "", bankOk: !!a.payout_subaccount,
          phone: !!(live?.contact?.phone || live?.booking?.phone), joined: a.created_at,
          // what they typed when they asked for the check
          apply: a.store_apply ? { name: ap.name || "", phone: ap.phone || "", city: ap.city || "", ways: ap.ways || [], at: ap.at || "" } : null,
          nameMatch: a.store_apply && a.payout_account_name ? namesMatch(ap.name, a.payout_account_name) : null,
          productList: (shop?.products || []).slice(0, 8).map(p => ({ name: p.name, price: money(p.price * 100, shop.currency), photo: p.photos[0] || "", link: p.link || "" })) };
      }));
    },
    /** Approve or turn down a store. Approving a Nigerian store makes its weekly merch subaccount (same bank as donations). */
    async decideStore(id, yes, reason) {
      const acc = id && (await store.findAccount({ id }));
      if (!acc) return { error: "That artist wasn't found. Refresh the page and try again." };
      if (!yes) {
        const why = str(reason, 300);
        await store.updateAccount(acc.id, { store_status: "rejected", store_reason: why || null });
        await safely("store rejected email", () => mail.storeChecked(acc.email, { name: acc.full_name || artistName(acc), ok: false, reason: why, dashboardUrl: `${site}/dashboard`, replyTo: support }));
        return { ok: true };
      }
      const patch = { store_status: "approved", store_reason: null };
      if (acc.payout_subaccount && !acc.merch_subaccount) try {
        const sub = await paystack.fetchSubaccount(acc.payout_subaccount);
        const made = await paystack.createSubaccount({
          business_name: `${String(artistName(acc)).slice(0, 80)} merch`, settlement_bank: acc.payout_bank_code || sub.settlement_bank_code || sub.bank?.code,
          account_number: sub.account_number, percentage_charge: 0, primary_contact_email: acc.email, settlement_schedule: "weekly",
          description: "Merch sales, paid out weekly",
        });
        if (made?.subaccount_code) patch.merch_subaccount = made.subaccount_code;
      } catch (e) { log("merch subaccount", e); } // orders then use the donations subaccount, as before
      await store.updateAccount(acc.id, patch);
      await safely("store approved email", () => mail.storeChecked(acc.email, { name: acc.full_name || artistName(acc), ok: true, dashboardUrl: `${site}/dashboard`, replyTo: support }));
      return { ok: true, weekly: !!patch.merch_subaccount };
    },
    /** Open problem reports, with both sides. */
    async openReports() {
      const rows = await store.allOpenReports();
      const accs = new Map();
      for (const o of rows) if (!accs.has(o.account_id)) accs.set(o.account_id, await store.findAccount({ id: o.account_id }).catch(() => null));
      return rows.map(o => ({ id: o.id, artist: accs.get(o.account_id) ? artistName(accs.get(o.account_id)) : "", item: itemsText(o.items), amount: money(o.total, o.currency),
        fan: o.fan_name, fanEmail: o.fan_email, paidAt: o.paid_at, sentAt: o.sent_at, ship: o.ship || null, report: o.report, frozen: !!accs.get(o.account_id)?.merch_frozen }));
    },
    /** The owner decides a report: "artist" (it was delivered: closed, money flows again) or "fan" (the artist must refund). */
    async decideReport(id, side) {
      const o = await store.findOrder({ id: str(id, 20).toUpperCase() });
      if (!o || !o.report) return { error: "That report wasn't found." };
      const acc = await store.findAccount({ id: o.account_id }), artist = acc ? artistName(acc) : "the artist", at = iso(now());
      if (side === "artist") {
        await store.updateOrder(o.id, { report: { ...o.report, sorted: true, sortedAt: at, ruling: "artist" } });
        if (acc && !(await store.openReports(acc.id)).length) await safely("unfreeze merch payouts", () => freeze(acc, false));
        await safely("ruling email (fan)", () => mail.reportRuling(o.fan_email, { name: o.fan_name, id: o.id, artist, fanWins: false, fan: true, replyTo: support }));
        if (acc) await safely("ruling email (artist)", () => mail.reportRuling(acc.email, { name: acc.full_name || artist, id: o.id, artist, fanWins: false, fan: false, dashboardUrl: `${site}/dashboard?order=${encodeURIComponent(o.id)}`, replyTo: support }));
        return { ok: true };
      }
      if (side === "fan") {
        await store.updateOrder(o.id, { report: { ...o.report, ruling: "fan", ruledAt: at } });
        await safely("ruling email (fan)", () => mail.reportRuling(o.fan_email, { name: o.fan_name, id: o.id, artist, fanWins: true, fan: true, amount: money(o.total, o.currency), replyTo: support }));
        if (acc) await safely("ruling email (artist)", () => mail.reportRuling(acc.email, { name: acc.full_name || artist, id: o.id, artist, fanWins: true, fan: false, amount: money(o.total, o.currency), fanName: o.fan_name, dashboardUrl: `${site}/dashboard`, replyTo: support }));
        return { ok: true };
      }
      return { error: "Unknown choice." };
    },
    /** The artist fills in the one-time store check form ("Send my store for checking"). */
    async apply(acc, live, b) {
      if (!acc) return { error: "Please sign in again." };
      if (acc.store_status === "approved") return { ok: true, store: "approved" };
      if (acc.store_status === "waiting" && acc.store_apply) return { ok: true, store: "waiting" };
      const shop = shopOf(live);
      if (!shop?.products.length) return { error: "Add a product with a price and save it, then Publish your page." };
      if (!shop.products.some(p => p.photos.length)) return { error: "Add a photo to your product, save it, then Publish your page." };
      if (shop.mode !== "links" && !acc.payout_subaccount) return { error: "Add your bank account under Donations first." };
      const name = str(b.name, 100), phone = str(b.phone, 30), city = str(b.city, 100);
      const ways = (Array.isArray(b.ways) ? b.ways : []).map(w => str(w, 20)).filter(w => STORE_WAYS.includes(w)).slice(0, 6);
      if (name.split(/\s+/).filter(Boolean).length < 2) return { error: shop.mode === "links" ? "Add your full name." : "Add your full name, as it is on your bank account." };
      if (phone.replace(/\D/g, "").length < 7) return { error: "Add a phone number we can reach you on." };
      if (city.length < 2) return { error: "Add the city and state you send orders from." };
      if (!ways.length) return { error: "Tick at least one way you send orders." };
      if (b.agree !== true) return { error: "Tick the box to agree to send every paid order." };
      const apply = { name, phone, city, ways, at: iso(now()) };
      await store.updateAccount(acc.id, { store_status: "waiting", store_apply: apply, store_reason: null });
      await safely("store to check email", () => mail.storeToCheck(support, { artist: artistName(acc), email: acc.email, products: shop.products.length, links: shop.mode === "links",
        name, phone, city, bank: acc.payout_account_name || "", ownerUrl: `${site}/owner` }));
      return { ok: true, store: "waiting" };
    },
    /** Kept so older callers don't break: stores now ask for their check with the form above. */
    async askCheck() { return false; },
  };
}