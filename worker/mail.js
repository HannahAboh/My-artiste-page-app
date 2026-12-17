// Sends the account emails through Resend (https://resend.com). Needs RESEND_API_KEY and EMAIL_FROM.
// Backup: if BREVO_API_KEY is set (https://brevo.com, free 300 a day), an email that Resend can't send
// (its free 100 a day is used up, or it's down) goes out through Brevo instead, from the same EMAIL_FROM.
// Every email is short, plain and has one black button.

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function emailHtml({ brand, heading, lines, button, url, footer }) {
  return `<!doctype html><html><body style="margin:0;background:#f2ece2;font-family:Helvetica,Arial,sans-serif;color:#1e1814">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2ece2;padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fbf8f3;border-radius:20px;padding:36px 28px">
<tr><td style="font-size:10px;letter-spacing:3px;text-transform:uppercase;color:#7a6c5f;padding-bottom:18px">${esc(brand)}</td></tr>
<tr><td style="font-size:26px;line-height:1.1;font-weight:800;text-transform:uppercase;letter-spacing:-0.5px;padding-bottom:16px">${esc(heading)}</td></tr>
${lines.map(l => `<tr><td style="font-size:15px;line-height:1.55;color:#3a2f27;padding-bottom:12px">${esc(l)}</td></tr>`).join("")}
${url ? `<tr><td style="padding:14px 0 8px"><a href="${esc(url)}" style="display:inline-block;background:#1e1814;color:#f2ece2;text-decoration:none;border-radius:99px;padding:14px 26px;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase">${esc(button)}</a></td></tr>
<tr><td style="font-size:12px;line-height:1.5;color:#7a6c5f;padding-top:10px">If the button doesn't work, copy this link into your browser:<br><a href="${esc(url)}" style="color:#7a6c5f;word-break:break-all">${esc(url)}</a></td></tr>` : ""}
${footer ? `<tr><td style="font-size:12px;line-height:1.5;color:#7a6c5f;padding-top:18px">${esc(footer)}</td></tr>` : ""}
</table></td></tr></table></body></html>`;
}

export function makeMail(env, fetcher = fetch) {
  const brand = env.BRAND_NAME || "My Artiste Page";
  const shortDate = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  const longDate = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const hi = name => (name ? `Hi ${String(name).split(/\s+/)[0]},` : "Hi,");
  async function send(to, subject, parts, replyTo) {
    const brevo = !!env.BREVO_API_KEY;
    if (!(env.RESEND_API_KEY || brevo) || !env.EMAIL_FROM) { console.warn(`email not sent (Resend not set up): ${subject} -> ${to}`); return; }
    const text = [parts.heading, ...parts.lines, parts.url ? `${parts.button}: ${parts.url}` : "", parts.footer || ""].filter(Boolean).join("\n\n");
    const html = emailHtml({ brand, ...parts }), reply = replyTo || env.EMAIL_REPLY_TO;
    const msg = { to, subject, html, text, reply };
    let resendErr = null;
    if (env.RESEND_API_KEY && !(brevo && resendFull === today())) {
      try { return await viaResend(env, fetcher, msg); } catch (e) {
        if (!brevo) throw e;
        resendErr = e;
        if (e.dailyLimit) resendFull = today(); // skip Resend for the rest of the day: every email goes straight to Brevo
        console.warn(`${e.message} -> sending through Brevo instead: ${subject}`);
      }
    }
    try { await viaBrevo(env, fetcher, msg); } catch (e) {
      throw resendErr ? new Error(`${resendErr.message} | ${e.message}`) : e;
    }
  }
  const help = "Questions? Just reply to this email.";
  return {
    welcome: (to, { name, link, freeUntil, beta }) => send(to, `Welcome to ${brand}: set your password`, {
      heading: "You're in", button: "Set your password", url: link, footer: "This link works once and expires in 24 hours. " + help,
      lines: [hi(name), beta
        ? "You're in the private beta. Everything is free while we test, no card needed. When the test ends you still get your first month free."
        : freeUntil
        ? `Your first month is free, no card needed. Your page stays live until ${longDate(freeUntil)}. Pay any time before then to keep it up.`
        : "Your payment went through and your account is ready.", "If you closed the page before getting in, tap the button to set a password and finish building your page."],
    }),
    // private beta over (beta.js): the tester's normal free month starts today
    betaEnded: (to, { name, until, days, site }) => send(to, `The ${brand} beta has ended: thank you`, {
      heading: "Thank you for testing", button: "Open your dashboard", url: `${site}/dashboard`, footer: help,
      lines: [hi(name), "The private beta is over. Thank you for testing and for every bit of feedback.",
        `Your page stays live and free for ${days} more days, until ${longDate(until)}. No card needed. After that it's the normal plan: pay any time before then to keep it up.`],
    }),
    reset: (to, { name, link }) => send(to, `${brand}: set a new password`, {
      heading: "New password", button: "Set a new password", url: link, footer: "Didn't ask for this? You can ignore this email.",
      lines: [hi(name), "Tap the button to choose a new password."],
    }),
    // Always sent (it can't be switched off), to the email they paid with, whenever the payout bank is connected or changed
    bankChanged: (to, { name, bank, accountName, last4, first, oldLast4, dashboardUrl }) => send(to, first ? "Your bank is connected for payouts" : "Your payout bank was changed", {
      heading: first ? "Bank connected" : "Bank changed", button: "Open your dashboard", url: dashboardUrl,
      footer: "Wasn't you? Reply to this email straight away and we'll freeze your payouts.",
      lines: [hi(name), first ? "Donations and merch sales will now be paid into this account:" : `Your payouts were moved${oldLast4 ? ` from the account ending ${oldLast4}` : ""} to this account:`,
        `${bank || "Bank"} · ${accountName || ""} · ending ${last4 || "****"}`, `Changed on ${new Date().toUTCString()}.`],
    }, env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com"),
    confirmBank: (to, { name, bank, accountName, last4, oldLast4, hours, url }) => send(to, "Confirm your new payout bank", {
      heading: "Confirm your new bank", button: "Confirm the change", url,
      footer: `This link works for ${hours} hours. Didn't ask for this? Don't tap it: your payouts stay where they are. Someone may have your login, so set a new password (Forgot password on the log-in page) and reply to this email.`,
      lines: [hi(name), `Someone signed in to your dashboard asked to move your payouts${oldLast4 ? ` away from the account ending ${oldLast4}` : ""} to:`,
        `${bank || "Bank"} · ${accountName || ""} · ending ${last4 || "****"}`, "If this was you, tap the button to confirm. Nothing changes until you do."],
    }, env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com"),
    paymentFailed: (to, { name, payUrl, days }) => send(to, "Your payment didn't go through", {
      heading: "Payment didn't go through", button: "Pay now", url: payUrl, footer: help,
      lines: [hi(name), "We tried to renew your plan but your card was declined.", `Your page stays live for ${days} more days. Pay now with any card to keep it up.`],
    }),
    reminder: (to, { name, payUrl, days }) => send(to, `Reminder: ${days} day${days === 1 ? "" : "s"} left to keep your page live`, {
      heading: `${days} day${days === 1 ? "" : "s"} left`, button: "Pay now", url: payUrl, footer: help,
      lines: [hi(name), "Your plan payment is still outstanding.", `If it isn't paid in ${days} day${days === 1 ? "" : "s"}, your page will be paused and fans will see a "coming back soon" page.`],
    }),
    // free first month (13 Dec): reminders with 10 and 3 days left, then the page pauses until they pay
    freeEnding: (to, { name, payUrl, days, until }) => send(to, `${days} day${days === 1 ? "" : "s"} left of your free month`, {
      heading: `${days} day${days === 1 ? "" : "s"} left`, button: "Keep my page live", url: payUrl, footer: help,
      lines: [hi(name), `Your free month ends on ${longDate(until)}.`, "Pay now to keep your page live for your fans. If you don't, it will show \"coming back soon\" until you do. Nothing gets deleted."],
    }),
    freeEnded: (to, { name, payUrl }) => send(to, "Your free month has ended", {
      heading: "Your free month has ended", button: "Pay and bring it back", url: payUrl, footer: help,
      lines: [hi(name), "Your page now shows \"coming back soon\" to fans.", "Nothing is deleted. Pay any time and your page and dashboard come straight back."],
    }),
    paused: (to, { name, payUrl }) => send(to, "Your page is paused", {
      heading: "Your page is paused", button: "Pay and bring it back", url: payUrl, footer: help,
      lines: [hi(name), "We couldn't collect your payment, so your page now shows \"coming back soon\" to fans.", "Nothing is deleted. Pay any time and everything comes straight back."],
    }),
    ended: (to, { name, payUrl }) => send(to, "Your plan has ended", {
      heading: "Your plan has ended", button: "Start again", url: payUrl, footer: help,
      lines: [hi(name), "Your plan has finished, so your page now shows \"coming back soon\" to fans.", "Your page and settings are saved. Come back any time and it all returns."],
    }),
    restored: (to, { name, site }) => send(to, "Your page is back", {
      heading: "You're back", button: "Open your account", url: `${site}/account`, footer: help,
      lines: [hi(name), "Thanks, your payment went through. Your page is live again."],
    }),
    // to the artist: a booking request from their page (reply goes straight to the person who asked)
    booking: (to, { name, from, email, kind, date, venue, message, dashboardUrl }) => send(to, `${kind || "Booking"} request from ${from}`, {
      heading: `New ${String(kind || "booking").toLowerCase()} request`, button: "Open your dashboard", url: dashboardUrl, footer: "Reply to this email to answer them directly.",
      lines: [hi(name), `${from} (${email}) sent a message from your page.`, ...(date || venue ? [`When and where: ${[date, venue].filter(Boolean).join(" · ")}`] : []), `"${message}"`],
    }, email),
    // to the fan: they registered for a free event on an artist's page
    registered: (to, { artist, event, when, where, pageUrl }) => send(to, `You're registered: ${event}`, {
      heading: "You're registered", button: `Visit ${artist}'s page`, url: pageUrl,
      lines: [hi(""), `Thanks for registering for ${event} with ${artist}.`, ...(when ? [`When: ${when}`] : []), ...(where ? [`Where: ${where}`] : []), "Keep this email. See you there!"],
    }),
    // to the artist: a fan registered for one of their free events
    registration: (to, { name, from, email, event, count, dashboardUrl }) => send(to, `${from} registered for ${event}`, {
      heading: "New registration", button: "See the list", url: dashboardUrl,
      lines: [hi(name), `${from} (${email}) registered for ${event}.`, `That's ${count === 1 ? "1 person" : `${count} people`} so far.`],
    }),
    // to the artist: a fan sent a donation
    donation: (to, { name, amount, fan, dashboardUrl }) => send(to, `You received ${amount}`, {
      heading: "New donation", button: "See your earnings", url: dashboardUrl, footer: "Paystack pays it into your bank on your payout schedule. " + help,
      lines: [hi(name), `${fan || "A fan"} just sent you ${amount}. Nice!`],
    }),
    // --- merch orders (shop.js) ---
    // to the fan: their receipt, with the order number they need to track it
    orderReceipt: (to, { name, artist, id, items, total, delivery, trackUrl }) => send(to, `Your order from ${artist}: ${id}`, {
      heading: "Thanks for your order", button: "Track your order", url: trackUrl,
      footer: `Sold and shipped by ${artist}. Every order is covered by buyer protection: if it never arrives, you get your money back. Keep this email.`,
      lines: [hi(name), `${artist} has your order and will send it soon. We'll email you when it's on its way.`, `Order number: ${id}`, `Items: ${items}`, delivery, `Paid: ${total}`],
    }),
    // to the artist: a fan paid for merch, send it out
    newOrder: (to, { name, id, items, total, fan, phone, address, note, dashboardUrl }) => send(to, `New order: ${items}`, {
      heading: "New merch order", button: "Open your orders", url: dashboardUrl,
      footer: "Paystack pays it into your bank on your payout schedule. When you send it, tap Mark as sent in Earnings so your fan gets the details.",
      lines: [hi(name), `${fan} just paid ${total} for: ${items}.`, `Order ${id}`, `Send to: ${address}`, `Phone: ${phone}`, ...(note ? [`Their note: "${note}"`] : [])],
    }),
    // to the fan: the artist marked it as sent
    orderSent: (to, { name, artist, id, items, how, pickup, trackUrl }) => send(to, pickup ? `Your order from ${artist} is ready` : `Your order from ${artist} is on its way`, {
      heading: pickup ? "Ready for you" : "On its way", button: "Track your order", url: trackUrl,
      footer: "When it arrives, open the tracking page and tap \"I got it\". Something wrong? Report it there and we'll step in.",
      lines: [hi(name), `${artist} sent your order ${id} (${items}) ${how}.`],
    }),
    // to our support inbox: a fan reported a problem with an order, or the artist sent proof (reply goes to them)
    orderProblem: (to, { why, msg, details, replyTo }) => send(to, `Order problem: ${why}`, {
      heading: "Order problem", footer: "Reply to this email to answer them directly. Decide within 2 working days.",
      lines: [why, `"${msg}"`, ...details],
    }, replyTo),
    // to the artist: a fan reported a problem
    orderProblemArtist: (to, { name, fan, id, why, msg, dashboardUrl }) => send(to, `${fan} reported a problem with order ${id}`, {
      heading: "Problem reported", button: "Reply with proof", url: dashboardUrl,
      footer: "Send your proof within 7 days, like a tracking number or your rider's photo at the door. You can also just sort it out with your fan.",
      lines: [hi(name), `${fan} says: ${why}.`, `"${msg}"`],
    }),
    // to the fan: we got their report
    reportReceived: (to, { name, id, artist, photos, replyTo }) => send(to, `We've got your report about order ${id}`, {
      heading: "We're on it", footer: help,
      lines: [hi(name), `Thanks for telling us. We've asked ${artist} for their side, and we'll decide within 2 working days.`,
        ...(photos ? ["Please reply to this email with your photos of the item and the package."] : []),
        `If ${artist} can't show it was delivered as ordered, you get your money back.`],
    }, replyTo),
    // to our support inbox: a message from the dashboard's Help screen (reply goes straight to the artist)
    support: (to, { artist, email, page, topic, message }) => send(to, `Help: ${topic || "Question"} (${artist || email})`, {
      heading: topic || "Help request", footer: "Reply to this email to answer the artist directly.",
      lines: [`From ${artist || "an artist"} (${email})`, page ? `Page: ${page}` : "", message].filter(Boolean),
    }, email),
    planCancelled: (to, { name, until, payUrl }) => send(to, "Your plan is cancelled", {
      heading: "Plan cancelled", button: "Changed your mind? Restart", url: payUrl, footer: help,
      lines: [hi(name), "You won't be charged again.", until ? `Your page stays live until ${new Date(until).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. After that fans see "coming back soon".` : "", "Your page, fans and settings stay saved, so you can come back any time."].filter(Boolean),
    }),
    // --- domains bought in the dashboard (domains.js) ---
    domainLive: (to, { name, domain }) => send(to, `${domain} is yours`, {
      heading: "Your domain is live", button: `Open ${domain}`, url: `https://${domain}`, footer: "Your free address keeps working too. If the link doesn't open yet, give it a few minutes. " + help,
      lines: [hi(name), `${domain} now opens your page. Share it with your fans!`, "It renews once a year on its own. You can switch that off in Settings."],
    }),
    domainFailed: (to, { name, domain, refunded, dashboardUrl }) => send(to, `We couldn't get ${domain}`, {
      heading: "Domain not bought", button: "Try another name", url: dashboardUrl, footer: help,
      lines: [hi(name), `Sorry, we couldn't buy ${domain} for you.`, refunded ? "We've refunded your payment in full. Paystack usually returns it to your card within a few working days." : "We'll refund your payment in full within 2 working days."],
    }),
    domainRenewFailed: (to, { name, domain, expires, dashboardUrl }) => send(to, `Your payment for ${domain} didn't go through`, {
      heading: "Domain renewal failed", button: "Pay now", url: dashboardUrl, footer: help,
      lines: [hi(name), `We tried to renew ${domain} for another year but your card was declined.`, `It expires on ${expires}. Open Settings in your dashboard and tap Pay now to keep it.`],
    }),
    // a few days before Paystack charges the plan again (billing.js dailyCheck): date, amount, change card or cancel
    renewing: (to, { name, date, days, amount, plan, accountUrl }) => send(to, `Your plan renews on ${shortDate(date)}`, {
      heading: days <= 1 ? "Your plan renews tomorrow" : `Your plan renews in ${days} days`, button: "Change card or cancel", url: accountUrl,
      footer: "Nothing to do if you're happy: your page stays live. " + help,
      lines: [hi(name), `Just a heads-up: your ${plan === "yearly" ? "yearly" : "monthly"} plan renews on ${longDate(date)}${amount ? `. We'll charge ${amount} to the card you used before` : ", on the card you used before"}.`,
        "Want to use a different card, or stop your plan? Tap the button below before then."],
    }),
    cardExpiring: (to, { name, accountUrl }) => send(to, "Your card expires soon", {
      heading: "Card expiring soon", button: "Update your card", url: accountUrl, footer: help,
      lines: [hi(name), "The card on your plan expires before your next payment.", "Update it now so your page stays live without a break."],
    }),
  };
}

// --- the two senders ---
let resendFull = null; // the UTC day Resend said its daily limit was used up
const today = () => new Date().toISOString().slice(0, 10);
export function resetMailState() { resendFull = null; } // for tests

async function viaResend(env, fetcher, { to, subject, html, text, reply }) {
  const r = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html, text, ...(reply && { reply_to: reply }) }),
  });
  if (!r.ok) {
    const body = await r.text();
    const e = new Error(`Resend ${r.status}: ${body}`);
    e.dailyLimit = r.status === 429 && /daily_quota_exceeded|daily/i.test(body);
    throw e;
  }
}

/** "myartist.page <hello@myartist.page>" -> { name: "myartist.page", email: "hello@myartist.page" } */
export function parseFrom(from) {
  const m = String(from).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m ? { ...(m[1] && { name: m[1] }), email: m[2].trim() } : { email: String(from).trim() };
}

async function viaBrevo(env, fetcher, { to, subject, html, text, reply }) {
  const r = await fetcher("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ sender: parseFrom(env.EMAIL_FROM), to: [{ email: to }], subject, htmlContent: html, textContent: text, ...(reply && { replyTo: { email: reply } }) }),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}: ${await r.text()}`);
}

/**
 * Brevo deletes an API key after 90 days without use, and as a backup it may sit unused for months.
 * So on the 1st and 15th of each month (from the daily timer) we send one short check email through Brevo to the
 * support inbox. That keeps the key alive and proves backup emails still go out. If Brevo refuses, a warning goes
 * to the support inbox through Resend instead, saying how to fix it.
 */
export async function brevoKeepAlive(env, fetcher = fetch, now = new Date()) {
  if (!env.BREVO_API_KEY || !env.EMAIL_FROM) return "off";
  if (![1, 15].includes(now.getUTCDate())) return "not today";
  const to = env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", brand = env.BRAND_NAME || "My Artiste Page";
  const msg = (subject, heading, lines) => ({ to, subject, html: emailHtml({ brand, heading, lines }), text: [heading, ...lines].join("\n\n") });
  try {
    await viaBrevo(env, fetcher, msg("Backup email check: working", "Backup email works", [
      "This is the twice-a-month check of Brevo, the backup that sends emails when Resend can't.",
      "It also keeps the Brevo key from expiring (Brevo removes keys that go unused for 90 days). Nothing to do.",
    ]));
    return "brevo ok";
  } catch (e) {
    console.error("brevo check failed", e.message);
    if (env.RESEND_API_KEY) await viaResend(env, fetcher, msg("Backup email (Brevo) stopped working", "Backup email needs a fix", [
      `Brevo refused our check email: ${e.message.slice(0, 300)}`,
      "Usually the key expired or was deleted. Fix: in Brevo open Settings > SMTP & API > API keys, tap Generate a new API key, then in Cloudflare open Workers & Pages > my-artiste-page-app > Settings > Variables and Secrets, edit BREVO_API_KEY, paste the new key and tap Deploy.",
      "Normal emails still go out through Resend. Only the backup is affected.",
    ])).catch(err => console.error("could not send brevo warning", err.message));
    return "brevo failed";
  }
}
