// Finds each release on other streaming services, so the Listen section shows more than Spotify (Joshua, 14 Dec).
// Spotify only ever tells us about Spotify. These two services have free, public look-ups with no key or account:
//   - Apple Music (Apple's iTunes Search API)
//   - Deezer (Deezer's public API)
// YouTube Music, Audiomack, Boomplay, Tidal and Amazon Music have no free look-up, so the page gives them a button
// that searches that service for the artist and song (see SITE.searchFallback in template/page.html).
// We don't use song.link/Odesli: its free API is being shut down.
// Nothing here can break sign-up: any failure just means fewer links, never an error.

export const norm = t => String(t || "").toLowerCase()
  .replace(/\s+-\s+(single|ep|album)\s*$/i, "")
  .replace(/\(.*?\)|\[.*?\]/g, "")
  .replace(/&/g, "and")
  .normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9]/g, "");

// Each look-up keeps a short log (address + answer code), shown by /api/spotify?links=1 so problems can be seen on the live system.
export function makeGet(fetcher, log) {
  return async (url, ms = 6000) => {
    const at = url.replace(/^https:\/\//, "").split("&")[0];
    try {
      const r = await Promise.race([fetcher(url, { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; MyArtistPage/1.0)" } }), new Promise((_, no) => setTimeout(() => no(new Error("slow")), ms))]);
      log.push(`${at} ${r?.status}`);
      return r && r.ok ? await r.json() : null;
    } catch (e) { log.push(`${at} ${e.message}`); return null; }
  };
}

/** Picks the right same-name artist: the one whose releases match the most Spotify release titles. */
function bestMatch(candidates, titles) {
  let best = null;
  for (const c of candidates) {
    const hits = c.releases.filter(r => titles.has(norm(r.title))).length;
    if (hits && (!best || hits > best.hits)) best = { ...c, hits };
  }
  // an artist with no releases on Spotify yet: only trust an exact name match when it's the only one
  if (!best && !titles.size && candidates.length === 1) best = { ...candidates[0], hits: 0 };
  return best;
}

async function apple(get, name, titles, knownId) {
  for (const country of ["us", "ng", "gb"]) {
    // the artist's own Apple Music link (Music links), when they have one, is used straight away
    let ids = knownId ? [Number(knownId)] : [];
    if (!ids.length) {
      const s = await get(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=5&country=${country}`);
      ids = (s?.results || []).filter(a => a.artistId && norm(a.artistName) === norm(name)).map(a => a.artistId).slice(0, 3);
    }
    if (!ids.length) continue;
    const l = await get(`https://itunes.apple.com/lookup?id=${ids.join(",")}&entity=album&limit=200&country=${country}`);
    const rows = l?.results || [];
    const cands = ids.map(id => {
      const who = rows.find(x => x.wrapperType === "artist" && x.artistId === id);
      return {
        url: (who?.artistLinkUrl || `https://music.apple.com/${country}/artist/${id}`).split("?")[0],
        releases: rows.filter(x => x.wrapperType === "collection" && x.artistId === id && x.collectionViewUrl)
          .map(x => ({ title: x.collectionName, url: x.collectionViewUrl.split("?")[0] })),
      };
    });
    const m = bestMatch(cands, titles);
    if (m) return m;
  }
  return null;
}

async function deezer(get, name, titles) {
  const s = await get(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=5`);
  const found = (s?.data || []).filter(a => a.id && norm(a.name) === norm(name)).slice(0, 3);
  const cands = [];
  for (const a of found) {
    const l = await get(`https://api.deezer.com/artist/${a.id}/albums?limit=100`);
    cands.push({ url: a.link || `https://www.deezer.com/artist/${a.id}`, releases: (l?.data || []).filter(x => x.link).map(x => ({ title: x.title, url: x.link })) });
  }
  return bestMatch(cands, titles);
}

/**
 * Looks up the artist (from spotify.js lookup) on Apple Music and Deezer.
 * Returns { artist: { "Apple Music": url, Deezer: url }, releases: Map(normTitle -> [[platform, url], ...]) }.
 * Podcasts are skipped (these look-ups are for music).
 */
export async function findOtherLinks(found, fetcher = fetch, { appleArtist = "" } = {}) {
  const out = { artist: {}, releases: new Map(), log: [] };
  const get = makeGet(fetcher, out.log);
  const knownId = String(appleArtist || "").match(/music\.apple\.com\/.*artist\/(?:[^/]+\/)?(\d+)/)?.[1] || "";
  if (!found || found.kind === "show" || !found.name) return out;
  const titles = new Set((found.releases || []).map(r => norm(r.title)).filter(Boolean));
  // at most 10 seconds in all, so a slow service never holds up sign-up
  const cap = p => Promise.race([p.catch(() => null), new Promise(res => setTimeout(() => res(null), 10000))]);
  const [am, dz] = await Promise.all([cap(apple(get, found.name, titles, knownId)), cap(deezer(get, found.name, titles))]);
  for (const [plat, m] of [["Apple Music", am], ["Deezer", dz]]) {
    if (!m) continue;
    out.artist[plat] = m.url;
    for (const r of m.releases) {
      const k = norm(r.title); if (!titles.has(k)) continue;
      const list = out.releases.get(k) || [];
      if (!list.some(l => l[0] === plat)) list.push([plat, r.url]);
      out.releases.set(k, list);
    }
  }
  return out;
}

/** Adds the found links to Spotify's releases (as r.more), keeping Spotify's own data as it is. */
export async function withOtherLinks(found, fetcher = fetch, opts = {}) {
  if (!found) return found;
  const other = await findOtherLinks(found, fetcher, opts);
  return {
    ...found,
    otherArtist: other.artist,
    lookupLog: other.log,
    releases: (found.releases || []).map(r => ({ ...r, more: other.releases.get(norm(r.title)) || [] })),
  };
}
