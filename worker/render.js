// Turns the shared template and one artist's settings into the finished page HTML.
// Used by the build script (npm run build) and by the live server on Cloudflare, so both make the same page.

export const PRESETS = { classic: "#f2ece2", linen: "#f2ece4", midnight: "#eef3f8", rose: "#f7eee6", onyx: "#0f0f11" };

export const escHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// JSON that is safe to place inside a <script> tag
export const scriptJson = v => JSON.stringify(v).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, c => "\\u" + c.charCodeAt(0).toString(16));

function headFor(site) {
  const share = site.share || {};
  const title = share.title || [site.name, site.descriptor].filter(Boolean).join(" · ");
  const desc = share.description || site.bio?.short || "";
  const base = (site.siteUrl || "").replace(/\/$/, "");
  const abs = p => (!p ? "" : /^https?:/.test(p) ? p : base ? `${base}/${p.replace(/^\//, "")}` : `/${p.replace(/^\//, "")}`);
  const image = abs(share.image);
  const bg = typeof site.theme === "string" ? PRESETS[site.theme] : site.theme?.background || PRESETS.classic;
  const sameAs = [site.youtube, site.spotifyArtist, site.artistPage, ...["instagram", "tiktok", "threads", "facebook", "x", "linkedin"].map(k => site.socials?.[k])]
    .filter(u => u && /^https?:/.test(u));
  const ld = { "@context": "https://schema.org", "@type": "MusicGroup", name: site.name, description: desc, ...(image && { image }), ...(sameAs.length && { sameAs: [...new Set(sameAs)] }) };
  return [
    `<!doctype html>`,
    `<html lang="en">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`,
    `<title>${escHtml(title)}</title>`,
    share.hideFromSearch ? `<meta name="robots" content="noindex, nofollow">` : "",
    `<meta name="description" content="${escHtml(desc)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${escHtml(site.name)}">`,
    `<meta property="og:description" content="${escHtml(desc)}">`,
    base ? `<meta property="og:url" content="${escHtml(base)}/">` : "",
    image ? `<meta property="og:image" content="${escHtml(image)}">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">` : "",
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    `<meta name="theme-color" content="${escHtml(bg)}">`,
    `<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 24%27%3E%3Ccircle cx=%2712%27 cy=%2712%27 r=%2712%27 fill=%27%231e1814%27/%3E%3Cpath fill=%27%23f2ece2%27 d=%27M10 6v7.1A2.6 2.6 0 1 0 11.4 15.4V9l5-1.2v3.9a2.6 2.6 0 1 0 1.4 2.3V4.6Z%27/%3E%3C/svg%3E">`,
    `<script type="application/ld+json">${scriptJson(ld)}</script>`,
    `<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>`,
  ].filter(Boolean).join("\n");
}

/** Turns the template and one artist's settings into the finished page HTML. */
export function render(template, site) {
  const page = { ...site };
  const first = String(site.name || "").trim().split(/\s+/)[0] || "the artist";
  let html = template
    .replace("{{HEAD}}", () => headFor(site))
    .replace("/*@SITE*/{}/*@END*/", () => scriptJson(page))
    .replaceAll("{{firstName}}", escHtml(first))
    .replaceAll("{{name}}", escHtml(site.name));
  return html;
}

