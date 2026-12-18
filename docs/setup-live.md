# Putting the live system online: your steps

Everything is built. These steps connect it to the free accounts you already made. About 30 minutes on your laptop. You never touch code.

**Never paste a secret key into a chat, an email or GitHub.** Keys only go into Cloudflare (step 4).

Keep a note open. You'll copy a few things into it, then paste them all in step 4.

---

## 1. Supabase: make the tables

1. Open **supabase.com**, open your project **my-artist-page**.
2. Left side: **SQL Editor → New query**.
3. In GitHub open the file `supabase/schema.sql`, tap **Copy raw file** (the copy icon), paste it into Supabase, tap **Run**. You should see "Success".
4. Open **Project Settings → API Keys** (or **Data API**) and copy into your note:
   - **Project URL** as `SUPABASE_URL`
   - the **anon / publishable** key as `SUPABASE_ANON_KEY`
   - the **service_role / secret** key as `SUPABASE_SERVICE_ROLE_KEY`
5. Open **Authentication → URL Configuration**. Leave it for now; you'll paste the site address here in step 3.

## 2. Cloudflare: a home for photos

1. Open **dash.cloudflare.com → R2 Object Storage**.
2. Tap **Create bucket**. Name it exactly `artist-photos`. Location: **Automatic**. Tap **Create**.
   - Cloudflare may ask you to add a card to switch R2 on. It's free up to 10 GB of photos (about 250 full artist accounts); nothing is charged under that.

## 3. Cloudflare: put the site online

1. **Workers & Pages → Create → Import a repository**. Connect GitHub and pick **my-artiste-page-app**. Leave every setting as it is and tap **Deploy**.
   - If the repo doesn't show, Hannah owns it, so she taps **Approve** on the message GitHub sends her.
2. Cloudflare shows the address, like `https://my-artiste-page-app.yourname.workers.dev`. Copy it into your note as `SITE_URL`.
3. Back in Supabase **Authentication → URL Configuration**, paste that address into **Site URL** and tap **Save**.

## 4. Paste your keys into Cloudflare

**Workers & Pages → my-artiste-page-app → Settings → Variables and Secrets.** For each line tap **Add**, choose **Secret**, type the name exactly, paste the value, tap **Deploy**.

| Name | Where it comes from |
| --- | --- |
| `SITE_URL` | Step 3 |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Step 1 |
| `PAYSTACK_SECRET_KEY` | Paystack → **Settings → API Keys & Webhooks** → **Test Secret Key** (`sk_test_…`) |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | developer.spotify.com → **Dashboard** → your app → **Settings** (tap **View client secret**) |
| `RESEND_API_KEY` | resend.com → **API Keys → Create API key** |
| `EMAIL_FROM` | For now type `My Artiste Page <onboarding@resend.dev>` |
| `BREVO_API_KEY` (optional) | Backup sender for days Resend's free 100 emails run out: see docs/setup-brevo.md |

Then in **Paystack → Settings → API Keys & Webhooks**, put your `SITE_URL` followed by `/api/paystack/webhook` into **Test Webhook URL** and tap **Save**.

> Until your domain is bought, Resend only sends to **your own** email (the one you signed up to Resend with). That's fine for testing. Once the domain is bought, Claude switches emails to `hello@yourdomain`.

## 5. Try it

1. Open your `SITE_URL`, tap **Get started**. Pick **I'm in Nigeria**, Monthly. You'll see **₦5,000 + ₦178 Paystack fee**.
2. Use the email you signed up to Resend with. On Paystack's test page pick the pretend card marked **Success**. No real money moves.
3. Set your password from the email, then paste a Spotify link (try Hannah's: `https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf`).
4. You land in your dashboard. Change the bio, add your bank under **Donations** (the real name on the account appears), and tap **Publish**.
5. Open your page (the address is on the dashboard's Home). Try a donation with Paystack's pretend card.
6. Tell Claude it worked, or send a screenshot of what you saw.

Your page will be at `SITE_URL/p/your-name` until the domain is bought. After that, Claude switches it to `your-name.yourdomain.com` with one setting (`ROOT_DOMAIN`), and every page moves over by itself.

---

## The domain: myartist.page (December 2026)

Full guide with every click: https://claude.ai/artifact/Lgmm7q616P1fZXQgQVKC8P. Short version, in this order:

1. **Buy it**: Cloudflare → **Domain Registration → Register Domains** → `myartist.page` → **Purchase**, 1 year, Auto-renew on. About $10.20 a year, charged in dollars (a dollar card works best from Nigeria).
2. **Point it at the app** (Cloudflare):
   - **Workers & Pages → my-artiste-page-app → Settings → Domains & Routes → + Add → Custom domain**: `myartist.page`.
   - Same place, **+ Add → Route**: zone `myartist.page`, route `*.myartist.page/*`.
   - **myartist.page → DNS → Records → + Add record**: type `AAAA`, name `*`, address `100::`, Proxy **on** (orange cloud).
   - Check https://myartist.page and https://www.myartist.page open the front page.
3. **Switch artist pages over**: merge the update that sets `ROOT_DOMAIN = "myartist.page"` in `wrangler.toml` (Cloudflare deploys it by itself). Then **Settings → Variables and Secrets**: change `SITE_URL` to `https://myartist.page` and tap **Deploy**. Pages now live at `name.myartist.page`; old `/p/name` links and the workers.dev address keep working.
4. **Supabase → Authentication → URL Configuration**: **Site URL** `https://myartist.page`; under **Redirect URLs** add `https://myartist.page/**` (keep the workers.dev one).
5. **Emails**: Resend → **Domains → Add domain** → `myartist.page` → **Sign in to Cloudflare** (adds the records) → wait for **Verified**. Then in Cloudflare change `EMAIL_FROM` to `myartist.page <hello@myartist.page>` and **Deploy**. Now emails reach every artist, not just you. Optional: Cloudflare **Email Routing** forwards `hello@myartist.page` to your Gmail, and `EMAIL_REPLY_TO` = `hello@myartist.page` sends replies there.
6. **Only if already set up**: Google log-in (add `https://myartist.page` under **Authorized JavaScript origins**, docs/setup-google-apple.md), Turnstile robot check (add hostname `myartist.page`).
7. **Paystack**: nothing to change. Payment return pages follow `SITE_URL` by themselves, and the webhook on the workers.dev address keeps working.

---

### Changing prices later

Prices are in `wrangler.toml` (ask Claude). They are the price **before** Paystack's fee; the fee is added on top at checkout. Dollar prices switch on when Paystack approves USD: Claude changes `PLAN_CURRENCIES` to `NGN,USD`.

---

### Merch checkout (added 3 Dec 2026): one SQL step

Fans' orders are kept in a new `orders` table. Once, after this change is merged:

1. Open Supabase, your project, then **SQL Editor** on the left, then **New query**.
2. In GitHub open `supabase/schema.sql`, tap **Copy raw file**, paste it into Supabase and tap **Run**. You should see "Success". (Running the whole file again is safe: it only adds what's missing.)

Nothing else to set up: orders use the same Paystack webhook as donations, and the money goes to each artist's own bank like donations do. To switch checkout off for everyone in an emergency, add a variable `MERCH_CHECKOUT` with the value `off` in Cloudflare (**Settings → Variables and Secrets**).

---

### Alerts, Cancel my plan and buying domains (added 5 Dec 2026)

**Alerts and Cancel my plan** need nothing from you. The bell counts real donations, orders, booking requests, event registrations and new fans, and checks for new ones every 90 seconds while the dashboard is open. **Settings → Cancel my plan** asks first, then tells Paystack to stop charging. The page stays live until the paid time runs out, and the artist gets an email. **Restart my plan** turns it back on.

**Buying a domain** stays switched off (artists see "Ask for it", which emails support) until you do the steps below. Do them after you've bought `myartist.page`, one at a time:

1. **Run the SQL again** (it adds a `domains` table): Supabase → **SQL Editor** → **New query** → paste `supabase/schema.sql` → **Run**.
2. **Get Cloudflare ready to buy names.** In Cloudflare: **Domain Registration → Register Domains**, accept the agreement if asked. Then **Manage Account → Billing**: make sure a card is saved as the default payment method. Then **Domain Registration → Manage Domains → Default contact** (or the address book): add your name, email, phone and address. Every name we buy for an artist uses this contact, so you own them on their behalf.
3. **Make a key for the app.** Top right, your profile → **My Profile → API Tokens → Create Token → Create Custom Token**. Name it `artist domains`. Add three permissions: **Account · Registrar · Edit**, **Account · Workers Scripts · Edit**, **Zone · Zone · Edit** (all zones). Tap **Continue to summary → Create Token** and copy it.
4. **Give it to the app.** **Workers & Pages → my-artiste-page-app → Settings → Variables and Secrets → Add**:
   - `CF_API_TOKEN` = the token (type **Secret**)
   - `CF_ACCOUNT_ID` = your account id (it's on the right of **Workers & Pages → Overview**, "Account ID")
   - `DOMAIN_SANDBOX` = `on` for the first try (Cloudflare's pretend registrar: nothing is charged)
   Then tap **Deploy**.
5. **Try it** with your own artist account: Settings → Get a new domain → search → Get it → pay. With `DOMAIN_SANDBOX` on, tell Claude what happened before you switch it off.
6. **Switch it on for real**: delete `DOMAIN_SANDBOX` (or set it to `off`), then **Deploy**.

How it works: the artist pays us first (₦38,000 a year for .com/.net, Paystack's fee on top). Only then does the app buy the name from Cloudflare (about $10.50 on your Cloudflare card), point it at the artist's page and email them. If the name is gone by then, Paystack refunds the artist in full. 30 days before the year is up, the app charges the same card again, and Cloudflare renews the name by itself. If the artist's card fails three times or they switch renewal off, support gets an email asking you to switch off **Auto-renew** for that name in **Domain Registration → Manage Domains** (Cloudflare can't do that from the app yet). Names that would cost us more than $15 are never offered. `.com.ng` isn't sold by Cloudflare, so those stay "Ask for it". To stop domain sales in an emergency, add `DOMAINS` = `off`.

### Safety against fraud and spam (added 13 Dec 2026)

After this update is merged, tap **Deploy** in Cloudflare. No database step. What changed:

- **Artist pages only run our own page code.** Nothing an artist types into their settings can run as a hidden program on their page.
- **A new payout bank must be confirmed by email.** When an artist changes their bank in the dashboard, we email a "Confirm your new bank" link to the email they paid with. The money only moves to the new bank after they tap it (within 24 hours). They also get a "Your payout bank was changed" email afterwards. Connecting a bank for the first time still works straight away (with a "bank connected" email). Until the domain is bought, Resend only delivers to your own email, so other artists can't change a bank yet.
- **Speed limit on forms.** Each visitor can send about 10 bookings, sign-ups, donations, orders or "forgot password" requests a minute. Nothing to set up.

**Robot check on fan forms (optional, free, 5 minutes).** Stops robots filling the booking, event sign-up and mailing list forms.

1. In Cloudflare, left menu: **Turnstile** (under "Protect & Connect", or search "Turnstile") → **Add widget**.
2. Widget name: `artist pages`. **Hostname**: add `workers.dev` and `myartist.page`. Widget mode: **Managed**. Tap **Create**.
3. Copy the **Site Key** and the **Secret Key**.
4. **Workers & Pages → my-artiste-page-app → Settings → Variables and Secrets → Add**:
   - `TURNSTILE_SITE_KEY` = the Site Key (type **Text**)
   - `TURNSTILE_SECRET_KEY` = the Secret Key (type **Secret**)
   Then tap **Deploy**.
5. Try it: open an artist page and join the mailing list. Most people see nothing; a doubtful visitor gets one tick box.

To switch the robot check off again, delete those two and tap **Deploy**.

**Supabase: logins need a real email.** Keep **Allow new users to sign up** ON: "Continue with Google" needs it to make a new artist's login (changed 17 Dec; the earlier advice to switch it off is wrong now). Instead make sure nobody can use an email address they don't own:

1. Supabase → your project → **Authentication** → **Sign In / Providers** → **Email**.
2. **Confirm email** must be ON. Tap **Save** if you changed it.

## Merch orders: pay after the artist accepts (December 2026)

How it works now: the fan orders without paying, the artist accepts (or declines) within 24 hours, then the fan pays within 24 hours. New stores are checked by you once (Owner page → **Merch**) before fans can order. Problem reports freeze the artist's merch payouts (Nigeria) or pause their store (international) until it's sorted. You never pay refunds: the artist refunds from their own bank or PayPal.

After merging:
1. **Run the SQL again**: Supabase → **SQL Editor** → **New query** → paste the raw `supabase/schema.sql` → **Run**. You should see "Success. No rows returned". Stores that were already selling are approved automatically.
2. **Deploy**: Cloudflare → Workers & Pages → `my-artiste-page-app` → **Deployments** → **Deploy**. This also adds the hourly order check (cancels unanswered or unpaid orders, sends the artist a reminder 6 hours before the deadline).
3. Open `myartist.page/owner` → **Merch**: approve any store that's waiting.
