// The "ABOUT ME behind the person" check, in a real (headless) browser, for many kinds of photo.
// For each photo in tests/photos (or a folder you name): a new artist pastes a Spotify link, the photo
// comes from (pretend) Spotify, the dashboard cuts the person out by itself, the artist publishes, and
// then on both the dashboard preview and the published page we check that:
//   - the cut-out was made and saved (stored with us, not left on Spotify)
//   - ABOUT ME sits UNDER the cut-out (the person is painted on top of the word)
//   - the word really is partly hidden by the person (it's not just floating above the head)
//   - a thin outline copy of the word is drawn over the person, lined up with it, so covered letters still read (phone, tablet and laptop)
// Photos whose name has "no-person" (or "burger") must instead show the "couldn't find a person"
// message and the no-cut-out layout, with ABOUT ME at the top.
// Each photo is tried twice: once already copied to our storage, once still on Spotify's servers
// (the dashboard then fetches it through /api/img).
// Run with: npm run test:cutout            (needs Playwright, like test:browser)
//           node scripts/check-cutout.mjs <folder> [--shots <folder>] [--any]
//   --shots saves a phone and a laptop picture of each finished page (with the real fonts, so it needs the
//   internet); --any reports instead of failing.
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
const PORT = 8797, ORIGIN = `http://localhost:${PORT}`;
const noPerson = f => /no-person|burger/i.test(f);

// One pretend world per photo: Spotify hands out this photo for the artist.
async function serve(photoFile, { leaveOnSpotify }) {
  const w = world();
  const bytes = await readFile(photoFile), type = TYPES[extname(photoFile).toLowerCase()] || "image/jpeg";
  const fetcher = async (u, init) => new URL(u).host === "i.scdn.co"
    ? new Response(new Uint8Array(bytes), { headers: { "Content-Type": type } })
    : w.fetcher(u, init);
  w.env.SITE_URL = ORIGIN;
  w.env.ASSETS = { async fetch(req) {
    let p = new URL(req.url).pathname; if (p.endsWith("/")) p += "index.html"; if (!extname(p)) p += ".html";
    try { return new Response(await readFile(join(ROOT, "web", p)), { headers: { "Content-Type": TYPES[extname(p)] || "application/octet-stream" } }); }
    catch { return new Response("Not found", { status: 404 }); }
  } };
  const r = await handle(new Request(`${ORIGIN}/api/onboarding`, { method: "POST", headers: { Authorization: "Bearer good", "Content-Type": "application/json" },
    body: JSON.stringify({ spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" }) }), w.env, fetcher);
  assert.equal(r.status, 200, "onboarding works");
  const pg = w.pages.get(w.accounts[0].id);
  if (leaveOnSpotify) pg.draft.bio.photo = "https://i.scdn.co/image/big";
  else assert.match(pg.draft.bio.photo || "", /^\/media\//, "the Spotify photo was copied to our storage");
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const out = await handle(new Request(ORIGIN + req.url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) }), w.env, fetcher);
    res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise(ok => server.listen(PORT, ok));
  return { w, close: () => new Promise(ok => server.close(ok)) };
}

// Looks at the bio of a page (or the preview inside the dashboard) and says how ABOUT ME is placed.
const inspect = () => {
  const bio = document.querySelector("#bio"), big = bio?.querySelector(".big"), cut = document.querySelector("#bioCut");
  if (!bio || !big) return null;
  const z = el => +getComputedStyle(el).zIndex || 0;
  const line = bio.querySelector(".big-line"), lb = line?.getBoundingClientRect(), wb = big.getBoundingClientRect();
  const out = { line: !!line, lineZ: line ? z(line) : null, lineOff: line ? Math.max(Math.abs(lb.left - wb.left), Math.abs(lb.top - wb.top), Math.abs(lb.width - wb.width)) : 99, noCut: bio.classList.contains("no-cut"), cutSrc: cut?.getAttribute("src") || "", bigZ: z(big), cutZ: cut ? z(cut) : null, covered: 0, top: Math.round(big.getBoundingClientRect().top - bio.querySelector(".frame").getBoundingClientRect().top) };
  if (cut && cut.complete && cut.naturalWidth) {
    // how much of the word the person covers: draw the cut-out the way the page shows it, read its see-through-ness
    const fr = bio.querySelector(".frame").getBoundingClientRect(), b = big.getBoundingClientRect();
    const c = document.createElement("canvas"); c.width = Math.round(fr.width); c.height = Math.round(fr.height);
    const g = c.getContext("2d"), s = Math.max(fr.width / cut.naturalWidth, fr.height / cut.naturalHeight);
    const [px, py] = getComputedStyle(cut).objectPosition.split(" ").map(v => parseFloat(v) / 100);
    const dw = cut.naturalWidth * s, dh = cut.naturalHeight * s;
    g.drawImage(cut, (fr.width - dw) * px, (fr.height - dh) * py, dw, dh);
    const x0 = Math.max(0, b.left - fr.left), y0 = Math.max(0, b.top - fr.top), ww = Math.min(c.width - x0, b.width), hh = Math.min(c.height - y0, b.height);
    if (ww > 0 && hh > 0) { const d = g.getImageData(x0, y0, ww, hh).data; let on = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 128) on++; out.covered = on / (d.length / 4); }
    // letter by letter: how many letters are mostly (over 60%) behind the person
    out.hidden = 0; const r = document.createRange(), tw = document.createTreeWalker(big, NodeFilter.SHOW_TEXT);
    for (let tn; (tn = tw.nextNode());) for (let i = 0; i < tn.length; i++) {
      if (!tn.data[i].trim()) continue; r.setStart(tn, i); r.setEnd(tn, i + 1); const q = r.getBoundingClientRect();
      const lx = Math.max(0, Math.round(q.left - fr.left)), ly = Math.max(0, Math.round(b.top - fr.top + b.height * .08)), lw = Math.min(c.width - lx, Math.round(q.width)), lh = Math.min(c.height - ly, Math.round(b.height * .84));
      if (lw <= 0 || lh <= 0) continue; const d = g.getImageData(lx, ly, lw, lh).data; let on = 0; for (let j = 3; j < d.length; j += 4) if (d[j] > 128) on++;
      if (on / (d.length / 4) > .6) out.hidden++;
    }
  }
  return out;
};

let n = 0, bad = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const check = (cond, msg) => { if (ANY) { if (!cond) { bad++; console.log(`   ! ${msg}`); } } else assert.ok(cond, msg); };
const quiet = console.error; console.error = () => {};
const files = (await readdir(DIR)).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
assert.ok(files.length, "there are photos to try in " + DIR);
if (SHOTS) await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch();

try {
  for (const f of files) for (const leaveOnSpotify of [false, true]) {
    const name = basename(f, extname(f)), where = leaveOnSpotify ? "photo still on Spotify" : "photo in our storage";
    const { w, close } = await serve(join(DIR, f), { leaveOnSpotify });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await ctx.addInitScript(() => localStorage.setItem("map.session", JSON.stringify({ access_token: "good", refresh_token: "r", expires_at: 4e9 })));
      await ctx.route(SHOTS ? /youtube|ytimg|noembed|open\.spotify\.com|bandsintown|itunes/ : /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|noembed|open\.spotify\.com|bandsintown|itunes/, r => r.abort());
      const page = await ctx.newPage();
      const errors = []; page.on("pageerror", e => errors.push(e.message));
      await page.goto(ORIGIN + "/dashboard");
      await page.waitForFunction(() => /is ready|couldn.t/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 120000 });
      const said = await page.textContent("#toast");
      const draft = () => w.pages.get(w.accounts[0].id).draft.bio;

      if (noPerson(f)) {
        check(/couldn.t find a person/.test(said), `${name}: says it couldn't find a person (it said: "${said}")`);
      } else {
        check(/is ready/.test(said), `${name}: the dashboard made the cut-out (it said: "${said}")`);
        // it saves by itself: wait for the server copy
        for (let i = 0; i < 40 && !draft().cutout; i++) await page.waitForTimeout(250);
        check(/^\/media\//.test(draft().cutout || ""), `${name}: the cut-out is saved with us`);
      }

      // publish, then look at the dashboard preview and the published page
      await page.locator("[data-publish]:visible").first().click();
      await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 10000 });
      await page.waitForTimeout(1500);
      let preview = null;
      for (const fr of page.frames()) { const r = await fr.evaluate(inspect).catch(() => null); if (r) preview = r; }
      const live = await ctx.newPage(); live.on("pageerror", e => errors.push(e.message));
      const result = {};
      for (const [label, width, height] of [["phone", 390, 844], ["tablet", 820, 1180], ["laptop", 1440, 900]]) {
        await live.setViewportSize({ width, height });
        await live.goto(`${ORIGIN}/p/${w.accounts[0].slug}`);
        await live.waitForFunction(() => { const c = document.querySelector("#bioCut"); return !c || (c.complete && c.naturalWidth); }, null, { timeout: 15000 });
        await live.waitForTimeout(400);
        result[label] = await live.evaluate(inspect);
        if (SHOTS && !leaveOnSpotify) await live.locator("#bio").screenshot({ path: join(SHOTS, `${name}-${label}.png`) });
      }
      for (const [label, r] of [["dashboard preview", preview], ["page on a phone", result.phone], ["page on a tablet", result.tablet], ["page on a laptop", result.laptop]]) {
        check(r, `${name}: ${label} shows the bio`);
        if (!r) continue;
        if (noPerson(f)) {
          check(r.noCut && !r.cutSrc, `${name}: ${label} uses the no-cut-out layout`);
        } else {
          check(!r.noCut && /\/media\//.test(r.cutSrc), `${name}: ${label} shows the cut-out (${r.cutSrc || "none"})`);
          check(r.cutZ > r.bigZ, `${name}: ${label} has ABOUT ME under the person (word ${r.bigZ}, person ${r.cutZ})`);
          check(r.covered > 0.02, `${name}: ${label} has the person really covering part of ABOUT ME (${Math.round(r.covered * 100)}%)`);
          // look C (Joshua, 14 Dec): an outline copy of the word sits over the person, exactly on top of the word
          check(r.line && r.lineZ > r.cutZ && r.lineOff < 1.5, `${name}: ${label} draws the ABOUT ME outline over the person, lined up with the word (${r.line ? `layer ${r.lineZ}, ${r.lineOff.toFixed(1)}px off` : "missing"})`);
        }
      }
      check(!errors.length, `${name}: no script errors (${errors.join("; ")})`);
      const cov = ["phone", "tablet", "laptop"].map(k => result[k] ? Math.round(result[k].covered * 100) + "%" : "-").join(" / "),
        hid = ["phone", "tablet", "laptop"].map(k => result[k] ? result[k].hidden : "-").join(" / ");
      ok(`${name} (${where}): ${noPerson(f) ? "no person found, ABOUT ME at the top" : `cut-out made, ABOUT ME behind the person (covers ${cov} of the word on phone / tablet / laptop; letters mostly behind the person, shown as outline: ${hid})`}`);
    } finally { await ctx.close(); await close(); }
  }
} finally { await browser.close(); console.error = quiet; }
if (bad) { console.log(`${bad} problem(s) found.`); process.exit(1); }
console.log(`All ${n} photo checks passed.`);
