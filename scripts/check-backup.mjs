// Checks for the nightly database backup (worker/backup.js), run with: npm test
// Uses a pretend Supabase and a pretend R2 bucket.
import assert from "node:assert/strict";
import { makeBackup, backupKey, gunzip } from "../worker/backup.js";
import worker from "../worker/index.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };

function world() {
  const tables = {
    accounts: [{ id: "a1", email: "ada@example.com", slug: "ada" }],
    fans: Array.from({ length: 2345 }, (_, i) => ({ id: i + 1, account_id: "a1", email: `fan${i}@example.com` })), // more than one page
    pages: [{ account_id: "a1", draft: { name: "Ada" } }],
  };
  const users = [{ id: "u1", email: "ada@example.com", created_at: "2026-12-01", user_metadata: {}, app_metadata: { provider: "email" }, encrypted_password: "never-copied" }];
  const asked = [];
  async function fetcher(u, init = {}) {
    const url = new URL(u);
    asked.push(url.pathname + url.search);
    assert.equal(init.headers.apikey, "service");
    const res = d => new Response(JSON.stringify(d), { status: 200 });
    if (url.pathname === "/rest/v1/") return res({ definitions: Object.fromEntries(Object.keys(tables).map(t => [t, {}])) });
    if (url.pathname === "/auth/v1/admin/users") return res({ users: url.searchParams.get("page") === "1" ? users : [] });
    const t = url.pathname.replace("/rest/v1/", "");
    if (!tables[t]) return new Response('{"code":"PGRST205"}', { status: 404 }); // table not made yet
    const off = Number(url.searchParams.get("offset")), lim = Number(url.searchParams.get("limit"));
    return res(tables[t].slice(off, off + lim));
  }
  const r2 = new Map();
  const PHOTOS = {
    async put(k, b, o) { r2.set(k, { b, o }); },
    async get(k) { return r2.get(k) || null; },
    async delete(k) { r2.delete(k); },
    async list({ prefix, cursor }) {
      const keys = [...r2.keys()].filter(k => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0, page = keys.slice(start, start + 5); // small pages, to test the cursor
      return { objects: page.map(key => ({ key })), truncated: start + 5 < keys.length, cursor: String(start + 5) };
    },
  };
  const env = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service", PHOTOS };
  return { env, r2, tables, asked, fetcher };
}

{
  const w = world();
  const r = await makeBackup(w.env, w.fetcher).run(new Date("2026-12-14T08:00:00Z"));
  assert.equal(r.saved, "backups/2026-12-14.json.gz");
  assert.deepEqual(r.rows, { accounts: 1, fans: 2345, pages: 1 });
  assert.equal(r.users, 1);
  assert.deepEqual(r.problems, []);
  const file = JSON.parse(await gunzip(w.r2.get(r.saved).b));
  assert.equal(file.tables.fans.length, 2345, "every row, not just the first 1000");
  assert.equal(file.tables.pages[0].draft.name, "Ada");
  assert.equal(file.auth_users[0].email, "ada@example.com");
  assert.equal(file.auth_users[0].encrypted_password, undefined, "no passwords in the backup");
  assert.ok(w.r2.get(r.saved).b.byteLength < JSON.stringify(file).length / 3, "the file is compressed");
  ok("the backup holds every table (all rows) and the sign-in list, compressed, with no passwords");
}
{
  const w = world();
  const b = makeBackup(w.env, w.fetcher);
  for (let d = 1; d <= 20; d++) await b.run(new Date(Date.UTC(2026, 11, d, 8)));
  w.r2.set("a/x/photo.webp", { b: 1 }); // photos are never touched
  await b.run(new Date(Date.UTC(2026, 11, 21, 8)));
  const kept = [...w.r2.keys()].filter(k => k.startsWith("backups/")).sort();
  assert.equal(kept.length, 14);
  assert.equal(kept[0], "backups/2026-12-08.json.gz");
  assert.equal(kept.at(-1), "backups/2026-12-21.json.gz");
  assert.ok(w.r2.has("a/x/photo.webp"));
  ok("only the last 14 days are kept; older backups delete themselves and photos are left alone");
}
{
  const w = world();
  const bad = async (u, i) => (new URL(u).pathname === "/rest/v1/fans" ? new Response("boom", { status: 500 }) : w.fetcher(u, i));
  const r = await makeBackup(w.env, bad).run(new Date("2026-12-14T08:00:00Z"));
  assert.equal(r.problems.length, 1);
  assert.deepEqual(r.rows, { accounts: 1, pages: 1 }, "one broken table doesn't stop the rest being saved");
  assert.deepEqual(await makeBackup({}, w.fetcher).run(), { skipped: "no R2 bucket (BACKUPS / PHOTOS)" });
  // a night with problems never deletes older backups, and a night where nothing could be read saves nothing
  w.r2.set("backups/2026-11-01.json.gz", { b: 1 });
  await makeBackup(w.env, bad).run(new Date("2026-12-15T08:00:00Z"));
  assert.ok(w.r2.has("backups/2026-11-01.json.gz"));
  const down = async () => new Response("down", { status: 503 });
  await assert.rejects(makeBackup(w.env, down).run(new Date("2026-12-16T08:00:00Z")), /no tables/);
  assert.ok(!w.r2.has("backups/2026-12-16.json.gz"));
  ok("a broken table is noted and everything else is still saved; no bucket = nothing happens");
}
{
  // their own private bucket (security review, 18 Dec): new backups go there, and the old ones leave the photos bucket
  const w = world(), own = new Map();
  const BACKUPS = { async put(k, b, o) { own.set(k, { b, o }); }, async get(k) { return own.get(k) || null; }, async delete(k) { own.delete(k); },
    async list({ prefix }) { return { objects: [...own.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key })), truncated: false }; } };
  for (let d = 1; d <= 7; d++) w.r2.set(`backups/2026-12-0${d}.json.gz`, { b: 1 });
  w.r2.set("a/x/photo.webp", { b: 1 });
  const r = await makeBackup({ ...w.env, BACKUPS }, w.fetcher).run(new Date("2026-12-14T08:00:00Z"));
  assert.ok(own.has(r.saved), "saved in the backups bucket");
  assert.deepEqual([...w.r2.keys()], ["a/x/photo.webp"], "old backups removed from the photos bucket, photos untouched");
  ok("backups live in their own private bucket; old copies leave the photos bucket");
}
{
  // backups are never served on the photo address
  const w = world();
  await makeBackup(w.env, w.fetcher).run(new Date("2026-12-14T08:00:00Z"));
  const r = await worker.fetch(new Request("https://app.example/media/" + backupKey(new Date("2026-12-14T08:00:00Z"))), w.env);
  assert.equal(r.status, 404);
  ok("backup files can't be downloaded from the website");
}
{
  // the backup runs on its own nightly timer, and the timer in wrangler.toml matches
  const { readFile } = await import("node:fs/promises");
  const toml = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  const { BACKUP_CRON } = await import("../worker/backup.js");
  assert.ok(toml.includes(`"${BACKUP_CRON}"`));
  const w = world(); const jobs = [];
  await worker.scheduled({ cron: BACKUP_CRON }, { PHOTOS: w.env.PHOTOS }, { waitUntil: p => jobs.push(p) });
  assert.equal(jobs.length, 1);
  ok("the nightly timer is set in wrangler.toml and starts only the backup");
}
console.log(`\nAll ${n} backup checks passed.`);
