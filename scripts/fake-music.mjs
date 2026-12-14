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

/** Answers a request to Apple or Deezer, or returns null for any other address. T.musicCalls counts calls; T.musicDown makes both fail. */
export function fakeMusic(u, T = {}) {
  const url = new URL(u);
  if (url.host !== "itunes.apple.com" && url.host !== "api.deezer.com") return null;
  (T.musicCalls ||= []).push(String(url));
  if (T.musicDown) return new Response("busy", { status: 503 });
  const q = url.searchParams;
  if (url.host === "itunes.apple.com") {
    const country = q.get("country") || "us";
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
    const m = url.pathname.match(/^\/artist\/(\d+)\/albums$/);
    if (m) { const a = DEEZER.find(x => x.id === +m[1]); return json({ data: (a?.albums || []).map(x => ({ id: x.id, title: x.title, link: `https://www.deezer.com/album/${x.id}`, record_type: "single" })) }); }
  }
  return new Response(JSON.stringify({ error: "unknown" }), { status: 404 });
}
