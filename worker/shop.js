// Merch checkout for artists in Nigeria (Joshua, 3 Dec 2026).
// Fans fill a cart on the artist's page, pick a delivery option and pay with Paystack. Like donations, the payment
// is split 100% to the artist's own Paystack subaccount (bearer: subaccount), so Paystack pays the artist directly
// and Joshua never holds artist money. Prices, stock and delivery fees always come from the artist's LIVE page
// settings on the server, never from what the fan's browser sends.
//
// An order is saved as "pending" before Paystack opens, and becomes "paid" once Paystack confirms it (the webhook,
// or the fan's page asking for the status when they come back). Paid orders go into Earnings as kind "order".

import { pageUrlFor } from "./pages.js";

const MIN = { NGN: 10000 };          // ₦100 smallest order (in kobo)
const MAX = { NGN: 500000000 };      // ₦5,000,000 largest
export const SHOP_CURRENCIES = ["NGN"]; // USD joins once Paystack approves dollars
const MAX_QTY = 20;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v, n) => String(v ?? "").trim().slice(0, n);
const CODE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I, so fans can read it out
const code = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => CODE[b % CODE.length]).join("");
const day = t => (t ? String(t).slice(0, 10) : "");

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
  const delivery = (Array.isArray(s.delivery) ? s.delivery : []).filter(d => d && d.id && d.name).map(d => ({
    id: str(d.id, 40), name: str(d.name, 60), price: Math.max(0, Math.round(+d.price || 0)), pickup: !!d.pickup, note: str(d.note, 80),
  }));
  return { mode: s.mode === "links" ? "links" : "checkout", currency: String(s.currency || "NGN").toUpperCase(), products, delivery };
}

/** Units sold of each product since the artist last typed its stock number. */
export function soldSince(products, orders) {
  const sold = {};
  for (const o of orders || []) {
    if (o.status !== "paid") continue;
    for (const it of o.items || []) {
      const p = products.find(x => x.id === it.id);
      if (!p || p.stock === null) continue;
      if (p.stockAt && o.paid_at && o.paid_at < p.stockAt) continue;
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
    delivery: shop.delivery,
    products: shop.products.map(p => { const left = leftOf(p, sold); return { id: p.id, name: p.name, price: p.price, desc: p.desc, options: p.options, photos: p.photos, left: left === Infinity ? null : left, soldOut: left === 0, ...(shop.mode === "links" && { link: p.link }) }; }),
  };
}

const money = (minor, currency = "NGN") => new Intl.NumberFormat("en-NG", { style: "currency", currency, maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);
export const itemsText = items => (items || []).map(i => `${i.name}${i.option ? ` (${i.option})` : ""}${i.qty > 1 ? ` ×${i.qty}` : ""}`).join(", ");

/** What the fan's tracking panel shows (no address or phone: the order number + email is all they typed). */
export function trackView(o) {
  const sh = o.ship || {};
  return {
    id: o.id, item: itemsText(o.items), amount: money(o.total, o.currency), paid: day(o.paid_at),
    sent: day(o.sent_at), method: sh.method || "", courier: sh.courier || "", tracking: sh.tracking || "",
    riderName: sh.riderName || "", riderPhone: sh.riderPhone || "", pickupNote: sh.note || "", courierDelivered: sh.courierDelivered || "",
    got: !!o.got_at, reported: !!o.report,
  };
}

/** What the artist sees in Earnings > Orders. */
export function artistView(o) {
  return {
    id: o.id, reference: o.reference, items: o.items, item: itemsText(o.items), delivery: o.delivery,
    subtotal: o.subtotal, deliveryFee: o.delivery_fee, total: o.total, currency: o.currency,
    name: o.fan_name, email: o.fan_email, phone: o.fan_phone, address: o.address, note: o.note,
    paidAt: o.paid_at, ship: o.ship || null, sentAt: o.sent_at, gotAt: o.got_at, report: o.report || null,
  };
}

export function makeShop({ store, paystack, mail, env }) {
  const site = String(env.SITE_URL || "").replace(/\/$/, "");
  const support = env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com";
  const artistName = acc => acc.artist_name || acc.spotify_name || acc.full_name || "the artist";
  const log = (what, e) => console.error(what, e?.message || e);

  return {
    /** A fan's cart: checks it against the live settings, saves a pending order and opens Paystack. */
    async start(acc, live, body, { pageUrl }) {
      if (!acc || acc.status === "locked" || !acc.payout_subaccount) return { error: "This store isn't taking orders right now." };
      const shop = shopOf(live);
      if (!shop || shop.mode === "links" || live.sections?.store === false || !shop.products.length) return { error: "This store isn't taking orders right now." };
      if (!SHOP_CURRENCIES.includes(shop.currency)) return { error: "Orders in this currency aren't available yet." };
      const lines = Array.isArray(body.items) ? body.items.slice(0, 30) : [];
      if (!lines.length) return { error: "Your cart is empty." };
      const sold = soldSince(shop.products, await store.listOrders(acc.id, { paidOnly: true }));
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
      const del = shop.delivery.find(d => d.id === String(body.delivery || ""));
      if (!del) return { error: shop.delivery.length ? "Please choose how you'd like to get it." : "This store isn't taking orders right now." };
      const name = str(body.name, 100), email = str(body.email, 200).toLowerCase(), phone = str(body.phone, 30), address = del.pickup ? "" : str(body.address, 400);
      if (!name) return { error: "Please add your name." };
      if (!EMAIL.test(email)) return { error: "Please check your email address." };
      if (phone.replace(/\D/g, "").length < 7) return { error: "Please add a phone number, so the delivery can reach you." };
      if (!del.pickup && address.length < 8) return { error: "Please add your full delivery address." };
      const subtotal = items.reduce((t, i) => t + i.price * i.qty, 0) * 100, fee = del.price * 100, total = subtotal + fee;
      if (total < MIN[shop.currency]) return { error: "The smallest order is ₦100." };
      if (total > MAX[shop.currency]) return { error: "That's more than we can take in one go. Please split it into smaller orders." };
      const id = `MAP-${code(6)}`, reference = `${id}-${code(6)}`.toLowerCase();
      await store.addOrder({
        id, reference, account_id: acc.id, status: "pending", items, delivery: { id: del.id, name: del.name, price: del.price, pickup: del.pickup },
        subtotal, delivery_fee: fee, total, currency: shop.currency,
        fan_name: name, fan_email: email, fan_phone: phone, address, note: str(body.note, 300),
      });
      const init = await paystack.initialize({
        email, amount: total, currency: shop.currency, reference,
        subaccount: acc.payout_subaccount, bearer: "subaccount",
        callback_url: `${pageUrl}?order=${id}`,
        metadata: { kind: "order", account_id: acc.id, order_id: id, slug: acc.slug, fan_name: name,
          custom_fields: [{ display_name: "Order", variable_name: "order", value: id }, { display_name: "Items", variable_name: "items", value: itemsText(items).slice(0, 200) }] },
      });
      return { url: init.authorization_url, id, reference };
    },

    /** Paystack says an order was paid (webhook or a status check). Safe to run twice. */
    async paid(data) {
      const meta = typeof data.metadata === "object" && data.metadata ? data.metadata : {};
      if (meta.kind !== "order" || data.status !== "success") return { ignored: "not an order" };
      const o = await store.findOrder({ reference: data.reference });
      if (!o) return { ignored: "unknown order" };
      if (o.status === "paid") return { ok: true, duplicate: true, order: o };
      if (+data.amount !== +o.total || String(data.currency).toUpperCase() !== o.currency) {
        log("order amount mismatch", `${o.id}: paid ${data.amount} ${data.currency}, expected ${o.total} ${o.currency}`);
        return { ignored: "amount mismatch" };
      }
      const paidAt = data.paid_at || data.paidAt || new Date().toISOString();
      const updated = await store.updateOrder(o.id, { status: "paid", paid_at: paidAt }, { onlyIf: "pending" });
      if (!updated) return { ok: true, duplicate: true, order: o };
      const fee = Number(data.fees || data.fees_split?.paystack || 0);
      await store.addEarning({ reference: o.reference, account_id: o.account_id, kind: "order", amount: o.total, fee, net: o.total - fee,
        currency: o.currency, fan_email: o.fan_email, fan_name: o.fan_name, paid_at: paidAt });
      // the emails: a receipt to the fan, and "send it out" to the artist
      const acc = await store.findAccount({ id: o.account_id });
      const page = acc && (await store.getPage(acc.id));
      const artist = acc ? artistName(acc) : "the artist";
      const pageUrl = acc?.slug ? pageUrlFor(acc.slug, env, site) : site;
      try {
        await mail.orderReceipt(o.fan_email, { name: o.fan_name, artist, id: o.id, items: itemsText(o.items), total: money(o.total, o.currency),
          delivery: o.delivery?.pickup ? `Pick up${o.delivery.name ? ` (${o.delivery.name})` : ""}` : `${o.delivery?.name || "Delivery"} to ${o.address}`,
          trackUrl: `${pageUrl}?order=${o.id}` });
      } catch (e) { log("order receipt email failed", e); }
      if (acc && page?.draft?.dash?.notify?.order !== false) try {
        await mail.newOrder(page?.live?.contact?.email || acc.email, { name: acc.full_name || artist, id: o.id, items: itemsText(o.items), total: money(o.total, o.currency),
          fan: o.fan_name, phone: o.fan_phone, address: o.delivery?.pickup ? "They'll pick it up from you" : o.address, note: o.note, dashboardUrl: `${site}/dashboard` });
      } catch (e) { log("new order email failed", e); }
      return { ok: true, order: { ...o, status: "paid", paid_at: paidAt } };
    },

    /** The fan's page asks, after Paystack sends them back. Checks with Paystack if the webhook hasn't come yet. */
    async status(acc, reference) {
      const o = reference && (await store.findOrder({ reference: str(reference, 60) }));
      if (!o || !acc || o.account_id !== acc.id) return { status: "unknown" };
      if (o.status === "paid") return { status: "paid", id: o.id, email: o.fan_email };
      try {
        const v = await paystack.verify(o.reference);
        if (v?.status === "success") { const r = await this.paid(v); if (r.ok) return { status: "paid", id: o.id, email: o.fan_email }; }
        if (v?.status === "failed" || v?.status === "reversed") { await store.updateOrder(o.id, { status: "failed" }, { onlyIf: "pending" }); return { status: "failed" }; }
      } catch (e) { log("order verify failed", e); }
      return { status: "pending", id: o.id, email: o.fan_email };
    },

    /** Track an order: the order number and the email it was paid with. */
    async find(acc, id, email) {
      const o = await store.findOrder({ id: str(id, 20).toUpperCase() });
      if (!o || !acc || o.account_id !== acc.id || o.status !== "paid" || o.fan_email !== str(email, 200).toLowerCase()) return null;
      return o;
    },
    async got(acc, id, email) {
      const o = await this.find(acc, id, email);
      if (!o) return { error: "We couldn't find that order." };
      if (!o.got_at) await store.updateOrder(o.id, { got_at: new Date().toISOString() });
      return { ok: true };
    },
    async report(acc, b) {
      const o = await this.find(acc, b.id, b.email);
      if (!o) return { error: "We couldn't find that order." };
      const why = str(b.why, 60), msg = str(b.message, 2000);
      if (!why) return { error: "Choose what's wrong." };
      if (msg.length < 10) return { error: "Tell us a little more about what happened." };
      if (o.report && !o.report.sorted) return { ok: true, already: true };
      const report = { why, msg, at: new Date().toISOString(), photos: Math.max(0, Math.min(10, +b.photos || 0)) };
      await store.updateOrder(o.id, { report });
      const artist = artistName(acc), details = [`Order ${o.id} from ${artist}`, `Items: ${itemsText(o.items)}`, `Paid: ${money(o.total, o.currency)} on ${day(o.paid_at)}`,
        `Buyer: ${o.fan_name} (${o.fan_email})`, `Sent: ${o.sent_at ? `${day(o.sent_at)} · ${o.ship?.method || ""} ${o.ship?.courier || ""} ${o.ship?.tracking || ""}`.trim() : "not yet"}`];
      try { await mail.orderProblem(support, { why, msg, details, replyTo: o.fan_email }); } catch (e) { log("report email (support) failed", e); }
      try { await mail.orderProblemArtist(acc.email, { name: acc.full_name || artist, fan: o.fan_name, id: o.id, why, msg, dashboardUrl: `${site}/dashboard` }); } catch (e) { log("report email (artist) failed", e); }
      try { await mail.reportReceived(o.fan_email, { name: o.fan_name, id: o.id, artist, photos: report.photos > 0, replyTo: support }); } catch (e) { log("report email (fan) failed", e); }
      return { ok: true };
    },

    // --- the artist's side (signed in) ---
    async list(acc) {
      return (await store.listOrders(acc.id, { paidOnly: true })).map(artistView);
    },
    /** "Mark as sent": how it was sent. The fan gets an "on its way" email the first time. */
    async ship(acc, b, { pageUrl }) {
      const o = await store.findOrder({ id: str(b.id, 20) });
      if (!o || o.account_id !== acc.id || o.status !== "paid") return { error: "We couldn't find that order." };
      const method = ["courier", "rider", "pickup"].includes(b.method) ? b.method : "";
      if (!method) return { error: "Choose how you sent it." };
      const ship = method === "courier" ? { method, courier: str(b.courier, 60), tracking: str(b.tracking, 60) }
        : method === "rider" ? { method, riderName: str(b.riderName, 60), riderPhone: str(b.riderPhone, 30) } : { method, note: str(b.note, 120) };
      if (method === "rider" && (!ship.riderName || !ship.riderPhone)) return { error: "Add your rider's name and phone number." };
      const first = !o.sent_at, sentAt = o.sent_at || new Date().toISOString();
      ship.at = day(sentAt);
      const updated = await store.updateOrder(o.id, { ship: { ...(o.ship || {}), ...ship }, sent_at: sentAt });
      if (first) try {
        const how = method === "rider" ? `with a dispatch rider, ${ship.riderName} (${ship.riderPhone})` : method === "pickup" ? `ready for you to pick up${ship.note ? `: ${ship.note}` : ""}`
          : `by courier${ship.courier ? ` (${ship.courier})` : ""}${ship.tracking ? `, tracking number ${ship.tracking}` : ""}`;
        await mail.orderSent(o.fan_email, { name: o.fan_name, artist: artistName(acc), id: o.id, items: itemsText(o.items), how, pickup: method === "pickup", trackUrl: `${pageUrl}?order=${o.id}` });
      } catch (e) { log("order sent email failed", e); }
      return { ok: true, order: artistView(updated || { ...o, ship, sent_at: sentAt }) };
    },
    /** The artist answers a problem report with proof (tracking number, a photo, a note), or marks it sorted. */
    async answer(acc, b) {
      const o = await store.findOrder({ id: str(b.id, 20) });
      if (!o || o.account_id !== acc.id || !o.report) return { error: "We couldn't find that report." };
      if (b.sorted) { await store.updateOrder(o.id, { report: { ...o.report, sorted: true, sortedAt: new Date().toISOString() } }); return { ok: true }; }
      const proof = { tracking: str(b.tracking, 60), photo: str(b.photo, 200), note: str(b.note, 1000), at: new Date().toISOString() };
      if (!proof.tracking && !proof.photo) return { error: "Add a tracking number or a photo." };
      await store.updateOrder(o.id, { report: { ...o.report, proof } });
      try {
        await mail.orderProblem(support, { why: `Proof from ${artistName(acc)} for ${o.id}`, msg: proof.note || "(no note)",
          details: [`Tracking: ${proof.tracking || "none"}`, proof.photo ? `Photo: ${site}${proof.photo}` : "No photo", `Fan's report: ${o.report.why}: ${o.report.msg}`], replyTo: acc.email });
      } catch (e) { log("proof email failed", e); }
      return { ok: true };
    },
  };
}
