// Checks "Add a song" in Music links (Joshua, 14 Dec): a link to one song from ANY app is read, and the same song
// is found on Spotify, Apple Music and Deezer. Pretend services only (fake-music.mjs), no network. Run with: npm test
import assert from "node:assert/strict";
import { makeSongs, platformOf } from "../worker/songs.js";
import { fakeMusic, fakeSongPages, DREAM } from "./fake-music.mjs";
import { makeWorld } from "./e2e-server.mjs";
import { checkDraft } from "../worker/pages.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
console.error = () => {};

// pretend Spotify Web API: Dream as a song, and search
const spotify = {
  async api(path) {
    if (path === `tracks/${DREAM.spotifyTrack}`) return { name: "Dream", artists: [{ name: "Hannah Aboh" }], album: { album_type: "single", release_date: "2026-06-26", images: [{ url: "https://i.scdn.co/image/dream" }] } };
    if (path.startsWith("search?")) {
      const q = decodeURIComponent(path.split("q=")[1] || "").toLowerCase();
      return { tracks: { items: q.includes("dream") && q.includes("hannah aboh") ? [
        { name: "Dream", artists: [{ name: "Another Artist" }], external_urls: { spotify: "https://open.spotify.com/track/wrong" } },
        { name: "Dream", artists: [{ name: "Hannah Aboh" }], external_urls: { spotify: `https://open.spotify.com/track/${DREAM.spotifyTrack}` }, album: { images: [{ url: "https://i.scdn.co/image/dream" }], release_date: "2026-06-26" } }] : [] } };
    }
    return null;
  },
};
const fetcher = async u => fakeMusic(String(u)) || fakeSongPages(String(u)) || new Response("no", { status: 404 });
const add = (link, o = { artistName: "Hannah Aboh" }) => makeSongs({}, fetcher, spotify).add(link, o);
const apps = r => r.song.links.map(l => l[0]);

// --- which app a link is from ---
{
  const cases = { "https://open.spotify.com/track/x": "Spotify", "music.apple.com/ng/album/dream/1?i=2": "Apple Music", "https://music.youtube.com/watch?v=abc": "YouTube Music",
    "https://youtu.be/abc": "YouTube", "https://audiomack.com/a/song/b": "Audiomack", "https://www.boomplay.com/songs/1": "Boomplay", "https://www.deezer.com/en/track/1": "Deezer",
    "https://tidal.com/browse/track/1": "Tidal", "https://music.amazon.com/albums/B0": "Amazon Music", "https://soundcloud.com/a/b": "SoundCloud", "https://example.com/song": "", "javascript:alert(1)": "" };
  for (const [l, want] of Object.entries(cases)) assert.equal(platformOf(l), want, l);
  ok("links from every main app are recognised, and other links are refused");
}

// --- the same song, pasted from each app, finds the others ---
{
  const sp = await add(`https://open.spotify.com/track/${DREAM.spotifyTrack}?si=abc`);
  assert.equal(sp.song.title, "Dream");
  assert.deepEqual(apps(sp), ["Spotify", "Apple Music", "Deezer"]);
  assert.equal(sp.song.links[1][1], `https://music.apple.com/us/album/dream/${DREAM.apple}?i=${DREAM.appleSong}`, "Apple's link for the right artist, without tracking");
  assert.equal(sp.song.cover, "https://i.scdn.co/image/dream"); assert.equal(sp.song.year, "2026");

  const am = await add(`https://music.apple.com/ng/album/dream/${DREAM.apple}?i=${DREAM.appleSong}`);
  assert.deepEqual(apps(am), ["Spotify", "Apple Music", "Deezer"]);
  assert.equal(am.song.links[0][1], `https://open.spotify.com/track/${DREAM.spotifyTrack}`, "the right Hannah Aboh on Spotify, not another artist's Dream");

  const dz = await add(`https://www.deezer.com/en/track/${DREAM.deezerTrack}`);
  assert.deepEqual(apps(dz), ["Spotify", "Apple Music", "Deezer"]);

  const yt = await add(`https://youtu.be/${DREAM.yt}`);
  assert.equal(yt.song.title, "Dream", "(Official Music Video) and the artist name are taken off");
  assert.deepEqual(apps(yt), ["Spotify", "Apple Music", "YouTube Music", "Deezer"]);
  assert.equal(yt.song.cover, "https://i.scdn.co/image/dream", "a real cover, not the video picture");

  const amk = await add("https://audiomack.com/hannah-aboh/song/dream");
  assert.equal(amk.song.title, "Dream");
  assert.deepEqual(apps(amk), ["Spotify", "Apple Music", "Audiomack", "Deezer"]);

  const bp = await add("https://www.boomplay.com/songs/123456");
  assert.equal(bp.song.title, "Dream", "Boomplay's \"Artist - Song MP3 Download | Boomplay\" is tidied");
  assert.deepEqual(apps(bp), ["Spotify", "Apple Music", "Boomplay", "Deezer"]);
  ok("a song pasted from Spotify, Apple Music, Deezer, YouTube, Audiomack or Boomplay is found on the others");
}

// --- Apple's look-up service turns our server away (429, seen live 15 Dec): Apple Music's web pages are used instead ---
{
  const busy = async u => new URL(String(u)).host === "itunes.apple.com" ? new Response("Too Many Requests", { status: 429 }) : fetcher(u);
  const addBusy = (link, o) => makeSongs({}, busy, spotify).add(link, { artistName: "Hannah Aboh", ...o });
  const am = await addBusy(`https://music.apple.com/us/album/dream/${DREAM.apple}?i=${DREAM.appleSong}`);
  assert.equal(am.song?.title, "Dream", "the pasted Apple Music link is read from its web page");
  assert.equal(am.song.artist, "Hannah Aboh"); assert.equal(am.song.year, "2026");
  assert.match(am.song.cover, /600x600bb\.jpg$/);
  assert.deepEqual(apps(am), ["Spotify", "Apple Music", "Deezer"]);
  const sp = await addBusy(`https://open.spotify.com/track/${DREAM.spotifyTrack}`, { appleArtist: "https://music.apple.com/us/artist/hannah-aboh/1490827577" });
  assert.deepEqual(apps(sp), ["Spotify", "Apple Music", "Deezer"], "found on the artist's Apple Music page");
  assert.equal(sp.song.links[1][1], `https://music.apple.com/us/album/dream/${DREAM.apple}?i=${DREAM.appleSong}`, "the song's link, not the single's");
  const none = await addBusy(`https://open.spotify.com/track/${DREAM.spotifyTrack}`);
  assert.deepEqual(apps(none), ["Spotify", "Deezer"], "no Apple profile saved: the dashboard looks Apple up from the artist's own browser");
  ok("Apple Music links are read, and songs found on Apple Music, even when Apple's look-up service refuses our server");
}

// --- links we can't read, and wrong kinds of link ---
{
  const r = await add("https://www.boomplay.com/songs/999");
  assert.ok(r.needTitle && /Type the song title/.test(r.error), "can't read the name: asks for the title");
  const typed = await add("https://www.boomplay.com/songs/999", { artistName: "Hannah Aboh", typedTitle: "Dream" });
  assert.deepEqual(apps(typed), ["Spotify", "Apple Music", "Boomplay", "Deezer"], "with the typed title it's found everywhere");
  assert.match((await add("https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf")).error, /profile or playlist/);
  assert.match((await add("https://example.com/x")).error, /doesn't look like a song link/);
  const curly = await add("https://www.boomplay.com/songs/999", { artistName: "Hannah Aboh", typedTitle: "He’s Got You" });
  assert.ok(apps(curly).includes("Deezer"), "a curly apostrophe (as Apple writes it) still finds the song");
  assert.equal(curly.song.title, "He’s Got You", "the title keeps the artist's own spelling");
  const tidal = await add("https://tidal.com/browse/track/777");
  assert.ok(tidal.needTitle, "a page title that doesn't name the artist (just the app's slogan) isn't taken as the song name");
  const lonely = await add("https://audiomack.com/new-artist/song/first-song", { artistName: "New Artist" });
  assert.deepEqual(apps(lonely), ["Audiomack"], "a song only on Audiomack still works (the page adds search buttons)");
  assert.equal(lonely.song.title, "First Song");
  ok("unreadable links ask for the title; profile and non-music links get a plain message");
}

// --- the services being down never breaks it ---
{
  const down = async () => { throw new Error("offline"); };
  const r = await makeSongs({}, down, { api: async () => null }).add("https://audiomack.com/hannah-aboh/song/dream", { artistName: "Hannah Aboh" });
  assert.deepEqual(r.song.links, [["Audiomack", "https://audiomack.com/hannah-aboh/song/dream"]]);
  assert.equal(r.song.title, "Dream", "the name comes from the address when the page can't be read");
  ok("if the music services don't answer, the song is still added with its own link");
}

// --- the server: signed in, NG and international artists ---
{
  const w = makeWorld();
  const call = (p, o = {}) => w.handle(new Request(w.origin + p, { method: o.method || "GET", headers: { "Content-Type": "application/json", ...(o.token && { Authorization: "Bearer " + o.token }) }, body: o.body && JSON.stringify(o.body) }));
  assert.equal((await call("/api/page/song", { method: "POST", body: { link: "https://audiomack.com/hannah-aboh/song/dream" } })).status, 401, "only signed-in artists");
  for (const [email, currency] of [["ng@example.com", "NGN"], ["us@example.com", "USD"]]) {
    const c = await (await call("/api/checkout", { method: "POST", body: { email, fullName: "Test Artist", plan: "monthly", currency } })).json();
    await w.pay(c.reference);
    const token = w.T.users.find(u => u.email === email).token;
    await call("/api/onboarding", { method: "POST", token, body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
    const r = await (await call("/api/page/song", { method: "POST", token, body: { link: "https://audiomack.com/hannah-aboh/song/dream" } })).json();
    assert.equal(r.song?.title, "Dream", email);
    assert.ok(r.song.links.some(l => l[0] === "Audiomack"), email);
  }
  ok("signed-in Nigerian and international artists can add a song");
}

// --- a song saved from the dashboard is kept by the server's safety check ---
{
  const r = checkDraft({ name: "Hannah Aboh", showSongs: 4, discography: [{ title: "Dream", type: "Single", year: "2026", cover: "", sample: false, links: [["Audiomack", "https://audiomack.com/x/song/y"], ["Bad", "javascript:alert(1)"]] }] }, { slug: "hannah-aboh" });
  assert.equal(r.site.discography[0].links[0][1], "https://audiomack.com/x/song/y");
  assert.equal(r.site.discography[0].links[1][1], "", "unsafe links are emptied");
  assert.equal(r.site.showSongs, 4);
  ok("saved songs pass the page safety check, unsafe links are emptied");
}

console.log(`\nAll ${n} add-a-song checks passed.`);
process.exit(0);
