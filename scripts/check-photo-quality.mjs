// Bio photos stay sharp on big screens (Joshua, 17 Dec: uploaded photos looked soft on laptops).
// In a real (headless) browser, a new artist uploads a big photo in the dashboard, the dashboard cuts the
// person out, they publish, then upload a second photo and publish again. We check that:
//   - the photo and its cut-out are stored with us at up to 2048 pixels (was 1400), same size as each other
//   - together they stay small enough for the free storage (under 1.5 MB for a big phone photo)
//   - the replaced photo and cut-out are deleted from storage after the next Publish, the Spotify photo is kept
//   - the published page shows the big photo on phone, tablet and laptop, upright and sideways, with no script errors
// Run with: node scripts/check-photo-quality.mjs [--photo <file>] [--shots <folder>] [--any]
//   --photo uses your own photo (default: a test photo enlarged to 3000 pixels); --shots saves laptop pictures
//   of the bio; --any reports instead of failing.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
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
const SHOTS = opt("--shots"), PHOTO = opt("--photo"), ANY = args.includes("--any");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".tflite": "application/octet-stream",
  ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml" };
const PORT = 8798, ORIGIN = `http://localhost:${PORT}`;

let n = 0, bad = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const check = (cond, msg) => { if (ANY) { if (!cond) { bad++; console.log(`   ! ${msg}`); } } else assert.ok(cond, msg); };

const w = world();
const spotify = await readFile(join(ROOT, "tests/photos/tall.webp"));
const fetcher = async (u, init) => new URL(u).host === "i.scdn.co" ? new Response(new Uint8Array(spotify), { headers: { "Content-Type": "image/webp" } }) : w.fetcher(u, init);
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
await new Promise(res => server.listen(PORT, res));
const quiet = console.error; console.error = () => {};
const browser = await chromium.launch();
const draft = () => w.pages.get(w.accounts[0].id).draft.bio;
const key = u => String(u || "").replace(/^\/media\//, "");
const bytes = u => w.r2.get(key(u))?.b?.byteLength || 0;

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem("map.session", JSON.stringify({ access_token: "good", refresh_token: "r", expires_at: 4e9 })));
  await ctx.route(SHOTS ? /youtube|ytimg|noembed|open\.spotify\.com|bandsintown|itunes/ : /fonts\.(googleapis|gstatic)\.com|youtube|ytimg|noembed|open\.spotify\.com|bandsintown|itunes/, rt => rt.abort());
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));

  // two big photos: the one given, or a test photo enlarged to 3000 pixels tall (the second one mirrored)
  const tmp = join(tmpdir(), "photo-quality"); await mkdir(tmp, { recursive: true });
  const src = PHOTO ? await readFile(PHOTO) : await readFile(join(ROOT, "tests/photos/tall.webp"));
  const big = async flip => {
    const b64 = await page.evaluate(async ([data, flip, up]) => {
      const img = new Image(); img.src = data; await img.decode();
      const k = up ? 3000 / img.height : 1, c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; if (flip) { g.translate(c.width, 0); g.scale(-1, 1); } g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", .95).split(",")[1];
    }, [`data:image/${PHOTO ? "jpeg" : "webp"};base64,${src.toString("base64")}`, flip, !PHOTO]);
    const f = join(tmp, `photo-${flip ? 2 : 1}.jpg`); await writeFile(f, Buffer.from(b64, "base64")); return f;
  };

  await page.goto(ORIGIN + "/dashboard");
  await page.waitForFunction(() => /is ready|couldn.t/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 120000 });
  const spotifyPhoto = draft().photo;
  check(/^\/media\//.test(spotifyPhoto) && bytes(spotifyPhoto), "the Spotify photo is stored with us");
  const [f1, f2] = [await big(false), await big(true)];

  async function upload(f) {
    const before = draft().photo;
    await page.setInputFiles("#photoIn", f);
    await page.waitForFunction(() => /is ready|couldn.t/.test(document.querySelector("#toast")?.textContent || "") && /Your photo is ready/.test(document.querySelector("#toast").textContent), null, { timeout: 120000 }).catch(() => {});
    for (let i = 0; i < 40 && !(draft().photo !== before && draft().cutout && draft().cutoutFor === draft().photo); i++) await page.waitForTimeout(250);
    await page.evaluate(() => document.querySelector('[data-gs="profile"]').click()); // Save bio
    await page.waitForTimeout(300);
    await page.locator("[data-publish]:visible").first().click();
    await page.waitForFunction(() => /Published/.test(document.querySelector("#toast")?.textContent || ""), null, { timeout: 10000 });
    await page.waitForTimeout(1500);
    return { photo: draft().photo, cut: draft().cutout };
  }
  const size = u => page.evaluate(async u => { const i = new Image(); i.src = u; await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, u);

  const one = await upload(f1);
  check(/^\/media\//.test(one.photo) && /^\/media\//.test(one.cut), `the uploaded photo and its cut-out are stored with us (${one.photo}, ${one.cut})`);
  const [pw, ph] = await size(one.photo), [cw, ch] = await size(one.cut);
  check(Math.max(pw, ph) === 2048, `the photo is kept at 2048 pixels on its long side (${pw} x ${ph})`);
  check(cw === pw && ch === ph, `the cut-out is the same size as the photo (${cw} x ${ch})`);
  const kb = Math.round((bytes(one.photo) + bytes(one.cut)) / 1024);
  check(kb < 1500, `photo + cut-out take ${kb} KB of storage (photo ${Math.round(bytes(one.photo) / 1024)} KB, cut-out ${Math.round(bytes(one.cut) / 1024)} KB)`);
  ok(`a big photo is stored at ${pw} x ${ph} with a matching cut-out, ${kb} KB together`);

  const two = await upload(f2);
  check(two.photo !== one.photo && bytes(two.photo) && bytes(two.cut), "the second photo and its cut-out are stored");
  await page.waitForTimeout(1500);
  check(!w.r2.has(key(one.photo)) && !w.r2.has(key(one.cut)), "after Publish, the replaced photo and cut-out are deleted from storage");
  check(w.r2.has(key(spotifyPhoto)), "the Spotify photo is kept (for Use the original photo)");
  ok("replacing a photo frees the old one's storage after Publish; the Spotify photo stays");

  // the published page on every screen shape
  const live = await ctx.newPage(); live.on("pageerror", e => errors.push(e.message));
  for (const [label, width, height] of [["phone", 390, 844], ["phone sideways", 844, 390], ["tablet", 820, 1180], ["tablet sideways", 1180, 820], ["laptop", 1440, 900], ["big desktop", 1920, 1080]]) {
    await live.setViewportSize({ width, height });
    await live.goto(`${ORIGIN}/p/${w.accounts[0].slug}`);
    await live.waitForFunction(() => { const c = document.querySelector("#bioCut"), p = document.querySelector("#bioPhoto"); return p?.complete && p.naturalWidth && (!c || (c.complete && c.naturalWidth)); }, null, { timeout: 15000 });
    const got = await live.evaluate(() => ({ p: document.querySelector("#bioPhoto").getAttribute("src"), w: document.querySelector("#bioPhoto").naturalWidth, h: document.querySelector("#bioPhoto").naturalHeight, cut: document.querySelector("#bioCut")?.getAttribute("src") || "" }));
    check(got.p === two.photo && Math.max(got.w, got.h) === 2048 && got.cut === two.cut, `${label}: the page shows the new 2048-pixel photo and its cut-out (${got.w} x ${got.h})`);
    if (SHOTS && label === "laptop") { await mkdir(SHOTS, { recursive: true }); await live.waitForTimeout(600); await live.locator("#bio").screenshot({ path: join(SHOTS, "laptop-bio.png") }); }
  }
  check(!errors.length, `no script errors (${errors.join("; ")})`);
  ok("the published page shows the sharp photo on phone, tablet, laptop and big desktop, upright and sideways");
  await ctx.close();
} finally { await browser.close(); server.close(); console.error = quiet; }
if (bad) { console.log(`${bad} problem(s) found.`); process.exit(1); }
console.log(`All ${n} photo quality checks passed.`);
