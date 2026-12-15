// Pretend Apple Music (iTunes Search API) and Deezer for the tests, shaped like their real answers.
// Includes a second artist with the same name as Hannah (with other songs) so the tests check we pick the right one,
// an artist only in Apple's Nigeria store, an artist only on Deezer, and one who is on neither.
const json = d => new Response(JSON.stringify(d), { status: 200, headers: { "Content-Type": "application/json" } });

const APPLE = [
  { id: 1490827577, name: "Hannah Aboh", stores: ["us", "ng", "gb"], albums: [
    { id: 6820880517, name: "Reach for the Stars - Single" }, { id: 1700000001, name: "Dream - Single" }, { id: 1700000002, name: "Who We Are - EP" }] },
  { id: 999000111, name: "Hannah Aboh", stores: ["us", "ng", "gb"], albums: [{ id: 1700000099, name: "Somebody Else's Song - Single" }] }, // same name, different person
  { id: 1500000001, name: "Ọlá & The Band", stores: ["ng"], albums: [{ id: 1700000101, name: "One - Single" }] },
];
const DEEZER = [
  { id: 101, name: "Hannah Aboh", albums: [{ id: 501, title: "Reach For The Stars" }, { id: 502, title: "Dream" }] },
  { id: 202, name: "Very Busy Artist With A Long Name That Goes On", albums: [{ id: 601, title: "Newest Single" }, { id: 602, title: "Album 12" }] },
];
const slug = s => s.toLowerCase().replace(/ - (single|ep)$/i, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const norm = s => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Songs for "Add a song": Hannah's "Dream" on each service (ids are made up except Apple's)
export const DREAM = { apple: 1700000001, appleSong: 1700000011, deezerTrack: 9001, spotifyTrack: "4ecImVEuf5jm9Joc2cqycN", yt: "dreAmVideo1" };
const SONG_HTML = {
  // what Audiomack really gives a server (15 Dec): only its slogan
  "audiomack.com/hannah-aboh/song/dream": `<html><head><meta property="og:title" content="Music platform empowering artists &amp; fans"></head></html>`,
  "tidal.com/browse/track/777": `<html><head><title>TIDAL - High Fidelity Music Streaming</title></head></html>`,
  "www.boomplay.com/songs/123456": `<html><head><meta property="og:title" content="Hannah Aboh - Dream MP3 Download &amp; Lyrics | Boomplay"></head></html>`,
  "www.boomplay.com/songs/999": `<html><head><title>Boomplay</title></head></html>`,
  // Apple Music's own web pages (what a server gets, 15 Dec): the song page and the artist page
  [`music.apple.com/us/album/dream/${1700000001}`]: `<html><head><meta property="og:title" content="\u200eDream by Hannah Aboh on Apple Music">
    <meta property="og:image" content="https://is1-ssl.mzstatic.com/image/thumb/Music221/dream/0.jpg/1200x630wp-60.jpg"><meta property="music:release_date" content="2026-06-26T00:00:00.000Z"></head>
    <body><a href="https://music.apple.com/us/artist/hannah-aboh/1490827577">Hannah Aboh</a></body></html>`,
  "music.apple.com/us/artist/hannah-aboh/1490827577": `<html><head><meta property="og:title" content="Hannah Aboh on Apple Music"></head><body>
    <a href="https://music.apple.com/us/album/reach-for-the-stars/6820880517?i=6820880518">Reach for the Stars</a>
    <a href="https://music.apple.com/us/album/dream/1700000001?i=1700000011">Dream</a>
    <a href="https://music.apple.com/us/album/hes-got-you/1799862115?i=1799862116">He’s Got You</a>
    <a href="/us/album/dream-single/1700000001">Dream - Single</a></body></html>`,
};
/** Pretend song pages, YouTube and SoundCloud oEmbed. Null for other addresses. */
export function fakeSongPages(u) {
  const url = new URL(u), key = url.host + url.pathname;
  if (SONG_HTML[key]) return new Response(SONG_HTML[key], { status: 200, headers: { "Content-Type": "text/html" } });
  if (/(^|\.)(audiomack|boomplay|tidal|soundcloud)\.com$|^music\.amazon\.|^music\.apple\.com$/.test(url.host)) return new Response("Not Found", { status: 404 });
  if (url.host === "www.youtube.com" && url.pathname === "/oembed") {
    const v = new URL(url.searchParams.get("url")).searchParams.get("v");
    return v === DREAM.yt ? json({ title: "Hannah Aboh - Dream (Official Music Video)", author_name: "Hannah Aboh" }) : new Response("Not Found", { status: 404 });
  }
  return null;
}

/** Answers a request to Apple or Deezer, or returns null for any other address. T.musicCalls counts calls; T.musicDown makes both fail. */
export function fakeMusic(u, T = {}) {
  const url = new URL(u);
  if (url.host !== "itunes.apple.com" && url.host !== "api.deezer.com") return null;
  (T.musicCalls ||= []).push(String(url));
  if (T.musicDown) return new Response("busy", { status: 503 });
  const q = url.searchParams;
  if (url.host === "itunes.apple.com") {
    const country = q.get("country") || "us";
    if (url.pathname === "/search" && q.get("entity") === "song") {
      const term = norm(q.get("term") || "");
      return json({ results: term.includes("hannah aboh") && term.includes("dream") ? [
        { wrapperType: "track", trackName: "Dream", artistName: "Somebody Else", trackViewUrl: "https://music.apple.com/us/album/dream/1?i=2&uo=4" },
        { wrapperType: "track", trackName: "Dream", artistName: "Hannah Aboh", collectionName: "Dream - Single", artworkUrl100: "https://is1.mzstatic.com/dream/100x100bb.jpg", releaseDate: "2026-06-26T12:00:00Z",
          trackViewUrl: `https://music.apple.com/${country}/album/dream/${DREAM.apple}?i=${DREAM.appleSong}&uo=4` }] : [] });
    }
    if (url.pathname === "/lookup" && q.get("id") === String(DREAM.appleSong)) {
      return json({ results: [{ wrapperType: "track", trackName: "Dream", artistName: "Hannah Aboh", artworkUrl100: "https://is1.mzstatic.com/dream/100x100bb.jpg", releaseDate: "2026-06-26T12:00:00Z" }] });
    }
    if (url.pathname === "/search") {
      const term = norm(q.get("term") || "");
      return json({ results: APPLE.filter(a => a.stores.includes(country) && norm(a.name).includes(term))
        .map(a => ({ wrapperType: "artist", artistType: "Artist", artistName: a.name, artistId: a.id, artistLinkUrl: `https://music.apple.com/${country}/artist/${slug(a.name)}/${a.id}?uo=4` })) });
    }
    if (url.pathname === "/lookup") {
      const ids = (q.get("id") || "").split(",").map(Number);
      const results = [];
      for (const a of APPLE.filter(a => ids.includes(a.id) && a.stores.includes(country))) {
        results.push({ wrapperType: "artist", artistName: a.name, artistId: a.id, artistLinkUrl: `https://music.apple.com/${country}/artist/${slug(a.name)}/${a.id}?uo=4` });
        for (const c of a.albums) results.push({ wrapperType: "collection", collectionType: "Album", artistId: a.id, artistName: a.name, collectionId: c.id, collectionName: c.name,
          collectionViewUrl: `https://music.apple.com/${country}/album/${slug(c.name)}/${c.id}?uo=4` });
      }
      return json({ resultCount: results.length, results });
    }
  }
  if (url.host === "api.deezer.com") {
    if (url.pathname === "/search/artist") {
      const term = norm(q.get("q") || "");
      return json({ data: DEEZER.filter(a => norm(a.name).includes(term)).map(a => ({ id: a.id, name: a.name, link: `https://www.deezer.com/artist/${a.id}`, type: "artist" })) });
    }
    if (url.pathname === "/track/" + DREAM.deezerTrack) return json({ id: DREAM.deezerTrack, title: "Dream", artist: { name: "Hannah Aboh" }, album: { cover_xl: "https://e-cdns-images.dzcdn.net/dream.jpg" }, release_date: "2026-06-26" });
    if (url.pathname === "/search" ) {
      const qq = norm(q.get("q") || "");
      if (qq.includes('artist:"')) return new Response(JSON.stringify({ error: { type: "Forbidden" } }), { status: 403 }); // seen live 15 Dec
      if (qq.includes("he's got you")) return json({ data: [{ title: "He's Got You", artist: { name: "Hannah Aboh" }, link: "https://www.deezer.com/track/9002", album: {} }] }); // only the plain apostrophe finds it
      return json({ data: qq.includes("hannah aboh") && qq.includes("dream") ? [{ title: "Dream", artist: { name: "Hannah Aboh" }, link: `https://www.deezer.com/track/${DREAM.deezerTrack}`, album: { cover_xl: "https://e-cdns-images.dzcdn.net/dream.jpg" } }] : [] });
    }
    const m = url.pathname.match(/^\/artist\/(\d+)\/albums$/);
    if (m) { const a = DEEZER.find(x => x.id === +m[1]); return json({ data: (a?.albums || []).map(x => ({ id: x.id, title: x.title, link: `https://www.deezer.com/album/${x.id}`, record_type: "single" })) }); }
  }
  return new Response(JSON.stringify({ error: "unknown" }), { status: 404 });
}
