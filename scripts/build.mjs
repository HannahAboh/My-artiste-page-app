// Builds one finished page per artist.
//   template/page.html              the shared page design (one for every artist)
//   artists/<slug>/settings.json    that artist's content, colours and on/off switches
//   artists/<slug>/photos/          that artist's photos
// Output: dist/<slug>/index.html plus the artist's photos, ready to upload to any static host.
//
// Run: npm run build            (all artists)
//      npm run build hannah-aboh (one artist)

import { readFile, writeFile, readdir, mkdir, cp, rm, access } from "node:fs/promises";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { PRESETS, render } from "../worker/render.js";

export { render };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECTION_KEYS = ["videos", "listen", "release", "tour", "store", "support", "mailingList", "booking"];
const HEX = /^#[0-9a-f]{6}$/i;

const exists = p => access(p).then(() => true, () => false);
const isLocal = p => typeof p === "string" && p !== "" && !/^(https?:|data:)/.test(p);

/** Returns a list of plain-language problems with an artist's settings (empty when all is well). */
export async function check(site, folder) {
  const problems = [];
  const slug = folder.split(/[\\/]/).pop();
  if (!site.name || typeof site.name !== "string") problems.push("name is missing.");
  if (site.slug !== slug) problems.push(`slug should be "${slug}", the same as the folder name.`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(site.slug || "")) problems.push("slug may only use small letters, numbers and dashes, like hannah-aboh.");
  for (const k of SECTION_KEYS)
    if (typeof site.sections?.[k] !== "boolean") problems.push(`sections.${k} must be true or false.`);
  const t = site.theme;
  if (typeof t === "string") { if (!PRESETS[t]) problems.push(`theme "${t}" is not one of: ${Object.keys(PRESETS).join(", ")}.`); }
  else if (t && typeof t === "object") {
    for (const k of ["background", "text", "main", "accent"])
      if (!HEX.test(t[k] || "")) problems.push(`theme.${k} must be a colour like #1f3550.`);
  } else problems.push("theme is missing.");
  const photos = [site.bio?.photo, site.bio?.cutout, site.bio?.backdrop, site.share?.image].filter(isLocal);
  for (const p of photos) if (!(await exists(join(folder, p)))) problems.push(`photo not found: ${p}`);
  if (!site.bio?.photo) problems.push("bio.photo is missing (the main photo at the top of the page).");
  return problems;
}

const MIME = { ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".avif": "image/avif", ".gif": "image/gif" };

export async function buildArtist(slug, template) {
  const folder = join(ROOT, "artists", slug);
  const site = JSON.parse(await readFile(join(folder, "settings.json"), "utf8"));
  const problems = await check(site, folder);
  if (problems.length) throw new Error(`${slug}:\n  - ${problems.join("\n  - ")}`);
  const out = join(ROOT, "dist", slug);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  // the bio photos are written into the page itself, so they show even if a host or an upload
  // leaves out the photos folder (the folder is still copied for the link-preview image)
  const page = structuredClone(site);
  for (const k of ["photo", "cutout", "backdrop"]) {
    const p = page.bio?.[k];
    if (isLocal(p) && MIME[extname(p).toLowerCase()]) page.bio[k] = `data:${MIME[extname(p).toLowerCase()]};base64,${(await readFile(join(folder, p))).toString("base64")}`;
  }
  await writeFile(join(out, "index.html"), render(template, page));
  if (await exists(join(folder, "photos"))) await cp(join(folder, "photos"), join(out, "photos"), { recursive: true });
  // the link-in-bio page (yourdomain/links) is the same page in a different mode
  await writeFile(join(out, "_redirects"), "/links  /index.html  200\n");
  await writeFile(join(out, "robots.txt"), site.share?.hideFromSearch ? "User-agent: *\nDisallow: /\n" : "User-agent: *\nAllow: /\n");
  return out;
}

export async function artistSlugs() {
  const dirs = await readdir(join(ROOT, "artists"), { withFileTypes: true });
  const slugs = [];
  for (const d of dirs) if (d.isDirectory() && (await exists(join(ROOT, "artists", d.name, "settings.json")))) slugs.push(d.name);
  return slugs.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const template = await readFile(join(ROOT, "template", "page.html"), "utf8");
  const wanted = process.argv.slice(2);
  const slugs = wanted.length ? wanted : await artistSlugs();
  let failed = 0;
  for (const slug of slugs) {
    try { const out = await buildArtist(slug, template); console.log(`Built ${slug} -> ${out.replace(ROOT + "/", "")}/index.html`); }
    catch (e) { failed++; console.error(`Could not build ${e.message}`); }
  }
  if (failed) process.exit(1);
}
