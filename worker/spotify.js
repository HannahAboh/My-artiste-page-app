// Reads an artist's (or podcast's) public details from Spotify, to fill in a new page.
// Needs SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET from Joshua's Spotify for Developers app.
// Spotify's 2026 rules: only the app owner needs Premium; artists need nothing. Followers, popularity
// and top tracks are no longer given out, so we use name, photo, genres and latest releases.

const LINK = /^(?:https?:\/\/)?(?:open|play)\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?(artist|show|track|album|episode)\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i;
const URI = /^spotify:(artist|show|track|album|episode):([A-Za-z0-9]{22})$/;

/** Any Spotify artist, podcast, song, album or episode link. Returns { type, id, url } or null. */
export function parseSpotifyLink(input) {
  const s = String(input || "").trim();
  const m = s.match(URI) || s.match(LINK);
  if (!m) return null;
  const type = m[1].toLowerCase();
  return { type, id: m[2], url: `https://open.spotify.com/${type}/${m[2]}` };
}

let cached = null; // { token, until }

export function makeSpotify(env, fetcher = fetch, now = () => Date.now()) {
  const ready = !!(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET);

  async function token() {
    if (cached && cached.until > now() + 60000 && cached.id === env.SPOTIFY_CLIENT_ID) return cached.token;
    const r = await fetcher("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`), "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials",
    });
    if (!r.ok) throw new Error(`Spotify sign-in failed (${r.status})`);
    const j = await r.json();
    cached = { token: j.access_token, until: now() + (j.expires_in || 3600) * 1000, id: env.SPOTIFY_CLIENT_ID };
    return cached.token;
  }
  async function get(path, { log = true } = {}) {
    const r = await fetcher(`https://api.spotify.com/v1/${path}`, { headers: { Authorization: `Bearer ${await token()}` } });
    if (!r.ok) {
      if (log) console.error(`Spotify ${r.status} on ${path.split("?")[0]}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
      return null;
    }
    return r.json();
  }
  const bigImage = imgs => (imgs || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || "";
  const kindOf = a => (a.album_type === "album" ? "Album" : a.album_type === "compilation" ? "Album" : (a.total_tracks || 1) >= 4 ? "EP" : "Single");

  async function artist(id) {
    const a = await get(`artists/${id}`);
    if (!a) return null;
    // Spotify lists albums before singles, so asking for both at once can miss a busy artist's newest single.
    // Ask for each kind separately (10 at a time, Spotify's newer limit), then put them together, newest first.
    // If Spotify refuses those, fall back to simpler forms of the same request.
    let items = [];
    for (const g of ["single", "album"]) {
      const r = await get(`artists/${id}/albums?include_groups=${g}&limit=10&market=NG`, { log: false }) || await get(`artists/${id}/albums?include_groups=${g}&limit=10`);
      items.push(...(r?.items || []));
    }
    if (!items.length) {
      for (const q of ["include_groups=album,single&limit=10", "limit=10", ""]) {
        const list = await get(`artists/${id}/albums${q ? "?" + q : ""}`);
        if (list?.items?.length) { items = list.items; break; }
      }
    }
    const list = { items: items.filter(Boolean) };
    const seen = new Set();
    const releases = (list?.items || [])
      .sort((x, y) => String(y.release_date).localeCompare(String(x.release_date)))
      .filter(x => { const k = x.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
      .map(x => ({ title: x.name, type: kindOf(x), year: String(x.release_date || "").slice(0, 4), date: x.release_date, cover: bigImage(x.images), url: x.external_urls?.spotify || `https://open.spotify.com/album/${x.id}` }));
    return { kind: "artist", id, name: a.name, image: bigImage(a.images), genres: a.genres || [], url: `https://open.spotify.com/artist/${id}`, releases };
  }

  async function show(id) {
    const s = await get(`shows/${id}?market=NG`) || await get(`shows/${id}?market=US`);
    if (!s) return null;
    const eps = (s.episodes?.items || []).filter(Boolean).slice(0, 12).map(e => ({
      title: e.name, type: "Episode", year: String(e.release_date || "").slice(0, 4), date: e.release_date, cover: bigImage(e.images) || bigImage(s.images), url: e.external_urls?.spotify || `https://open.spotify.com/episode/${e.id}`,
    }));
    return { kind: "show", id, name: s.name, image: bigImage(s.images), publisher: s.publisher || "", description: String(s.description || "").trim(), genres: [], url: `https://open.spotify.com/show/${id}`, releases: eps };
  }

  return {
    ready,
    /** A plain Spotify Web API call (songs.js uses it for one song and for search). Null when not set up or refused. */
    async api(path) { if (!ready) return null; try { return await get(path, { log: false }); } catch { return null; } },
    /** Everything we can learn from one link. A song or album link finds its main artist. Returns null if nothing found. */
    async lookup(link) {
      const ref = typeof link === "string" ? parseSpotifyLink(link) : link;
      if (!ref || !ready) return null;
      try {
        if (ref.type === "artist") return await artist(ref.id);
        if (ref.type === "show") return await show(ref.id);
        if (ref.type === "track" || ref.type === "album") {
          const t = await get(`${ref.type}s/${ref.id}`);
          const main = t?.artists?.[0]?.id;
          return main ? await artist(main) : null;
        }
        if (ref.type === "episode") {
          const e = await get(`episodes/${ref.id}?market=NG`) || await get(`episodes/${ref.id}?market=US`);
          return e?.show?.id ? await show(e.show.id) : null;
        }
      } catch (e) { console.error("spotify lookup failed", e.message); }
      return null;
    },
  };
}
