// Nightly copy of the whole database, kept in Cloudflare R2 (free), so nothing is lost if Supabase's
// free plan ever loses data or the project is deleted by mistake.
//
// - Runs from its own nightly timer in wrangler.toml (02:30 UTC).
// - Saves every table plus the list of sign-in accounts as one compressed file:
//   backups/2026-12-14.json.gz in the private "myartist-backups" bucket (binding BACKUPS; until that exists, the
//   "artist-photos" bucket, binding PHOTOS).
// - The bucket's photo address (/media/...) only ever serves artist photo names, so backups are never public.
// - Keeps the last BACKUP_DAYS days (14 unless changed) and deletes older ones.
// How to put a backup back: docs/backup-and-restore.md (scripts/restore-backup.mjs).
import { supabaseBase } from "./store.js";

export const BACKUP_PREFIX = "backups/";
export const BACKUP_CRON = "30 2 * * *"; // 02:30 UTC = 03:30 in Lagos, the quietest time. Must match wrangler.toml.
const PAGE = 1000;
// the tables in supabase/schema.sql, in case Supabase doesn't hand out its own list
const KNOWN_TABLES = ["accounts", "payments", "pages", "fans", "photos", "earnings", "bookings", "orders", "domains", "settings"];

/** The day's file name, e.g. backups/2026-12-14.json.gz (UTC date). */
export const backupKey = (now = new Date()) => `${BACKUP_PREFIX}${now.toISOString().slice(0, 10)}.json.gz`;

async function gzip(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

export function makeBackup(env, fetcher = fetch) {
  const base = supabaseBase(env);
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const keepDays = Math.max(1, parseInt(env.BACKUP_DAYS || "14", 10) || 14);

  async function get(path, extra = {}) {
    const r = await fetcher(base + path, { headers: { ...headers, ...extra } });
    const text = await r.text();
    if (!r.ok) throw new Error(`Supabase ${r.status} on ${path.split("?")[0]}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  }

  /** Every table the server can see (read from Supabase's own list, so new tables are included automatically). */
  async function tableNames() {
    try {
      const spec = await get("/rest/v1/", { Accept: "application/openapi+json" });
      const names = Object.keys(spec?.definitions || {});
      if (names.length) return [...new Set([...names, ...KNOWN_TABLES])].sort();
    } catch (e) { console.warn("backup: table list not available, using the known tables", e.message); }
    return [...KNOWN_TABLES];
  }

  async function allRows(table) {
    const rows = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await get(`/rest/v1/${encodeURIComponent(table)}?select=*&limit=${PAGE}&offset=${offset}`);
      rows.push(...(page || []));
      if (!page || page.length < PAGE) return rows;
    }
  }

  async function signInUsers() {
    const users = [];
    for (let p = 1; ; p++) {
      const data = await get(`/auth/v1/admin/users?page=${p}&per_page=${PAGE}`);
      const list = data?.users || [];
      users.push(...list.map(u => ({ id: u.id, email: u.email, phone: u.phone || null, created_at: u.created_at, email_confirmed_at: u.email_confirmed_at || null, user_metadata: u.user_metadata || {}, app_metadata: u.app_metadata || {} })));
      if (list.length < PAGE) return users;
    }
  }

  return {
    keepDays,
    /** Makes today's backup and removes ones older than keepDays. Returns a short summary for the logs. */
    async run(now = new Date()) {
      // their own private bucket (BACKUPS, "myartist-backups"), away from the photos fans see (security review 18 Dec);
      // falls back to the photos bucket until that one exists
      const bucket = env.BACKUPS || env.PHOTOS;
      if (!bucket) return { skipped: "no R2 bucket (BACKUPS / PHOTOS)" };
      if (!base || !key) return { skipped: "Supabase not set up" };
      const out = { made_at: now.toISOString(), tables: {}, auth_users: [], problems: [] };
      for (const t of await tableNames()) {
        try { out.tables[t] = await allRows(t); } catch (e) { if (!/ 404 /.test(e.message)) out.problems.push(`${t}: ${e.message}`); }
      }
      try { out.auth_users = await signInUsers(); } catch (e) { out.problems.push(`sign-in accounts: ${e.message}`); }

      // nothing could be read (Supabase down?): keep the old backups as they are, save nothing
      if (!Object.keys(out.tables).length) throw new Error("no tables could be read: " + out.problems.slice(0, 3).join("; "));
      const body = await gzip(JSON.stringify(out));
      const name = backupKey(now);
      await bucket.put(name, body, {
        httpMetadata: { contentType: "application/gzip", contentDisposition: `attachment; filename="${name.slice(BACKUP_PREFIX.length)}"` },
        customMetadata: { tables: String(Object.keys(out.tables).length), problems: String(out.problems.length) },
      });

      // keep only the newest keepDays days, and only tidy up after a backup with no problems
      const removed = [];
      const rows = Object.fromEntries(Object.entries(out.tables).map(([t, r]) => [t, r.length]));
      const summary = () => ({ saved: name, bytes: body.byteLength, rows, users: out.auth_users.length, removed, problems: out.problems });
      if (out.problems.length) return summary();
      const cutoff = new Date(now.getTime() - keepDays * 86400000).toISOString().slice(0, 10);
      let cursor;
      do {
        const list = await bucket.list({ prefix: BACKUP_PREFIX, cursor });
        for (const o of list.objects) {
          const day = o.key.slice(BACKUP_PREFIX.length, BACKUP_PREFIX.length + 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day <= cutoff) { await bucket.delete(o.key); removed.push(o.key); }
        }
        cursor = list.truncated ? list.cursor : undefined;
      } while (cursor);
      // once backups go to their own bucket, the old copies in the photos bucket are removed (they hold everyone's details)
      if (env.BACKUPS && env.PHOTOS && env.BACKUPS !== env.PHOTOS) {
        let c2; const gone = [];
        do {
          const old = await env.PHOTOS.list({ prefix: BACKUP_PREFIX, cursor: c2 });
          gone.push(...old.objects.map(o => o.key));
          c2 = old.truncated ? old.cursor : undefined;
        } while (c2);
        for (const k of gone) { await env.PHOTOS.delete(k); removed.push("photos:" + k); }
      }

      return summary();
    },
  };
}
