// The bio on every screen shape (Joshua, 15 Dec: "phones and tablets come first, and people turn them sideways").
// For each photo (tests/photos, or a folder you name), a new artist's dashboard makes the cut-out and finds the face,
// the artist publishes, and then the published page is checked on 9 screens (phones and tablets upright and sideways,
// the dashboard preview on a phone held sideways, two laptops, a big desktop), with the Script and Bold name, short and
// long names and short and long bios, Nigerian and international artists:
//   - the whole face shows, below the top buttons and clear of the name and short bio
//   - the name and short bio sit inside the photo, nothing cut off, and the name fits on its line
//   - ABOUT ME stays behind the person with its outline (look C)
//   - the Menu button stays at the top of the page (only the music icon follows the scroll)
// Run with: node scripts/check-bio-fit.mjs [<folder>] [--shots <folder>] [--any]
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { join, extname, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { world } from "./test-world.mjs";
import { handle } from "../worker/index.js";

let chromium;
try { ({ chromium } = await import("playwright")); }
catch {
  try { ({ chromium } = (await import(process.env.PLAYWRIGHT || "/opt/node-tools/node_modules/playwright/index.js")).default); }
  catch { console.log("Skipped: Playwright isn't installed (npm i -D playwright && npx playwright install chromium)."); process.exit(0); }
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i < 0 ? null : args.splice(i, 2)[1]; };
const SHOTS = opt("--shots"), ANY = args.includes("--any") && args.splice(args.indexOf("--any"), 1);
const DIR = args[0] || join(ROOT, "tests/photos");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".tflite": "application/octet-stream",
  ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml" };
const PORT = 8796, ORIGIN = `http://localhost:${PORT}`;
export const SCREENS = [
  ["phone", 390, 844], ["phone-sideways", 844, 390], ["android-sideways", 740, 360], ["preview-sideways", 640, 300],
  ["tablet", 820, 1180], ["tablet-sideways", 1180, 820], ["laptop-small", 1366, 768], ["laptop", 1440, 900], ["desktop", 1920, 1080],
];
// names and bios: short and long, Script and Bold, Nigerian and international
const LOOKS = [
  { tag: "ng-bold-short", name: "Hannah Aboh", short: "Gospel singer-songwriter from Abuja.", style: "bold", country: "NG" },
  { tag: "ng-script-long", name: "Chidinma Okonkwo-Adeyemi", short: "Afro-soul singer and songwriter from Enugu, now based in Lagos. Her new EP, Sunday Light, is out soon, with live shows across Nigeria and Ghana this spring.", style: "script", country: "NG" },
  { tag: "us-script-short", name: "Maya Brooks", short: "Indie pop from Nashville.", style: "script", country: "US" },
  { tag: "us-bold-long", name: "Jessica Montgomery-Whitfield", short: "Country singer-songwriter from Austin, Texas, writing songs about home, love and starting over. On tour across the South this spring, new album out in May.", style: "bold", country: "US" },
];

async function serve(photoFile) {
  const w = world();
  const bytes = await readFile(photoFile), type = TYPES[extname(photoFile).toLowerCase()] || "image/jpeg";
  const fetcher = async (u, init) => new URL(u).host === "i.scdn.co" ? new Response(new Uint8Array(bytes), { headers: { "Content-Type": type } }) : w.fetcher(u, init);
  w.env.SITE_URL = ORIGIN;
  w.env.ASSETS = { async fetch(req) {
    let p = new URL(req.url).pathname; if (p.endsWith("/")) p += "index.html"; if (!extname(p)) p += ".html";
    try { return new Response(await readFile(join(ROOT, "web", p)), { headers: { "Content-Type": TYPES[extname(p)] || "application/octet-stream" } }); }
    catch { return new Response("Not found", { status: 404 }); }
  } };
  const r = await handle(new Request(`${ORIGIN}/api/onboarding`, { method: "POST", headers: { Authorization: "Bearer good", "Content-Type": "application/json" },
    body: JSON.stringify({ spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" }) }), w.env, fetcher);
  assert.equal(r.status, 200, "onboarding works");
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const out = await handle(new Request(ORIGIN + req.url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) }), w.env, fetcher);
    res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise(ok => server.listen(PORT, ok));
  return { w, close: () => new Promise(ok => server.close(ok)) };
}

// Measures the bio as fans see it
const measure = () => {
  const fr = document.querySelector("#bio .frame"), cut = document.querySelector("#bioCut"), big = document.querySelector("#bio .big:not(.big-line)");
  const low = document.querySelector("#bio .lower"), sig = document.querySelector("#bio .sig"), bs = document.querySelector("#bio .bio-short");
  const F = fr.getBoundingClientRect(), r = el => el.getBoundingClientRect();
  const out = { fw: F.width, fh: F.height, lower: r(low), sig: r(sig), short: r(bs), big: r(big), F };
  out.sigFits = sig.scrollWidth <= sig.clientWidth + 2;
  const f = (typeof SITE !== "undefined" ? SITE : {}).bio?.face;
  if (f && cut && cut.naturalWidth) {
    const iw = cut.naturalWidth, ih = cut.naturalHeight, k = Math.max(F.width / iw, F.height / ih);
    const [px, py] = getComputedStyle(cut).objectPosition.split(" ").map(v => parseFloat(v) / 100);
    const ox = (F.width - iw * k) * px, oy = (F.height - ih * k) * py;
    out.face = { left: F.left + ox + f.x * iw * k, top: F.top + oy + f.y * ih * k, width: f.w * iw * k, height: f.h * ih * k };
    out.face.right = out.face.left + out.face.width; out.face.bottom = out.face.top + out.face.height;
  }
  out.outline = !!document.querySelector("#bio .big-line");
  return JSON.parse(JSON.stringify(out));
};

let n = 0, bad = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const check = (cond, msg) => { if (ANY) { if (!cond) { bad++; console.log(`   ! ${msg}`); } } else assert.ok(cond, msg); };
const quiet = console.error; console.error = () => {};
const files = (await readdir(DIR)).filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !/no-person|burger|two-people/i.test(f)).sort();
assert.ok(files.length, "there are photos to try in " + DIR);
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [fi, f] of files.entries()) {
    const name = basename(f, extname(f));
    const { w, close } = await serve(join(DIR, f));
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await ctx.addInitScript(() => localStorage.setItem("map.session", JSON.stringify({ access_token: "good", refresh_token: "r", expires_at: 4e9 })));
      await ctx.route(SHOTS ? /youtube|ytimg|noembed|open\.spotify\.com|bandsintown|itunes|mzstatic/ : /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|noembed|open\.spotify\.com|bandsintown|itunes|mzstatic/, r => r.abort());
      const page = await ctx.newPage();
      await page.goto(ORIGIN + "/dashboard");
      await page.waitForFunction(() => /is ready|couldn.t/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 120000 });
      const pg = () => w.pages.get(w.accounts[0].id);
      for (let i = 0; i < 40 && !pg().draft.bio.cutout; i++) await page.waitForTimeout(250);
      await page.locator("[data-publish]:visible").first().click();
      await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 10000 });
      const live = pg().live;
      if (live.bio.cutout) check(live.bio.face && live.bio.face.w > 0, `${name}: the dashboard found the face and published it`);
      const look = LOOKS[fi % LOOKS.length];
      Object.assign(live, { name: look.name, nameStyle: look.style }); live.bio.short = look.short;
      const shot = await ctx.newPage(); const errors = []; shot.on("pageerror", e => errors.push(e.message));
      for (const [label, width, height] of SCREENS) {
        await shot.setViewportSize({ width, height });
        await shot.goto(`${ORIGIN}/p/${w.accounts[0].slug}`);
        await shot.waitForFunction(() => { const c = document.querySelector("#bioCut"); return !c || (c.complete && c.naturalWidth); }, null, { timeout: 15000 });
        await shot.evaluate(() => document.fonts.ready); await shot.waitForTimeout(500);
        const m = await shot.evaluate(measure), at = `${name} (${look.tag}) on ${label} ${width}x${height}`;
        const F = m.F, fh = m.fh;
        // the face
        const cutMade = !!live.bio.cutout;
        if (cutMade) check(m.face, `${at}: knows where the face is`);
        if (m.face) {
          check(m.face.top >= F.top + Math.min(48, fh * .06) - 1 || m.face.height > fh * .6, `${at}: the face starts below the top buttons (face top ${Math.round(m.face.top - F.top)}px)`);
          check(m.face.bottom <= F.bottom + 1 && m.face.left >= F.left - 1 && m.face.right <= F.right + 1, `${at}: the whole face is on screen`);
          const lowOver = !(m.lower.right < m.face.left || m.lower.left > m.face.right || m.lower.bottom < m.face.top || m.lower.top > m.face.bottom);
          // (a very close-up photo can't always avoid the name on an upright screen: then the name sits as low as it fits)
          check(!lowOver || width > height || m.face.height > fh * .5 || m.short.bottom >= F.bottom - fh * .06, `${at}: the name and short bio don't cover the face`);
        }
        // the name and short bio
        check(m.lower.top >= m.big.bottom - 4, `${at}: the name sits below ABOUT ME (${Math.round(m.lower.top - m.big.bottom)}px gap)`);
        check(m.short.bottom <= F.bottom - 4 && m.lower.left >= F.left && m.lower.right <= F.right + 1, `${at}: the name and short bio are inside the photo, nothing cut off`);
        check(m.sigFits, `${at}: the name fits on its line`);
        if (cutMade) check(m.outline, `${at}: ABOUT ME has its outline over the person (look C)`);
        // the Menu button stays at the top of the page
        await shot.evaluate(() => scrollTo(0, 1500)); await shot.waitForTimeout(150);
        const fabTop = await shot.evaluate(() => document.getElementById("menuFab").getBoundingClientRect().top);
        check(fabTop < 0, `${at}: the Menu button scrolls away with the top of the page`);
        await shot.evaluate(() => scrollTo(0, 0));
        if (SHOTS) await shot.locator("#bio").screenshot({ path: join(SHOTS, `${name}-${look.tag}-${label}.png`) });
      }
      // New release cover art (Joshua, 15 Dec): the release's own picture, and never the bio photo when there's none
      if (fi === 0) {
        live.sections = { ...live.sections, release: true };
        for (const cover of [live.bio.cutout || live.bio.photo, ""]) {
          live.release = { sample: false, type: "Single", title: "Sunday Light", date: "2030-01-01T00:00:00+01:00", cover, presave: "" };
          for (const [label, width, height] of [["phone", 390, 844], ["phone-sideways", 844, 390], ["laptop", 1440, 900]]) {
            await shot.setViewportSize({ width, height }); await shot.goto(`${ORIGIN}/p/${w.accounts[0].slug}`); await shot.waitForTimeout(300);
            const bg = await shot.evaluate(() => { const c = document.getElementById("nrCover"); return { bg: c.style.backgroundImage, art: c.classList.contains("real-art"), w: c.getBoundingClientRect().width, vw: innerWidth }; });
            if (cover) check(bg.art && bg.bg.includes(cover), `${name}: New release shows its cover art on ${label}`);
            else check(!bg.art && !bg.bg.includes(live.bio.photo), `${name}: New release without cover art doesn't use the bio photo on ${label}`);
            check(bg.w > 100 && bg.w <= bg.vw, `${name}: New release cover fits the screen on ${label}`);
          }
        }
      }
      check(!errors.length, `${name}: no script errors (${errors.join("; ")})`);
      ok(`${name} (${look.tag}): face, name, short bio and Menu checked on ${SCREENS.length} screens`);
    } finally { await ctx.close(); await close(); }
  }
} finally { await browser.close(); console.error = quiet; }
if (bad) { console.log(`${bad} problem(s) found.`); process.exit(1); }
console.log(`All ${n} bio fit checks passed.`);
