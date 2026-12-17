// Share button in the publish bar (pop-up: Copy link / Visit your page) and an empty big word (ABOUT ME) or
// short bio showing nothing on the page (Joshua, 16 Dec 2026). Nigerian + international artist, every screen shape,
// against the pretend services.
import { createRequire } from "node:module";
import { start } from "./e2e-server.mjs";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const w = await start(8853);
w.env.PLAN_CURRENCIES = "NGN,USD"; w.env.FREE_DAYS = "30";
const b = await chromium.launch();
const bad = [];
let n = 0;
const ok = (cond, msg) => { if (!cond) bad.push(msg); };
const block = /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|open\.spotify/;
const ready = p => p.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 20000 });
const side = (wd, ht) => ({ viewport: { width: wd, height: ht }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const sizes = [
  ["iPhone upright", { ...devices["iPhone 13"] }],
  ["iPhone sideways", { ...devices["iPhone 13 landscape"] }],
  ["small Android sideways", side(640, 360)],
  ["iPhone SE", { ...devices["iPhone SE"] }],
  ["small Android upright", side(360, 640)],
  ["iPhone sideways inside an app (short)", side(844, 320)],
  ["tablet upright", { ...devices["iPad (gen 7)"] }],
  ["tablet sideways", { ...devices["iPad (gen 7) landscape"] }],
  ["laptop", { viewport: { width: 1366, height: 768 } }],
  ["big desktop", { viewport: { width: 1920, height: 1080 } }],
];
const perms = { permissions: ["clipboard-read", "clipboard-write"] };

// the publish bar: everything on screen, nothing squashed or overlapping
async function barLook(q) {
  return q.evaluate(() => {
    const vis = el => !!el && el.offsetParent !== null && getComputedStyle(el).visibility !== "hidden";
    const box = el => el.getBoundingClientRect();
    const onScreen = el => { const r = box(el); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1 && r.width > 20; };
    const bar = document.getElementById("pubbar");
    const btns = [...bar.querySelectorAll(":scope > .btn")].filter(vis);
    const overlap = btns.some((a, i) => btns.slice(i + 1).some(c => { const x = box(a), y = box(c); return x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1; }));
    const squashed = btns.filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent.trim());
    const st = bar.querySelector(".state b");
    const H = document.documentElement, app = document.getElementById("app");
    const sc = H.classList.contains("ios-scroll") ? app : document.scrollingElement;
    return { barVis: vis(bar), names: btns.map(x => x.textContent.trim()), allOn: btns.every(onScreen), overlap, squashed,
      stateCut: st.scrollWidth > st.clientWidth + 1, over: Math.max(document.scrollingElement.scrollWidth, sc.scrollWidth) - innerWidth };
  });
}
// the Share pop-up
async function popLook(q) {
  return q.evaluate(() => {
    const pop = document.getElementById("sharePop"), r = pop.getBoundingClientRect();
    const inside = el => { const x = el.getBoundingClientRect(); return x.left >= -1 && x.right <= innerWidth + 1 && x.top >= -1 && x.bottom <= innerHeight + 1; };
    const visit = pop.querySelector("[data-mypage]"), copy = document.getElementById("shareCopy");
    const note = document.getElementById("viewNote");
    const head = document.querySelector("header.top")?.getBoundingClientRect().bottom || 0;
    return { open: !pop.hidden && r.height > 40, inside: inside(pop) && inside(visit) && inside(copy) && r.top >= head - 1,
      visit: visit.textContent.trim(), href: visit.href, copy: copy.textContent.trim(), url: document.getElementById("shareUrl").textContent,
      note: note.hidden ? "" : note.textContent };
  });
}
// a page as fans see it: the big word, its outline copy, the short bio, and anything off the screen
async function pageLook(ctx, url) {
  const p = await ctx.newPage(); await p.goto(url); await p.waitForTimeout(600);
  const r = await p.evaluate(() => ({
    word: [...document.querySelectorAll("#bio .big:not(.big-line)")].map(e => e.textContent.trim()).filter(Boolean),
    lines: document.querySelectorAll("#bio .big-line").length,
    short: [...document.querySelectorAll("#bio .bio-short, #bio .side-bio")].map(e => e.textContent),
    name: document.querySelector("#bio .sig")?.textContent || "",
    photo: !!document.querySelector("#bioPhoto")?.getAttribute("src"),
    over: document.scrollingElement.scrollWidth - innerWidth,
  }));
  await p.close(); return r;
}
const publish = async q => {
  const pub = q.waitForResponse(r => r.url().includes("/api/page/publish"));
  await q.evaluate(() => document.querySelector("[data-publish]:not([disabled])")?.click());
  await pub; await q.waitForTimeout(800);
};
const go = (q, where) => q.evaluate(k => document.querySelector(`[data-nav="${k}"]`).click(), where).then(() => q.waitForTimeout(500));

for (const [cc, cur] of [["ng", "NGN"], ["us", "USD"]]) {
  const email = `mypage-${cc}@example.com`;
  const ctx = await b.newContext({ ...devices["iPhone 13"] });
  await ctx.route(block, r => r.abort());
  const p = await ctx.newPage(); p.on("pageerror", e => bad.push(`${cc} sign-up script error: ${e.message}`));
  await p.goto(`${w.origin}/join?plan=monthly&currency=${cur}`); await p.waitForSelector("#sum:not([hidden])");
  await p.fill("[name=email]", email); await p.click("#go"); await p.waitForSelector(".msg.ok");
  const link = w.T.mail.find(m => m.to === email).text.match(/https?:\/\/\S+set-password\S*/)[0];
  await p.goto(link); await p.waitForTimeout(800);
  await p.fill("input[type=password] >> nth=0", "goodpass123"); await p.fill("input[type=password] >> nth=1", "goodpass123");
  await p.click("button.btn.wide"); await p.waitForTimeout(1500);
  if (await p.$("[name=spotify]")) { await p.fill("[name=spotify]", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf"); await p.click("button.btn.wide"); await p.waitForTimeout(2500); }
  const storage = await ctx.storageState(); await ctx.close();
  const acc = w.T.accounts.find(a => a.email === email);
  const pageUrl = `${w.origin}/p/${acc.slug}`;
  const pg = () => [...w.T.pages.values()].find(x => x.account_id === acc.id);

  // 1. not published yet: Share sits in the publish bar beside Preview and Publish on every screen, on Home and on another page
  for (const [dev, opt] of sizes) {
    const c = await b.newContext({ ...opt, ...perms, storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} ${dev} script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(700);
    for (const where of ["home:", "page:g-profile"]) {
      const tag = `${cc} ${dev} (${where === "home:" ? "Home" : "Bio page"})`;
      await go(q, where);
      const bar = await barLook(q);
      ok(bar.barVis && bar.names.some(x => /^share$/i.test(x)) && bar.names.some(x => /publish/i.test(x)), `${tag}: publish bar buttons are ${JSON.stringify(bar.names)}`);
      ok(bar.allOn && !bar.overlap && !bar.squashed.length, `${tag}: bar buttons off screen, overlapping or squashed (${JSON.stringify(bar)})`);
      ok(!bar.stateCut, `${tag}: the bar's words are cut off`);
      // order left to right (Joshua, 17 Dec): Preview, Publish, Share; laptops have no Preview in the bar
      const order = bar.names.map(x => x.toLowerCase()).filter(x => /^(preview|publish|share)/.test(x)).map(x => x.split(" ")[0]);
      ok(JSON.stringify(order) === JSON.stringify(order.includes("preview") ? ["preview", "publish", "share"] : ["publish", "share"]), `${tag}: bar order is ${JSON.stringify(bar.names)}`);
      ok(bar.over <= 1, `${tag}: dashboard is ${bar.over}px wider than the screen`);
      ok((await popLook(q)).open === false, `${tag}: pop-up shows before tapping Share`);
      await q.click("#pubbar [data-share]"); await q.waitForTimeout(300);
      const pop = await popLook(q);
      ok(pop.open && pop.inside, `${tag}: Share pop-up missing or runs off the screen`);
      ok(/^copy link$/i.test(pop.copy) && /^visit your page$/i.test(pop.visit), `${tag}: pop-up buttons are "${pop.copy}" / "${pop.visit}"`);
      ok(pop.href === pageUrl && pageUrl.endsWith(pop.url), `${tag}: Visit your page goes to ${pop.href} (shows ${pop.url}), not ${pageUrl}`);
      ok(/not published yet/i.test(pop.note) && /coming soon/i.test(pop.note), `${tag}: unpublished note says "${pop.note}"`);
      await q.click("#shareCopy"); await q.waitForTimeout(400);
      ok((await popLook(q)).open === false, `${tag}: pop-up should close after Copy link`);
      const clip = await q.evaluate(() => navigator.clipboard.readText()).catch(() => "");
      ok(clip === pageUrl, `${tag}: Copy link copied "${clip}"`);
      ok(/link copied/i.test(await q.$eval("body", e => e.innerText)), `${tag}: no "Link copied" message`);
      // tapping outside closes it
      await q.mouse.click(5, 5); await q.waitForTimeout(200);
      ok((await popLook(q)).open === false, `${tag}: pop-up doesn't close when tapping outside`);
    }
    // sideways and short screens: once scrolled, most of the screen shows the page, not the bars (Joshua, 17 Dec)
    if (q.viewportSize().height < 500) {
      await go(q, "home:");
      const r = await q.evaluate(async () => {
        const H = document.documentElement, sc = H.classList.contains("ios-scroll") ? document.getElementById("app") : document.scrollingElement;
        sc.scrollTop = 400; await new Promise(f => setTimeout(f, 300));
        const top = Math.max(0, document.querySelector("header.top").getBoundingClientRect().bottom);
        const bar = document.getElementById("pubbar").getBoundingClientRect().top;
        return { share: (bar - top) / innerHeight, barH: innerHeight - bar };
      });
      ok(r.share >= 0.66, `${cc} ${dev}: only ${Math.round(r.share * 100)}% of the screen shows the page once scrolled (bottom bar ${Math.round(r.barH)}px)`);
    }
    await go(q, "settings:");
    ok(await q.$eval('[data-screen="settings"] [data-mypage]', a => a.href).catch(() => "") === pageUrl, `${cc} ${dev}: Settings has no Open link to the page`);
    await c.close(); n++;
  }

  // 2. publish without touching the big word: ABOUT ME shows as before (also with the short bio left empty)
  {
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} publish script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    await go(q, "page:g-profile");
    ok(/optional/i.test(await q.$eval("#f-short", e => e.parentElement.innerText).catch(() => "")), `${cc}: Short bio isn't marked Optional`);
    ok(/leave it empty/i.test(await q.$eval("#f-headline", e => e.parentElement.innerText).catch(() => "")), `${cc}: big word box doesn't say it can be left empty`);
    ok(await q.$eval("#f-headline", e => e.value) === "ABOUT ME", `${cc}: new artists should start with ABOUT ME`);
    await q.fill("#f-short", ""); await q.waitForTimeout(300);
    await q.evaluate(() => document.querySelector('[data-gs="profile"]').click()); await q.waitForTimeout(1500);
    ok(/saved|on your page/i.test(await q.$eval('[data-gh="profile"]', e => e.textContent).catch(() => "")), `${cc}: Save bio didn't save (${await q.$eval('[data-gh="profile"]', e => e.textContent).catch(() => "")})`);
    await publish(q);
    await c.close(); n++;
  }
  {
    const c = await b.newContext({ ...devices["iPhone 13"] }); await c.route(block, r => r.abort());
    const r = await pageLook(c, pageUrl);
    ok(r.word.join() === "ABOUT ME", `${cc}: untouched big word should still be ABOUT ME, got ${JSON.stringify(r.word)}`);
    ok(r.short.length === 0, `${cc}: empty short bio still shows ${JSON.stringify(r.short)} live=${JSON.stringify(pg()?.live?.bio?.short)} draft=${JSON.stringify(pg()?.draft?.bio?.short)}`);
    await c.close(); n++;
  }

  // 3. clear the big word, save, publish: no word and no outline anywhere, just the photo; Visit your page opens it
  {
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); q.on("pageerror", e => bad.push(`${cc} clear-word script error: ${e.message}`));
    await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    await go(q, "page:g-profile");
    await q.fill("#f-headline", ""); await q.waitForTimeout(300);
    await q.evaluate(() => document.querySelector('[data-gs="profile"]').click()); await q.waitForTimeout(1500);
    // the dashboard preview shows no word either
    const pv = await q.evaluate(() => { const f = [...document.querySelectorAll("[data-frame]")].find(x => x.contentDocument?.querySelector("#bio .big")); return f ? [...f.contentDocument.querySelectorAll("#bio .big")].map(e => e.textContent.trim()).join("") : null; });
    ok(pv === "" || pv === null, `${cc}: dashboard preview still shows "${pv}"`);
    await publish(q);
    ok(pg()?.live?.bio?.headline === "", `${cc}: published page kept the word: ${JSON.stringify(pg()?.live?.bio?.headline)}`);
    // the pop-up after publishing: no Coming soon note; Visit your page opens the real page
    await go(q, "home:");
    await q.click("#pubbar [data-share]"); await q.waitForTimeout(300);
    ok((await popLook(q)).note === "", `${cc}: note still shows after publishing`);
    const [tab] = await Promise.all([c.waitForEvent("page"), q.click("#sharePop [data-mypage]")]);
    await tab.waitForLoadState(); ok(tab.url() === pageUrl, `${cc}: Visit your page opened ${tab.url()}`);
    ok(await tab.$("#bio") !== null, `${cc}: Visit your page didn't open the artist's page`);
    await tab.close();
    // reopening the dashboard keeps the empty box empty (it doesn't come back as ABOUT ME)
    await q.reload(); await ready(q); await q.waitForTimeout(500); await go(q, "page:g-profile");
    ok(await q.$eval("#f-headline", e => e.value) === "", `${cc}: the big word came back after reloading the dashboard`);
    // a change not published yet: the pop-up says fans see the last published version
    await q.fill("#f-desc", "Singer and writer"); await q.waitForTimeout(1300);
    await q.click("#pubbar [data-share]"); await q.waitForTimeout(300);
    ok(/last published version/i.test((await popLook(q)).note), `${cc}: note doesn't mention unpublished changes`);
    await c.close(); n++;
  }
  for (const [dev, opt] of sizes) {
    const c = await b.newContext(opt); await c.route(block, r => r.abort());
    const r = await pageLook(c, pageUrl);
    ok(r.word.length === 0 && r.lines === 0, `${cc} ${dev}: empty big word still shows ${JSON.stringify(r.word)} (${r.lines} outline copies)`);
    ok(r.photo && r.name.trim(), `${cc} ${dev}: photo or name missing`);
    ok(r.over <= 1, `${cc} ${dev}: page is ${r.over}px wider than the screen`);
    await c.close(); n++;
  }

  // 4. type a word again: it shows like normal
  {
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(600);
    await go(q, "page:g-profile");
    await q.fill("#f-headline", "HELLO"); await q.fill("#f-short", "Lines about me."); await q.waitForTimeout(300);
    await q.evaluate(() => document.querySelector('[data-gs="profile"]').click()); await q.waitForTimeout(1500);
    await publish(q); await c.close();
    for (const [dev, opt] of [sizes[0], sizes[1], sizes[7]]) {
      const d = await b.newContext(opt); await d.route(block, r => r.abort());
      const r = await pageLook(d, pageUrl);
      ok(r.word[0] === "HELLO", `${cc} ${dev}: typed word doesn't show (${JSON.stringify(r.word)})`);
      ok(r.short.some(x => x.includes("Lines about me.")), `${cc} ${dev}: short bio doesn't show when filled in`);
      await d.close(); n++;
    }
  }
  // their own domain connected: Visit your page goes there
  {
    acc.custom_domain = `${cc}-artist-example.com`;
    const c = await b.newContext({ viewport: { width: 1366, height: 768 }, storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(500);
    ok(await q.$eval("#sharePop [data-mypage]", a => a.href) === `https://${acc.custom_domain}/`, `${cc}: with a custom domain Visit should open it`);
    await c.close(); acc.custom_domain = null; n++;
  }
  // paused: the pop-up says fans see "coming back soon"
  {
    const was = { s: acc.status, p: acc.paid_until, f: acc.free_until };
    acc.status = "locked"; acc.paid_until = acc.free_until = new Date(Date.now() - 1000).toISOString();
    const c = await b.newContext({ ...devices["iPhone 13"], storageState: storage }); await c.route(block, r => r.abort());
    const q = await c.newPage(); await q.goto(`${w.origin}/dashboard`); await ready(q); await q.waitForTimeout(500);
    await q.click("#pubbar [data-share]"); await q.waitForTimeout(300);
    ok(/coming back soon/i.test((await popLook(q)).note), `${cc}: paused note missing`);
    await c.close(); Object.assign(acc, { status: was.s, paid_until: was.p, free_until: was.f }); n++;
  }
}
await b.close(); await w.close();
if (bad.length) { console.log("not ok\n- " + bad.join("\n- ")); process.exit(1); }
console.log(`All ${n} Share + empty word/bio checks passed (NG + international; phones upright/sideways, iPhone SE, small Android both ways, tablet both ways, laptop, big desktop; Home and Bio page).`);
