// "Add a song" in Music links (Joshua, 14 Dec): the artist pastes a link to ANY song they choose, from any app
// (Spotify, Apple Music, Audiomack, Boomplay, YouTube / YouTube Music, Deezer, Tidal, Amazon Music, SoundCloud).
// We read the song's title, artist and cover from that link, then find the same song on Spotify, Apple Music and
// Deezer (the services with free look-ups). Every other app gets a search button on the page.
// Nothing here throws: a link we can't read comes back as { error } with plain words, and the artist can type the title.
import { norm, makeGet } from "./links.js";
import { parseSpotifyLink } from "./spotify.js";

const PLATFORMS = [
  ["Spotify", /(?:open|play)\.spotify\.com|^spotify:/],
  ["Apple Music", /music\.apple\.com|itunes\.apple\.com/],
  ["YouTube Music", /music\.youtube\.com/],
  ["YouTube", /(?:^|\.)youtube\.com|youtu\.be/],
  ["Audiomack", /audiomack\.com/],
  ["Boomplay", /boomplay(?:music)?\.com|boomplay\.page\.link/],
  ["Deezer", /deezer\.com|deezer\.page\.link/],
  ["Tidal", /tidal\.com/],
  ["Amazon Music", /music\.amazon\.|amazon\.[a-z.]+\/music/],
  ["SoundCloud", /soundcloud\.com|on\.soundcloud\.com/],
];
export const SONG_APPS = "Spotify, Apple Music, Audiomack, Boomplay, YouTube Music, Deezer, Tidal, Amazon Music or SoundCloud";

/** Which app a link is from, or "" if it isn't a music link we know. */
export function platformOf(link) {
  let u; try { u = new URL(/^https?:\/\//i.test(link) ? link : "https://" + link); } catch { return ""; }
  if (!/^https?:$/.test(u.protocol)) return "";
  // the app's name must be in the address's host, not just its path (so evil.com/music.apple.com isn't read)
  const host = u.hostname.toLowerCase(), first = host + "/" + (u.pathname.split("/")[1] || "");
  // pen test 2: and the host must END with the app's own domain (tidal.com.evil.example made our server fetch evil.example)
  if (!/(^|\.)(spotify\.com|apple\.com|youtube\.com|youtu\.be|audiomack\.com|boomplay(music)?\.com|deezer\.com|deezer\.page\.link|boomplay\.page\.link|tidal\.com|soundcloud\.com|amazon\.[a-z]{2,3}(\.[a-z]{2})?)$/.test(host)) return "";
  return (PLATFORMS.find(([, re]) => re.test(host) || (/^(?:www\.)?amazon\.[a-z.]+\/music$/.test(first) && re.test(first))) || [""])[0];
}

const title = s => String(s || "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().replace(/\b\w/g, c => c.toUpperCase());
const big = u => String(u || "").replace(/\/\d+x\d+(bb)?\./, "/600x600bb.");
const year = d => String(d || "").slice(0, 4);
// "(Official Video)", "[Lyric Video]", "| Audiomack" and the like
const tidy = t => String(t || "")
  .replace(/\s*[([]\s*(official\s*)?(music\s*)?(video|audio|visuali[sz]er|lyrics?\s*video|lyric|lyrics|live|performance video)[^)\]]*[)\]]/gi, "")
  .replace(/\s*[|•]\s*(audiomack|boomplay|tidal|deezer|amazon music|soundcloud|spotify|apple music|youtube( music)?).*$/i, "")
  .replace(/\s+on\s+(audiomack|boomplay|tidal|deezer|amazon music|soundcloud|spotify|apple music)\s*$/i, "")
  .replace(/\s+(mp3\s+)?(free\s+)?download\b.*$/i, "").replace(/\s+(mp3|lyrics)(\s*(&|and)\s*lyrics)?\s*$/i, "")
  .replace(/^(listen to|stream|download)\s+/i, "")
  .replace(/\s+/g, " ").trim();
/** Splits "Artist - Song", "Song - Artist", "Song by Artist" using the artist's name when we know it. */
function split(raw, artist) {
  const t = tidy(raw), a = norm(artist);
  const by = t.match(/^(.*?)\s+by\s+(.+)$/i);
  if (by) return { title: by[1].trim(), artist: by[2].trim() };
  const parts = t.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    if (a && norm(parts[0]).includes(a)) return { title: parts.slice(1).join(" - "), artist: parts[0] };
    if (a && norm(parts[parts.length - 1]).includes(a)) return { title: parts.slice(0, -1).join(" - "), artist: parts[parts.length - 1] };
    return { title: parts.slice(1).join(" - "), artist: parts[0] };
  }
  return { title: t, artist: "" };
}
const meta = (html, prop) => {
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, "i"));
  const c = m && m[0].match(/content=["']([^"']*)["']/i);
  return c ? c[1].replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').trim() : "";
};

export function makeSongs(env, fetcher = fetch, spotify = null) {
  const log = [];
  const get = makeGet(fetcher, log);
  async function page(url) {
    try {
      const r = await Promise.race([fetcher(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; MyArtistPage/1.0)", Accept: "text/html" } }), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 6000))]);
      log.push(`${url.replace(/^https:\/\//, "").slice(0, 60)} ${r.status}`);
      return r.ok ? { html: (await r.text()).slice(0, 300000), url: r.url || url } : null;
    } catch (e) { log.push(`${url.slice(8, 60)} ${e.message}`); return null; }
  }

  // Apple's look-up service (itunes.apple.com) answers our server "429 too many requests" (Cloudflare's shared
  // addresses, seen live 15 Dec), but Apple Music's own web pages (music.apple.com) still open. So when the look-up
  // fails we read the song's page, and find songs on the artist's Apple Music page.
  /** A pasted Apple Music link, read from its web page: og:title is "Dream by Hannah Aboh on Apple Music". */
  async function applePage(link, u) {
    const p = await page(link);
    if (!p) return null;
    const og = (meta(p.html, "og:title") || "").replace(/^\u200e/, "").replace(/\s+on Apple\s*Music\s*$/i, "");
    const at = og.lastIndexOf(" by ");
    if (at < 1) return null;
    const name = og.slice(0, at).trim(), track = u.searchParams.has("i") || /\/song\//.test(u.pathname);
    const kind = (name.match(/\s+-\s+(Single|EP)$/i) || [])[1];
    const art = p.html.match(/https:\/\/music\.apple\.com\/[a-z]{2}\/artist\/[^"'\s<>?]+\/\d+/);
    if (art) appleArtistSeen = art[0];
    return { title: name.replace(/\s+-\s+(Single|EP)$/i, ""), artist: og.slice(at + 4).trim(), cover: meta(p.html, "og:image").replace(/\/\d+x\d+\w*-?\d*\.(jpg|png|webp)$/i, "/600x600bb.$1"),
      year: year(meta(p.html, "music:release_date")), kind: track ? "track" : "album", type: track ? "Single" : kind ? (/ep/i.test(kind) ? "EP" : "Single") : "Album" };
  }
  /** Apple's address name for a title: "He’s Got You" -> "hes-got-you", "The Medley (Cover) [Cover]" -> "the-medley-cover-cover". */
  const appleSlug = t => String(t || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  /** The song (or album) on an Apple Music web page (the artist's page, or a search), matched by its address name. */
  function appleLinkIn(html, song, cc) {
    const want = appleSlug(song.title), album = song.kind === "album";
    const re = /(?:https:\/\/music\.apple\.com)?\/([a-z]{2})\/(album|song)\/([a-z0-9-]+)\/(\d+)(\?i=\d+)?/g;
    for (const m of html.matchAll(re)) {
      const slug = m[3].replace(/-(single|ep)$/, ""), isTrack = m[2] === "song" || !!m[5];
      if (slug !== want || isTrack === album) continue;
      return `https://music.apple.com/${m[1] || cc}/${m[2]}/${m[3]}/${m[4]}${m[5] || ""}`;
    }
    return "";
  }
  async function appleFromPages(song, artist, appleArtist) {
    const known = String(appleArtist || appleArtistSeen || "").match(/^https:\/\/music\.apple\.com\/([a-z]{2})\/artist\/[^?#]+?\/\d+/);
    const cc = known?.[1] || "us";
    const pages = known ? [known[0], `${known[0]}/see-all?section=top-songs`, `${known[0]}/see-all?section=singles`, `${known[0]}/see-all?section=full-albums`]
      : [`https://music.apple.com/us/search?term=${encodeURIComponent(`${artist} ${song.title}`)}`];
    for (const url of pages) {
      const p = await page(url);
      const hit = p && appleLinkIn(p.html, song, cc);
      if (hit) return hit;
    }
    return "";
  }
  let appleArtistSeen = "";

  /** What a pasted link says about its song: { title, artist, cover, year, type, kind: "track"|"album" }. */
  async function read(link, platform, artistHint) {
    const u = new URL(/^https?:\/\//i.test(link) ? link : "https://" + link);
    if (platform === "Spotify") {
      const ref = parseSpotifyLink(link);
      if (!ref || !spotify || !["track", "album"].includes(ref.type)) return null;
      const t = await spotify.api(`${ref.type}s/${ref.id}`);
      if (!t) return null;
      const al = ref.type === "album" ? t : t.album || {};
      return { title: t.name, artist: t.artists?.[0]?.name || "", cover: (al.images || [])[0]?.url || "", year: year(al.release_date), kind: ref.type,
        type: ref.type === "album" ? (al.album_type === "album" ? "Album" : (al.total_tracks || 1) >= 4 ? "EP" : "Single") : "Single", url: ref.url };
    }
    if (platform === "Apple Music") {
      const cc = u.pathname.match(/^\/([a-z]{2})\//)?.[1] || "us";
      const id = u.searchParams.get("i") || u.pathname.match(/\/(\d+)\/?$/)?.[1];
      if (!id) return null;
      const r = (await get(`https://itunes.apple.com/lookup?id=${id}&country=${cc}`))?.results?.[0];
      if (!r) return applePage(link, u);
      const track = r.wrapperType === "track";
      return { title: (track ? r.trackName : r.collectionName || "").replace(/\s+-\s+(Single|EP)$/i, ""), artist: r.artistName || "", cover: big(r.artworkUrl100), year: year(r.releaseDate),
        kind: track ? "track" : "album", type: track ? "Single" : /-\s*EP$/i.test(r.collectionName) ? "EP" : (r.trackCount || 1) > 1 ? "Album" : "Single" };
    }
    if (platform === "Deezer") {
      let path = u.pathname;
      if (!/\/(track|album)\/\d+/.test(path)) { const p = await page(link); if (!p) return null; path = new URL(p.url).pathname; } // short share links
      const m = path.match(/\/(track|album)\/(\d+)/); if (!m) return null;
      const r = await get(`https://api.deezer.com/${m[1]}/${m[2]}`);
      if (!r || r.error) return null;
      const al = m[1] === "album" ? r : r.album || {};
      return { title: r.title, artist: r.artist?.name || "", cover: al.cover_xl || al.cover_big || "", year: year(r.release_date || al.release_date), kind: m[1] === "album" ? "album" : "track",
        type: m[1] === "album" ? (r.record_type === "ep" ? "EP" : r.record_type === "single" ? "Single" : "Album") : "Single", url: `https://www.deezer.com/${m[1]}/${m[2]}` };
    }
    if (platform === "YouTube" || platform === "YouTube Music") {
      const id = (link.match(/(?:youtu\.be\/|[?&]v=|embed\/|shorts\/)([\w-]{11})/) || [])[1];
      if (!id) return null;
      const r = await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + id)}`);
      if (!r?.title) return null;
      const channel = String(r.author_name || "").replace(/\s*-\s*Topic$/i, "").replace(/VEVO$/i, "");
      const s = split(r.title, artistHint || channel);
      return { title: s.title, artist: s.artist || channel, cover: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, year: "", kind: "track", type: "Single", url: `https://music.youtube.com/watch?v=${id}` };
    }
    if (platform === "SoundCloud") {
      const r = await get(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(link)}`);
      if (!r?.title) return null;
      const s = split(r.title, artistHint || r.author_name);
      return { title: s.title, artist: s.artist || r.author_name || "", cover: r.thumbnail_url || "", year: "", kind: "track", type: "Single" };
    }
    // Audiomack: audiomack.com/<artist>/song/<song-name>: the address itself has both names (its page title is
    // only "Music platform empowering artists & fans" to a server, seen live 15 Dec)
    if (platform === "Audiomack") {
      const m = u.pathname.match(/^\/([^/]+)\/(song|album)\/([^/?#]+)/);
      if (m) return { title: title(decodeURIComponent(m[3])), artist: artistHint || title(decodeURIComponent(m[1])), cover: "", year: "", kind: m[2] === "album" ? "album" : "track", type: m[2] === "album" ? "Album" : "Single" };
    }
    // Boomplay, Tidal, Amazon Music: the song's own web page says its name (og:title)
    const p = await page(link);
    const og = p ? meta(p.html, "og:title") || (p.html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "" : "";
    // a page title that doesn't mention the artist is the app's own slogan, not the song
    if (artistHint && !norm(og).includes(norm(artistHint))) return null;
    const s = split(og, artistHint);
    let t = s.title, a = s.artist;
    // a page that only says the app's name ("Boomplay", "TIDAL") doesn't tell us the song
    if (!t || /^(boomplay|audiomack|tidal|amazon music|amazoncom|deezer|soundcloud|spotify|apple music|youtube( music)?|music|home)$/.test(String(t).toLowerCase().replace(/[^a-z ]/g, "").trim())) return null;
    return { title: t, artist: a, cover: p ? meta(p.html, "og:image") : "", year: "", kind: /\/album/.test(u.pathname) ? "album" : "track", type: /\/album/.test(u.pathname) ? "Album" : "Single" };
  }

  const same = (x, want) => norm(x) === norm(want) || (norm(x).startsWith(norm(want)) && norm(want).length >= 4);
  const by = (x, artist) => !artist || norm(x).includes(norm(artist)) || norm(artist).includes(norm(x));

  /** The same song on Spotify, Apple Music and Deezer: [[platform, url], ...] plus a cover/year if we were missing one. */
  async function findElsewhere(song, artist, skip, appleArtist) {
    const album = song.kind === "album", found = [], extra = {};
    // Apple writes "He’s Got You" with a curly apostrophe; search services only find the plain one (seen live 15 Dec)
    const plain = t => String(t || "").replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"');
    song = { ...song, title: plain(song.title) }; artist = plain(artist);
    const jobs = [];
    if (skip !== "Spotify" && spotify) jobs.push((async () => {
      const r = await spotify.api(`search?type=${album ? "album" : "track"}&limit=10&q=${encodeURIComponent(`${album ? "album" : "track"}:${song.title} artist:${artist}`)}`);
      const hit = (r?.[album ? "albums" : "tracks"]?.items || []).find(x => same(x.name, song.title) && (x.artists || []).some(a => by(a.name, artist)));
      if (hit) { found.push(["Spotify", hit.external_urls?.spotify || `https://open.spotify.com/${album ? "album" : "track"}/${hit.id}`]); const al = album ? hit : hit.album || {}; extra.cover = (al.images || [])[0]?.url; extra.year = year(al.release_date); }
    })());
    if (skip !== "Apple Music") jobs.push((async () => {
      for (const cc of ["us", "ng"]) {
        const r = await get(`https://itunes.apple.com/search?term=${encodeURIComponent(`${artist} ${song.title}`)}&entity=${album ? "album" : "song"}&limit=15&country=${cc}`);
        const hit = (r?.results || []).find(x => same(album ? String(x.collectionName).replace(/\s+-\s+(Single|EP)$/i, "") : x.trackName, song.title) && by(x.artistName, artist));
        if (hit) { found.push(["Apple Music", (album ? hit.collectionViewUrl : hit.trackViewUrl || hit.collectionViewUrl).replace(/[?&]uo=\d+/, "").replace(/\?$/, "")]); extra.appleCover = big(hit.artworkUrl100); extra.year = extra.year || year(hit.releaseDate); return; }
      }
      const fromPage = await appleFromPages(song, artist, appleArtist);
      if (fromPage) found.push(["Apple Music", fromPage]);
    })());
    if (skip !== "Deezer") jobs.push((async () => {
      const kind = album ? "/album" : "";
      let r = await get(`https://api.deezer.com/search${kind}?q=${encodeURIComponent(`artist:"${artist}" ${album ? "album" : "track"}:"${song.title}"`)}&limit=10`);
      let hit = (r?.data || []).find(x => same(x.title, song.title) && by(x.artist?.name, artist));
      // Deezer sometimes refuses the detailed search (403, seen live 15 Dec): try a plain one
      if (!hit) { r = await get(`https://api.deezer.com/search${kind}?q=${encodeURIComponent(`${artist} ${song.title}`)}&limit=10`); hit = (r?.data || []).find(x => same(x.title, song.title) && by(x.artist?.name, artist)); }
      // and then the title alone, picking the artist's own from the results
      if (!hit) { r = await get(`https://api.deezer.com/search${kind}?q=${encodeURIComponent(song.title)}&limit=25`); hit = (r?.data || []).find(x => same(x.title, song.title) && by(x.artist?.name, artist)); }
      if (hit?.link) { found.push(["Deezer", hit.link]); extra.deezerCover = album ? hit.cover_xl : hit.album?.cover_xl; }
    })());
    await Promise.race([Promise.all(jobs), new Promise(res => setTimeout(res, 12000))]);
    return { found, extra };
  }

  return {
    log,
    /**
     * Everything for one "Add a song": { song: { title, artist, type, year, cover, links } } or { error }.
     * artistName = the page's name (helps split "Artist - Song" titles); typedTitle = the title the artist typed, when we couldn't read the link.
     */
    async add(link, { artistName = "", typedTitle = "", appleArtist = "" } = {}) {
      link = String(link || "").trim();
      const platform = platformOf(link);
      if (!platform) return { error: `That doesn't look like a song link. Paste a link to one song from ${SONG_APPS}.` };
      if (platform === "Spotify" && /\/(artist|show|playlist)\//.test(link)) return { error: "That's a profile or playlist link. Open one song in Spotify, tap Share, then Copy link, and paste it here." };
      if (platform === "Apple Music" && /\/(artist|playlist)\//.test(link)) return { error: "That's a profile or playlist link. Open one song in Apple Music, tap Share, then Copy link, and paste it here." };
      const got = typedTitle ? { title: String(typedTitle).trim().slice(0, 120), artist: artistName, kind: "track", type: "Single", cover: "", year: "" } : await read(link, platform, artistName).catch(() => null);
      if (!got?.title) return { error: "We couldn't read the song's name from that link. Type the song title below and tap Add song again.", needTitle: true };
      const artist = got.artist || artistName;
      const pasted = platform === "YouTube" ? "YouTube Music" : platform;
      const own = got.url || link.split("#")[0];
      const { found, extra } = await findElsewhere(got, artist, platform, appleArtist);
      const links = [[pasted, own], ...found.filter(([n]) => n !== pasted)];
      const order = ["Spotify", "Apple Music", "YouTube Music", "YouTube", "Audiomack", "Boomplay", "Deezer", "Tidal", "Amazon Music", "SoundCloud"];
      links.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
      const cover = (platform === "YouTube" || platform === "YouTube Music" ? "" : got.cover) || extra.cover || extra.appleCover || extra.deezerCover || got.cover || "";
      return { song: { title: got.title.slice(0, 120), artist: String(artist).slice(0, 120), type: got.type || "Single", year: got.year || extra.year || "", cover, links } };
    },
  };
}
