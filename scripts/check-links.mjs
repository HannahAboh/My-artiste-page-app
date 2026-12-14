// Checks that pasting a Spotify link also finds the artist's songs on Apple Music and Deezer, and that every page
// shows buttons for all the main services (Joshua, 14 Dec: only Spotify, Audiomack and Boomplay showed).
// Uses the pretend world (e2e-server.mjs + fake-music.mjs), no network. Run with: npm test
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { makeWorld } from "./e2e-server.mjs";
import { findOtherLinks } from "../worker/links.js";
import { fakeMusic } from "./fake-music.mjs";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
console.error = () => {};

async function artist(w, { email = "ada@example.com", link = "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } = {}) {
  const call = (p, o = {}) => w.handle(new Request(w.origin + p, { method: o.method || "GET", headers: { "Content-Type": "application/json", ...(o.token && { Authorization: "Bearer " + o.token }) }, body: o.body && JSON.stringify(o.body) }));
  const j = async (p, o) => { const r = await call(p, o); return { status: r.status, ...(await r.json()) }; };
  const c = await j("/api/checkout", { method: "POST", body: { email, fullName: "Ada Okafor", plan: "monthly", currency: "NGN" } });
  await w.pay(c.reference);
  const token = w.T.users.find(u => u.email === email).token;
  const r = await j("/api/onboarding", { method: "POST", token, body: { spotifyUrl: link } });
  const acc = w.T.accounts.find(a => a.email === email);
  return { r, acc, call, j, me: (p, o = {}) => j(p, { ...o, token }), page: () => w.T.pages.get(acc.id) };
}
const plats = rel => rel.links.map(l => l[0]);

// --- Hannah (Nigeria): Apple Music and Deezer are found for each song, and the right Hannah Aboh is picked ---
{
  const w = makeWorld();
  const a = await artist(w);
  const d = a.page().draft;
  const stars = d.discography.find(x => x.title === "Reach For The Stars");
  assert.deepEqual(plats(stars), ["Spotify", "Apple Music", "Deezer"]);
  assert.equal(stars.links[1][1], "https://music.apple.com/us/album/reach-for-the-stars/6820880517", "Apple's link, without Apple's tracking bit");
  assert.equal(stars.links[2][1], "https://www.deezer.com/album/501");
  assert.deepEqual(plats(d.discography.find(x => x.title === "Who We Are")), ["Spotify", "Apple Music"], "not on Deezer: no Deezer link (the page offers a Deezer search instead)");
  assert.equal(d.artistPage, "https://music.apple.com/us/artist/hannah-aboh/1490827577", "Apple Music artist link fills in Music links");
  assert.ok(!JSON.stringify(d).includes("999000111"), "the other artist called Hannah Aboh is never used");
  assert.deepEqual(w.T.errors, []);
  ok("Hannah's songs get Apple Music and Deezer links, from the right Hannah Aboh");
}

// --- an artist only in Apple's Nigeria store, one only on Deezer, one on neither ---
{
  const w = makeWorld();
  const ola = await artist(w, { email: "ola@example.com", link: "https://open.spotify.com/artist/" + "B".repeat(22) });
  assert.deepEqual(plats(ola.page().draft.discography[0]), ["Spotify", "Apple Music"]);
  assert.match(ola.page().draft.discography[0].links[1][1], /^https:\/\/music\.apple\.com\/ng\/album\//, "found in Apple's Nigeria store");
  const busy = await artist(w, { email: "busy@example.com", link: "https://open.spotify.com/artist/" + "C".repeat(22) });
  const bd = busy.page().draft;
  assert.deepEqual(plats(bd.discography.find(x => x.title === "Newest Single")), ["Spotify", "Deezer"]);
  assert.equal(bd.artistPage, "", "not on Apple Music: Apple link stays empty");
  const tems = await artist(w, { email: "tems@example.com", link: "https://open.spotify.com/artist/" + "A".repeat(22) });
  assert.equal(tems.page().draft.artistPage, "");
  assert.deepEqual(w.T.errors, []);
  ok("Nigerian-store, Deezer-only and brand-new artists all work");
}

// --- Apple and Deezer down: sign-up still works, with Spotify only ---
{
  const w = makeWorld();
  w.T.musicDown = true;
  const a = await artist(w);
  assert.ok(!a.r.error, "no error shown");
  assert.ok(a.page().draft.discography.length === 3 && a.page().draft.discography.every(r => plats(r).join() === "Spotify"));
  ok("if Apple Music or Deezer don't answer, sign-up still finishes");
}

// --- podcasts don't look anything up ---
{
  const T = {};
  const out = await findOtherLinks({ kind: "show", name: "Talk Lagos", releases: [{ title: "Episode 1" }] }, u => fakeMusic(u, T));
  assert.equal(out.releases.size, 0); assert.equal(T.musicCalls, undefined);
  ok("podcasts skip the music look-ups");
}

// --- the artist's own Apple Music link is used straight away (no Apple search needed), and every look-up is logged ---
{
  const T = {};
  const out = await findOtherLinks({ kind: "artist", name: "Hannah Aboh", releases: [{ title: "Dream" }] }, u => fakeMusic(u, T), { appleArtist: "https://music.apple.com/us/artist/hannah-aboh/1490827577" });
  assert.equal(out.artist["Apple Music"], "https://music.apple.com/us/artist/hannah-aboh/1490827577");
  assert.ok(!T.musicCalls.some(u => u.startsWith("https://itunes.apple.com/search")), "no Apple search when the link is known");
  assert.ok(out.log.some(l => /^itunes\.apple\.com\/lookup\?id=1490827577 200$/.test(l)), "look-ups are logged with their answer code");
  ok("a saved Apple Music link is used directly, and look-ups are logged");
}

// --- Update songs from Spotify adds the links for an artist who signed up before this fix ---
{
  const w = makeWorld();
  const a = await artist(w);
  const draft = structuredClone(a.page().draft);
  draft.artistPage = ""; draft.discography.forEach(r => { r.links = [["Spotify", r.links[0][1]]]; });
  await a.me("/api/page", { method: "PUT", body: { draft } });
  const r = await a.me("/api/page/spotify", { method: "POST" });
  assert.equal(r.ok, true);
  const stars = a.page().draft.discography.find(x => x.title === "Reach For The Stars");
  assert.deepEqual(plats(stars), ["Spotify", "Apple Music", "Deezer"]);
  assert.equal(a.page().draft.artistPage, "https://music.apple.com/us/artist/hannah-aboh/1490827577");
  ok("Update songs from Spotify adds Apple Music and Deezer to an older page");
}

// --- the page offers every main service, and swaps Apple's search button for the real link ---
{
  const html = await readFile(new URL("../template/page.html", import.meta.url), "utf8");
  for (const p of ["Apple Music", "YouTube Music", "Audiomack", "Boomplay", "Deezer", "Tidal", "Amazon Music"]) assert.match(html, new RegExp(`SITE\\.searchFallback = \\{[\\s\\S]*?"${p}":`), `${p} has a button on every page`);
  for (const p of ["Apple Music", "YouTube Music", "Deezer", "Tidal", "Amazon Music"]) assert.match(html, new RegExp(`PLAT_ICON = \\{[\\s\\S]*?"${p}":`), `${p} shows its logo`);
  assert.match(html, /realApple\(li, hit\.trackViewUrl\)/);
  ok("every page offers all the main services, with logos");
}

console.log(`\nAll ${n} streaming link checks passed.`);
process.exit(0);
