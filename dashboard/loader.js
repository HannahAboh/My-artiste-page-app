// Runs first on the live dashboard: checks the artist is signed in, loads their real page, fans,
// earnings and bookings from the server, then starts the dashboard (the prototype's script) with them.
import { api, session, signOut, config, money, changePassword, leavingNow } from "/assets/app.js";

// The owner editing as an artist (17 Dec 2026): /dashboard?as=<artist id> sends X-View-As with every call to our
// server, which checks it's really the owner signed in (worker/index.js viewAs).
const VIEW_AS = new URLSearchParams(location.search).get("as") || "";
if (VIEW_AS) {
  const send = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const u = typeof input === "string" ? input : input.url;
    if (u.startsWith("/api/") || u.startsWith(location.origin + "/api/")) init = { ...init, headers: { ...(init.headers || {}), "X-View-As": VIEW_AS } };
    return send(input, init);
  };
}

const me = await api("/api/me", { signedIn: true }).catch(e => { if (VIEW_AS) location.replace("/owner"); throw e; });
// a paused page (free month over / plan not paid) still opens the dashboard; a "pay to bring it back" card shows instead (Joshua, 14 Dec)
if (!me.onboarded) location.replace(me.viewAs ? `/owner?artist=${encodeURIComponent(me.viewAs.id)}&unfinished=1` : "/start");
else {
  const safe = p => p.catch(() => null);
  const [page, fans, earn, book, conf, ords] = await Promise.all([
    api("/api/page", { signedIn: true }),
    safe(api("/api/fans", { signedIn: true })),
    safe(api("/api/earnings", { signedIn: true })),
    safe(api("/api/bookings", { signedIn: true })),
    safe(config()),
    safe(api("/api/orders", { signedIn: true })),
  ]);
  if (!page.draft) { location.replace(me.viewAs ? `/owner?artist=${encodeURIComponent(me.viewAs.id)}&unfinished=1` : "/start"); throw new Error("no page yet"); }
  const banks = await safe(api("/api/payout/banks", { signedIn: true }));
  // their own domain; coming back from paying for one on Paystack, check the payment straight away
  const q = new URLSearchParams(location.search), back = q.get("domain"), ref = q.get("reference") || q.get("trxref");
  const domain = await safe(back && ref ? api("/api/domains/confirm", { signedIn: true, method: "POST", body: { reference: ref } }) : api("/api/domains", { signedIn: true }));
  if (back) history.replaceState(null, "", location.pathname);

  const merge = function m(t, s) { for (const k in s) { const v = s[k]; if (v && typeof v === "object" && !Array.isArray(v) && t[k] && typeof t[k] === "object" && !Array.isArray(t[k])) m(t[k], v); else t[k] = v; } return t; };
  const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

  // The dashboard keeps its own easy-to-edit copy of the settings (site.dash). The first time, it's made from
  // the page Spotify built at sign-up.
  // where a new artist is: Nigeria (bank payouts) unless their plan is in dollars; then their country, else the US
  const ABROAD = { US: "USD", GB: "GBP", CA: "CAD" };
  const abroad = !!me.currency && me.currency !== "NGN", there = ABROAD[me.country] ? me.country : "US";
  const home = abroad ? { country: there, currency: ABROAD[there] } : { country: "NG", currency: "NGN" };
  function fromSite(s) {
    const so = s.socials || {}, custom = s.theme && typeof s.theme === "object";
    return defined({
      name: s.name || "", descriptor: s.descriptor || "", handle: s.handle || "", headline: s.bio?.headline ?? "ABOUT ME",
      short: s.bio?.short || "", long: (s.bio?.text || []).join("\n\n"), photo: s.bio?.photo || "",
      cutout: s.bio?.cutout || "", cutoutFor: s.bio?.cutout ? s.bio?.photo || "" : "",
      face: s.bio?.face || null, faceFor: s.bio?.face ? s.bio?.photo || "" : "",
      photoX: Number.isFinite(s.bio?.posY) ? (Number.isFinite(s.bio?.posX) ? s.bio.posX : 50) : "", photoY: Number.isFinite(s.bio?.posY) ? s.bio.posY : "", photoYFor: Number.isFinite(s.bio?.posY) ? s.bio?.photo || "" : "",
      spotifyArtist: s.spotifyArtist || "", artistPage: s.artistPage || "", youtube: s.youtube || so.youtube || "",
      videos: (s.songs || []).map(x => x.video?.href).filter(Boolean),
      relType: s.release?.type || "Single", relTitle: s.release?.title || "", relDate: String(s.release?.date || "").slice(0, 10),
      relPresave: s.release?.presave && s.release.presave !== "#" ? s.release.presave : "",
      relCover: s.release?.cover && !/^data:/.test(s.release.cover) ? s.release.cover : "",
      shows: [], events: [], tourName: s.tourName || "", tourFlyer: s.tourFlyer || "", merch: [],
      instagram: so.instagram || "", tiktok: so.tiktok || "", threads: so.threads || "", facebook: so.facebook || "", xlink: so.x || "", linkedin: so.linkedin || "",
      bookEmail: s.contact?.email || "",
      sections: { ...(s.sections || {}) }, theme: custom ? "custom" : s.theme || "classic", custom: custom ? { ...s.theme } : undefined,
      corners: s.corners ?? 16, flyingNote: s.flyingNote !== false, doodles: !!s.doodles, nameStyle: s.nameStyle || "script",
      // artists outside Nigeria start on their own country in Donations (payment links, not a bank), 18 Dec
      payCountry: home.country, supCurrency: s.support?.currency || home.currency, supAmounts: s.support?.amounts?.length ? s.support.amounts : abroad ? [5, 10, 25, 50] : undefined, supIntro: s.support?.intro || "",
      order: Array.isArray(s.order) ? s.order : undefined,
    });
  }
  const dashOf = s => (s && s.dash ? s.dash : s ? fromSite(s) : null);
  const p = page.payout || earn?.payout || { connected: false };
  const extra = d => {
    d.accountEmail = me.email;
    d.plan = me.plan; d.planCancelled = !!me.endsAtPeriodEnd;
    if (p.connected) Object.assign(d, { payCountry: "NG", payBank: p.bank, payName: p.accountName, payNumber: "******" + p.last4, payoutSchedule: p.schedule });
    return d;
  };
  const pc = conf?.plans?.[me.currency || conf?.currency] || conf?.prices;
  const renews = me.paidUntil ? new Date(me.paidUntil).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "";

  window.LIVE = {
    me, slug: page.slug, pageUrl: page.pageUrl, liveUrl: page.liveUrl || page.pageUrl, moved: page.moved || null, payout: p, merge,
    base: page.draft,
    fans: fans?.fans || [], earnings: earn?.earnings || [], bookings: book?.bookings || [], orders: ords?.orders || [],
    banks: banks?.banks || [],
    domain, domainReturn: !!back,
    // what bringing the page back costs, fee included ("Pay ₦5,178")
    planTotal: pc ? money({ amount: pc[me.plan || "monthly"].total, currency: pc[me.plan || "monthly"].currency }) : "",
    // private beta tester (15 Dec): free until the beta ends, nothing to pay yet
    // the site owner's own account: free for good, never charged (Joshua, 18 Dec 2026)
    plans: me.owner && !me.viewAs ? {
      monthly: ["Owner", "Free: your own account", "· never charged"],
      yearly: ["Owner", "Free: your own account", "· never charged"],
    } : me.beta ? {
      monthly: ["Beta", "Free during the beta", "· free until the beta ends"],
      yearly: ["Beta", "Free during the beta", "· free until the beta ends"],
    } : pc ? {
      // free first month (13 Dec): "Free month, then ₦5,000 a month · free until 12 January 2027" (no card, nothing renews by itself)
      monthly: ["Monthly", `${me.freeUntil ? "Free month, then " : ""}${money(pc.monthly)} a month`, renews ? `· ${me.freeUntil ? "free until" : "renews"} ${renews}` : ""],
      yearly: ["Yearly", `${me.freeUntil ? "Free month, then " : ""}${money(pc.yearly)} a year`, renews ? `· ${me.freeUntil ? "free until" : "renews"} ${renews}` : ""],
    } : null,
    api: (path, o = {}) => api(path, { signedIn: true, ...o }),
    signOut, changePassword, leavingNow,
    /** The dashboard's starting state: draft = what they're editing, published = what fans see. */
    state(START, clone) {
      const draft = extra({ ...clone(START), ...dashOf(page.draft) });
      const pub = page.live ? extra({ ...clone(START), ...dashOf(page.live) }) : clone(draft);
      // Your songs (14 Dec): dashboards from before it start from the songs their page already shows, so nothing on the page changes
      const tracksOf = s => s?.dash && Array.isArray(s.dash.tracks) ? s.dash.tracks
        : (s?.discography || []).slice(0, Math.min(5, s?.showSongs || 3)).map((r, i) => ({ ...r, id: "s" + (i + 1), saved: true }));
      draft.tracks = tracksOf(page.draft);
      pub.tracks = page.live ? tracksOf(page.live) : clone(draft.tracks);
      return { signedIn: true, draft, published: pub, live: !!page.live };
    },
    /** Shrinks happen in the dashboard; this sends the photo to our photo storage and returns its address. */
    async upload(canvas, { alpha = false, quality = 0.82 } = {}) {
      const blob = await new Promise(res => canvas.toBlob(res, "image/webp", quality));
      // a cut-out needs its see-through background, which JPEG can't keep, so it falls back to PNG
      const b = blob && blob.type === "image/webp" ? blob : await new Promise(res => canvas.toBlob(res, alpha ? "image/png" : "image/jpeg", quality));
      const s = await session();
      const r = await fetch("/api/photos", { method: "POST", headers: { "Content-Type": b.type, Authorization: `Bearer ${s?.access_token}` }, body: b });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "That photo didn't upload. Please try again.");
      return j.url;
    },
  };

  // start the dashboard
  const main = document.getElementById("dashMain");
  const run = document.createElement("script");
  run.textContent = main.textContent;
  document.body.appendChild(run);
  document.documentElement.classList.add("live-ready");

  // Terms of Service (19 Dec 2026): artists who haven't agreed to the current version see this box once per visit.
  // Before the start date they can tap "Remind me later"; from then on the box stays until they agree.
  // Agreeing is saved on the server with the version, time and device (worker/terms.js). Never shown to the owner viewing as them.
  const T = me.terms;
  if (T && !T.agreed && !me.viewAs) {
    let later = false;
    try { later = !T.mustNow && sessionStorage.getItem("map.termsLater") === T.version; } catch {}
    if (!later) {
      const starts = new Date(T.starts + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
      const d = document.createElement("div");
      d.className = "shipdlg"; d.id = "termsDlg"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true"); d.setAttribute("aria-labelledby", "termsH");
      d.innerHTML = `<div class="shipcard" style="gap:12px">
        <div style="font-size:13px;color:var(--soft);font-weight:600">Please read</div>
        <h2 id="termsH" style="margin:0;font-size:24px;line-height:1.2">We've updated our terms</h2>
        <p style="margin:0">We've written full Terms of Service, in plain words. The main changes:</p>
        <ul style="margin:0;padding-left:20px;display:grid;gap:6px"><li>Store rules for selling merch</li><li>How fan money and chargebacks work</li><li>A one-time safety check before a new artist's first payout</li><li>How to appeal if we ever pause something</li><li>No deleting within 120 days of a fan's payment, and a limit on what we owe</li></ul>
        <p style="margin:0;font-size:14px;color:var(--soft)">${T.mustNow ? "Please agree to keep editing your page. Your plan won't renew until you do." : `They apply to you from ${starts}. Until then, the old terms apply. If you don't agree, you can cancel before then.`}</p>
        <a class="btn line" href="/terms" target="_blank" rel="noopener" style="text-align:center">Read the terms</a>
        <button class="btn" type="button" id="termsOk">I agree to the new terms</button>
        <p id="termsErr" role="alert" style="margin:0;font-size:14px;color:#b3261e" hidden></p>
        ${T.mustNow ? "" : `<button type="button" id="termsLater" style="background:none;border:0;color:var(--soft);font:inherit;font-size:14px;cursor:pointer;padding:6px">Remind me later</button>`}
      </div>`;
      document.body.appendChild(d);
      d.querySelector("#termsOk").addEventListener("click", async e => {
        const b = e.currentTarget, err = d.querySelector("#termsErr");
        b.disabled = true; err.hidden = true;
        try { await api("/api/terms/accept", { signedIn: true, method: "POST", body: { version: T.version } }); d.remove(); }
        catch (x) { err.textContent = x.message || "That didn't save. Please try again."; err.hidden = false; b.disabled = false; }
      });
      d.querySelector("#termsLater")?.addEventListener("click", () => { try { sessionStorage.setItem("map.termsLater", T.version); } catch {} d.remove(); });
    }
  }
}
