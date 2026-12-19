// Fraud and spam protection (security review, 13 Dec 2026), run with: npm test
// 1. Nothing an artist types can run as code on their page.  2. Changing the payout bank needs the password
// and always sends an email.  3. Fan forms have a speed limit and (once set up) Cloudflare's robot check.
import assert from "node:assert/strict";
import { world, ACC } from "./test-world.mjs";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const EVIL = `"><img src=x onerror=alert(1)>`;

async function artist({ bank = false } = {}) {
  const w = world();
  Object.assign(w.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "hello@example.com", SUPABASE_ANON_KEY: "anon" });
  await w.call("/api/onboarding", { method: "POST", body: { spotifyUrl: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf" } });
  if (bank) await w.call("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "daily" } });
  return w;
}

// --- 1. hidden code on artist pages ---
{
  const w = await artist({ bank: true });
  const got = await (await w.call("/api/page")).json();
  const draft = { ...got.draft, sections: { ...got.draft.sections, support: true },
    support: { ...got.draft.support, amounts: [2000, EVIL, "5000"], currency: `NGN"><script>alert(1)</script>` },
    bio: { ...got.draft.bio, text: [`</script><script>alert(1)</script>`] } };
  assert.equal((await w.call("/api/page", { method: "PUT", body: { draft } })).status, 200);
  const saved = w.pages.get(ACC).draft;
  assert.deepEqual(saved.support.amounts, [2000, 5000], "donation amounts are numbers only");
  assert.equal(saved.support.currency, "NGN", "a currency is three letters only");
  await w.call("/api/page/publish", { method: "POST" });
  const page = await w.call("/p/hannah-aboh", { token: "" });
  const html = await page.text(), csp = page.headers.get("Content-Security-Policy") || "";
  const nonce = (csp.match(/'nonce-([A-Za-z0-9]+)'/) || [])[1];
  assert.ok(nonce && nonce.length >= 16, "the page carries a fresh script code");
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  const tags = html.match(/<script\b[^>]*>/gi);
  assert.ok(tags.length >= 3);
  for (const t of tags) assert.ok(t.includes(`nonce="${nonce}"`), `every script of the page design is marked: ${t}`);
  assert.ok(!/<\/script><script>alert/i.test(html), "text the artist typed never closes the page's script");
  assert.ok(!/\son[a-z]+="/i.test(html.replace(/<script[\s\S]*?<\/script>/gi, "")), "no inline event handlers left in the page's HTML");
  const again = await w.call("/p/hannah-aboh", { token: "" });
  assert.notEqual((again.headers.get("Content-Security-Policy").match(/'nonce-([A-Za-z0-9]+)'/) || [])[1], nonce, "a new code on every visit");
  const prev = await w.call("/api/page/preview");
  assert.match(prev.headers.get("Content-Security-Policy") || "", /'nonce-/, "the dashboard's full preview has the same rule");
  ok("artist pages only run the page design's own scripts; amounts and currencies are cleaned");
}

// --- 2. changing the payout bank ---
{
  const w = await artist();
  w.env.SUPABASE_SERVICE_ROLE_KEY = "service";
  const first = await w.call("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "daily" } });
  assert.equal(first.status, 200, "connecting a bank the first time works straight away");
  assert.match(w.mails.at(-1).subject, /bank is connected/i);
  assert.deepEqual(w.mails.at(-1).to, ["ada@example.com"]);
  const acc = w.accounts[0]; acc.payout_account_last4 = "1111"; // pretend their current bank ends 1111
  const puts = () => w.paystackCalls.filter(c => c.path.startsWith("/subaccount/")).length, before = puts();
  const r = await (await w.call("/api/payout", { method: "POST", body: { bankCode: "058", bankName: "GTBank", accountNumber: "0123456789", schedule: "daily" } })).json();
  assert.deepEqual(r, { pending: true, accountName: "HANNAH ABOH", sentTo: "a***@example.com" });
  assert.equal(puts(), before, "a new bank doesn't take over from the dashboard alone");
  assert.equal(acc.payout_account_last4, "1111");
  const mail = w.mails.at(-1);
  assert.match(mail.subject, /confirm your new payout bank/i);
  assert.deepEqual(mail.to, ["ada@example.com"], "the link goes to the email they paid with");
  const link = new URL(mail.text.match(/https:\/\/\S+bank-change\?t=\S+/)[0]);
  // opening the link only shows the change (email apps that open links by themselves change nothing)
  const show = await w.call(link.pathname + link.search, { token: "" });
  assert.equal(show.status, 200);
  { const h = await show.text(); assert.match(h, /ending 6789/); assert.match(h, /Yes, change my bank/); }
  assert.equal(puts(), before);
  // a changed or made-up link does nothing
  const post = t => w.call("/bank-change", { method: "POST", token: "", type: "application/x-www-form-urlencoded", raw: new URLSearchParams({ t }).toString() });
  const t = link.searchParams.get("t");
  assert.equal((await post(t.slice(0, -3) + (t.endsWith("AAA") ? "BBB" : "AAA"))).status, 410, "an altered link is refused");
  assert.equal((await post("made.up")).status, 410);
  assert.equal(puts(), before);
  // the real one, from any device, without signing in
  const done = await post(t);
  assert.equal(done.status, 200);
  assert.match(await done.text(), /Bank changed/);
  assert.equal(puts(), before + 1, "Paystack now pays the new bank");
  assert.equal(acc.payout_account_last4, "6789");
  assert.match(w.mails.at(-1).subject, /payout bank was changed/i);
  assert.ok(w.mails.at(-1).reply_to, "replies go to support, so a stolen account can be frozen");
  assert.equal((await post(t)).status, 410, "the link works once");
  // an old link (over 24 hours) does nothing
  const { sealBankChange } = await import("../worker/security.js");
  const old = await sealBankChange(w.env, { a: ACC, c: "058", b: "GTBank", n: "0123456789", s: "daily", name: "X", cur: "6789" }, Date.now() - 25 * 3600e3);
  assert.equal((await post(old)).status, 410, "links expire after 24 hours");
  // only switching Daily/Weekly needs no email
  assert.equal((await w.call("/api/payout", { method: "POST", body: { schedule: "weekly" } })).status, 200);
  ok("a new payout bank only takes over after the artist confirms from their email; Daily/Weekly doesn't need it");
}

// --- 3. speed limit and robot check on fan forms ---
{
  const w = await artist({ bank: true });
  const got = await (await w.call("/api/page")).json();
  await w.call("/api/page", { method: "PUT", body: { draft: got.draft } });
  await w.call("/api/page/publish", { method: "POST" });
  const join = body => w.call("/api/fans/join?slug=hannah-aboh", { method: "POST", token: "", body: { email: "fan@example.com", consent: true, ...body } });
  const book = body => w.call("/api/booking?slug=hannah-aboh", { method: "POST", token: "", body: { name: "Tobi", email: "tobi@example.com", message: "Can you sing at our wedding?", ...body } });
  assert.equal((await join({})).status, 200, "without a robot check set up, forms work as before");
  // the robot check, once its keys are added
  Object.assign(w.env, { TURNSTILE_SITE_KEY: "ts-site", TURNSTILE_SECRET_KEY: "ts-secret" });
  const html = await (await w.call("/p/hannah-aboh", { token: "" })).text();
  assert.match(html, /"botKey":"ts-site"/, "the page gets the public robot-check key");
  assert.equal((await join({ email: "bot@example.com" })).status, 403, "no robot check, no sign-up");
  assert.equal((await join({ email: "bot@example.com", botCheck: "robot" })).status, 403);
  assert.equal((await join({ email: "fan2@example.com", botCheck: "human" })).status, 200);
  assert.equal((await book({})).status, 403);
  assert.equal((await book({ botCheck: "human" })).status, 200);
  assert.ok(!w.fans.some(f => f.email === "bot@example.com"));
  // the speed limit
  let left = 2;
  w.env.FORM_LIMIT = { limit: async ({ key }) => { assert.match(key, /^(join|booking|tip|forgot|checkout|register)(-to)?:/); return { success: /-to:/.test(key) || left-- > 0 }; /* per-visitor count; the per-inbox key (pen test 2) has its own */ } };
  assert.equal((await join({ email: "a@example.com", botCheck: "human" })).status, 200);
  assert.equal((await join({ email: "b@example.com", botCheck: "human" })).status, 200);
  assert.equal((await join({ email: "c@example.com", botCheck: "human" })).status, 429, "too many tries in a minute");
  assert.equal((await w.call("/api/tip?slug=hannah-aboh", { method: "POST", token: "", body: { amount: 5000, email: "fan@example.com" } })).status, 429);
  assert.equal((await w.call("/api/forgot", { method: "POST", token: "", body: { email: "ada@example.com" } })).status, 429);
  ok("fan forms: robot check once it's set up, and a speed limit per visitor");
}

// --- 4. second review (17 Dec): pages on their own address, our own names kept back, song links read only from music apps ---
{
  const w = await artist();
  const got = await (await w.call("/api/page")).json();
  await w.call("/api/page", { method: "PUT", body: { draft: got.draft } });
  await w.call("/api/page/publish", { method: "POST" });
  assert.equal((await w.call("/p/hannah-aboh", { token: "" })).status, 200, "without the domain, /p/name still shows the page");
  w.env.ROOT_DOMAIN = "myartist.page";
  const r = await w.call("/p/hannah-aboh?ref=ig", { token: "", host: "myartist.page" });
  assert.equal(r.status, 301, "on the main site, /p/name moves to the artist's own address");
  assert.equal(r.headers.get("Location"), "https://hannah-aboh.myartist.page/?ref=ig");
  const own = await w.call("/", { token: "", host: "hannah-aboh.myartist.page" });
  assert.equal(own.status, 200, "the page itself is on name.myartist.page");
  assert.match(own.headers.get("Content-Security-Policy") || "", /'nonce-/);
  const { reservedSlug } = await import("../worker/pages.js");
  for (const s of ["owner", "beta", "account", "security", "official", "payments"]) assert.ok(reservedSlug(s), `${s} can't be an artist's page name`);
  const { platformOf } = await import("../worker/songs.js");
  assert.equal(platformOf("https://evil.example/music.apple.com/us/song/x/1"), "", "a music app's name in the path isn't enough");
  assert.equal(platformOf("https://evil.example/amazon.com/music"), "");
  assert.equal(platformOf("https://music.apple.com/us/song/x/1"), "Apple Music");
  assert.equal(platformOf("https://www.amazon.com/music/player/albums/x"), "Amazon Music");
  ok("pages move to their own address, our own names are kept back, and song links are only read from music apps");
  // a normal artist (not the owner) can't reach the owner's pages
  w.env.OWNER_PAGES = "someone-else"; w.env.OWNER_EMAILS = "";
  for (const [path, method] of [["/api/owner", "GET"], ["/api/owner/act", "POST"], ["/api/owner/beta", "GET"], ["/api/owner/beta", "POST"]]) {
    const res = await w.call(path, { method, ...(method === "POST" && { body: { id: ACC, action: "pause" } }) });
    assert.equal(res.status, 403, `${method} ${path} is refused for a normal artist`);
  }
  assert.equal((await w.call("/api/owner", { token: "" })).status, 401, "and for someone not signed in");
  assert.equal(w.accounts[0].status, "active", "nothing was paused");
  ok("owner pages: a normal artist or a stranger gets nothing");
}

console.log(`\nAll ${n} security checks passed.`);
