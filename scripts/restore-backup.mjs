// Puts a nightly backup back into Supabase. See docs/backup-and-restore.md.
//
//   SUPABASE_URL=https://xyz.supabase.co SUPABASE_SERVICE_ROLE_KEY=... node scripts/restore-backup.mjs 2026-12-14.json.gz
//   add --dry-run to only show what's inside, without changing anything.
//
// Order: sign-in accounts first (same ids, so logins match), then accounts, then every other table.
// Rows that already exist are updated, nothing is deleted. Safe to run twice.
// Run supabase/schema.sql in the (new) project first, so the tables exist.
import { readFile } from "node:fs/promises";
import { gunzip } from "../worker/backup.js";
import { supabaseBase } from "../worker/store.js";

const file = process.argv.slice(2).find(a => !a.startsWith("--"));
const dry = process.argv.includes("--dry-run");
if (!file) { console.error("Which backup? node scripts/restore-backup.mjs 2026-12-14.json.gz [--dry-run]"); process.exit(1); }
const data = JSON.parse(await gunzip(await readFile(file)));
console.log(`Backup made ${data.made_at}: ${data.auth_users.length} sign-in accounts`);
for (const [t, rows] of Object.entries(data.tables)) console.log(`  ${t}: ${rows.length} rows`);
if (data.problems?.length) console.log("Problems noted when it was made:", data.problems);
if (dry) process.exit(0);

const base = supabaseBase(process.env), key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) { console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first."); process.exit(1); }
const call = async (path, method, body, extra = {}) => {
  const r = await fetch(base + path, { method, headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...extra }, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, text: await r.text() };
};

let made = 0, had = 0;
for (const u of data.auth_users) {
  const r = await call("/auth/v1/admin/users", "POST", { id: u.id, email: u.email, email_confirm: !!u.email_confirmed_at, user_metadata: u.user_metadata, app_metadata: u.app_metadata });
  if (r.ok) made++; else if (r.status === 422 || /already/i.test(r.text)) had++; else console.error("sign-in account", u.email, r.status, r.text);
}
console.log(`Sign-in accounts: ${made} made, ${had} already there. Everyone sets a new password with "Forgot password" (Google/Apple logins just work).`);

const order = ["accounts", ...Object.keys(data.tables).filter(t => t !== "accounts")];
for (const t of order) {
  const rows = data.tables[t] || [];
  for (let i = 0; i < rows.length; i += 500) {
    const r = await call(`/rest/v1/${encodeURIComponent(t)}`, "POST", rows.slice(i, i + 500), { Prefer: "resolution=merge-duplicates,return=minimal" });
    if (!r.ok) { console.error(`${t}: ${r.status} ${r.text}`); break; }
  }
  console.log(`${t}: ${rows.length} rows put back`);
}
console.log("Done.");
