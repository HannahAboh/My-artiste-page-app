/* ---------- LIVE: connected to the real server (added by scripts/build-dashboard.mjs) ---------- */
const LV = window.LIVE;
// Only Nigeria has automatic payouts for now (our Paystack account is Nigerian). Artists elsewhere use their own links.
["GH", "KE", "ZA", "CI"].forEach(c => delete PAY_COUNTRIES[c]);
if (LV.banks.length) PAY_COUNTRIES.NG.banks = LV.banks.map(b => b.name);
const bankCode = name => (LV.banks.find(b => b.name === name) || {}).code;
if (LV.plans) Object.assign(PLANS, LV.plans);

// Real fans, donations and booking requests instead of samples
FANS.length = 0;
LV.fans.forEach(f => { const w = String(f.joined || "").slice(0, 16); FANS.push([f.email, f.email, "Your page", w.slice(0, 10), w]); });
HIST.money.length = 0;
LV.earnings.filter(e => e.kind === "donation").forEach(e => {
  HIST.money.push({ id: e.reference, who: e.fan || "A fan", email: e.fan && e.fan.includes("@") ? e.fan : "", amt: e.amount / 100, net: e.net / 100, note: "", when: String(e.paidAt).slice(0, 16), status: "Received" });
  // paid into the bank after the next payout day (daily: next working day, weekly: Friday)
  const days = (LV.payout.schedule || "daily") === "weekly" ? 7 : 2;
  if (Date.now() - new Date(e.paidAt).getTime() > days * 864e5) PAID_OUT.add(e.reference);
});
HIST.booking.length = 0;
LV.bookings.forEach(b => HIST.booking.push({ id: "bk" + b.id, bid: b.id, who: b.name, email: b.email, event: b.kind, date: b.date || "", place: b.venue || "", budget: "", msg: b.message, when: String(b.when).slice(0, 16), status: b.status }));
{ const _net = netOf; netOf = function(k, r){ return r.net != null ? r.net : _net(k, r); }; }

/** The full page settings from the dashboard's copy: the page Spotify built, with every change on top. */
function liveSite(d){
  const o = toSite({ ...d, relEdited: !!(d.relTitle || d.relDate), showsEdited: true, videosEdited: true, supEdited: true, merchEdited: true });
  const s = LV.merge(JSON.parse(JSON.stringify(LV.base)), o);
  if (!o.release) s.release = { ...(s.release || {}), sample: false, title: "", date: "", presave: "" };
  if (s.support && s.support.naira === "#") s.support.naira = "";
  // bookings go to the booking email they typed; their login email is never shown on the page
  s.contact = d.bookEmail ? { sample: false, email: d.bookEmail, cards: [["Bookings", d.bookEmail]] } : { sample: false, email: "", cards: [] };
  const keep = { ...d }; delete keep.accountEmail;
  if (keep.payNumber) keep.payNumber = "******" + String(keep.payNumber).slice(-4); // the full number stays with Paystack only
  s.dash = keep;
  return s;
}

// Saving: every change is saved to the server as a draft (fans don't see it until Publish)
let saveT = 0, saving = Promise.resolve(), lastSched = LV.payout.schedule;
window.LIVE_SAVE = () => { clearTimeout(saveT); saveT = setTimeout(flush, 900); };
function flush(){
  clearTimeout(saveT);
  const draft = liveSite(D());
  saving = saving.then(() => LV.api("/api/page", { method: "PUT", body: { draft } }))
    .then(() => { LV.base = draft; })
    .catch(e => toast(e.message || "Couldn't save your change. Check your connection."));
  // Daily or weekly payouts are set on their Paystack account straight away
  const sc = D().payoutSchedule;
  if (LV.payout.connected && sc && sc !== lastSched) {
    lastSched = sc;
    LV.api("/api/payout", { method: "POST", body: { schedule: sc } }).then(p => { LV.payout = p; }).catch(e => toast(e.message));
  }
  return saving;
}
addEventListener("beforeunload", () => { if (saveT) flush(); });

async function livePublish(){
  try {
    await flush();
    await LV.api("/api/page/publish", { method: "POST" });
    state.live = true; renderStatus();
    toast("Published. Fans can see it now.");
  } catch (e) { toast(e.message || "Couldn't publish. Please try again."); }
}

// Live preview: the real template with the draft settings
loadTemplate = function(){
  if (!loading) loading = fetch("/api/page/template").then(r => { if (!r.ok) throw new Error(r.status); return r.text(); }).then(t => TEMPLATE = t);
  return loading;
};
build = function(){
  const s = liveSite(D()); delete s.dash;
  s.siteUrl = LV.pageUrl; s.hostCode = "";
  if (s.support) s.support.checkout = LV.payout.connected ? `/api/tip?slug=${encodeURIComponent(LV.slug)}` : "";
  const first = esc(String(s.name || "").trim().split(/\s+/)[0] || "the artist");
  return TEMPLATE
    .replace("{{HEAD}}", () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(s.name)}</title>`)
    .replace("/*@SITE*/{}/*@END*/", () => JSON.stringify(s).replace(/</g, "\\u003c"))
    .replaceAll("{{firstName}}", first).replaceAll("{{name}}", esc(s.name));
};

// The bank account: Paystack checks the name, then we set up their payouts
verifyAcct = function(){
  clearTimeout(verifyT);
  const d = D(), n = (d.payNumber || "").replace(/\D/g, "");
  d.payName = ""; renderPay();
  if ((d.payCountry || "NG") !== "NG" || !d.payBank || n.length !== 10) return;
  const code = bankCode(d.payBank);
  if (!code){ $("#acctName").innerHTML = `<span class="small">We can't check this bank right now. Please try again later.</span>`; return; }
  verifyT = setTimeout(async () => {
    try {
      const p = await LV.api("/api/payout", { method: "POST", body: { bankCode: code, bankName: d.payBank, accountNumber: n, schedule: d.payoutSchedule || "daily" } });
      LV.payout = p; lastSched = p.schedule; d.payName = p.accountName; renderPay(); changed(); queuePreview(true);
      toast("Bank account confirmed. Donations will be paid here.");
    } catch (e) { $("#acctName").innerHTML = `<span class="small">${esc(e.message)}</span>`; }
  }, 700);
};

// Booking requests: "Mark as replied" is saved on the server too
document.addEventListener("click", e => {
  const db = e.target.closest('[data-hist="booking"] [data-hist-done]'); if (!db) return;
  const r = HIST.booking.find(x => x.id === db.dataset.histDone); if (!r) return;
  LV.api("/api/bookings/status", { method: "POST", body: { id: r.bid, status: "Replied" } }).catch(() => {});
});
// Buying a domain from the dashboard isn't switched on yet
document.addEventListener("click", e => {
  if (!e.target.closest("#dmPay")) return;
  e.stopPropagation(); e.preventDefault();
  toast("Buying a domain here is coming soon. For now, use \"Use one I own\" or ask us by email.");
}, true);

// The bio photo: "Use the original photo" goes back to the one from Spotify, not the sample
if (D().origPhoto === undefined) D().origPhoto = LV.base?.bio?.photo || "";
renderPhoto = function(){ $("#photoThumb").src = D().photo || D().origPhoto || ORIGINAL_THUMB; $("#photoReset").hidden = !D().photo || D().photo === D().origPhoto; };
$("#photoReset").addEventListener("click", () => { D().photo = D().origPhoto || ""; renderPhoto(); changed(); });

// Merch checkout is the next piece to switch on: until then the Store stays hidden from fans
$("#merchList").insertAdjacentHTML("beforebegin", `<p class="note-line" id="merchSoon"><b>Coming next:</b> fans buying merch straight from your page. Add your products now; your Store shows on your page as soon as it's switched on.</p>`);

// Their real web address
const shortUrl = () => String(LV.pageUrl || "").replace(/^https?:\/\//, "");
{ const _s = renderSummaries; renderSummaries = function(){ _s(); $("#addr").textContent = shortUrl(); }; }
{ const _s = renderSettings; renderSettings = function(){ _s(); $("#stSub").textContent = shortUrl(); }; }
{ const _s = renderSetup; renderSetup = function(){ _s(); $("#setupReset")?.remove(); }; }
$("#signOut").addEventListener("click", () => { LV.signOut(); location.href = "/login"; });
$$("[data-so]").forEach(b => b.addEventListener("click", () => { LV.signOut(); location.href = "/login"; }));


// Full-size preview: opens the draft page in a new tab, so it can be seen at real size
{
  const openFull = () => {
    const w = window.open("", "_blank");
    if (!w) { toast("Your browser blocked the new tab. Allow pop-ups for this site and try again."); return; }
    w.document.write("<p style='font:16px system-ui;padding:24px'>Loading your page...</p>");
    loadTemplate().then(() => { w.document.open(); w.document.write(build()); w.document.close(); })
      .catch(() => { w.document.body.textContent = "The preview couldn't load. Check your connection and try again."; });
  };
  const btn = cls => { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = "Open full size"; b.addEventListener("click", openFull); return b; };
  const cap = $(".pv-cap"); if (cap) { const lbl = cap.querySelectorAll(".label")[1]; const b = btn("btn line sm"); lbl ? lbl.replaceWith(b) : cap.append(b); }
  const bar = $("#sheet .bar [data-publish]"); if (bar) bar.before(btn("btn line sm"));
}

// The cut-out: the person from their photo with the background removed, so ABOUT ME can sit behind
// their head like on Hannah's page. Made here in their browser the first time a photo has none.
{
  let busy = false; const tried = new Set();
  const needsCut = d => d.photo && !(d.cutout && d.cutoutFor === d.photo) && !tried.has(d.photo);
  async function makeCut(){
    const d = D(); if (busy || !needsCut(d)) return;
    busy = true; const photo = d.photo; tried.add(photo);
    try {
      const img = new Image(); img.crossOrigin = "anonymous"; img.src = photo; await img.decode();
      const { makeCutout } = await import("/assets/cutout/cut.js");
      const { canvas, share } = await makeCutout(img);
      // nobody found, or the "person" is the whole picture (a logo or artwork): keep the plain photo
      if (share < 0.04 || share > 0.92) return;
      let c = canvas; const max = 1600, k = Math.min(1, max / Math.max(c.width, c.height));
      if (k < 1) { const s = document.createElement("canvas"); s.width = Math.round(c.width * k); s.height = Math.round(c.height * k); s.getContext("2d").drawImage(c, 0, 0, s.width, s.height); c = s; }
      const url = await LV.upload(c, { alpha: true });
      if (D().photo !== photo) return; // they changed photo meanwhile; the new one gets its own
      D().cutout = url; D().cutoutFor = photo; changed();
      toast("Your photo is ready: ABOUT ME now sits behind you. Publish to show fans.");
    } catch (e) { console.warn("cut-out skipped:", e && e.message); }
    finally { busy = false; setTimeout(makeCut, 0); }
  }
  const _changed = changed; changed = function(){ _changed(); if (needsCut(D())) setTimeout(makeCut, 1200); };
  setTimeout(makeCut, 2500);
}
