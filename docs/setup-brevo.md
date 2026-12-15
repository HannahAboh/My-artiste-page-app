# Brevo: the backup email sender

Resend sends all our emails (welcome links, password resets, donation and order emails). Its free plan
allows **100 emails a day**. Brevo is free for **300 a day**. With Brevo set up, any email Resend can't send
(the 100 are used up, or Resend is down) goes out through Brevo instead, from the same `hello@myartist.page`.
Artists and fans see no difference. Without Brevo set up, everything works exactly as before.

You need: the free Brevo account (on Hannah's email) and your Cloudflare log-in. About 10 minutes.

## 1. Add myartist.page to Brevo
1. Open https://app.brevo.com/senders/domain/list
2. Tap **Add a domain**, type `myartist.page`, tap **Add a domain** (or **Save**).
3. If Brevo offers to do it automatically with Cloudflare, tap **Authenticate the domain automatically**
   (or **Log in to Cloudflare**), sign in to Cloudflare and tap **Authorize**.
   - If Cloudflare says a record already exists (for example `_dmarc`), keep the old one. Don't add a second one.
   - If there's no automatic button: Brevo shows a few records. In another tab open https://dash.cloudflare.com →
     **myartist.page → DNS → Records → + Add record** and copy each one in (Type, Name, Content). Proxy **off** (grey cloud).
4. Back in Brevo, wait until myartist.page shows **Authenticated** (a few minutes; tap **Refresh** / **Authenticate this email domain** if needed).

## 2. Add the sender
1. Open https://app.brevo.com/senders/list and tap **Add sender**.
2. From name: `myartist.page`. From email: `hello@myartist.page`. Tap **Add sender**.
   Because the domain is already authenticated it should show as verified straight away.

## 3. Let Cloudflare's servers in
Brevo blocks unknown internet addresses by default. Cloudflare's addresses change all the time, so switch that off:
1. Open https://app.brevo.com/security/authorised_ips
2. Tap **Deactivate blocking** (and confirm).

## 4. Make the API key
1. Open https://app.brevo.com/settings/keys/api
2. Tap **Generate a new API key**. Name: `myartist`. Tap **Generate**.
3. Tap **Copy**. It starts with `xkeysib-`. Brevo shows it only once; if you lose it, just make a new one.
   (Not an "SMTP key". It must be an **API key**.)

## 5. Give the key to the app (Cloudflare)
1. Open https://dash.cloudflare.com → **Workers & Pages** → **my-artiste-page-app** → **Settings** → **Variables and Secrets**.
2. Tap **+ Add**. Type: **Secret**. Variable name: `BREVO_API_KEY`. Value: paste the key.
3. Tap **Deploy**.

That's it. Brevo only gets used on days Resend can't send. You can see those emails in Brevo under
**Transactional → Logs** (https://app.brevo.com/transactional/email/logs).

If Brevo ever asks you to finish your profile or "activate" sending, fill that in: new free accounts sometimes
need it before the first email goes out.

How it works (for Claude): `worker/mail.js`. Resend first; on any Resend error, or when Resend says its daily
quota is used up (then Resend is skipped for the rest of that UTC day), the same email goes to
`https://api.brevo.com/v3/smtp/email`. Checks: `node scripts/check-mail.mjs` (part of `npm test`, no real emails).
