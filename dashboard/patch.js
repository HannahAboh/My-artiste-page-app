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
LV.bookings.filter(b => b.kind !== "Registration").forEach(b => HIST.booking.push({ id: "bk" + b.id, bid: b.id, who: b.name, email: b.email, event: b.kind, date: b.date || "", place: b.venue || "", budget: "", msg: b.message, when: String(b.when).slice(0, 16), status: b.status }));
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
      toast("Getting your photo ready so ABOUT ME can sit behind you. The first time can take a minute.");
      const img = new Image(); img.crossOrigin = "anonymous"; img.src = /^https?:/.test(photo) && !photo.startsWith(location.origin) ? "/api/img?u=" + encodeURIComponent(photo) : photo; await img.decode();
      const { makeCutout } = await import("/assets/cutout/cut.js");
      const { canvas, share } = await makeCutout(img);
      // nobody found, or the "person" is the whole picture (a logo or artwork): keep the plain photo
      if (share < 0.04 || share > 0.92) { toast("We couldn't find a person in this photo, so ABOUT ME sits at the top. A clear photo of you puts it behind you."); return; }
      let c = canvas; const max = 1600, k = Math.min(1, max / Math.max(c.width, c.height));
      if (k < 1) { const s = document.createElement("canvas"); s.width = Math.round(c.width * k); s.height = Math.round(c.height * k); s.getContext("2d").drawImage(c, 0, 0, s.width, s.height); c = s; }
      const url = await LV.upload(c, { alpha: true });
      if (D().photo !== photo) return; // they changed photo meanwhile; the new one gets its own
      D().cutout = url; D().cutoutFor = photo; changed();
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
D().hasPassword = true;
onLive("#stPwSave", async () => {
  const a = $("#f-pw1").value, b = $("#f-pw2").value, err = $("#stPwErr");
  err.hidden = false;
  if (a.length < 8){ err.textContent = "Use at least 8 characters."; return; }
  if (a !== b){ err.textContent = "The two passwords don't match."; return; }
  err.textContent = "Saving…";
  try { await LV.changePassword(a); err.hidden = true; $("#f-pw1").value = $("#f-pw2").value = ""; $("#stPwForm").hidden = true; toast("Password changed. Use the new one next time you sign in."); }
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
onLive("#stCancel", () => {
  if (LV.me.endsAtPeriodEnd || LV.me.status !== "active") { location.href = LV.me.payUrl; return; }
  $("#stCancelled").hidden = false;
  $("#stCancelled").textContent = "On the next page (Paystack), tap Cancel subscription. Your page stays live until the end of the time you've paid for.";
  setTimeout(openManage, 1500);
});
onLive('[data-toast*="deletes your page"]', () => {
  goTo("help:"); $("#f-hpMsg").value = "Please delete my page and account.";
  toast("Send this message and we'll delete everything within 2 working days.");
});
// Help: the message really goes to our support inbox (it used to open the email app, or nothing on a laptop)
onLive("#hpSend", async () => {
  const msg = $("#f-hpMsg").value.trim(); $("#hpErr").hidden = !!msg; if (!msg) return;
  $("#hpSend").disabled = true;
  try { await askSupport($("#f-hpTopic").value, msg); $("#f-hpMsg").value = ""; $("#hpSent").hidden = false; $("#hpSent").textContent = `Thanks. Your message is with our support team. We'll reply to ${LV.me.email}, usually within a day.`; }
  catch (x) { toast(x.message); }
  $("#hpSend").disabled = false;
});
// Music links: "Update songs from Spotify" really fetches the newest releases
onLive('[data-toast*="pulls your newest releases"]', async b => {
  b.disabled = true; toast("Checking Spotify for new releases…");
  try { await flush(); const r = await LV.api("/api/page/spotify", { method: "POST" }); LV.base = r.draft; queuePreview(true); toast(r.count ? `Done. ${r.count} release${r.count === 1 ? "" : "s"} from Spotify are in your page draft.` : "Spotify has no releases for you yet."); }
  catch (x) { toast(x.message); }
  b.disabled = false;
});

// Your own domain: not automatic yet (it needs the main domain bought first), so we take the request and do it by hand.
{
  const pane = $('.dm-pane[data-dm="new"]');
  // the prototype's pretend search stays in the page (its code still reads it) but hidden
  if (pane) [...pane.children].forEach(el => { el.hidden = true; el.style.display = "none"; });
  if (pane) pane.insertAdjacentHTML("afterbegin", `<p class="small">Buying a domain here is coming soon (about ₦12,000 a year for .com.ng, or $25 for .com, renewed separately from your plan). Want one now? Type the name you'd like and we'll check it and email you.</p>
    <div class="dm-search"><input id="dmWant" type="text" autocomplete="off" placeholder="${esc((D().name || "yourname").toLowerCase().replace(/[^a-z0-9]+/g, ""))}.com" aria-label="Domain you'd like"><button class="btn sm" type="button" id="dmAsk">Ask for it</button></div><p class="note-line" id="dmAsked" hidden></p>`);
  const hint = $('.dm-pane[data-dm="own"] .hint'); if (hint) hint.textContent = "Type the domain you own. Connecting it isn't automatic yet: we'll email you the steps for your domain company, usually within 2 working days.";
  const ask = async (want, own) => {
    const v = String(want || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) { toast("Type a domain like hannahaboh.com"); return null; }
    await askSupport(own ? "Connect my own domain" : "Buy a domain for me", own ? `Please connect my domain ${v} to my page.` : `I'd like the domain ${v} for my page. Please check it and tell me the price.`);
    return v;
  };
  onLive("#dmAsk", async () => { try { const v = await ask($("#dmWant").value, false); if (v) { $("#dmAsked").hidden = false; $("#dmAsked").textContent = `Thanks. We'll check ${v} and email you, usually within a day. Nothing is charged until you say yes.`; } } catch (x) { toast(x.message); } });
  onLive("#stDomainBtn", async () => { try { const v = await ask($("#f-domain").value, true); if (v) { D().customDomain = v; saveOnly(); $("#stSteps").hidden = false; $("#stSteps").innerHTML = `<p class="small">Thanks. We've got your request to connect <b>${esc(v)}</b>. We'll email you the two settings to add at your domain company, usually within 2 working days. Your free address keeps working the whole time.</p>`; } } catch (x) { toast(x.message); } });
}

// Payouts: the dashboard and Paystack agree on Daily or Weekly (the screen showed Weekly while Paystack was set to Daily)
if (!D().payoutSchedule) D().payoutSchedule = LV.payout.connected ? (LV.payout.schedule || "daily") : "weekly";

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
  const _v = verifyAcct; verifyAcct = function(){ if (!D().payoutSchedule) D().payoutSchedule = "weekly"; const r = _v(); let n = 0; const w = () => { if (LV.payout.connected) turnOn("support"); else if (++n < 30) setTimeout(w, 500); }; setTimeout(w, 1500); return r; };
}

// Settings: real plan prices on the switch, and no "Google" sign-in (there isn't one)
{ const _s = renderSettings; renderSettings = function(){ _s();
  if (LV.plans) $$("#stPlanSeg button").forEach(b => { const p = LV.plans[b.dataset.v]; if (p) b.textContent = `${p[0]} ${p[1].replace(/ a (month|year)$/, "")}`; });
  $$("#stPlanSeg button").forEach(b => b.classList.toggle("on", b.dataset.v === LV.me.plan));
  $("#stPwState").textContent = "Set. Forgot it? Tap \"Forgot your password?\" on the sign-in page.";
  $("#stCancel").textContent = LV.me.endsAtPeriodEnd ? "Restart my plan" : "Cancel my plan";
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
        // accent: the next strong colour that is clearly a different hue, else a lighter version of the main one
        const far = ranked.find(k => k !== top && Math.min(Math.abs(k.h - top.h), 360 - Math.abs(k.h - top.h)) > 40 && k.w > top.w * .12);
        const ah = Math.round(far ? far.h : top.h), as = Math.round(Math.min(100, (far ? far.sat : top.sat) * 100));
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
  return o; }; }
let toned = D().tonedFrom;
async function matchPhoto(first){
  const d = D(), src = d.photo || d.origPhoto || "";
  if (!src || src === toned) return;
  toned = src;
  const p = await photoPalette(src); if (!p) return;
  d.tonedFrom = src; d.photoTheme = p.theme; d.bioTone = p.tone; PRESETS.photo = { name:"From your photo", ...p.theme };
  if (first || d.theme === "photo") { d.theme = "photo"; d.custom = { ...p.theme }; } // "Your own colours" starts from the photo too
  renderThemes(); changed(); queuePreview(true);
}
// New artists (their page was just built from Spotify, nothing edited yet) start on their photo's colours
matchPhoto(!LV.base?.dash && (!D().theme || D().theme === "classic"));
{ const _p = renderPhoto; renderPhoto = function(){ _p(); matchPhoto(false); }; }

/* ---------- Merch orders (3 Dec): real orders from fans, "Mark as sent", proof and "sorted" saved on the server ---------- */
{
  const day = t => (t ? String(t).slice(0, 10) : "");
  const net = new Map(LV.earnings.filter(e => e.kind === "order").map(e => [e.reference, e.net / 100]));
  HIST.order.length = 0;
  Object.keys(SHIP_SAMPLE).forEach(k => delete SHIP_SAMPLE[k]);
  const addOrder = o => {
    const r = { id: o.id, who: o.name || "A fan", email: o.email || "", item: o.item, opt: o.delivery?.pickup ? "Pickup" : "", qty: 1, amt: o.total / 100, net: net.get(o.reference),
      addr: o.delivery?.pickup ? `Picks it up from you · ${o.phone || ""}` : `${o.address || ""} · ${o.phone || ""}`, when: String(o.paidAt || "").slice(0, 16), status: o.sentAt ? "Sent" : "To send" };
    if (o.note) r.addr += ` · Note: "${o.note}"`;
    const rep = o.report && !o.report.sorted ? { why: o.report.why, msg: o.report.msg, at: day(o.report.at) } : null;
    SHIP_SAMPLE[o.id] = { ship: o.ship ? { ...o.ship, at: o.ship.at || day(o.sentAt) } : undefined, got: day(o.gotAt) || undefined, problem: rep || undefined };
    if (o.report?.proof) { D().proof = D().proof || {}; D().proof[o.id] = { at: day(o.report.proof.at), what: [o.report.proof.tracking ? `Tracking number ${o.report.proof.tracking}` : "", o.report.proof.photo ? "a photo" : "", o.report.proof.note ? "a note" : ""].filter(Boolean).join(", ").replace(/^./, c => c.toUpperCase()) }; }
    const days = (LV.payout.schedule || "daily") === "weekly" ? 7 : 2;
    if (Date.now() - new Date(o.paidAt).getTime() > days * 864e5) PAID_OUT.add(o.id);
    HIST.order.push(r);
  };
  LV.orders.forEach(addOrder);
  // "Mark as sent": saved on the order, and the fan is emailed the details the first time
  onLive("#shipSave", async () => {
    const v = id => $(id).value.trim(), r = HIST.order.find(x => x.id === shipId); if (!r) return;
    if (shipHow === "rider" && (!v("#shipRider") || !v("#shipPhone"))){ $("#shipErr").hidden = false; return; }
    const was = shipOf(r), btn = $("#shipSave"); btn.disabled = true;
    try {
      const res = await LV.api("/api/orders/ship", { method: "POST", body: { id: r.id, method: shipHow, courier: v("#shipCourier"), tracking: v("#shipTrack"), riderName: v("#shipRider"), riderPhone: v("#shipPhone"), note: v("#shipNote") } });
      SHIP_SAMPLE[r.id] = { ...(SHIP_SAMPLE[r.id] || {}), ship: res.order.ship }; r.status = "Sent";
      closeShip(); renderEarn(); renderBadges();
      toast(was ? "Delivery details updated." : `Marked as sent. ${String(r.who).split(" ")[0]} has been emailed the details.`);
    } catch (x) { toast(x.message || "That didn't save. Please try again."); }
    btn.disabled = false;
  });
  onLive("[data-sorted]", async b => {
    try { await LV.api("/api/orders/answer", { method: "POST", body: { id: b.dataset.sorted, sorted: true } }); delete SHIP_SAMPLE[b.dataset.sorted].problem; renderEarn(); renderBadges(); toast("Marked as sorted. Thanks for looking after your fan."); }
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

