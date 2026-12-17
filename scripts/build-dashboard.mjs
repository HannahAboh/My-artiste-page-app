// Makes the live dashboard (web/dashboard.html) from the clickable prototype (dashboard/prototype.html).
// The prototype stays exactly as designed with Joshua; this connects it to the real server:
//   dashboard/loader.js  signs in and loads the artist's real page, fans, earnings and bookings
//   dashboard/patch.js   saves, publishes, uploads photos and sets up payouts for real
// Run: npm run dashboard   (npm test checks web/dashboard.html is up to date)
import { readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = f => readFile(join(ROOT, f), "utf8");

// Brand colours live in one place: the :root block of web/assets/site.css (front page, sign-up, log-in).
// The dashboard uses the same ones (Joshua, 15 Dec 2026), copied into the prototype between brand:start and brand:end.
const BRAND = ["bg", "ink", "body", "soft", "card", "acc", "accink", "band", "bandink", "fd"]; // fd = heading font (Paper and ink, 16 Dec)
export async function brandBlock() {
  const css = await read("web/assets/site.css"), root = css.slice(css.indexOf(":root{"), css.indexOf("}", css.indexOf(":root{")));
  return BRAND.map(n => {
    const m = root.match(new RegExp(`--${n}:\\s*([^;]+);`));
    if (!m) throw new Error(`web/assets/site.css: no --${n} in :root`);
    return `  --${n}:${m[1].trim()};`;
  }).join("\n");
}
export const withBrand = (html, block) => html.replace(/(\/\* brand:start \*\/\n)[\s\S]*?(\n\s*\/\* brand:end \*\/)/, (_, a, b) => a + block + b);

export async function buildDashboard() {
  let html = withBrand(await read("dashboard/prototype.html"), await brandBlock());
  const loader = await read("dashboard/loader.js"), patch = await read("dashboard/patch.js");
  const swap = (from, to, times = 1) => {
    const n = html.split(from).length - 1;
    if (n !== times) throw new Error(`dashboard: expected ${times} of ${JSON.stringify(from.slice(0, 60))}, found ${n}. The prototype changed; update scripts/build-dashboard.mjs.`);
    html = html.split(from).join(to);
  };
  swap('<meta charset="utf-8">\n<title>', '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<meta name="robots" content="noindex">\n<title>');
  swap("<title>Artist Dashboard (first time)</title>", "<title>Your dashboard</title>\n<style>html:not(.live-ready) body{visibility:hidden}#login{display:none!important}</style>");
  swap('const TODAY = new Date("2026-11-27T12:00:00");', "const TODAY = new Date();");
  swap("let state = { signedIn:false, draft:clone(START), published:clone(START) };", "let state = window.LIVE.state(START, clone);");
  swap('try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && s.draft) state = { ...state, ...s, draft:{ ...clone(START), ...s.draft }, published:{ ...clone(START), ...s.published } }; } catch(e){}', "");
  swap("const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch(e){} };", "const save = () => { if (window.LIVE_SAVE) window.LIVE_SAVE(); };");
  swap('D().photo = c.toDataURL("image/jpeg", .85); renderPhoto(); changed(); toast("Photo added. Check it in the preview.");',
    'toast("Uploading your photo…"); window.LIVE.upload(c).then(u => { D().photo = u; renderPhoto(); changed(); toast("Photo added. Check it in the preview."); }, err => toast(err.message));');
  swap('res(c.toDataURL("image/jpeg", .78));', "window.LIVE.upload(c).then(res, err => { toast(err.message); res(null); });");
  swap('toast("Published. In the real version fans would see it now.");', "livePublish();", 2);
  swap("const fanWhen = f => {", "const fanWhen = f => { if (f[4]) return fmtWhen(f[4]);");
  swap("const spId = v => (String(v).match(/open\\.spotify\\.com\\/(?:intl-[\\w-]+\\/)?artist\\/([A-Za-z0-9]{22})/) || [])[1];",
    "const spId = v => (String(v).match(/open\\.spotify\\.com\\/(?:intl-[\\w-]+\\/)?(?:artist|show)\\/([A-Za-z0-9]{22})/) || [])[1];");
  // the Alerts list is filled from real data, so "what's new" is worked out by date (dashboard/patch.js)
  swap("const actNew = kind =>", "let actNew = kind =>");
  // Joshua (5 Dec): artists sign in from the "Payment successful" screen, so choosing a password is a to-do item
  swap('    ["spotify", "Your page is built from Spotify", "Your name, photo and songs are already in", () => true, "page:g-music"],\n',
    '    ["spotify", "Your page is built from Spotify", "Your name, photo and songs are already in", () => true, "page:g-music"],\n    ["password", "Set up your password", "So you can sign in on any phone or laptop", d => !!d.hasPassword, "settings:pw"],\n');
  // prototype-only bits that must never show to real artists
  swap('\n      <button class="link small setup-reset" type="button" id="setupReset">Prototype: start over as a new artist</button>`;', "`;");
  swap(' <button class="link" type="button" id="stFakeConfirm">(Prototype: pretend I tapped it)</button>', "");
  swap("/* ---------- start ---------- */", patch + "\n/* ---------- start ---------- */");
  swap("<script>\n(() => {", '<script type="module">\n' + loader + "\n</script>\n<script type=\"text/plain\" id=\"dashMain\">\n(() => {");
  return html.replace(/<\/body>\s*<\/html>\s*$/, "") + "\n<script src=\"/assets/pw-eye.js\" defer></script>\n</body>\n</html>\n";
}

// The owner's dashboard (web/owner.html) is made from dashboard/owner.html with the artist dashboard's own
// styles copied in, so the two always look the same (Joshua, 15 Dec 2026: "like the normal dashboard").
export async function buildOwner() {
  const proto = withBrand(await read("dashboard/prototype.html"), await brandBlock());
  const css = proto.slice(proto.indexOf("<style>") + 7, proto.indexOf("</style>"));
  const ios = (proto.match(/<script>\(function\(\)\{var n=navigator;[^\n]*<\/script>/) || [])[0];
  const fonts = (proto.match(/<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^\n]*>/) || [])[0];
  if (!css.includes(".side-rail") || !ios || !fonts) throw new Error("owner: the prototype changed; update buildOwner in scripts/build-dashboard.mjs.");
  const page = await read("dashboard/owner.html");
  for (const mark of ["<!-- dashboard-head -->", "/* dashboard-styles */"]) if (page.split(mark).length !== 2) throw new Error(`dashboard/owner.html needs ${mark} once`);
  return page.replace("<!-- dashboard-head -->", () => `${ios}\n<link rel="preconnect" href="https://fonts.googleapis.com">\n${fonts}`).replace("/* dashboard-styles */", () => css.trim());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // keep the prototype's copy of the brand colours in step too
  const proto = await read("dashboard/prototype.html"), synced = withBrand(proto, await brandBlock());
  if (synced !== proto) { await writeFile(join(ROOT, "dashboard", "prototype.html"), synced); console.log("Copied brand colours into dashboard/prototype.html"); }
  await writeFile(join(ROOT, "web", "dashboard.html"), await buildDashboard());
  console.log("Made web/dashboard.html");
  await writeFile(join(ROOT, "web", "owner.html"), await buildOwner());
  console.log("Made web/owner.html");
}
