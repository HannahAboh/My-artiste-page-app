// "Your songs" in Music links (Joshua, 14 Dec), in a real (headless) browser on a phone, a tablet and a laptop:
// an artist's existing songs are there, they add a song from Audiomack, Boomplay (typing the title when the link
// can't be read) and YouTube, save, move and delete, and the page gets exactly the saved songs in that order.
// Everything is pretend (see e2e-server.mjs). Run with: npm run test:browser.  SHOTS=folder saves screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { start } from "./e2e-server.mjs";
import { DREAM } from "./fake-music.mjs";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  try { ({ chromium } = (await import(process.env.PLAYWRIGHT || "/opt/node-tools/node_modules/playwright/index.js")).default); }
  catch { console.log("Skipped: Playwright isn't installed."); process.exit(0); }
}
let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};
const SHOTS = process.env.SHOTS; if (SHOTS) await mkdir(SHOTS, { recursive: true });
const w = await start(8797);
w.env.INSTANT_CLAIM = "on"; // these screens sign up the "straight after paying" way (a switch since pen test 3, 19 Dec; off by default)
const browser = await chromium.launch();

/** The dashboard's side menu sits behind the Menu button (Joshua, 16 Dec): open it first. */
async function openMenu(page) {
  if (await page.evaluate(() => document.body.classList.contains("hb") && !document.body.classList.contains("hb-open"))) { await page.click("#hbBtn"); await page.waitForTimeout(450); }
}
async function navTo(page, nav) {
  if (nav === "settings:" || nav === "help:") { // these sit under the profile picture, top right (Joshua, 16 Dec)
    if (await page.locator("#meBtn").count()) { await page.keyboard.press("Escape"); await page.click("#meBtn"); await page.click(`[data-me="${nav}"]`); return; }
  }
  await openMenu(page);
  const it = page.locator(`.side-rail .sr-it[data-nav="${nav}"]`);
  const grp = it.locator("xpath=ancestor::div[contains(@class,'sr-grp')]");
  if (await grp.count() && !(await grp.evaluate(g => g.classList.contains("open")))) { await grp.locator(".sr-head").click(); await page.waitForTimeout(320); }
  await it.click();
}

// Hannah (Nigeria, naira) on a phone; a non-Hannah artist on a tablet; another on a laptop paying in dollars
const ARTISTS = [
  ["Hannah Aboh", "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf", "hannah", "phone", 390, 844, "NGN"],
  ["Ọlá & The Band", "https://open.spotify.com/artist/" + "B".repeat(22), "ola", "tablet", 820, 1180, "NGN"],
  ["Tems Solo", "https://open.spotify.com/artist/" + "A".repeat(22), "tems", "laptop", 1440, 900, "USD"],
];

try {
  for (const [name, link, label, size, width, height, currency] of ARTISTS) {
    const email = `${label}@example.com`;
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com|youtube\.com\/(embed|iframe)|ytimg|i\.scdn\.co|noembed|bandsintown|itunes|mzstatic|open\.spotify\.com/, r => r.abort());
    const page = await ctx.newPage();
    // pretend Apple Music search, answered in the artist's browser (Apple turns our server away)
    await page.route(/itunes\.apple\.com\/search/, r => { const u = new URL(r.request().url()), cb = u.searchParams.get("callback");
      const hit = /picked song/i.test(u.searchParams.get("term")) ? [{ trackName: "Picked Song", artistName: name, trackViewUrl: "https://music.apple.com/us/album/picked-song/1?i=2&uo=4", artworkUrl100: "https://is1.mzstatic.com/x/100x100bb.jpg" }] : [];
      r.fulfill({ contentType: "text/javascript", body: `${cb}(${JSON.stringify({ results: hit })})` }); });
    const errors = [];
    page.on("pageerror", e => errors.push(`${page.url()}: ${e.message}`));
    page.on("dialog", d => { errors.push("a pop-up dialog appeared: " + d.message()); d.dismiss(); });
    const ready = () => page.waitForFunction(() => document.documentElement.classList.contains("live-ready"), null, { timeout: 15000 });
    const shot = async f => { if (!SHOTS) return; await page.waitForTimeout(500); await page.locator("#g-music").screenshot({ path: `${SHOTS}/${label}-${size}-${f}.png` }); };

    // sign up (pay in naira or dollars), set a password, paste the Spotify link
    await page.goto(w.origin + `/join?plan=monthly${currency === "USD" ? "&currency=USD" : ""}`);
    await page.waitForFunction(() => document.querySelector("#sum") && !document.querySelector("#sum").hidden);
    await page.fill("[name=email]", email);
    await page.click("#go"); await page.waitForURL(/__paystack/); await page.click("#pay"); await page.waitForURL(/welcome/);
    await page.waitForSelector("#spForm:not([hidden])");
    const setPw = w.T.mail.filter(m => m.to === email).at(-1).text.match(/https?:\/\/\S+set-password\S+/)[0];
    await page.goto(setPw); await page.fill("[name=pw]", "password123"); await page.fill("[name=pw2]", "password123");
    await page.click("#go"); await page.waitForURL(/start/);
    await page.fill("[name=spotify]", link); await page.click("#go"); await page.waitForURL(/dashboard/); await ready();
    const acc = w.T.accounts.find(a => a.email === email);
    const draft = () => w.T.pages.get(acc.id).draft;
    const before = (draft().discography || []).slice(0, draft().showSongs || 3).map(r => r.title);

    await navTo(page, "page:g-music");
    await page.waitForSelector("#songList", { state: "visible" });
    const titles = () => page.$$eval("#songList .item .tx b", b => b.map(x => x.textContent));
    assert.deepEqual(await titles(), before, `${name}: the songs their page already shows are in Your songs`);
    assert.match(await page.textContent("#g-music .ev-ph"), /Paste a link to one song from any app/);
    await shot("1-start");

    // a profile link is refused with plain words
    await page.fill("#songNew", "https://example.com/my-song"); await page.click("#songAdd");
    assert.match(await page.textContent("#songErr"), /doesn't look like a song link/);

    // Audiomack: read from the link, found on the others
    const amk = label === "hannah" ? "https://audiomack.com/hannah-aboh/song/dream" : `https://audiomack.com/${label}/song/first-song`;
    if (label === "hannah") {
      await page.fill("#songNew", amk); await page.click("#songAdd");
      await page.waitForFunction(() => !document.querySelector("#songErr").hidden);
      assert.match(await page.textContent("#songErr"), /already in your songs/, "Hannah already has Dream");
      await page.fill("#songNew", `https://youtu.be/${DREAM.yt}`); await page.click("#songAdd");
      await page.waitForFunction(() => !document.querySelector("#songErr").hidden);
    } else {
      await page.fill("#songNew", amk); await page.click("#songAdd");
      await page.waitForFunction(() => document.querySelector("#songList .item .tx b")?.textContent === "First Song");
      assert.match(await page.textContent("#songList .item"), /Not saved yet/);
      assert.match(await page.textContent("#songList .item .song-on"), /Found on: Audiomack/);
    }
    // Boomplay link we can't read: asks for the title, then adds it
    await page.fill("#songNew", "https://www.boomplay.com/songs/999"); await page.click("#songAdd");
    await page.waitForSelector("#songTitleBox:not([hidden])");
    assert.match(await page.textContent("#songErr"), /Type the song title/);
    await shot("2-type-title");
    await page.fill("#songTitle", "Picked Song"); await page.click("#songAdd");
    await page.waitForFunction(() => document.querySelector("#songList .item .tx b")?.textContent === "Picked Song");
    assert.equal(await page.isHidden("#songTitleBox"), true);
    assert.match(await page.textContent("#songList .item .song-on"), /Found on: Apple Music, Boomplay/, "Apple Music found from the browser");
    // save both new songs, move one up, delete one of the old ones (asks first)
    const list = await titles();
    for (let i = 0; i < 2 && i < list.length; i++) { const b = page.locator(`#songList [data-sgsave]:not([disabled])`).first(); if (await b.count()) await b.click(); }
    await page.locator('#songList [data-sgup="1"]').click();
    const order = await titles();
    let gone = "";
    if (order.length > 2) {
      gone = order.at(-1);
      await page.locator(`#songList [data-sgdel="${order.length - 1}"]`).click();
      assert.match(await page.textContent("#songList .mx-sure"), /Delete this song\? It comes off your page when you publish/);
      await shot("3-delete-asks");
      await page.locator("#songList [data-sgyes]").click();
    }
    await shot("4-saved");
    await page.waitForTimeout(1500); // saved as a draft
    const want = (await titles());
    assert.deepEqual(draft().discography.map(r => r.title), want, `${name}: the page gets exactly the saved songs, in order`);
    assert.equal(draft().showSongs, want.length, "every saved song shows");
    if (gone) assert.ok(!want.includes(gone));
    assert.equal(draft().sections.listen, true, "Listen is switched on");
    // up to 5 songs (Joshua, 14 Dec): after 5, Add song is off and says why
    for (let k = 0; (await titles()).length < 5 && k < 6; k++) {
      await page.fill("#songNew", `https://audiomack.com/${label}/song/extra-${k}`); await page.click("#songAdd");
      await page.waitForFunction(k => document.querySelector("#songList .item .tx b")?.textContent === `Extra ${k}`, k);
    }
    assert.equal((await titles()).length, 5);
    assert.equal(await page.isDisabled("#songAdd"), true, "no 6th song");
    assert.match(await page.textContent("#songFull"), /5 songs, the most a page shows/);
    await shot("5-full");
    for (let k = 0; k < 5; k++) { const b = page.locator("#songList [data-sgsave]:not([disabled])").first(); if (await b.count()) await b.click(); }
    await page.waitForTimeout(1500);
    assert.equal(draft().discography.length, 5); assert.equal(draft().showSongs, 5);
    assert.equal(await page.locator("#g-music #f-sp").count(), 0, "Music links only holds songs");
    assert.equal(await page.locator("#g-contact #f-sp").count(), 1, "the Spotify profile is in Socials");
    assert.match(await page.textContent("#g-contact"), /icons at the bottom of your page/, "and says what it's for");
    // the dashboard's preview / the real page shows the buttons for every app on the first song
    acc.status = "active"; w.T.pages.get(acc.id).live = draft();
    const pg = await ctx.newPage();
    await pg.goto(`${w.origin}/p/${acc.slug}`); await pg.waitForTimeout(1200);
    const apps = await pg.$$eval('#discList li.trk:first-child .sub a', a => a.map(x => (x.getAttribute("aria-label") || x.textContent).replace("Listen on ", "")));
    for (const app of ["Apple Music", "YouTube Music", "Audiomack", "Boomplay", "Deezer", "Tidal", "Amazon Music"]) assert.ok(apps.includes(app), `${name}: ${app} button on the page`);
    await pg.close();
    assert.deepEqual(errors, [], `${name}: no script errors`);
    ok(`${name} (${size}, ${currency}): Your songs starts from their page; add from Audiomack/YouTube/Boomplay, save, move, delete; the page shows them with every app`);
    await ctx.close();
  }
  assert.deepEqual(w.T.errors, [], "no unknown calls in the pretend world");
} finally {
  await browser.close(); await w.close(); console.error = quiet;
}
console.log(`\nAll ${n} browser checks for Your songs passed.`);
process.exit(0);
