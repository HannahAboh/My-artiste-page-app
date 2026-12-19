# Backups: what's saved, and how to get it back

## What happens every night (nothing to set up)

- At **3:30 AM Lagos time**, the app copies the whole database (every table, plus the list of logins, no passwords) into one small compressed file.
- The file goes into Cloudflare R2, in its own private bucket **myartist-backups**, folder **backups/**, named by date, for example `backups/2026-12-14.json.gz`.
- The last **14 days** are kept. Older ones delete themselves. (Change `BACKUP_DAYS` in `wrangler.toml` for more or fewer.)
- If a night goes wrong, older backups are never deleted that night.
- The files are private. The website only serves photos, so nobody can download a backup from the site.
- Cost: free. R2 gives 10 GB free, and a backup for hundreds of artists is well under 1 MB.

## Check it's working (once a week is plenty)

1. Open https://dash.cloudflare.com and sign in.
2. Left menu: **R2 Object Storage** → **myartist-backups**.
3. Open the **backups/** folder. You should see a file for last night's date.

No file for 2 days in a row? Open **Workers & Pages** → **my-artiste-page-app** → **Logs** and look for lines starting with `backup`, or ask Claude to look.

## Download a backup to keep on your laptop

In R2 → **myartist-backups** → **backups/**, tap the file, then **Download**. Keep one somewhere safe now and then (Google Drive is fine).

## Put a backup back (if data was lost)

The easiest way: ask Claude "restore the backup from <date>" and send the file. What it does:

1. If the old Supabase project is gone, make a new one, then paste and run `supabase/schema.sql` in **SQL Editor** (same as every database update).
2. Run, from the repo on a computer with Node:
   ```
   SUPABASE_URL=https://<project>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<service key> node scripts/restore-backup.mjs 2026-12-14.json.gz
   ```
   Add `--dry-run` first to just see what's inside without changing anything.
3. Logins come back with the same emails. Artists who used a password tap **Forgot password** once; Google and Apple logins just work.
4. If it's a new Supabase project, update `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_ANON_KEY` in Cloudflare (**Workers & Pages** → **my-artiste-page-app** → **Settings** → **Variables and Secrets**), then **Deploy**.

Restoring adds back missing rows and updates ones that exist. It never deletes anything, and running it twice is safe.

Photos don't need a backup: they already live in R2, not in Supabase.

## Limits on the free plan

Cloudflare's free plan allows only a short burst of work per run. That's plenty for a few hundred artists. If the logs ever say the backup ran out of time, the $5/month Workers plan fixes it with no code change.
