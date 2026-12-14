// The settings every new artist starts with. Sign-up fills in the name, photo and music from
// Spotify (see spotify.js); the artist changes everything else in the dashboard.
// Sections start switched off when there's nothing to show yet, so a new page never shows sample content.

export function starterSite({ slug, name, kind = "artist" } = {}) {
  const podcast = kind === "show";
  return {
    slug,
    sections: { videos: false, listen: false, release: false, tour: false, store: false, support: false, mailingList: true, booking: false },
    name: name || "",
    descriptor: podcast ? "Podcast" : "Artist",
    heroNote: "",
    handle: "",
    images: { hero: { img: "" }, portrait: { img: "" } },
    youtube: "",
    spotifyArtist: "",
    artistPage: "",
    showSongs: 3,
    platforms: ["Spotify", "Apple Music", "YouTube Music", "Audiomack", "Boomplay", "Deezer", "Tidal", "Amazon Music"],
    player: "spotify",
    discography: [],
    corners: 16,
    doodles: false,
    flyingNote: true,
    nameStyle: "script",
    theme: "classic",
    hostCode: "",
    showVideos: 3,
    songs: [],
    allDates: "",
    shows: [],
    events: [],
    release: { sample: false, type: podcast ? "Podcast" : "Single", title: "", date: "", cover: "", presave: "", listen: "" },
    bandsintown: { artist: "", appId: "" },
    showsSample: false,
    linkInBio: true,
    stats: { goatcounter: "" },
    siteUrl: "",
    bio: { headline: podcast ? "THE SHOW" : "ABOUT ME", photo: "", cutout: "", short: "", text: [], facts: [], backdrop: "" },
    store: "",
    merchSample: false,
    merch: [],
    merchProtection: { on: true, supportEmail: "", reportAfterDays: 14, sample: false, autoDeliveredDays: 21 },
    support: {
      sample: false, intro: "", currency: "NGN", amounts: [2000, 5000, 10000, 20000],
      naira: "", nairaLabel: "Paystack", international: "", intlLabel: "Paystack",
      links: { stripe: "", paypal: "", cashapp: "", kofi: "" },
      bank: { bank: "", name: "", number: "" },
    },
    joinApps: { sample: false, whatsapp: "", telegram: "" },
    mailingList: { endpoint: "" },
    contact: { sample: false, email: "", cards: [] },
    socials: { instagram: "", tiktok: "", threads: "", youtube: "", facebook: "", x: "", linkedin: "", spotify: "", apple: "" },
    share: { title: "", image: "", description: "", hideFromSearch: false },
  };
}

/** A new artist's first page, filled from what Spotify told us (any part may be missing). */
export function siteFromSpotify({ slug, name, spotify }) {
  const sp = spotify || {};
  const site = starterSite({ slug, name: name || sp.name, kind: sp.kind });
  const who = site.name;
  if (sp.url) {
    site.spotifyArtist = sp.url;
    site.socials.spotify = sp.url;
  }
  if (sp.image) site.bio.photo = sp.image;
  if (sp.otherArtist?.["Apple Music"]) site.artistPage = site.socials.apple = sp.otherArtist["Apple Music"];
  if (sp.kind === "show") {
    if (sp.publisher) site.descriptor = `Podcast · ${sp.publisher}`;
    if (sp.description) site.bio.short = sp.description.slice(0, 240);
  } else {
    const g = (sp.genres || []).slice(0, 2).map(x => x.replace(/\b\w/g, c => c.toUpperCase()));
    if (g.length) site.descriptor = g.join(" · ");
    site.bio.short = `${who} makes music${g.length ? ` rooted in ${g.join(" and ").toLowerCase()}` : ""}. Welcome to the official page.`;
  }
  site.discography = releasesFromSpotify(sp);
  if (site.discography.length || sp.url) site.sections.listen = true;
  const latest = sp.releases?.[0];
  if (latest && sp.kind !== "show") site.heroNote = `New ${String(latest.type || "single").toLowerCase()} out now`;
  site.share.title = [who, site.descriptor].filter(Boolean).join(" · ");
  site.share.description = site.bio.short;
  return site;
}

/** Releases for the Listen section, newest first. Keeps anything the artist already wrote (story, lyrics, extra links) for a release. */
export function releasesFromSpotify(sp, existing = []) {
  const had = new Map((Array.isArray(existing) ? existing : []).filter(r => r && r.title).map(r => [String(r.title).toLowerCase(), r]));
  return (sp?.releases || []).slice(0, 12).map(r => {
    const old = had.get(String(r.title).toLowerCase()) || {};
    const links = Array.isArray(old.links) && old.links.length ? old.links.map(l => (l[0] === "Spotify" ? ["Spotify", r.url] : l)) : [["Spotify", r.url]];
    if (!links.some(l => l[0] === "Spotify")) links.unshift(["Spotify", r.url]);
    // Apple Music, Deezer etc. found for this release (links.js). A link the artist typed in themselves always wins.
    for (const [n, u] of r.more || []) if (u && !links.some(l => l[0] === n && l[1] && l[1] !== "#")) { const i = links.findIndex(l => l[0] === n); if (i >= 0) links[i] = [n, u]; else links.push([n, u]); }
    return { ...old, title: r.title, type: r.type, year: r.year, sample: false, cover: r.cover || old.cover || "", story: old.story || "", lyrics: old.lyrics || "", links };
  });
}
