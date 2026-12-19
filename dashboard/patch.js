/* ---------- LIVE: connected to the real server (added by scripts/build-dashboard.mjs) ---------- */
const LV = window.LIVE;
// Only Nigeria has automatic payouts for now (our Paystack account is Nigerian). Artists elsewhere use their own links.
["GH", "KE", "ZA", "CI"].forEach(c => delete PAY_COUNTRIES[c]);
if (LV.banks.length) PAY_COUNTRIES.NG.banks = LV.banks.map(b => b.name);
const bankCode = name => (LV.banks.find(b => b.name === name) || {}).code;
if (LV.plans) Object.assign(PLANS, LV.plans);

// Real fans, donations and booking requests instead of samples (filled again when new ones arrive, see Alerts below)
function fillLists(){
  FANS.length = 0;
  LV.fans.forEach(f => { const w = String(f.joined || "").slice(0, 16); FANS.push([f.email, f.email, "Your page", w.slice(0, 10), w, f.leaveLink || ""]); });
  // Terms v2 round 2: each fan's own "Leave this list" link goes in the spreadsheet, to put in every email you send them
  fansCsv = () => [["Email", "Joined", "Unsubscribe link"], ...FANS.map(f => [f[1], fanWhen(f), f[5] || ""])].map(r => r.map(c => `"${String(c).replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"`).join(",")).join("\n");
  { const p = document.querySelector('#dlCsv')?.closest('.card')?.querySelector('p.small'); if (p) p.textContent = "Every fan who joined, with the date and time they signed up. The spreadsheet has each fan's own unsubscribe link: put it in every email you send them, and stop emailing anyone who leaves."; }
  HIST.money.length = 0;
  LV.earnings.filter(e => e.kind === "donation").forEach(e => {
    HIST.money.push({ id: e.reference, who: e.fan || "A fan", email: e.fan && e.fan.includes("@") ? e.fan : "", amt: e.amount / 100, net: e.net / 100, note: "", when: String(e.paidAt).slice(0, 16), status: "Received" });
    // paid into the bank the next working day (Paystack support, 18 Dec: split payouts are always next working day)
    const days = 2; // Paystack pays split payments the next working day
    if (Date.now() - new Date(e.paidAt).getTime() > days * 864e5) PAID_OUT.add(e.reference);
  });
  HIST.booking.length = 0;
  LV.bookings.filter(b => b.kind !== "Registration").forEach(b => HIST.booking.push({ id: "bk" + b.id, bid: b.id, who: b.name, email: b.email, event: b.kind, date: b.date || "", place: b.venue || "", budget: "", msg: b.message, when: String(b.when).slice(0, 16), status: b.status }));
}
fillLists();
// Tours/Events: posters go to photo storage; registrations from fans come from the server (saved with bookings, kind "Registration")
saveFlyer = c => LV.upload(c);
eventRegs = id => LV.bookings.filter(b => b.kind === "Registration" && b.venue === id).map(b => ({ name: b.name, email: b.email, when: String(b.when || "").slice(0, 16).replace("T", " ") }));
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
  // the full account number stays with Paystack only
  const mask = n => n ? "******" + String(n).slice(-4) : n;
  if (keep.payNumber) keep.payNumber = mask(keep.payNumber);
  if (keep.supSaved?.payNumber) keep.supSaved = { ...keep.supSaved, payNumber: mask(keep.supSaved.payNumber) };
  s.dash = keep;
  return s;
}

// Support me shows on the live page when the bank is connected to Paystack (naira donations), or a payment link was saved
supCanPay = () => {
  const d = D(), s = d.supSaved || {}, c = s.payCountry || d.payCountry || "NG", cur = String(s.supCurrency || d.supCurrency || "NGN").toUpperCase();
  const links = PAY_COUNTRIES[c] ? [s.linkPaypal] : [s.linkStripe, s.linkPaypal, s.linkCashapp, s.linkKofi];
  return (!!PAY_COUNTRIES[c] && cur === "NGN" && !!LV.payout.connected) || links.some(u => String(u || "").trim());
};

// Saving: every change is saved to the server as a draft (fans don't see it until Publish)
let saveT = 0, saving = Promise.resolve();
window.LIVE_SAVE = () => { clearTimeout(saveT); saveT = setTimeout(flush, 900); };
function flush(){
  clearTimeout(saveT);
  const draft = liveSite(D());
  saving = saving.then(() => LV.api("/api/page", { method: "PUT", body: { draft } }))
    .then(() => { LV.base = draft; })
    .catch(e => toast(e.message || "Couldn't save your change. Check your connection."));
  return saving;
}
addEventListener("beforeunload", () => { if (saveT) flush(); });

async function livePublish(){
  try {
    await flush();
    const r = await LV.api("/api/page/publish", { method: "POST" });
    state.live = true; renderStatus();
    toast(r.paused ? "Saved. Fans will see it as soon as you pay." : "Published. Fans can see it now.");
    tidyBioMedia().catch(() => {});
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

// The bank account: Paystack checks the name as they type. Nothing is connected until they tap "Save donations".
verifyAcct = function(){
  clearTimeout(verifyT);
  const d = D(), n = (d.payNumber || "").replace(/\D/g, "");
  d.payName = ""; renderPay();
  if ((d.payCountry || "NG") !== "NG" || !d.payBank || n.length !== 10) return;
  const code = bankCode(d.payBank);
  if (!code){ $("#acctName").innerHTML = `<span class="small">We can't check this bank right now. Please try again later.</span>`; return; }
  $("#bankNote")?.remove();
  verifyT = setTimeout(async () => {
    try {
      const r = await LV.api("/api/payout/check", { method: "POST", body: { bankCode: code, accountNumber: n } });
      if (D().payNumber.replace(/\D/g, "") !== n) return; // they kept typing
      d.payName = r.accountName; renderPay();
    } catch (e) { $("#acctName").innerHTML = `<span class="small">${esc(e.message)}</span>`; }
  }, 700);
};
// "Save donations": connects the bank to Paystack (or only changes Daily/Weekly), then the page uses the saved details
paySaveServer = async d => {
  if (!usesPaystack()) return;
  const n = (d.payNumber || "").replace(/\D/g, ""), sched = "weekly";
  const sameBank = LV.payout.connected && /^\*+\d{4}$/.test(d.payNumber || "");
  if (sameBank && sched === LV.payout.schedule) return;
  const p = sameBank
    ? await LV.api("/api/payout", { method: "POST", body: { schedule: sched } })
    : await LV.api("/api/payout", { method: "POST", body: { bankCode: bankCode(d.payBank), bankName: d.payBank, accountNumber: n, schedule: sched } });
  $("#bankNote")?.remove();
  if (p.pending){
    // Changing a bank that's already connected: it only happens once they tap the link in their email.
    // Until then the dashboard keeps showing the bank their money goes to now.
    const cur = LV.payout;
    Object.assign(d, { payBank: cur.bank, payName: cur.accountName, payNumber: "******" + cur.last4 });
    renderPay(); if ($("#f-acct")) $("#f-acct").value = d.payNumber; if ($("#f-bank")) $("#f-bank").value = cur.bank;
    const note = document.createElement("p"); note.id = "bankNote"; note.className = "small"; note.style.marginTop = "10px";
    note.textContent = `Check your email (${p.sentTo}). To move your payouts to ${p.accountName}'s account, tap Confirm the change in the email we just sent. Until then, payouts still go to the account ending ${cur.last4}.`;
    $("#acctName").after(note);
    return { pending: true };
  }
  LV.payout = p; d.payName = p.accountName || d.payName; d.payNumber = "******" + (p.last4 || n.slice(-4));
  $("#f-acct").value = d.payNumber; queuePreview(true);
};

// Booking requests: "Mark as replied" is saved on the server too
document.addEventListener("click", e => {
  const db = e.target.closest('[data-hist="booking"] [data-hist-done]'); if (!db) return;
  const r = HIST.booking.find(x => x.id === db.dataset.histDone); if (!r) return;
  LV.api("/api/bookings/status", { method: "POST", body: { id: r.bid, status: "Replied" } }).catch(() => {});
});

// The bio photo fills the whole screen, so uploads are kept at up to 2048 pixels (was 1400 and stored inside the page's
// text, which looked soft on laptops: Joshua, 17 Dec). It goes to photo storage like posters do; the cut-out matches it.
PHOTO_MAX = 2048; const PHOTO_Q = 0.9;
savePhoto = async c => { toast("Uploading your photo…"); const url = await LV.upload(c, { quality: PHOTO_Q }); bioUp(url); return url; };
// Bio photos and cut-outs that were replaced are deleted from photo storage once a Publish no longer uses them,
// so changing photo many times doesn't fill the free storage (the page fans see keeps its photo until Publish).
const bioUp = url => { const d = D(); if (/^\/media\//.test(url || "")) d.bioMedia = [...(d.bioMedia || []), url].slice(-40); };
async function tidyBioMedia(){
  const d = D(), list = d.bioMedia || []; if (!list.length) return;
  const skip = (k, v) => k === "bioMedia" ? undefined : v; // the list itself doesn't count as using a photo
  const used = JSON.stringify(liveSite(d), skip) + JSON.stringify(state.published || {}, skip);
  const gone = list.filter(u => !used.includes(u));
  for (const u of gone) { try { await LV.api("/api/photos?key=" + encodeURIComponent(u.slice(7)), { method: "DELETE" }); } catch (e) { return; } }
  d.bioMedia = list.filter(u => !gone.includes(u)); save();
}
// The bio photo: "Use the original photo" goes back to the one from Spotify, not the sample
if (D().origPhoto === undefined) D().origPhoto = LV.base?.bio?.photo || "";
// An artist with no photo yet (no Spotify, or Spotify had none) sees an empty box and "Add a photo", never the sample photo (15 Dec)
const NO_PHOTO = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
renderPhoto = function(){
  const src = D().photo || D().origPhoto || "", t = $("#photoThumb");
  t.src = src || NO_PHOTO; t.classList.toggle("none", !src); t.alt = src ? "Your bio photo" : "No photo yet";
  $('label[for="photoIn"]').textContent = src ? "Change photo" : "Add a photo";
  $("#photoAdj").hidden = !src;
  $("#photoReset").hidden = !D().photo || D().photo === D().origPhoto;
  $("#photoReset").textContent = D().origPhoto ? "Use the original photo" : "Remove this photo";
};
$("#photoReset").addEventListener("click", () => { D().photo = D().origPhoto || ""; renderPhoto(); changed(); });

// Their real web address
const shortUrl = () => String(LV.pageUrl || "").replace(/^https?:\/\//, "");
{ const _s = renderSummaries; renderSummaries = function(){ _s(); $("#addr").textContent = shortUrl(); }; }
{ const _s = renderSettings; renderSettings = function(){ _s(); $("#stSub").textContent = shortUrl(); }; }
// Change your page address (18 Dec): the real name check and change. The old address forwards for 90 days (worker/moved.js).
pnAddr = shortUrl;
pnParts = () => { const u = shortUrl(), m = u.match(/^(.*\/p\/)([^/]+)$/); if (m) return { pre: m[1], slug: m[2], suf: "" }; const i = u.indexOf("."); return { pre: "", slug: u.slice(0, i), suf: u.slice(i) }; };
pnCheck = async s => {
  if (LV.moved && LV.moved.slug === s) return { ok: true };   // going back to their own old address
  const r = await (await fetch(`/api/name?name=${encodeURIComponent(s)}`)).json();
  if (r.available) return { ok: true };
  return r.reserved ? { ok: false, text: "That word is kept for the site. Try another." } : { ok: false, suggest: r.suggest || "" };
};
pnSave = async s => {
  const r = await LV.api("/api/page-name", { method: "POST", body: { name: s } });
  Object.assign(LV, { slug: r.slug, pageUrl: r.pageUrl, liveUrl: r.liveUrl || r.pageUrl, moved: r.moved || null });
  return r;
};
pnMoved = () => LV.moved;
{ const _s = renderSettings; renderSettings = function(){ _s(); pnShowMoved(); }; }
{ const _s = renderSetup; renderSetup = function(){ _s(); $("#setupReset")?.remove(); }; }
// View my page (16 Dec): opens their real page in a new tab (their own domain once it's connected)
myPageUrl = () => LV.liveUrl || LV.pageUrl || "/";
{ const _v = viewNote; viewNote = () => LV.me?.locked ? (LV.me.heldByUs ? "Your page is paused while we check something, so your link shows \u201ccoming back soon\u201d for now." : "Your page is paused, so your link shows \u201ccoming back soon\u201d until you pay.") : _v(); }
renderMyPage();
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
  const hasCut = d => d.cutout && d.cutoutFor === d.photo;
  // a cut-out made before 15 Dec has no face box yet: find the face once (no new upload), so the page can frame the photo
  const needsCut = d => d.photo && !(hasCut(d) && d.faceFor === d.photo) && !tried.has(d.photo);
  async function makeCut(){
    const d = D(); if (busy || !needsCut(d)) return;
    busy = true; const photo = d.photo; tried.add(photo);
    try {
      if (!hasCut(d)) toast("Getting your photo ready so ABOUT ME can sit behind you. The first time can take a minute.");
      const img = new Image(); img.crossOrigin = "anonymous"; img.src = /^https?:/.test(photo) && !photo.startsWith(location.origin) ? "/api/img?u=" + encodeURIComponent(photo) : photo; await img.decode();
      const { makeCutout } = await import("/assets/cutout/cut.js");
      const { canvas, share, face } = await makeCutout(img);
      if (hasCut(D()) && D().photo === photo) { if (face) { D().face = face; D().faceFor = photo; changed(); } return; }
      // nobody found, or the "person" is the whole picture (a logo or artwork): keep the plain photo
      if (share < 0.04 || share > 0.92) { toast("We couldn't find a person in this photo, so ABOUT ME sits at the top. A clear photo of you puts it behind you."); return; }
      let c = canvas; const max = PHOTO_MAX, k = Math.min(1, max / Math.max(c.width, c.height));
      if (k < 1) { const s = document.createElement("canvas"); s.width = Math.round(c.width * k); s.height = Math.round(c.height * k); s.getContext("2d").drawImage(c, 0, 0, s.width, s.height); c = s; }
      const url = await LV.upload(c, { alpha: true, quality: PHOTO_Q }); bioUp(url);
      if (D().photo !== photo) return; // they changed photo meanwhile; the new one gets its own
      D().cutout = url; D().cutoutFor = photo; D().face = face; D().faceFor = face ? photo : ""; changed();
      toast("Your photo is ready: ABOUT ME now sits behind you. Publish to show fans.");
    } catch (e) { console.warn("cut-out skipped:", e && e.message); toast("Your photo couldn't be prepared just now (" + ((e && e.message) || "unknown problem").slice(0, 80) + "). Refresh the page to try again."); }
    finally { busy = false; setTimeout(makeCut, 0); }
  }
  const _changed = changed; changed = function(){ _changed(); if (needsCut(D())) setTimeout(makeCut, 1200); };
  setTimeout(makeCut, 2500);
}

/* ---------- Bug sweep (2 Dec): every button now does something real, or says plainly what happens ---------- */
// One click handler that runs before the prototype's own, for buttons whose prototype action was only a pretend.
const LIVE_CLICK = [];
const onLive = (sel, fn) => LIVE_CLICK.push([sel, fn]);
document.addEventListener("click", e => {
  for (const [sel, fn] of LIVE_CLICK) { const el = e.target.closest(sel); if (el) { e.preventDefault(); e.stopImmediatePropagation(); fn(el, e); return; } }
}, true);
const goTo = nav => document.querySelector(`.sr-it[data-nav="${nav}"]`)?.click();
const askSupport = (topic, message) => LV.api("/api/support", { method: "POST", body: { topic, message } });

// Settings > password: really changes it (it used to only say "Password saved")
// Artists who signed in from the "Payment successful" screen have no password yet: it's on their to-do list.
if (!LV.me.viewAs) D().hasPassword = !LV.me.needsPassword;
// the site owner: the crown "Owner" button in the side menu opens the owner's dashboard (/owner)
if (LV.me.owner) document.querySelectorAll(".sr-owner").forEach(a => { a.hidden = false; });

// The owner editing as an artist (Joshua, 17 Dec 2026; /dashboard?as=<id>, see worker/owner.js): a pink bar says
// so on every screen, the crown row says "Back to owner", and bank/donation settings and the password are view-only.
if (LV.me.viewAs) {
  const who = LV.me.viewAs.name || D().name || "this artist", back = "/owner?artist=" + encodeURIComponent(LV.me.viewAs.id);
  const css = document.createElement("style");
  css.textContent = `.owner-bar{position:absolute;left:0;right:0;top:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px max(16px,env(safe-area-inset-right,0px)) 8px max(16px,env(safe-area-inset-left,0px));background:var(--acc);color:var(--accink);font:500 13px/1.3 var(--f)}
.owner-bar b{font-weight:800}
.owner-bar a{flex:none;display:inline-flex;align-items:center;min-height:36px;padding:0 14px;border-radius:99px;background:var(--accink);color:var(--ink);font:800 9.5px/1 var(--f);letter-spacing:.16em;text-transform:uppercase;text-decoration:none}
body.as-owner .main{padding-top:52px}
body.as-owner #stPwBtn,body.as-owner #stPwForm{display:none!important}
.payout-lock{margin:0 0 12px;padding:12px 14px;border-radius:12px;background:var(--tint,rgba(0,0,0,.05));font-size:13.5px}
@media (max-height:520px){.owner-bar{padding-block:5px}body.as-owner .main{padding-top:40px}}`;
  document.head.appendChild(css);
  document.body.classList.add("as-owner");
  const lab = document.querySelector(".top .who .label"); if (lab) lab.textContent = "Owner view";
  const bar = document.createElement("div"); bar.className = "owner-bar"; bar.setAttribute("role", "status");
  bar.innerHTML = `<span>You're editing <b></b> as the owner. Every change is recorded.</span><a>Back to owner</a>`;
  bar.querySelector("b").textContent = who + (/s$/i.test(who) ? "'" : "'s") + " page";
  bar.querySelector("a").href = back;
  document.querySelector(".top")?.appendChild(bar);
  document.querySelectorAll(".sr-owner").forEach(a => { a.hidden = false; a.href = back; a.title = "Back to owner"; const c = a.querySelector(".sr-cap"); if (c) c.textContent = "Back to owner"; });
  const pay = document.getElementById("g-payouts");
  if (pay) {
    const n = document.createElement("p"); n.className = "payout-lock";
    n.textContent = `Bank and donation settings are view-only in owner view. Only ${who.split(" ")[0]} can change them.`;
    pay.querySelector(".inner")?.prepend(n);
    const inner = pay.querySelector(".inner"), lock = () => inner.querySelectorAll("input, select, textarea, button").forEach(el => { if (!el.disabled) el.disabled = true; });
    lock(); new MutationObserver(lock).observe(inner, { childList: true, subtree: true });
  }
}
onLive('[data-nav-x="settings:pw"]', () => {
  goTo("settings:");
  $("#stPwBtn").click();
  setTimeout(() => { $("#stPwForm").scrollIntoView({ block: "center", behavior: "smooth" }); $("#f-pw1").focus(); }, 150);
});
onLive("#stPwSave", async () => {
  const a = $("#f-pw1").value, b = $("#f-pw2").value, err = $("#stPwErr");
  err.hidden = false;
  if (a.length < 8){ err.textContent = "Use at least 8 characters."; return; }
  if (a !== b){ err.textContent = "The two passwords don't match."; return; }
  err.textContent = "Saving…";
  try {
    await LV.changePassword(a); err.hidden = true; $("#f-pw1").value = $("#f-pw2").value = ""; $("#stPwForm").hidden = true;
    const first = !D().hasPassword; D().hasPassword = true; LV.me.needsPassword = false; renderSettings();
    toast(first ? "Password saved. Sign in with your email and this password next time." : "Password changed. Use the new one next time you sign in.");
  }
  catch (x) { err.textContent = x.message || "That didn't save. Please try again."; }
});
// Settings > email: we change it for them (the login and the account must change together)
onLive("#stEmailSend", async () => {
  const v = $("#f-newEmail").value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)){ toast("That email doesn't look right."); return; }
  try {
    await askSupport("Change my login email", `Please change my login email from ${LV.me.email} to ${v}.`);
    $("#stEmailForm").hidden = true; $("#stEmailSent").hidden = false;
    $("#stEmailSent").textContent = `Got it. We'll change your login email to ${v} and confirm by email, usually within a day. Until then, keep signing in with ${LV.me.email}.`;
  } catch (x) { toast(x.message); }
});
// Plan: switching takes them to Paystack for the new plan (the old one stops by itself once that's paid)
onLive("#stPlanSeg button", b => {
  if (b.dataset.v === LV.me.plan) return;
  toast("Opening the payment page for your new plan…");
  location.href = `/join?plan=${b.dataset.v}&currency=${LV.me.currency || ""}&email=${encodeURIComponent(LV.me.email)}&renew=1`;
});
const openManage = async () => {
  try { toast("Opening Paystack…"); const r = await LV.api("/api/billing/card", { method: "POST" }); location.href = r.url; }
  catch (x) { toast(x.message || "Couldn't open Paystack. Please try again."); }
};
onLive('#st-plan [data-toast*="change your card"]', () => openManage());
onLive('#st-plan [data-toast*="receipts"]', () => toast("Paystack emails you a receipt after every payment. Search your inbox for \"Paystack\"."));
// Delete my page and account (18 Dec 2026, worker/erase.js): really deletes, straight away, once they type DELETE.
// It used to fill in a help message for the owner to do by hand.
document.body.insertAdjacentHTML("beforeend", `<style>#delCard .btn.bad{background:var(--bad);border-color:var(--bad);color:#fff}#delCard .btn:disabled{opacity:.45;cursor:not-allowed}#delCard .row{flex-wrap:wrap;gap:10px}#delCard input{text-transform:uppercase}</style><div class="shipdlg" id="delDlg" role="dialog" aria-modal="true" aria-labelledby="delH" hidden><div class="shipcard" id="delCard"></div></div>`);
const delCard = $("#delCard"), delDlg = $("#delDlg");
const delX = `<button class="ship-x" type="button" data-del-x aria-label="Close">&times;</button>`;
const delN = (n, one, many) => `${n} ${n === 1 ? one : many}`;
async function delOpen() {
  if (LV.me.viewAs) { toast("Only the artist can delete their own page. Use Delete page on the owner page instead."); return; }
  delDlg.hidden = false;
  delCard.innerHTML = `${delX}<h2 class="ship-h" id="delH">Delete your page?</h2><p class="small">Checking…</p>`;
  let w;
  try { w = await LV.api("/api/account/delete"); }
  catch (x) { delCard.innerHTML = `${delX}<h2 class="ship-h" id="delH">Delete your page?</h2><p class="small ship-err">${esc(x.message || "Something went wrong. Please try again.")}</p><div class="row"><button class="btn line" type="button" data-del-x>Close</button></div>`; return; }
  if (w.orders || w.reports) {
    delCard.innerHTML = `${delX}<h2 class="ship-h" id="delH">Finish your orders first</h2>
      <p class="small">${w.orders ? `Fans have paid for ${delN(w.orders, "order", "orders")} you haven't sent yet. ` : ""}${w.reports ? `${delN(w.reports, "problem report isn't", "problem reports aren't")} sorted yet.` : ""}</p>
      <p class="small">The money is already with you, so send or refund these first. Then you can delete your page.</p>
      <div class="row"><button class="btn" type="button" data-del-orders>Open my orders</button><button class="btn line" type="button" data-del-x>Close</button></div>`;
    return;
  }
  if (w.disputes || w.recent || w.held) {
    delCard.innerHTML = `${delX}<h2 class="ship-h" id="delH">You can't delete just yet</h2>
      <p class="small">${w.disputes ? "A fan's bank is checking one of your payments, so we have to keep your account until that's settled." : w.held ? "Some donations are waiting for your first-payout check. Once that's done, you can delete." : `A fan paid you in the last 120 days. Their bank can still ask for that money back, so you can delete 120 days after your last paid order or donation.`}</p>
      <p class="small">You can still pause your plan in Settings so you aren't charged again. Questions? Use Help.</p>
      <div class="row"><button class="btn line" type="button" data-del-x>Close</button></div>`;
    return;
  }
  delCard.innerHTML = `${delX}<h2 class="ship-h" id="delH">Delete your page?</h2>
    <p class="small">This deletes your page, photos, songs, mailing list and login for good. We keep a record of payments and orders, because the law and fans' banks need it. Fans who open your link will see nothing. <b>This can't be undone.</b></p>
    ${w.plan ? `<p class="small">Your plan stops too, so you won't be charged again.</p>` : ""}
    <div class="field"><label for="delType">Type DELETE to confirm</label><input id="delType" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="DELETE"></div>
    <p class="small ship-err" id="delErr" hidden></p>
    <div class="row"><button class="btn bad" type="button" id="delYes" disabled>Delete my page</button><button class="btn line" type="button" data-del-x>Keep my page</button></div>`;
}
delDlg.addEventListener("input", e => { if (e.target.id === "delType") $("#delYes").disabled = e.target.value.trim().toUpperCase() !== "DELETE"; });
delDlg.addEventListener("click", async e => {
  if (e.target === delDlg || e.target.closest("[data-del-x]")) { delDlg.hidden = true; return; }
  if (e.target.closest("[data-del-orders]")) { delDlg.hidden = true; goTo("page:g-merch"); return; }
  const yes = e.target.closest("#delYes"); if (!yes || yes.disabled) return;
  yes.disabled = true; yes.textContent = "Deleting…"; $("#delErr").hidden = true;
  // from here other calls may find the login gone: they mustn't send the artist to the log-in page
  LV.leavingNow(true);
  try {
    await LV.api("/api/account/delete", { method: "POST", body: { confirm: "DELETE" } });
    // straight to a plain "deleted" page (it also forgets the login on this browser): the dashboard can't stay open
    location.replace("/deleted");
  } catch (x) {
    LV.leavingNow(false);
    yes.disabled = false; yes.textContent = "Delete my page";
    $("#delErr").textContent = x.message === "waiting" ? "Fans are waiting on orders. Close this and open it again to see which." : (x.message || "Something went wrong. Please try again.");
    $("#delErr").hidden = false;
  }
});
// the owner's own account can't be deleted, so the button doesn't show for it
if (LV.me.owner && !LV.me.viewAs) $$('[data-toast*="deletes your page"]').forEach(b => { b.hidden = true; });
onLive('[data-toast*="deletes your page"]', () => delOpen());
// Help: the message really goes to our support inbox (it used to open the email app, or nothing on a laptop)
onLive("#hpSend", async () => {
  const msg = $("#f-hpMsg").value.trim(); $("#hpErr").hidden = !!msg; if (!msg) return;
  $("#hpSend").disabled = true;
  try { await askSupport($("#f-hpTopic").value, msg); $("#f-hpMsg").value = ""; $("#hpSent").hidden = false; $("#hpSent").textContent = `Thanks. Your message is with our support team. We'll reply to ${LV.me.email}, usually within a day.`; }
  catch (x) { toast(x.message); }
  $("#hpSend").disabled = false;
});
// Your songs: the server reads the pasted link and finds the same song on the other apps (worker/songs.js)
// Apple Music turns our server away (too many requests from Cloudflare's shared addresses, seen live 15 Dec), so the
// Apple Music link is looked up here, from the artist's own browser, the same way fans' browsers find Apple previews.
const appleNorm = t => String(t || "").toLowerCase().replace(/\(.*?\)|\[.*?\]/g, "").replace(/[^a-z0-9]/g, "");
const appleAsk = url => new Promise(res => {
  const cb = "dashAp" + Math.random().toString(36).slice(2), sc = document.createElement("script");
  const done = v => { if (!window[cb]) return; delete window[cb]; sc.remove(); res(v); };
  window[cb] = d => done(d); sc.onerror = () => done(null); setTimeout(() => done(null), 9000);
  sc.src = url + "&callback=" + cb; document.head.append(sc);
});
const appleFind = async (artist, title) => {
  const a = appleNorm(artist), t = appleNorm(title);
  for (const cc of ["us", "ng"]) {
    const d = await appleAsk(`https://itunes.apple.com/search?term=${encodeURIComponent(artist + " " + title)}&entity=song&limit=25&country=${cc}`);
    const songs = (d?.results || []).filter(x => x.trackViewUrl && appleNorm(x.artistName).includes(a));
    const hit = songs.find(x => appleNorm(x.trackName) === t) || songs.find(x => t.length >= 4 && (appleNorm(x.trackName).startsWith(t) || t.startsWith(appleNorm(x.trackName))));
    if (hit) return { url: hit.trackViewUrl.replace(/[?&]uo=\d+/, ""), cover: String(hit.artworkUrl100 || "").replace(/\/\d+x\d+bb\./, "/600x600bb.") };
  }
  return null;
};
// a pasted Apple Music link the server couldn't read: ask Apple from here for the song's name
const appleTitle = async link => {
  const m = String(link).match(/music\.apple\.com\/([a-z]{2})\/.*?(?:[?&]i=(\d+)|\/(\d+)(?:[?#]|$))/);
  if (!m) return "";
  const d = await appleAsk(`https://itunes.apple.com/lookup?id=${m[2] || m[3]}&country=${m[1]}`);
  const r = d?.results?.[0];
  return r ? String(r.trackName || r.collectionName || "").replace(/\s+-\s+(Single|EP)$/i, "") : "";
};
lookUpSong = async (link, title) => {
  const ask = t => LV.api("/api/page/song", { method: "POST", body: { link, title: t, artist: D().name, apple: D().artistPage || "" } }).catch(x => ({ error: x.message, needTitle: /type the song title/i.test(x.message || "") }));
  let r = await ask(title);
  if (r.needTitle && !title && /music\.apple\.com/.test(link)) { const t = await appleTitle(link); if (t) r = await ask(t); }
  if (r.song && !r.song.links.some(l => l[0] === "Apple Music")) {
    const am = await appleFind(r.song.artist || D().name, r.song.title);
    if (am) {
      const order = ["Spotify", "Apple Music", "YouTube Music", "YouTube", "Audiomack", "Boomplay", "Deezer", "Tidal", "Amazon Music", "SoundCloud"];
      r.song.links = [...r.song.links, ["Apple Music", am.url]].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
      if (!r.song.cover) r.song.cover = am.cover;
    }
  }
  return r;
};
// Payouts: the dashboard and Paystack agree on Daily or Weekly (the screen showed Weekly while Paystack was set to Daily)
D().payoutSchedule = "weekly"; // stored setting stays weekly (what we ask Paystack for); Paystack still pays splits the next working day, and the dashboard says so
// Donations set up before the Save button existed count as saved (so their page keeps its Support buttons)
if (!D().supSaved && !payNeed()) D().supSaved = paySnap();
renderPaySave();

// Filling in a section switches it on, like adding a tour date already did (it used to stay hidden from fans)
{
  const AUTO = { "#f-rt": "release", "#f-rp": "release", "#f-be": "booking", "#f-lpaypal": "support", "#f-lpaypal2": "support", "#f-lstripe": "support", "#f-lcash": "support", "#f-lkofi": "support" };
  const NAMES = { release:"New release", booking:"Bookings", support:"Support me" };
  const turnOn = k => {
    const d = D(); d.autoOn = d.autoOn || {};
    if (d.sections[k] || d.autoOn[k]) return; // only once, so switching it off again sticks
    d.autoOn[k] = true; d.sections = { ...d.sections, [k]: true }; renderSwitches(); changed();
    toast(`${NAMES[k]} is now switched on, so fans will see it once you publish.`);
  };
  document.addEventListener("input", e => { for (const [sel, k] of Object.entries(AUTO)) if (e.target.matches(sel) && e.target.value.trim()) setTimeout(() => turnOn(k), 0); });
  const _v = verifyAcct; verifyAcct = function(){ if (!D().payoutSchedule) D().payoutSchedule = "weekly"; return _v(); };
  $("#paySave").addEventListener("click", () => { let n = 0; const w = () => { if (payState() === "saved") turnOn("support"); else if (++n < 30) setTimeout(w, 500); }; setTimeout(w, 300); });
}

// Settings: real plan prices on the switch, and no "Google" sign-in (there isn't one)
{ const _s = renderSettings; renderSettings = function(){ _s();
  if (LV.plans) $$("#stPlanSeg button").forEach(b => { const p = LV.plans[b.dataset.v]; if (p) b.textContent = `${p[0]} ${p[1].replace(/ a (month|year)$/, "")}`; });
  $$("#stPlanSeg button").forEach(b => b.classList.toggle("on", b.dataset.v === LV.me.plan));
  // private beta testers (15 Dec): nothing to switch or cancel until the beta ends
  if (LV.me.beta) for (const id of ["#stPlanSeg", "#stCancel"]) if ($(id)) $(id).style.display = "none";
  $("#stPwState").textContent = D().hasPassword ? "Set. Forgot it? Tap \"Forgot your password?\" on the sign-in page." : "Not set yet. Choose one so you can sign in on any phone or laptop.";
}; renderSettings(); }

/* ---------- Colours from the artist's own photo (Joshua, 2 Dec) ----------
   Every page used to start with colours picked from Hannah's photo. Now the dashboard reads the artist's own
   bio photo and makes a matching theme ("From your photo" in Look) plus a deep shade for the bio band.
   New artists start on it; it follows them when they change photo, until they pick another theme.
   The page itself still checks every text colour for contrast, so words stay readable. */
const hsl = (h, s, l) => { s /= 100; l /= 100; const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))); return "#" + [f(0), f(8), f(4)].map(v => v.toString(16).padStart(2, "0")).join(""); };
/** Reads a photo and returns { theme: {background,text,main,accent}, tone } or null if it can't be read. */
function photoPalette(src){
  return new Promise(res => {
    if (!src) return res(null);
    const img = new Image(); img.crossOrigin = "anonymous";
    img.onerror = () => res(null);
    img.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = c.height = 48;
        const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, 48, 48);
        const px = x.getImageData(0, 0, 48, 48).data, bins = Array.from({ length: 24 }, () => ({ w: 0, s: 0, n: 0, sx: 0, sy: 0 }));
        for (let i = 0; i < px.length; i += 4){
          const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
          if (d < .04 || l < .08 || l > .94) continue; // greys, near-black and near-white say nothing about colour
          const s = d / (1 - Math.abs(2 * l - 1));
          let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360;
          const w = s * (1 - Math.abs(l - .5)), k = bins[Math.floor(h / 15)];
          k.w += w; k.s += s; k.n++; k.sx += Math.cos(h * Math.PI / 180) * w; k.sy += Math.sin(h * Math.PI / 180) * w;
        }
        const ranked = bins.map((k, i) => ({ ...k, i, h: (Math.atan2(k.sy, k.sx) * 180 / Math.PI + 360) % 360, sat: k.n ? k.s / k.n : 0 })).filter(k => k.n > 8).sort((a, b) => b.w - a.w);
        if (!ranked.length) return res({ theme: { background:"#f2efea", text:"#1c1a18", main:"#1c1a18", accent:"#8a8178" }, tone: "#1c1b1a" }); // a black-and-white photo
        const top = ranked[0], h = Math.round(top.h), s = Math.round(Math.min(100, top.sat * 100));
        // accent (the floating music icon, dates, highlights): a lighter, warmer shade of the photo's main colour,
        // so a brown theme gets a caramel icon. (Joshua, 10 Dec: a second colour picked from the photo, like a blue
        // shirt, looked wrong next to brown buttons.)
        const ah = h, as = Math.round(Math.min(100, top.sat * 100));
        res({
          theme: { background: hsl(h, Math.min(s, 40) * .6, 94), text: hsl(h, Math.min(s, 45), 12), main: hsl(h, Math.max(25, Math.min(s, 55)), 24), accent: hsl(ah, Math.max(35, Math.min(as, 70)), 52) },
          tone: hsl(h, Math.min(Math.max(s, 15), 40), 11),
        });
      } catch (e) { res(null); } // a photo from another site that doesn't allow reading
    };
    img.src = src;
  });
}
PRESETS.photo = { name:"From your photo", ...(D().photoTheme || PRESETS.classic) };
{ const _t = toSite; toSite = function(d){ const o = _t(d);
  if (d.theme === "photo" && d.photoTheme) o.theme = { ...d.photoTheme };
  if (d.bioTone) o.bio.tone = d.bioTone;
  if (d.face && d.faceFor && d.faceFor === o.bio.photo && o.bio.cutout) o.bio.face = d.face; // where the face is, so every screen frames the photo around it
  return o; }; }
let toned = D().tonedFrom; const PHOTO_V = 2;
async function matchPhoto(first){
  const d = D(), src = d.photo || d.origPhoto || "";
  if (!src || (src === toned && d.photoV === PHOTO_V)) return; // PHOTO_V: re-read photos coloured by an older version
  toned = src;
  const p = await photoPalette(src); if (!p) return;
  d.tonedFrom = src; d.photoV = PHOTO_V; d.photoTheme = p.theme; d.bioTone = p.tone; PRESETS.photo = { name:"From your photo", ...p.theme };
  if (first || d.theme === "photo") { d.theme = "photo"; d.custom = { ...p.theme }; } // "Your own colours" starts from the photo too
  renderThemes(); if (d.theme === "photo") { changed(); queuePreview(true); } else save();
}
// New artists (their page was just built from Spotify, nothing edited yet) start on their photo's colours
matchPhoto(!LV.base?.dash && (!D().theme || D().theme === "classic"));
{ const _p = renderPhoto; renderPhoto = function(){ _p(); matchPhoto(false); }; }

let fillOrders = () => {};
/* ---------- Merch orders (3 Dec): real orders from fans, "Mark as sent", proof and "sorted" saved on the server ---------- */
{
  const day = t => (t ? String(t).slice(0, 10) : "");
  let net = new Map();
  const addOrder = o => {
    const STATE = { requested: "request", accepted: "await", declined: "declined", cancelled: "cancelled", expired: "expired" };
    const r = { id: o.id, who: o.name || "A fan", email: o.email || "", item: o.item, opt: o.delivery?.pickup ? "Pickup" : "", qty: 1, amt: o.total / 100, net: net.get(o.reference),
      addr: o.delivery?.pickup ? `Picking it up from you · ${o.phone || ""}` : `${o.address || ""} · ${o.phone || ""}`, when: String(o.paidAt || o.createdAt || "").slice(0, 16), status: o.sentAt ? "Sent" : "To send" };
    // pay after the artist accepts (17 Dec): orders not paid yet
    if (STATE[o.status]) Object.assign(r, { state: STATE[o.status], plan: o.plan || "", acceptedAt: String(o.acceptedAt || "").slice(0, 16), why: o.closed?.why || "", when: String(o.createdAt || "").slice(0, 16) });
    // how they said they'd send it on Accept: Mark as sent starts on that (paid orders too)
    r.plan = o.plan || "";
    // the way the fan asked for at checkout (18 Dec): Accept starts on it
    r.driverPays = !!o.delivery?.driverPays;
    r.want = o.delivery?.way && o.delivery.way !== "pickup" ? o.delivery.way : "";
    r.phone = o.phone || ""; r.payUrl = o.payUrl || "";
    // the delivery price: added by the artist on Accept ("each"), or their fixed price (18 Dec)
    Object.assign(r, { sub: (o.subtotal || 0) / 100, each: !!o.delivery?.each && o.status === "requested", pickup: !!o.delivery?.pickup,
      fee: o.delivery?.each && o.status === "requested" ? undefined : (o.deliveryFee || 0) / 100 });
    if (o.note) r.addr += ` · Note: "${o.note}"`;
    // the delivery day (18 Dec) and late orders: the fan can cancel and get their money back
    r.whenTxt = o.whenText || ""; r.whenDel = o.delivery?.when || null; r.late = !!o.late; r.lateAsked = !!(o.report?.late && !o.report.sorted); r.refunded = !!(o.report?.late && o.report.sorted); r.saidPaid = !!o.saidPaid;
    const rep = o.report && !o.report.sorted && !o.report.late && !o.report.artistSorted ? { why: o.report.why, msg: o.report.msg, at: day(o.report.at) } : null;
    SHIP_SAMPLE[o.id] = { ship: o.ship ? { ...o.ship, at: o.ship.at || day(o.sentAt) } : undefined, got: day(o.gotAt) || undefined, problem: rep || undefined };
    if (o.report?.proof) { D().proof = D().proof || {}; D().proof[o.id] = { at: day(o.report.proof.at), what: [o.report.proof.tracking ? `Tracking number ${o.report.proof.tracking}` : "", o.report.proof.photo ? "a photo" : "", o.report.proof.note ? "a note" : ""].filter(Boolean).join(", ").replace(/^./, c => c.toUpperCase()) }; }
    const days = 2; // Paystack pays split payments the next working day
    if (o.paidAt && Date.now() - new Date(o.paidAt).getTime() > (LV.store?.weekly ? 7 : days) * 864e5) PAID_OUT.add(o.id);
    HIST.order.push(r);
  };
  fillOrders = () => {
    net = new Map(LV.earnings.filter(e => e.kind === "order").map(e => [e.reference, e.net / 100]));
    HIST.order.length = 0;
    Object.keys(SHIP_SAMPLE).forEach(k => delete SHIP_SAMPLE[k]);
    LV.orders.forEach(addOrder);
  };
  fillOrders();
  // "Mark as sent": saved on the order, and the fan is emailed the details the first time
  onLive("#shipSave", async () => {
    const v = id => $(id).value.trim(), r = HIST.order.find(x => x.id === shipId); if (!r) return;
    if (shipHow === "rider" && (!v("#shipRider") || !v("#shipPhone"))){ $("#shipErr").textContent = "Add the rider's name and phone so your fan can reach them."; $("#shipErr").hidden = false; return; }
    if (shipHow === "bolt" && (!v("#shipDriver") || !v("#shipPlate") || !v("#shipDriverPhone"))){ $("#shipErr").textContent = "Add the driver's name, car and plate, and phone."; $("#shipErr").hidden = false; return; }
    if (shipHow === "pickup" && !v("#shipNote")){ $("#shipErr").textContent = "Add where and when to collect it."; $("#shipErr").hidden = false; return; }
    if (shipHow === "courier" && !v("#shipCourier")){ $("#shipErr").textContent = $("#shipCourierPick")?.value === "Other" ? "Add the courier's name." : "Choose the courier you used."; $("#shipErr").hidden = false; return; }
    const was = shipOf(r), btn = $("#shipSave"); btn.disabled = true;
    try {
      // the photo at the door is shrunk on the phone, then uploaded
      let photo = "";
      const pf = $("#shipPhoto")?.files?.[0];
      if (pf) { toast("Uploading your photo…"); const img = new Image(); img.src = URL.createObjectURL(pf); await img.decode();
        const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); photo = await LV.upload(c); }
      const res = await LV.api("/api/orders/ship", { method: "POST", body: { id: r.id, method: shipHow, photo, courier: v("#shipCourier"), tracking: v("#shipTrack"), link: v("#shipLink"), riderName: v("#shipRider"), riderPhone: v("#shipPhone"), note: v("#shipNote"),
        trip: v("#shipTrip"), driver: v("#shipDriver"), plate: v("#shipPlate"), driverPhone: v("#shipDriverPhone"), fare: v("#shipFare") } });
      SHIP_SAMPLE[r.id] = { ...(SHIP_SAMPLE[r.id] || {}), ship: res.order.ship }; r.status = "Sent";
      closeShip(); renderEarn(); renderBadges();
      toast(was ? "Delivery details updated." : `Marked as sent. ${String(r.who).split(" ")[0]} has been emailed the details.`);
    } catch (x) { toast(x.message || "That didn't save. Please try again."); }
    btn.disabled = false;
  });
  // accept, decline and "I've been paid" go to the server; the fan is emailed from there
  const fresh = res => { const i = LV.orders.findIndex(x => x.id === res.order.id); if (i >= 0) LV.orders[i] = res.order; else LV.orders.unshift(res.order); fillOrders(); };
  ordAccept = async (r, plan, fee, payLink) => fresh(await LV.api("/api/orders/accept", { method: "POST", body: { id: r.id, plan, fee, ...ordWhenBody(r, plan), ...(payLink && { payLink }), ...(ordChangeWhy(r, plan) && { changeWhy: ordChangeWhy(r, plan) }) } }));
  // pickup: "Mark as collected", with the handover photo shrunk on the phone and uploaded
  collectFn = async (r, file) => {
    let photo = "";
    if (file) { toast("Uploading your photo…"); const img = new Image(); img.src = URL.createObjectURL(file); await img.decode();
      const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); photo = await LV.upload(c); }
    const res = await LV.api("/api/orders/collected", { method: "POST", body: { id: r.id, photo } });
    SHIP_SAMPLE[r.id] = { ...(SHIP_SAMPLE[r.id] || {}), ship: res.order.ship };
  };
  // the one-time store check form
  storeApply = async b => { const res = await LV.api("/api/orders/store", { method: "POST", body: b }); D().storeStatus = res.store || "waiting"; D().storeReason = "";
    // (Joshua, 19 Dec) a saved product counts, so sending also publishes the page: we check the real page, and fans see the products once approved
    try { state.published = clone(state.draft); save(); await flush(); await LV.api("/api/page/publish", { method: "POST" }); state.live = true; renderStatus(); } catch (e) {} };
  ordDeclineFn = async (r, why) => fresh(await LV.api("/api/orders/decline", { method: "POST", body: { id: r.id, why } }));
  ordPaidFn = async r => fresh(await LV.api("/api/orders/paid", { method: "POST", body: { id: r.id } }));
  // is the store checked yet, and are merch payouts frozen by an open problem?
  saveWays = async w => (await LV.api("/api/orders/ways", { method: "POST", body: { ways: w } })).ways;
  LV.api("/api/orders/store").then(st => { LV.store = st; D().storeWays = st.apply?.ways?.length ? st.apply.ways : null; if (st.apply?.ways?.length) renderDelivery(); D().storeRecord = st.record || null; D().storeStatus = st.store || "new"; D().storeReason = st.reason || ""; D().merchFrozen = !!st.frozen;
    // turned down: their answers are kept, so they only change what's wrong
    if (st.apply && st.store === "rejected") Object.assign(SF, { name: st.apply.name || "", phone: st.apply.phone || "", city: st.apply.city || "", ways: st.apply.ways || [] });
    renderPay(); }).catch(() => {});
  lateDoneFn = async r => { await LV.api("/api/orders/answer", { method: "POST", body: { id: r.id, sorted: true, refunded: true } }); r.lateAsked = false; r.refunded = true;
    const o = LV.orders.find(x => x.id === r.id); if (o?.report) o.report.sorted = true; };
  onLive("[data-sorted]", async b => {
    try { await LV.api("/api/orders/answer", { method: "POST", body: { id: b.dataset.sorted, sorted: true } }); delete SHIP_SAMPLE[b.dataset.sorted].problem; renderEarn(); renderBadges(); toast("Thanks. We'll check with your fan, then your merch payouts start again."); }
    catch (x) { toast(x.message); }
  });
  onLive("[data-pf-send]", async b => {
    const f = b.closest(".proof-form"), tr = f.querySelector('[data-pf="track"]').value.trim(), file = f.querySelector('[data-pf="photo"]').files[0], note = f.querySelector('[data-pf="note"]').value.trim();
    if (!tr && !file){ f.querySelector(".proof-err").hidden = false; return; }
    b.disabled = true;
    try {
      let photo = "";
      if (file) { toast("Uploading your photo…"); const img = new Image(); img.src = URL.createObjectURL(file); await img.decode();
        const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); photo = await LV.upload(c); }
      await LV.api("/api/orders/answer", { method: "POST", body: { id: b.dataset.pfSend, tracking: tr, photo, note } });
      const d = D(); d.proof = d.proof || {}; d.proof[b.dataset.pfSend] = { at: new Date().toISOString().slice(0, 10), what: [tr ? `Tracking number ${tr}` : "", photo ? "a photo" : "", note ? "a note" : ""].filter(Boolean).join(", ").replace(/^./, c => c.toUpperCase()) };
      renderEarn(); toast("Proof sent. We'll look at both sides and decide within 2 working days.");
    } catch (x) { toast(x.message || "That didn't send. Please try again."); b.disabled = false; }
  });
}


/* ---------- Cancel my plan (5 Dec): right here in Settings, after asking first ---------- */
{
  const longDate = t => (t ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "");
  const box = $("#stCancelled");
  const setMe = me => { if (!me) return; LV.me = me; D().planCancelled = !!me.endsAtPeriodEnd; state.published.planCancelled = D().planCancelled; renderSettings(); };
  const ask = () => {
    const until = longDate(LV.me.paidUntil);
    box.hidden = false;
    box.innerHTML = `<span class="mx-sure" style="margin:4px 0 0"><span>Cancel your plan? You won't be charged again.${until ? ` Your page stays live until <b>${esc(until)}</b>, then fans see "coming back soon".` : ""} Your page and fans stay saved.</span><button class="btn sm bad" type="button" id="stCancelYes">Cancel my plan</button><button class="btn line sm" type="button" id="stCancelNo">Keep my plan</button></span>`;
  };
  onLive("#stCancel", async b => {
    if (!LV.me.endsAtPeriodEnd) { ask(); return; }
    // already cancelled: start it again (same date, same card) or pay again if it has run out
    b.disabled = true;
    try {
      const r = await LV.api("/api/billing/restart", { method: "POST" });
      if (r.url) { toast("Opening the payment page…"); location.href = r.url; return; }
      setMe(r.me); box.hidden = false; box.textContent = "Your plan is back on. It renews as normal and nothing changes on your page.";
      toast("Your plan is back on.");
    } catch (x) { toast(x.message || "That didn't work. Please try again."); }
    b.disabled = false;
  });
  onLive("#stCancelNo", () => { box.hidden = true; box.textContent = ""; });
  onLive("#stCancelYes", async b => {
    b.disabled = true; b.textContent = "Cancelling…";
    try {
      const r = await LV.api("/api/billing/cancel", { method: "POST" });
      setMe(r.me);
      const until = longDate(LV.me.paidUntil);
      box.hidden = false; box.textContent = `Your plan is cancelled and you won't be charged again.${until ? ` Your page stays live until ${until}.` : ""} Changed your mind? Tap Restart my plan.`;
      toast("Plan cancelled. We've emailed you to confirm.");
    } catch (x) { b.disabled = false; b.textContent = "Cancel my plan"; toast(x.message || "That didn't work. Please try again."); }
  });
  { const _s = renderSettings; renderSettings = function(){ _s(); $("#stCancel").textContent = LV.me.endsAtPeriodEnd ? "Restart my plan" : "Cancel my plan"; }; renderSettings(); }
}

/* ---------- Alerts (5 Dec): the bell and red numbers, from real donations, orders, bookings, registrations and new fans ---------- */
// Everything newer than the last time they looked is "new". A first visit counts the last 7 days as new.
ACT_KIND.reg = { nav: "page:g-shows", label: "Registrations", icon: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="m9 15 2 2 4-4"/>' };
{
  const ms = t => { const v = new Date(t).getTime(); return isNaN(v) ? 0 : v; };
  const agoOf = t => {
    const s = (Date.now() - ms(t)) / 1000;
    if (s < 90) return "Just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) { const h = Math.round(s / 3600); return `${h} hr${h === 1 ? "" : "s"} ago`; }
    if (s < 2 * 86400) return "Yesterday";
    if (s < 7 * 86400) return `${Math.floor(s / 86400)} days ago`;
    return new Date(ms(t)).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  };
  const evName = id => ((D().events || []).find(x => x.id === id) || {}).name || "your event";
  if (D().actSeenAt === undefined) D().actSeenAt = new Date(Date.now() - 7 * 864e5).toISOString();
  const buildAlerts = () => {
    const A = [];
    LV.earnings.filter(e => e.kind === "donation").forEach(e => A.push({ id: "m" + e.reference, kind: "money", who: e.fan || "A fan", amt: e.amount / 100, note: "", at: e.paidAt }));
    LV.orders.forEach(o => {
      if (o.status === "requested") A.push({ id: "q" + o.id, kind: "order", req: true, who: o.name || "A fan", item: o.item, opt: o.delivery?.pickup ? "Pickup" : "", amt: o.total / 100, at: o.createdAt });
      if (o.paidAt) A.push({ id: "o" + o.id, kind: "order", who: o.name || "A fan", item: o.item, opt: o.delivery?.pickup ? "Pickup" : "", amt: o.total / 100, at: o.paidAt });
      if (o.gotAt) A.push({ id: "g" + o.id, kind: "order", got: true, who: o.name || "A fan", item: o.item, opt: "", amt: 0, at: o.gotAt });
      if (o.report && !o.report.sorted) A.push({ id: "p" + o.id, kind: "problem", who: o.name || "A fan", item: o.item, note: o.report.why || "A problem", at: o.report.at || o.paidAt });
    });
    LV.bookings.forEach(b => b.kind === "Registration"
      ? A.push({ id: "r" + b.id, kind: "reg", who: b.name, event: evName(b.venue), at: b.when })
      : A.push({ id: "b" + b.id, kind: "booking", who: b.name, note: [b.kind, /^\d{4}-\d\d-\d\d$/.test(b.date || "") ? new Date(b.date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long" }) : b.date, b.venue].filter(Boolean).join(", "), at: b.when }));
    LV.fans.forEach(f => A.push({ id: "f" + f.email, kind: "join", who: f.email, at: f.joined }));
    A.sort((a, b) => ms(b.at) - ms(a.at));
    ACT_SAMPLE.length = 0;
    A.slice(0, 150).forEach(a => ACT_SAMPLE.push({ ...a, ago: agoOf(a.at) }));
  };
  actNew = kind => ACT_SAMPLE.filter(a => (!kind || a.kind === kind) && ms(a.at) > ms(D().actSeenAt) && !actSeen().includes(a.id));
  markSeen = function(kind){
    const d = D();
    if (!kind) { d.actSeenAt = new Date().toISOString(); d.actSeen = []; }
    else { const s = actSeen(); ACT_SAMPLE.forEach(a => { if (a.kind === kind && !s.includes(a.id)) s.push(a.id); }); d.actSeen = s.filter(id => { const a = ACT_SAMPLE.find(x => x.id === id); return a && ms(a.at) > ms(d.actSeenAt); }); }
    saveOnly(); renderBadges();
  };
  { const _l = actLine; actLine = function(a){
    if (a.kind === "reg") return [`<b>${esc(a.who)}</b> registered for ${esc(a.event)}`, "Free event"];
    return _l(a);
  }; }
  // "Received this week": only the last 7 days, and only real money
  { const _r = renderActivity; renderActivity = function(){ _r(); if (!D()) return;
    ACT_SAMPLE.forEach(a => { a.ago = agoOf(a.at); });
    const wk = Date.now() - 7 * 864e5, cur = D().supCurrency || "NGN";
    const got = ACT_SAMPLE.filter(a => (a.kind === "money" || (a.kind === "order" && !a.got)) && ms(a.at) > wk).reduce((s, a) => s + a.amt, 0);
    $("#actStats").innerHTML = `<div class="stat"><b>${moneyIn(cur, got)}</b><small>Received in the last 7 days</small></div><div class="stat"><b>${actNew().length}</b><small>New since you last looked</small></div>`;
  }; }
  buildAlerts(); renderBadges();

  // New things arrive while the dashboard is open: check every 90 seconds (only while it's on screen)
  let busy = false;
  async function refresh(){
    if (busy || document.hidden) return; busy = true;
    try {
      const before = new Set(ACT_SAMPLE.map(a => a.id));
      const safe = p => p.catch(() => null);
      const [fans, earn, book, ords] = await Promise.all([safe(LV.api("/api/fans")), safe(LV.api("/api/earnings")), safe(LV.api("/api/bookings")), safe(LV.api("/api/orders"))]);
      if (fans) LV.fans = fans.fans || []; if (earn) LV.earnings = earn.earnings || []; if (book) LV.bookings = book.bookings || []; if (ords) LV.orders = ords.orders || [];
      fillLists(); fillOrders(); buildAlerts(); renderBadges();
      const fresh = ACT_SAMPLE.filter(a => !before.has(a.id) && actNew().includes(a));
      if (fresh.length) {
        const [t] = actLine(fresh[0]);
        toast((fresh.length > 1 ? `${fresh.length} new alerts. ` : "New: ") + t.replace(/<[^>]+>/g, ""));
        const on = $('.screen:not([hidden])')?.dataset.screen;
        if (on === "activity") renderActivity();
        if (on === "fans") renderFans();
        if (on === "earnings" && !$("#shipDlg:not([hidden])") && !document.activeElement?.closest?.("#earnList, #ordSheet")) renderEarn();
      }
    } catch (e) { /* offline for a moment: try again next time */ }
    busy = false;
  }
  setInterval(refresh, 90000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
}

/* ---------- Your own domain (5 Dec): search, pay and get it right here (worker/domains.js) ----------
   Until Joshua switches buying on in Cloudflare, and for .com.ng names and domains they already own,
   we take a request and do it by hand. */
{
  const DM = { on: !!LV.domain?.enabled, mine: LV.domain?.domain || null, results: [] };
  const fmt = (cur, minor) => moneyIn(cur, Math.round(minor) / 100);
  const longDate = t => (t ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "");
  const ask = async (want, own) => {
    const v = String(want || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) { toast("Type a domain like hannahaboh.com"); return null; }
    await askSupport(own ? "Connect my own domain" : "Buy a domain for me", own ? `Please connect my domain ${v} to my page.` : `I'd like the domain ${v} for my page. Please check it and tell me the price.`);
    return v;
  };
  // "Use one I own": still done by us by hand for now
  const hint = $('.dm-pane[data-dm="own"] .hint'); if (hint) hint.textContent = "Type the domain you own. Connecting it isn't automatic yet: we'll email you the steps for your domain company, usually within 2 working days.";
  onLive("#stDomainBtn", async () => { try { const v = await ask($("#f-domain").value, true); if (v) { D().customDomain = v; saveOnly(); $("#stSteps").hidden = false; $("#stSteps").innerHTML = `<p class="small">Thanks. We've got your request to connect <b>${esc(v)}</b>. We'll email you the two settings to add at your domain company, usually within 2 working days. Your free address keeps working the whole time.</p>`; } } catch (x) { toast(x.message); } });

  const pane = $('.dm-pane[data-dm="new"]');
  const intro = pane?.querySelector(":scope > p.small");
  if (!DM.on) {
    // not switched on yet: the search becomes "tell us the name you'd like"
    if (pane) [...pane.children].forEach(el => { el.hidden = true; el.style.display = "none"; });
    if (pane) pane.insertAdjacentHTML("afterbegin", `<p class="small">Buying a domain here is coming soon (about ₦38,000 a year for a .com, or ₦12,000 for .com.ng, paid separately from your plan). Want one now? Type the name you'd like and we'll check it and email you.</p>
      <div class="dm-search"><input id="dmWant" type="text" autocomplete="off" placeholder="${esc((D().name || "yourname").toLowerCase().replace(/[^a-z0-9]+/g, ""))}.com" aria-label="Domain you'd like"><button class="btn sm" type="button" id="dmAsk">Ask for it</button></div><p class="note-line" id="dmAsked" hidden></p>`);
    onLive("#dmAsk", async () => { try { const v = await ask($("#dmWant").value, false); if (v) { $("#dmAsked").hidden = false; $("#dmAsked").textContent = `Thanks. We'll check ${v} and email you, usually within a day. Nothing is charged until you say yes.`; } } catch (x) { toast(x.message); } });
  } else {
    if (intro) intro.textContent = "Search for a name. You pay once a year with Paystack, then we buy it and set it up for you. Nothing technical to do.";
    dmSearch = async function(){
      const q = $("#dmQ").value.trim(); $("#dmBuy").hidden = true;
      if (!q) { $("#dmRes").innerHTML = `<p class="small">Type the name you want, for example your artist name.</p>`; return; }
      $("#dmRes").innerHTML = `<p class="small">Checking…</p>`;
      try {
        const r = await LV.api(`/api/domains/search?q=${encodeURIComponent(q)}`);
        DM.results = r.results || [];
        $("#dmRes").innerHTML = DM.results.map(x => x.ask
          ? `<div class="dm-row"><span><b>${esc(x.domain)}</b><small>About ${fmt(x.currency, x.price)} a year · we get this one for you by hand</small></span><button class="btn line sm" type="button" data-dm-ask="${esc(x.domain)}">Ask for it</button></div>`
          : `<div class="dm-row${x.free ? "" : " taken"}"><span><b>${esc(x.domain)}</b><small>${x.free ? `${fmt(x.currency, x.price)} a year + ${fmt(x.currency, x.fee)} Paystack fee` : "Taken"}</small></span>${x.free ? `<button class="btn line sm" type="button" data-dm-pick="${esc(x.domain)}">Get it</button>` : ""}</div>`).join("")
          || `<p class="small">Nothing found. Try another name.</p>`;
      } catch (x) { $("#dmRes").innerHTML = `<p class="small">${esc(x.message || "The search didn't work. Please try again.")}</p>`; }
    };
    onLive("#dmGo", () => dmSearch());
    onLive("[data-dm-ask]", async b => { try { const v = await ask(b.dataset.dmAsk, false); if (v) { b.replaceWith(Object.assign(document.createElement("small"), { textContent: "Asked. We'll email you." })); toast(`Thanks. We'll check ${v} and email you, usually within a day.`); } } catch (x) { toast(x.message); } });
    onLive("[data-dm-pick]", b => {
      const x = DM.results.find(r => r.domain === b.dataset.dmPick); if (!x) return;
      dmPick = [x.domain];
      $("#dmBuy").hidden = false;
      $("#dmBuy").innerHTML = `<span class="lab">You're getting</span><b class="dm-name">${esc(x.domain)}</b>
        <ul class="small"><li>${fmt(x.currency, x.price)} a year + ${fmt(x.currency, x.fee)} Paystack fee = <b>${fmt(x.currency, x.amount)}</b>. Billed separately from your page plan.</li><li>It renews by itself each year on the card you pay with. You can switch that off any time.</li><li>We set it up for you. Your free address keeps working too.</li></ul>
        <div class="row"><button class="btn" type="button" id="dmPay">Pay ${fmt(x.currency, x.amount)}</button><button class="btn line" type="button" id="dmCancel">Cancel</button></div>
        <span class="hint">Paid securely with Paystack. If we can't get the name for you, you get all your money back.</span>`;
      $("#dmBuy").scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    onLive("#dmPay", async b => {
      b.disabled = true; b.textContent = "Opening Paystack…";
      try { const r = await LV.api("/api/domains/buy", { method: "POST", body: { domain: dmPick[0] } }); await flush(); location.href = r.url; }
      catch (x) { b.disabled = false; b.textContent = "Try again"; toast(x.message || "That didn't work. Please try again."); }
    });
  }

  // What they have: the real status, renewal switch and "Pay now" if a renewal failed
  const sync = () => {
    const m = DM.mine, d = D();
    const has = m && !["failed", "pending", "ended"].includes(m.status);
    d.boughtDomain = has ? m.domain : ""; d.boughtLive = has && m.status === "live";
    d.boughtPrice = has ? fmt(m.currency, m.amount) : ""; d.boughtAt = has ? String(m.paidAt || "").slice(0, 10) : "";
  };
  onLive("[data-dm-renew]", async b => {
    const on = b.dataset.dmRenew === "on";
    if (!on && !b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Tap again to switch off renewal"; return; }
    b.disabled = true;
    try { const r = await LV.api("/api/domains/renew", { method: "POST", body: { on } }); DM.mine = r.domain; sync(); renderDomain(); toast(on ? "Renewal is back on." : `Renewal switched off. ${DM.mine.domain} stops working after ${longDate(DM.mine.expiresAt)}.`); }
    catch (x) { b.disabled = false; toast(x.message); }
  });
  onLive("[data-dm-paynow]", async b => { b.disabled = true; try { const r = await LV.api("/api/domains/pay-renewal", { method: "POST" }); location.href = r.url; } catch (x) { b.disabled = false; toast(x.message); } });
  { const _rd = renderDomain; renderDomain = function(){ sync(); _rd();
    const m = DM.mine; if (!m || !$("#dmLive")) return;
    const el = $("#dmLive"), working = ["buying", "registering", "connecting"].includes(m.status);
    if (m.status === "failed") { el.hidden = false; el.innerHTML = `<span class="lab">Your own domain</span><p class="small">We couldn't get <b>${esc(m.domain)}</b>, so we've refunded your payment in full. Search again below to pick another name.</p>`; return; }
    if (!working && m.status !== "live") return;
    el.hidden = false;
    el.innerHTML = `<span class="lab">Your own domain</span><div class="st-now"><b>${esc(m.domain)}</b><span class="chip ok">${m.status === "live" ? "Live" : "Setting up"}</span></div>`
      + (working ? `<span class="hint">Paid, thank you. We're buying it and pointing it at your page. This usually takes a few minutes; we'll email you when it's ready.</span>`
        : `<span class="hint">Fans can visit <a href="https://${esc(m.domain)}" target="_blank" rel="noopener">${esc(m.domain)}</a>. Your free address still works too. ${m.renew ? `Renews on ${longDate(m.expiresAt)} for ${fmt(m.currency, m.amount)}.` : `Renewal is off, so it stops working after ${longDate(m.expiresAt)}.`}</span>`
          + (m.renewFailed && m.renew ? `<p class="note-line">Your card was declined for next year's payment. <button class="link" type="button" data-dm-paynow>Pay now</button> to keep ${esc(m.domain)}.</p>` : "")
          + `<div class="row"><button class="link small" type="button" data-dm-renew="${m.renew ? "off" : "on"}">${m.renew ? "Switch off yearly renewal" : "Switch renewal back on"}</button></div>`);
    // a domain at a time: hide "Get a new domain" while they have one
    const tabs = $("#dmTabs")?.closest(".field"); if (tabs) tabs.hidden = true;
    $$(".dm-pane").forEach(p => { p.hidden = true; });
  }; }
  // while it's being set up, check every 20 seconds
  let poll = 0;
  const watch = () => {
    clearTimeout(poll);
    if (!DM.mine || !["buying", "registering", "connecting"].includes(DM.mine.status)) return;
    poll = setTimeout(async () => { try { const r = await LV.api("/api/domains"); const was = DM.mine.status; DM.mine = r.domain; renderDomain(); renderBill(); renderDomainTip(); if (was !== "live" && DM.mine?.status === "live") toast(`${DM.mine.domain} is live!`); } catch (e) {} watch(); }, 20000);
  };
  // back from Paystack
  if (LV.domainReturn) {
    setTimeout(() => { go("settings", "st-domain"); $("#st-domain")?.scrollIntoView({ behavior: "smooth", block: "start" }); }, 300);
    toast(DM.mine && DM.mine.status !== "failed" ? (DM.mine.status === "live" ? `${DM.mine.domain} is live!` : `Paid, thank you. We're setting up ${DM.mine.domain} now.`) : "We're checking your payment. This page updates by itself.");
  }
  sync(); renderDomain(); watch();
}


/* ---------- First payout check (Joshua, 19 Dec): tell new artists why donations haven't reached their bank yet ---------- */
if (LV.me?.payoutCheck) {
  const msg = "Your first payout is waiting for a one-time safety check that this page is really yours. Your money is safe with Paystack. Once approved (usually within 2 working days), it's paid to your bank, and all future donations go to you automatically.";
  for (const id of ["paySchedHint", "paySchedHint2"]) {
    const card = document.getElementById(id)?.closest(".card") || document.getElementById(id)?.parentElement;
    if (card && !card.querySelector(".pay-check")) { const p = document.createElement("p"); p.className = "note-line pay-check"; p.style.cssText = "margin:10px 0 0;font-weight:600"; p.textContent = msg; card.appendChild(p); }
  }
}

/* ---------- Page paused or payment due (Joshua, 14 Dec): the dashboard stays open, with a clear way to pay ---------- */
{
  const me = LV.me, paused = !!me.locked, due = me.status === "past_due";
  if (paused || due) {
    const price = LV.planTotal || "", payUrl = me.payUrl;
    const longDate = t => (t ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long" }) : "");
    const held = paused && me.heldByUs;
    const WHY = { reports: "problem reports or a payment dispute", fraud: "payments that may have used stolen cards", fake: "that this page really belongs to the artist it shows", content: "something on your page that may break our Terms", copyright: "a copyright complaint", other: "something on your account" };
    const title = held ? "We've paused your page" : paused ? (me.freeEnded ? "Your free month has ended" : "Your page is paused") : "Your payment didn't go through";
    const text = held
      ? `We're checking ${esc(WHY[held.why] || WHY.other)}. Fans see "coming back soon" for now. Nothing is deleted, and your dashboard still works. We emailed you the details: to appeal, reply to that email with your proof within 14 days.`
      : paused
      ? `Fans see "coming back soon" on your page. Pay ${esc(price)} to bring it back straight away. You can keep using your dashboard, and everything you change is saved.`
      : `Your page stays live until ${esc(longDate(me.graceUntil))}. Pay ${esc(price)} now to keep it up.`;
    const st = document.createElement("style");
    st.textContent = `.paycard{border:2px solid var(--ink);display:grid;gap:10px}
.paycard h2{margin:0;font:900 clamp(22px,4vw,30px)/1.05 inherit;text-transform:uppercase;letter-spacing:-.02em}
.paycard p{margin:0;font-size:15px;line-height:1.5}.paycard .btn{justify-self:start}
.paybar{position:sticky;top:0;z-index:30;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 14px;padding:10px 14px;border-radius:14px;background:var(--ink);color:var(--bg);font-size:14px;font-weight:600}
.paybar a{background:var(--bg);color:var(--ink);border-radius:99px;padding:8px 14px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;text-decoration:none;white-space:nowrap}
body[data-tab="home"] .paybar{display:none}`;
    document.head.appendChild(st);
    const card = document.createElement("div");
    card.className = "card fade paycard"; card.id = "payCard";
    card.innerHTML = `<span class="label">${paused ? "Your page is paused" : "Payment needed"}</span><h2>${esc(title)}</h2><p>${text}</p>${held ? `<a class="btn" href="/terms#appeals" target="_blank" rel="noopener">How appeals work</a>` : `<a class="btn" href="${esc(payUrl)}">Pay ${esc(price)}</a>`}`;
    const home = document.querySelector('[data-screen="home"] .head');
    if (home) home.after(card);
    const bar = document.createElement("div");
    bar.className = "paybar"; bar.id = "payBar";
    bar.innerHTML = held ? `<span>We've paused your page while we check something. Fans see “coming back soon”.</span><a href="/terms#appeals" target="_blank" rel="noopener">Appeal</a>`
      : `<span>${paused ? "Your page is paused. Fans see “coming back soon”." : `Payment needed by ${esc(longDate(me.graceUntil))}.`}</span><a href="${esc(payUrl)}">Pay ${esc(price)}</a>`;
    document.querySelector("main.main")?.prepend(bar);
    if (paused) {
      const _rs = renderStatus;
      renderStatus = function(){ _rs(); const l = $("#liveLabel"); if (l) l.innerHTML = `<span class="dot" style="background:#c2410c"></span>${held ? "Paused while we check" : "Paused until you pay"}`; };
      renderStatus();
    }
  }
}
