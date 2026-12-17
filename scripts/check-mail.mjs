// Checks for the backup email sender (worker/mail.js), run with: npm test
// Uses a pretend Resend and a pretend Brevo: no real emails are sent.
import assert from "node:assert/strict";
import { makeMail, resetMailState, parseFrom, brevoKeepAlive } from "../worker/mail.js";

let n = 0;
const ok = msg => { n++; console.log(`ok ${n} - ${msg}`); };
const quiet = console.warn; console.warn = () => {};

// resend: "ok" | "limit" | "down" | "crash" (network error); brevo: "ok" | "down"
function world({ resend = "ok", brevo = "ok", env = {} } = {}) {
  const sent = { resend: [], brevo: [] }, tries = { resend: 0, brevo: 0 };
  const w = { sent, tries, resend, brevo };
  w.env = { RESEND_API_KEY: "re_x", BREVO_API_KEY: "xkeysib-x", EMAIL_FROM: "myartist.page <hello@myartist.page>", ...env };
  w.fetcher = async (u, init) => {
    const host = new URL(u).host, body = JSON.parse(init.body);
    if (host === "api.resend.com") {
      tries.resend++;
      assert.equal(init.headers.Authorization, "Bearer re_x");
      if (w.resend === "crash") throw new TypeError("fetch failed");
      if (w.resend === "limit") return new Response(JSON.stringify({ statusCode: 429, name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." }), { status: 429 });
      if (w.resend === "down") return new Response('{"name":"internal_server_error"}', { status: 500 });
      sent.resend.push(body); return new Response('{"id":"r1"}');
    }
    if (host === "api.brevo.com") {
      tries.brevo++;
      assert.equal(new URL(u).pathname, "/v3/smtp/email");
      assert.equal(init.headers["api-key"], "xkeysib-x");
      if (w.brevo === "down") return new Response('{"code":"unauthorized"}', { status: 401 });
      sent.brevo.push(body); return new Response('{"messageId":"<b1>"}', { status: 201 });
    }
    throw new Error("unexpected call to " + u);
  };
  w.mail = makeMail(w.env, w.fetcher);
  return w;
}
const welcome = (w, to = "ada@example.com") => w.mail.welcome(to, { name: "Ada Lovelace", link: "https://myartist.page/start?t=1" });

assert.deepEqual(parseFrom("myartist.page <hello@myartist.page>"), { name: "myartist.page", email: "hello@myartist.page" });
assert.deepEqual(parseFrom('"My Artiste Page" <onboarding@resend.dev>'), { name: "My Artiste Page", email: "onboarding@resend.dev" });
assert.deepEqual(parseFrom("hello@myartist.page"), { email: "hello@myartist.page" });
ok("the sender name and address are read from EMAIL_FROM");

{
  resetMailState(); const w = world();
  await welcome(w);
  assert.equal(w.sent.resend.length, 1); assert.equal(w.tries.brevo, 0);
  assert.equal(w.sent.resend[0].from, "myartist.page <hello@myartist.page>");
  ok("normal day: Resend sends it, Brevo isn't touched");
}

{
  resetMailState(); const w = world({ resend: "limit" });
  await welcome(w);
  assert.equal(w.sent.brevo.length, 1);
  const b = w.sent.brevo[0];
  assert.deepEqual(b.sender, { name: "myartist.page", email: "hello@myartist.page" }, "same sender as Resend");
  assert.deepEqual(b.to, [{ email: "ada@example.com" }]);
  assert.match(b.subject, /set your password/);
  assert.match(b.htmlContent, /Set your password/); assert.match(b.htmlContent, /myartist\.page\/start\?t=1/);
  assert.match(b.textContent, /Set your password: https:\/\/myartist\.page\/start\?t=1/);
  ok("Resend's 100 a day used up: the same email goes out through Brevo");
  // the rest of the day goes straight to Brevo (saves a wasted call each time)
  await welcome(w, "bo@example.com"); await welcome(w, "cy@example.com");
  assert.equal(w.tries.resend, 1, "Resend isn't asked again today");
  assert.deepEqual(w.sent.brevo.map(b => b.to[0].email), ["ada@example.com", "bo@example.com", "cy@example.com"]);
  ok("after the limit is hit, the rest of today's emails go straight to Brevo");
  resetMailState(); w.resend = "ok"; await welcome(w, "dee@example.com");
  assert.equal(w.sent.resend.at(-1).to[0], "dee@example.com");
  ok("next day Resend is used again");
}

for (const why of ["down", "crash"]) {
  resetMailState(); const w = world({ resend: why });
  await welcome(w); await welcome(w, "bo@example.com");
  assert.equal(w.sent.brevo.length, 2);
  assert.equal(w.tries.resend, 2, "a one-off Resend error doesn't switch Resend off for the day");
  ok(`Resend ${why === "down" ? "returns an error" : "can't be reached"}: Brevo sends it`);
}

{
  resetMailState(); const w = world({ resend: "limit" });
  await w.mail.booking("artist@example.com", { name: "Ada", from: "Tunde", email: "tunde@example.com", kind: "Wedding", message: "Hi", dashboardUrl: "https://myartist.page/dashboard" });
  assert.deepEqual(w.sent.brevo[0].replyTo, { email: "tunde@example.com" }, "replies go to the fan, like with Resend");
  resetMailState(); const w2 = world({ env: { EMAIL_REPLY_TO: "help@myartist.page" }, resend: "down" });
  await welcome(w2);
  assert.deepEqual(w2.sent.brevo[0].replyTo, { email: "help@myartist.page" });
  resetMailState(); const w3 = world({ resend: "down" });
  await welcome(w3);
  assert.equal(w3.sent.brevo[0].replyTo, undefined);
  ok("reply-to address carries over to Brevo");
}

{
  resetMailState(); const w = world({ resend: "down", brevo: "down" });
  await assert.rejects(welcome(w), e => /Resend 500/.test(e.message) && /Brevo 401/.test(e.message));
  ok("if both fail, the error names both (so the logs show why)");
}

{
  resetMailState(); const w = world({ resend: "down", env: { BREVO_API_KEY: "" } });
  await assert.rejects(welcome(w), /^Error: Resend 500/);
  assert.equal(w.tries.brevo, 0);
  const w2 = world({ resend: "limit", env: { BREVO_API_KEY: undefined } });
  await assert.rejects(welcome(w2), /Resend 429/); await assert.rejects(welcome(w2), /Resend 429/);
  assert.equal(w2.tries.resend, 2, "without Brevo, Resend is still tried every time, as before");
  ok("no Brevo key: exactly as before (Resend only, its error is passed on)");
}

{
  resetMailState(); const w = world({ env: { RESEND_API_KEY: "" } });
  await welcome(w);
  assert.equal(w.tries.resend, 0); assert.equal(w.sent.brevo.length, 1);
  ok("only Brevo set up: Brevo sends everything");
  const w2 = world({ env: { RESEND_API_KEY: "", BREVO_API_KEY: "" } });
  await welcome(w2);
  assert.equal(w2.tries.resend + w2.tries.brevo, 0);
  const w3 = world({ env: { EMAIL_FROM: "" } });
  await welcome(w3);
  assert.equal(w3.tries.resend + w3.tries.brevo, 0);
  ok("nothing set up (or no EMAIL_FROM): nothing is sent, as before");
}

{
  const quietErr = console.error; console.error = () => {};
  const day = d => new Date(`2027-01-${String(d).padStart(2, "0")}T08:00:00Z`);
  const w = world({ env: { SUPPORT_EMAIL: "help@example.com" } });
  for (let d = 2; d <= 14; d++) assert.equal(await brevoKeepAlive(w.env, w.fetcher, day(d)), "not today");
  assert.equal(w.tries.brevo + w.tries.resend, 0, "quiet on other days");
  assert.equal(await brevoKeepAlive(w.env, w.fetcher, day(1)), "brevo ok");
  assert.equal(await brevoKeepAlive(w.env, w.fetcher, day(15)), "brevo ok");
  assert.equal(w.sent.brevo.length, 2); assert.equal(w.tries.resend, 0);
  assert.deepEqual(w.sent.brevo[0].to, [{ email: "help@example.com" }]);
  assert.match(w.sent.brevo[0].subject, /Backup email check: working/);
  ok("1st and 15th of the month: one check email through Brevo to the support inbox (keeps the key from expiring)");
  w.brevo = "down";
  assert.equal(await brevoKeepAlive(w.env, w.fetcher, day(15)), "brevo failed");
  assert.equal(w.sent.resend.length, 1);
  assert.deepEqual(w.sent.resend[0].to, ["help@example.com"]);
  assert.match(w.sent.resend[0].subject, /Brevo\) stopped working/);
  assert.match(w.sent.resend[0].text, /Generate a new API key/); assert.match(w.sent.resend[0].text, /BREVO_API_KEY/);
  ok("if Brevo refuses (key expired or deleted), a warning with the fix goes to the support inbox through Resend");
  w.resend = "down";
  assert.equal(await brevoKeepAlive(w.env, w.fetcher, day(1)), "brevo failed", "never crashes the daily timer");
  const off = world({ env: { BREVO_API_KEY: "" } });
  assert.equal(await brevoKeepAlive(off.env, off.fetcher, day(1)), "off");
  assert.equal(off.tries.brevo + off.tries.resend, 0);
  ok("no Brevo key: the check does nothing");
  console.error = quietErr;
}

// renewal heads-up (17 Dec 2026): date, amount, and the change-card-or-cancel button
{
  const w = world();
  await w.mail.renewing("ada@example.com", { name: "Ada Lovelace", date: "2027-01-15T09:00:00Z", days: 3, amount: "₦5,178", plan: "monthly", accountUrl: "https://myartist.page/account" });
  const m = w.sent.resend[0];
  assert.equal(m.subject, "Your plan renews on 15 January");
  assert.match(m.text, /Your plan renews in 3 days/);
  assert.match(m.text, /your monthly plan renews on 15 January 2027\. We'll charge ₦5,178 to the card you used before\./);
  assert.match(m.text, /Change card or cancel: https:\/\/myartist\.page\/account/);
  assert.match(m.html, /Hi Ada,/);
  await w.mail.renewing("b@example.com", { date: "2027-12-01T09:00:00Z", days: 1, amount: "$52.03", plan: "yearly", accountUrl: "https://myartist.page/account" });
  assert.match(w.sent.resend[1].text, /Your plan renews tomorrow[\s\S]*yearly plan renews on 1 December 2027\. We'll charge \$52\.03/);
  ok("renewal heads-up email says the date, the amount in their currency, and how to change card or cancel");
}

console.warn = quiet;
console.log(`\nAll ${n} email backup checks passed.`);
