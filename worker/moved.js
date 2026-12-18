// Artists can change their page address any time (Joshua, 18 Dec 2026). So links fans already have keep working,
// the old address sends fans to the new one for MOVED_DAYS, and nobody else can take it in that time.
// Only the latest old address forwards: changing again frees the one before. Pages never published forward nothing.
// Kept in the settings table under one key, so no database update is needed: { "old-name": { id, until } }.
import { blockedSlug } from "./pages.js";

export const MOVED_KEY = "moved_pages";
export const MOVED_DAYS = 90;

export async function movedPages(store) {
  try { return (await store.getSetting(MOVED_KEY)) || {}; } catch { return {}; }
}
const active = (m, slug, now) => { const e = m[slug]; return e && Date.parse(e.until) > now ? e : null; };

/** The old address of this account that still sends fans to its page, or null: { slug, until } */
export async function movedFrom(store, accId, now = Date.now()) {
  const m = await movedPages(store);
  const k = Object.keys(m).find(s => m[s].id === accId && active(m, s, now));
  return k ? { slug: k, until: m[k].until } : null;
}

/** Is this address taken for this account? Reserved words, another artist's address, or another artist's old one still forwarding. */
export async function slugTaken(store, env, slug, accId = null, now = Date.now()) {
  if (blockedSlug(slug, env)) return true;
  const a = await store.findAccount({ slug });
  if (a && a.id !== accId) return true;
  const e = active(await movedPages(store), slug, now);
  return !!(e && e.id !== accId);
}

/** The artist behind an address fans used: their current one, or an old one still forwarding (movedFrom set). */
export async function accountBySlug(store, slug, now = Date.now()) {
  if (!slug) return {};
  const acc = await store.findAccount({ slug });
  if (acc) return { acc };
  const e = active(await movedPages(store), slug, now);
  if (!e) return {};
  const moved = await store.findAccount({ id: e.id });
  return moved?.slug ? { acc: moved, movedFrom: slug } : {};
}

/** After an address change: forward the old one (if fans could have it), forget older ones and expired ones. */
export async function rememberMove(store, { accId, from, to, live }, now = Date.now()) {
  const m = await movedPages(store);
  for (const s of Object.keys(m)) if (m[s].id === accId || !active(m, s, now)) delete m[s];
  delete m[to];
  let until = null;
  if (from && live) { until = new Date(now + MOVED_DAYS * 864e5).toISOString(); m[from] = { id: accId, until }; }
  await store.setSetting(MOVED_KEY, m);
  return until;
}
