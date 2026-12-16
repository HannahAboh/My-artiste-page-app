# Turn on "Continue with Google" and "Continue with Apple"

The sign-up and log-in pages already have the buttons. They stay **hidden** until you switch a service on in
Supabase. Then they appear on their own within about 10 minutes. You don't need to change any code or press Deploy.
Email log-in keeps working the whole time.

My advice: do **Google first** (free, about 15 minutes). Leave **Apple for later**. Apple needs a paid
Apple Developer account ($99 a year), and you have to renew one key every 6 months.

Your live address (used below): `https://my-artiste-page-app.hannah-aboh5.workers.dev`
When you move to myartist.page, add that address too (step A4 and step B3).

---

## A. Tell Supabase which pages people may come back to (do this once)

1. Open https://supabase.com/dashboard and click your project.
2. In the left menu, click **Authentication**, then **URL Configuration**.
3. Under **Redirect URLs**, click **Add URL** and paste:
   `https://my-artiste-page-app.hannah-aboh5.workers.dev/**`
   Click **Save URLs**.
4. Later, when the domain is live, add `https://myartist.page/**` the same way.

## B. Google (free)

1. Open https://console.cloud.google.com and sign in with the Google account you want to own this.
   If it asks, create a project and name it `myartist.page`.
2. Open https://console.cloud.google.com/auth/overview and click **Get started**.
   - App name: `myartist.page`. Support email: your email. Click **Next**.
   - Audience: choose **External**. Click **Next**.
   - Contact email: your email. Click **Next**, tick the agreement, click **Create**.
3. Open https://console.cloud.google.com/auth/clients/create
   - Application type: **Web application**. Name: `myartist.page`.
   - Under **Authorized JavaScript origins**, click **Add URI** and paste
     `https://my-artiste-page-app.hannah-aboh5.workers.dev` (later also `https://myartist.page`).
   - Under **Authorized redirect URIs**, click **Add URI** and paste your Supabase callback address.
     To find it: in Supabase go to **Authentication** > **Sign In / Providers** > **Google**. It's shown there as
     **Callback URL (for OAuth)** and looks like `https://xxxx.supabase.co/auth/v1/callback`. Use the copy button.
   - Click **Create**. A box shows a **Client ID** and a **Client secret**. Keep this tab open.
4. Back in Supabase (**Authentication** > **Sign In / Providers** > **Google**):
   - Switch **Enable Sign in with Google** on.
   - Paste the **Client ID** into **Client IDs**, and the **Client secret** into **Client Secret (for OAuth)**.
   - Click **Save**.
5. Let everyone use it (not just you): open https://console.cloud.google.com/auth/audience and click
   **Publish app**, then **Confirm**. (We only ask for name and email, so Google doesn't need to review it.)
6. Test: open the live site on your phone, tap **Log in**, then **Continue with Google**.
   It should open your dashboard (if your Google email is the one on your page), or say
   "No page uses ... yet".

### B7. Make Google's screen say "myartist.page" (not the supabase.co code) — free

Google's screen names the address people come back to. Through Supabase that's `xxxx.supabase.co`. Brand
verification didn't help (16 Dec 2026: Google shows no **Verify branding** button for apps that log in through
Supabase's address). So the site can ask Google itself and come back to `https://myartist.page/login`:

1. Open https://console.cloud.google.com/auth/clients and click your **Web application** client.
2. Under **Authorized redirect URIs**, click **Add URI** and paste `https://myartist.page/login`.
   Keep the supabase.co one. Click **Save**.
3. Copy the **Client ID** at the top right (ends in `.apps.googleusercontent.com`).
4. In Cloudflare: **Workers & Pages** > **my-artiste-page-app** > **Settings** > **Variables and Secrets** > **+ Add**.
   Type **Text**, name `GOOGLE_CLIENT_ID`, value = the Client ID. Click **Deploy**.
5. Test on your phone in a private tab: https://myartist.page/login > **Continue with Google**. Google should say
   "to continue to myartist.page".

Off switch: delete the `GOOGLE_CLIENT_ID` variable (and Deploy). The button goes back to the Supabase way.
It only applies on myartist.page itself; the workers.dev address always uses the Supabase way.

## C. Apple (needs the $99/year Apple Developer account)

1. Join the Apple Developer Program at https://developer.apple.com/programs/enroll/ (it can take a day or two).
2. Open https://developer.apple.com/account/resources/identifiers/list/bundleId and click **+**.
   Choose **App IDs** > **App**. Description `myartist.page`. Bundle ID `page.myartist.app`.
   Tick **Sign in with Apple**. Click **Continue**, then **Register**.
3. Open https://developer.apple.com/account/resources/identifiers/list/serviceId and click **+**.
   Choose **Services IDs**. Description `myartist.page web`. Identifier `page.myartist.web`. Click **Register**.
   Click the new Services ID, tick **Sign in with Apple**, click **Configure**:
   - Primary App ID: the one from step 2.
   - Domains: your Supabase address without `https://` (for example `xxxx.supabase.co`).
   - Return URLs: the same Supabase **Callback URL** as in step B3.
   Click **Next**, **Done**, **Continue**, **Save**.
4. Open https://developer.apple.com/account/resources/authkeys/list and click **+**.
   Name `myartist.page`. Tick **Sign in with Apple**, click **Configure**, pick the App ID, then **Save**,
   **Continue**, **Register**. Click **Download** and keep the `AuthKey_....p8` file safe. Apple only lets you
   download it once. Note the **Key ID**. Your **Team ID** is at the top right of the Apple Developer page.
5. In Supabase, go to **Authentication** > **Sign In / Providers** > **Apple**:
   - Switch it on. In **Client IDs**, put `page.myartist.web`.
   - For **Secret Key (for OAuth)**, use the secret key generator on Supabase's Apple page
     (https://supabase.com/docs/guides/auth/social-login/auth-apple). Give it your Team ID, Key ID,
     Services ID and the .p8 file, then paste the result. Click **Save**.
6. **Set a reminder for every 6 months** to make a new secret key (repeat step 5). If you forget,
   Apple log-in stops working until you do it. Google and email keep working.

Note: Apple lets people hide their email. If someone who signed up with email later uses Apple with
"Hide My Email", we can't match them to their page. They'll see "No page uses ... yet" and can log in with email instead.

---

## How it works (for whoever looks after the code)

- `/api/config` returns `oauth: ["google", "apple"]`. It reads this from Supabase's public settings
  (`/auth/v1/settings`) and keeps it for 10 minutes. `web/assets/social.js` draws the buttons from that list.
- The optional `OAUTH_PROVIDERS` setting limits the list, for example `"google"`, or `"none"` to hide both.
- A button sends people to Supabase's `/auth/v1/authorize?provider=...&redirect_to=<the page they were on>`. Supabase
  sends them back with the sign-in in the address (`#access_token=...`), and `oauthFinish()` in `app.js` keeps it.
- Log-in: `/api/me` finds the page by login id, or else by email (the same as email log-in).
- Sign-up: the Google email fills and locks the email box. After paying, `/api/confirm` and `/api/claim` see the
  Google sign-in for the same email, so the Spotify screen shows without the one-time link and no password is asked for.
- The front page sends anyone still logged in on that browser straight to their dashboard.
- Tests: `scripts/check-signup.mjs` step 9. The pretend Supabase in `scripts/e2e-server.mjs` signs in as
  `T.oauthEmail`.
