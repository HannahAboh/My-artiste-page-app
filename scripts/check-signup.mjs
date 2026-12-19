// Checks for the shorter sign-up (Joshua, 5 Dec 2026): pay, paste the Spotify link on the "Payment successful"
// screen, and go straight into the dashboard, where "Set up your password" waits on the to-do list.
// No email to wait for; the welcome email stays as a backup. Everything is pretend (see e2e-server.mjs). Run with: npm test
import assert from "node:assert/strict";
import { makeWorld } from "./e2e-server.mjs";
import { createHash } from "node:crypto";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.error; console.error = () => {};

const w = makeWorld({ port: 8802 });
w.env.INSTANT_CLAIM = "on"; // these checks cover the old "build your page straight after paying" (pen test 3 made it a switch, off by default)
const claims = new Map(); // reference -> the browser's secret (what join.html keeps in localStorage)
const j = async (path, { method = "GET", body, token } = {}) => {
  if (path === "/api/claim" && body && !("claim" in body) && claims.has(body.reference)) body = { ...body, claim: claims.get(body.reference) };
  // like join.html: each checkout keeps a secret in this "browser"; its fingerprint goes to Paystack
  let secret = "";
  if (path === "/api/checkout" && body && !("claimHash" in body)) { secret = Math.random().toString(36).slice(2); body = { ...body, claimHash: createHash("sha256").update(secret).digest("hex") }; }
  const r = await w.handle(new Request(w.origin + path, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined }));
  const out = { ...(await r.json()), code: r.status };
  if (secret && out.reference) claims.set(out.reference, secret);
  return out;
};
const auth = async (path, body, token) => (await w.serve(new Request(`${w.origin}/auth/v1/${path}`, { method: body ? (path === "user" ? "PUT" : "POST") : "GET", headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body ? JSON.stringify(body) : undefined }))).json();
const LINKS = {
  hannah: "https://open.spotify.com/artist/5YKklNWFgD4II8iXeaXGjf?si=abc",
  nophoto: `https://open.spotify.com/artist/${"A".repeat(22)}`,
  accents: `https://open.spotify.com/intl-fr/artist/${"B".repeat(22)}`,
  busy: `https://open.spotify.com/artist/${"C".repeat(22)}`,
  podcast: "https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk",
};

/** Join with an email, pay on (pretend) Paystack, and come back to /welcome. */
async function pay(email, { plan = "monthly", webhook = true } = {}) {
  const r = await j("/api/checkout", { method: "POST", body: { email, plan } });
  assert.equal(r.code, 200, r.error);
  await w.pay(r.reference, { webhook });
  return r.reference;
}
/** What the "Payment successful" screen does: sign in with the server's one-time link, then build the page. */
async function startHere(reference, build) {
  const c = await j("/api/claim", { method: "POST", body: { reference } });
  if (c.code !== 200) return c;
  const s = await auth("verify", { type: c.type, token_hash: c.tokenHash });
  assert.ok(s.access_token, "the one-time link signs them in");
  const b = await j("/api/onboarding", { method: "POST", body: build, token: s.access_token });
  return { ...b, token: s.access_token, email: c.email };
}

try {
  // 1. pay, paste the link on the success screen, and the dashboard opens with the page built: several kinds of artist
  for (const [i, [what, link, name, slug]] of [["Hannah", LINKS.hannah, "Hannah Aboh", "hannah-aboh"], ["no photo or music", LINKS.nophoto, "Tems Solo", "tems-solo"],
    ["accents and &", LINKS.accents, "Ọlá & The Band", "ola-and-the-band"], ["long name, many releases", LINKS.busy, "Very Busy Artist With A Long Name That Goes On", "very-busy-artist-with-a-long-name-that"],
    ["a podcast", LINKS.podcast, "Talk Lagos", "talk-lagos"]].entries()) {
    const email = `artist${i}@example.com`, ref = await pay(email);
    const c = await j(`/api/confirm?reference=${ref}`);
    assert.equal(c.status, "paid"); assert.equal(c.startHere, true, `${what}: a brand-new artist carries on right there`);
    const r = await startHere(ref, { spotifyUrl: link });
    assert.equal(r.code, 200, `${what}: ${r.error}`);
    const acc = w.T.accounts.find(a => a.email === email);
    assert.equal(acc.onboarded, true); assert.equal(acc.slug, slug, `${what}: web name`);
    assert.equal(w.T.pages.get(acc.id).draft.name, name, `${what}: the page has their name from Spotify`);
    const me = await j("/api/me", { token: r.token });
    assert.equal(me.onboarded, true, `${what}: the dashboard opens straight away`);
    assert.equal(me.needsPassword, true, `${what}: "Set up your password" shows on the to-do list`);
  }
  ok("pay, paste a Spotify link on the success screen, straight into the dashboard (5 kinds of artist, including a podcast)");

  // 2. choosing the password in the dashboard ticks it off, and they can sign in with it next time
  const hannah = w.T.accounts.find(a => a.email === "artist0@example.com");
  const tok = w.T.users.find(u => u.id === hannah.user_id).token;
  await auth("user", { password: "password123", data: { needs_password: false } }, tok); // what Settings > Set a password sends
  assert.equal((await j("/api/me", { token: tok })).needsPassword, false, "the to-do item is ticked off");
  const login = await auth("token?grant_type=password", { email: "artist0@example.com", password: "password123" });
  assert.ok(login.access_token, "they can sign in with email and password");
  assert.equal(w.T.pages.get(hannah.id).draft.discography.length >= 3, true, "Hannah's music is on her page");
  assert.match(w.T.pages.get(hannah.id).draft.bio.photo, /^\/media\//, "her Spotify photo is copied to our own storage");
  ok("setting the password in the dashboard ticks the to-do item off; next time they sign in with it");

  // 3. the success screen only works once, only for the person who paid, and only soon after paying
  const ref0 = w.T.payments.find(p => p.email === "artist0@example.com").reference;
  const again = await j("/api/claim", { method: "POST", body: { reference: ref0 } });
  assert.equal(again.code, 409, "the same payment can't sign anyone in a second time"); assert.equal(again.signIn, true);
  assert.equal((await j(`/api/confirm?reference=${ref0}`)).startHere, false, "the success screen now says sign in");
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: "made-up-ref" } })).code, 400, "a made-up payment does nothing");
  const unpaid = await j("/api/checkout", { method: "POST", body: { email: "unpaid@example.com", plan: "monthly" } });
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: unpaid.reference } })).code, 400, "an unpaid checkout does nothing");
  const old = await pay("late@example.com");
  w.T.tx.get(old).paid_at = new Date(Date.now() - 49 * 3600e3).toISOString();
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: old } })).code, 409, "two days later, they use the email link or Forgot password");
  const tip = "tip-ref-x"; w.T.tx.set(tip, { reference: tip, email: "fan@example.com", amount: 500000, status: "success", paid_at: new Date().toISOString(), metadata: { kind: "tip" } });
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: tip } })).code, 400, "a fan's donation can't be used to get in");
  ok("the success screen signs in once, only after a real plan payment, within 48 hours");

  // 4. coming back before Paystack's notice arrives still works
  const quick = await pay("quick@example.com", { webhook: false });
  assert.equal(w.T.accounts.some(a => a.email === "quick@example.com"), false);
  assert.equal((await j(`/api/confirm?reference=${quick}`)).startHere, true);
  assert.equal((await startHere(quick, { spotifyUrl: LINKS.hannah })).code, 200);
  assert.equal(w.T.accounts.find(a => a.email === "quick@example.com").slug, "hannah-aboh-2", "a second Hannah gets her own web name");
  ok("works even if Paystack's notice hasn't arrived yet");

  // 5. not on Spotify: a blank page with the name they typed
  const blank = await pay("nosp@example.com", { plan: "yearly" });
  assert.equal((await startHere(blank, { skip: true, artistName: "Kemi Sings" })).code, 200);
  const k = w.T.accounts.find(a => a.email === "nosp@example.com");
  assert.equal(k.slug, "kemi-sings"); assert.equal(k.plan, "yearly"); assert.equal(w.T.pages.get(k.id).draft.name, "Kemi Sings");
  ok("no Spotify yet: a blank page with their name, on the yearly plan they picked");

  // 6. the email is the backup: someone who closed the success screen gets in with the email link (password, then /start)
  const closed = await pay("closed@example.com");
  const mail = w.T.mail.filter(m => m.to === "closed@example.com").at(-1);
  assert.ok(mail && /set-password/.test(mail.text), "the welcome email still goes out");
  const s = await auth("verify", { type: "invite", token_hash: decodeURIComponent(mail.text.match(/token=([^\s&]+)/)[1]) });
  const me = await j("/api/me", { token: s.access_token });
  assert.equal(me.onboarded, false, "they paste the Spotify link on /start"); assert.equal(me.needsPassword, false, "and they set the password from the email, so no to-do item");
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: closed } })).code, 409, "once the email link is used, the success screen can't be used");
  ok("closing the success screen is fine: the email link still gets them in");

  // 7. renewing (paying again from a reminder) never signs in from the payment screen
  Object.assign(hannah, { status: "past_due", paid_until: new Date(Date.now() - 864e5).toISOString() });
  const rn = await j("/api/checkout", { method: "POST", body: { email: "artist0@example.com", plan: "monthly" } });
  await w.pay(rn.reference);
  assert.equal((await j(`/api/confirm?reference=${rn.reference}`)).startHere, false, "a returning artist is asked to sign in");
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: rn.reference } })).code, 409);
  ok("paying again to renew says 'sign in'");

  // 8. "Claim your name" (Joshua, 13 Dec 2026): the name picked on the front page becomes their address once they've paid
  assert.deepEqual(await j("/api/name?name=Zara%20Vibes"), { name: "zara-vibes", available: true, code: 200 }, "a free name is free");
  const taken = await j("/api/name?name=hannah-aboh");
  assert.equal(taken.available, false, "a name someone has is taken"); assert.equal(taken.suggest, "hannah-aboh-music", "and we suggest another");
  assert.equal((await j("/api/name?name=dashboard")).available, false, "our own words can't be claimed");
  const zaraRef = await (async () => { const r = await j("/api/checkout", { method: "POST", body: { email: "zara@example.com", plan: "monthly", pageName: "zara-vibes" } }); assert.equal(r.code, 200, r.error); await w.pay(r.reference); return r.reference; })();
  assert.equal(w.T.accounts.find(a => a.email === "zara@example.com").slug, "zara-vibes", "the name is theirs as soon as they've paid");
  assert.equal((await j("/api/name?name=zara-vibes")).available, false, "so nobody else can take it");
  const zara = await startHere(zaraRef, { spotifyUrl: LINKS.nophoto });
  assert.equal(zara.code, 200, zara.error);
  assert.equal(w.T.accounts.find(a => a.email === "zara@example.com").slug, "zara-vibes", "pasting Spotify keeps the name they claimed, not the Spotify name");
  const grab = await j("/api/checkout", { method: "POST", body: { email: "copy@example.com", plan: "monthly", pageName: "zara-vibes" } });
  assert.equal(grab.code, 400, "starting a payment with a taken name says so first");
  // two people pay for the same free name at once: the second still gets their page, just under their artist name
  const r1 = await j("/api/checkout", { method: "POST", body: { email: "one@example.com", plan: "monthly", pageName: "same-name" } });
  const r2 = await j("/api/checkout", { method: "POST", body: { email: "two@example.com", plan: "monthly", pageName: "same-name" } });
  await w.pay(r1.reference); await w.pay(r2.reference);
  assert.equal(w.T.accounts.find(a => a.email === "one@example.com").slug, "same-name");
  const two = await startHere(r2.reference, { spotifyUrl: LINKS.busy });
  assert.equal(two.code, 200, two.error);
  assert.equal(w.T.accounts.find(a => a.email === "two@example.com").slug, "very-busy-artist-with-a-long-name-that-2", "the second payer's page uses their artist name instead");
  ok("'Claim your name': free/taken check, the name is kept once paid, Spotify doesn't replace it, and a clash never blocks a payment");

  // 9. "Continue with Google / Apple" (Joshua, 13 Dec 2026): buttons show for the services on in Supabase,
  // a Google sign-up goes from paying straight to the Spotify screen without a password, and Google log-in finds the page by email
  assert.deepEqual((await j("/api/config")).oauth, ["google", "apple"], "the buttons follow what's switched on in Supabase");
  w.T.oauthEmail = "temi@gmail.com";
  const back = await w.serve(new Request(`${w.origin}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(w.origin + "/join")}`));
  const gTok = new URLSearchParams(back.headers.get("Location").split("#")[1]).get("access_token");
  assert.ok(gTok, "Google sends them back signed in");
  assert.equal((await j("/api/me", { token: gTok })).code, 404, "signed in with Google but no page yet: the log-in page says so");
  const gRef = await pay("temi@gmail.com");
  assert.equal((await j(`/api/confirm?reference=${gRef}`)).startHere, false, "without their sign-in, the screen asks them to log in (it's not a fresh login)");
  assert.equal((await j(`/api/confirm?reference=${gRef}`, { token: gTok })).startHere, true, "with their Google sign-in, the Spotify screen shows");
  const other = await pay("someone-else@example.com");
  assert.equal((await j("/api/claim", { method: "POST", body: { reference: other }, token: gTok })).signedIn, undefined, "a Google sign-in for another email never opens someone else's page");
  const gc = await j("/api/claim", { method: "POST", body: { reference: gRef }, token: gTok });
  assert.equal(gc.code, 200, gc.error); assert.equal(gc.signedIn, true, "no one-time link needed: they're already signed in");
  assert.equal((await j("/api/onboarding", { method: "POST", body: { spotifyUrl: LINKS.accents }, token: gTok })).code, 200);
  const gMe = await j("/api/me", { token: gTok });
  assert.equal(gMe.onboarded, true); assert.equal(gMe.needsPassword, false, "Google sign-ups aren't asked to set a password");
  assert.equal((await j(`/api/confirm?reference=${gRef}`, { token: gTok })).startHere, false, "once the page is built, the payment screen has done its job");
  // an artist who signed up with email later taps "Continue with Google" with the same email: same page
  w.T.oauthEmail = "zara@example.com";
  const zb = await w.serve(new Request(`${w.origin}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(w.origin + "/login")}`));
  const zTok = new URLSearchParams(zb.headers.get("Location").split("#")[1]).get("access_token");
  assert.equal((await j("/api/me", { token: zTok })).slug, "zara-vibes", "Google log-in opens the page that uses that email");
  ok("Google / Apple: buttons follow Supabase, sign-up skips the password, log-in finds the page by email, other people's pages stay closed");

  assert.deepEqual(w.T.errors, [], "nothing unexpected called");
  console.log(`\nAll ${n} sign-up checks passed.`);
} catch (e) {
  console.error = quiet;
  console.error(e);
  process.exit(1);
}
