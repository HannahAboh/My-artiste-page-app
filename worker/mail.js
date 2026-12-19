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
  const brand = env.BRAND_NAME || "myartist.page";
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
  const span = h => (h >= 48 && h % 24 === 0 ? `${h / 24} days` : `${h} hours`);
  return {
    welcome: (to, { name, link, freeUntil, beta, card, check, price, plan }) => send(to, `Welcome to ${brand}: set your password`, {
      heading: "You're in", button: "Set your password", url: link, footer: "This link works once and expires in 24 hours. " + help,
      lines: [hi(name), beta
        ? "You're in the private beta. Everything is free while we test, no card needed. When the test ends you still get your first month free."
        : freeUntil && card
        ? `Your first month is free. Your page stays live until ${longDate(freeUntil)}, then your plan starts on the card you added${price ? ` (${price} a ${plan === "yearly" ? "year" : "month"})` : ""}. We'll email you before we charge it, and you can cancel any time in Settings.${check ? ` We've refunded the ${check} card check. Your bank may take a few days to show it.` : ""}`
        : freeUntil && check
        ? `Your first month is free. Your page stays live until ${longDate(freeUntil)}. Pay any time before then to keep it up. We've refunded the ${check} card check. Your bank may take a few days to show it.`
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
    // the artist's page and account were deleted (erase.js): by them from Settings, or by the owner
    // why (owner only): "fraud" (payments with cards used without their owners' permission), "terms" (after the 14-day warning), "asked" (they asked us), or none (they deleted it)
    pageDeleted: (to, { name, byOwner, why = "", replyTo }) => send(to, `Your ${brand} page has been deleted`, {
      heading: "Page deleted", footer: help,
      lines: [hi(name), byOwner ? `Your ${brand} page and account have been deleted by our team.` : `Your ${brand} page and account have been deleted, as you asked.`,
        ...(why === "fraud" ? ["We did this because payments to your page were made with cards used without their owners' permission. This breaks our Terms (myartist.page/terms), and banks take that money back."]
          : why === "terms" ? ["We did this because your page broke our Terms (myartist.page/terms)."] : []),
        ...(why === "asked" ? ["We did this because you asked us to."] : []),
        ...(why === "fraud" || why === "terms" ? ["If you think this is a mistake, reply to this email and tell us what happened. We read every reply."] : []),
        "Your page, photos, mailing list and login are gone, and your plan has stopped, so you won't be charged again.",
        ...(why === "terms" || why === "asked" ? ["If you'd paid for time you hadn't used yet, we'll refund it to your card. Your bank may take a few days to show it."] : []),
        ...(why === "fraud" || why === "terms" ? [] : ["Want to come back? You can sign up again any time with this email. Your free month was already used, so the plan starts straight away."])],
    }, replyTo),
    // The owner paused a page (owner.js act "pause"), with the reason (Terms section 14, 19 Dec 2026): what, why,
    // how to appeal within 14 days. why: "reports" | "fraud" | "content" | "copyright" | "other"; note = the owner's own words.
    pagePaused: (to, { name, why = "other", note = "", dashboardUrl, replyTo }) => send(to, `Your ${brand} page is paused`, {
      heading: "Your page is paused", button: "Open your dashboard", url: dashboardUrl,
      footer: "This is how to appeal: reply to this email within 14 days. A real person reads every reply, and we aim to decide within 5 working days.",
      lines: [hi(name), "We've paused your page while we look into something. Fans see \u201ccoming back soon\u201d for now. Your dashboard still works, nothing is deleted, and money from fans that's waiting in Paystack stays yours.",
        { reports: "Why: we're checking problem reports or a payment dispute on your page.", fraud: "Why: some payments to your page may have been made with cards used without their owners' permission.", fake: "Why: we couldn't confirm that this page belongs to the artist it shows (myartist.page/terms, section 3). If it's yours, reply with proof, such as a post on your official Instagram, X or YouTube linking to your page.",
          content: "Why: something on your page may break our Terms (myartist.page/terms, section 7).", copyright: "Why: we received a copyright complaint about something on your page.",
          other: "Why: we need to check something on your page." }[why] || "Why: we need to check something on your page.",
        ...(note ? [`Our note: ${String(note).slice(0, 600)}`] : []),
        "If you think this is a mistake, reply with your proof, such as a tracking page, a delivery photo, a receipt, or proof you own the music or photo. If you prove it was a mistake, we put everything back straight away."],
    }, replyTo),
    // Terms section 15 (round 3 review): the owner warns before closing an account for breaking the Terms.
    // They get 14 days to answer or fix it, and can download their mailing list in the meantime.
    closeWarning: (to, { name, note = "", by, dashboardUrl, replyTo }) => send(to, `Action needed: your ${brand} account may be closed`, {
      heading: "Please fix this within 14 days", button: "Open your dashboard", url: dashboardUrl,
      footer: "Reply to this email to answer. A real person reads every reply.",
      lines: [hi(name), "Something on your page or account breaks our Terms (myartist.page/terms).",
        ...(note ? [`What we found: ${String(note).slice(0, 600)}`] : []),
        `Please fix it, or reply to tell us why you think we're wrong, by ${longDate(by)}. If it's fixed or we agree with you, nothing changes.`,
        "If we don't hear from you and it isn't fixed by then, we'll close your account. Before that date you can download your mailing list from the dashboard (Menu > Mailing list > Download as spreadsheet). If you'd paid for time you won't get to use, we'll refund it."],
    }, replyTo),
    // The owner restored a page they had paused (owner.js act "restore"). days = free days added when it was our mistake.
    pageRestored: (to, { name, days = 0, dashboardUrl, replyTo }) => send(to, `Your ${brand} page is back up`, {
      heading: "Your page is back up", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: [hi(name), "We've finished checking, and your page is back up for fans.",
        ...(days > 0 ? [`The pause was our mistake, so we've added ${days} free ${days === 1 ? "day" : "days"} to your plan. Sorry about that.`] : [])],
    }, replyTo),
    reset: (to, { name, link }) => send(to, `${brand}: set a new password`, {
      heading: "New password", button: "Set a new password", url: link, footer: "Didn't ask for this? You can ignore this email.",
      lines: [hi(name), "Tap the button to choose a new password."],
    }),
    // Always sent (it can't be switched off), to the email they paid with, whenever the payout bank is connected or changed
    bankChanged: (to, { name, bank, accountName, last4, first, oldLast4, dashboardUrl, checking = false }) => send(to, first ? "Your bank is connected for payouts" : "Your payout bank was changed", {
      heading: first ? "Bank connected" : "Bank changed", button: "Open your dashboard", url: dashboardUrl,
      footer: "Wasn't you? Reply to this email straight away and we'll freeze your payouts.",
      lines: [hi(name), first ? "Donations and merch sales will now be paid into this account:" : `Your payouts were moved${oldLast4 ? ` from the account ending ${oldLast4}` : ""} to this account:`,
        `${bank || "Bank"} · ${accountName || ""} · ending ${last4 || "****"}`, `Changed on ${new Date().toUTCString()}.`,
        ...(checking ? ["Your first payout waits for a one-time safety check that this page is really yours (we do this once for every new artist). Fans can donate straight away and your money is safe with Paystack. Once approved, usually within 2 working days, it's paid to your bank, and all future donations go to you automatically."] : [])],
    }, env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com"),
    payLinksChanged: (to, { name, links, dashboardUrl }) => send(to, "Your store's pay links were changed", {
      heading: "Pay links changed", button: "Open your dashboard", url: dashboardUrl,
      footer: "Wasn't you? Reply to this email straight away, and change your password on the log-in page (Forgot password).",
      lines: [hi(name), "The links fans pay you through on your page were just changed. Fans now pay at:", ...links.slice(0, 10), `Changed on ${new Date().toUTCString()}.`],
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
    // free month with a card saved (card at sign-up, 18 Dec): 10 and 3 days before the first charge
    trialEnding: (to, { name, days, date, amount, plan, accountUrl }) => send(to, `${days} day${days === 1 ? "" : "s"} left of your free month`, {
      heading: `${days} day${days === 1 ? "" : "s"} left`, button: "Change card or cancel", url: accountUrl, footer: help,
      lines: [hi(name), `Your free month ends on ${longDate(date)}. That day your plan starts and we'll charge ${amount || "your plan"} to the card you added, then every ${plan === "yearly" ? "year" : "month"}.`,
        "Nothing to do if you're happy: your page stays live. Don't want to continue? Cancel any time before then in Settings and you won't be charged."],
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
    // pen test 2: a fan's name goes into the subject short and without links or <...>, so it can't pose as "Paystack Compliance <verify at ...>"
    booking: (to, { name, from, email, kind, date, venue, message, dashboardUrl }) => send(to, `${kind || "Booking"} request from ${String(from || "a fan").replace(/(https?:\/\/|www\.)\S*|[<>]/gi, "").trim().slice(0, 40) || "a fan"}`, {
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
    donation: (to, { name, amount, fan, dashboardUrl, firstCheck = false }) => send(to, `You received ${amount}`, {
      heading: "New donation", button: "See your earnings", url: dashboardUrl, footer: "Paystack pays it into your bank on its payout schedule, usually within a few working days. " + help,
      lines: [hi(name), `${fan || "A fan"} just sent you ${amount}. Nice!`,
        ...(firstCheck ? ["Your first payout is waiting for a one-time safety check that this page is really yours. Your money is safe with Paystack. Once approved (usually within 2 working days), it's paid to your bank, and all future donations go to you automatically."] : [])],
    }),
    // --- merch orders (shop.js) ---
    // to the fan: their receipt, with the order number they need to track it
    orderReceipt: (to, { name, artist, id, items, total, delivery, when, driverPays, trackUrl }) => send(to, `Receipt for your order from ${artist}: ${id}`, {
      heading: "Thanks for your order", button: "View my order", url: trackUrl,
      footer: `Sold and shipped by ${artist}. Buyer protection: if it never arrives or comes damaged, report it and ${artist} must show proof it was sent or refund you in full within 7 days. Keep this email.`,
      lines: [hi(name), `${artist} has your order and will send it soon. We'll email you when it's on its way.`, `Order number: ${id}`, `Items: ${items}`, delivery, ...(when ? [when] : []), `Paid: ${total}`,
        ...(driverPays ? ["You pay the driver for delivery when it arrives."] : [])],
    }),
    // --- pay after the artist accepts (17 Dec) ---
    // to the fan: order placed, nothing paid yet
    orderRequested: (to, { name, artist, id, items, total, url, hours }) => send(to, `Your order from ${artist}: ${id}`, {
      heading: "Order placed", button: "View my order", url,
      footer: `You only pay once ${artist} has your item. Sold and shipped by ${artist}, and covered by buyer protection.`,
      lines: [hi(name), `Thanks! ${artist} has ${span(hours)} to check it's in stock and accept your order. You haven't paid anything yet.`,
        `As soon as they accept, we'll email you a link to pay.`, `Order number: ${id}`, `Items: ${items}`, `Total: ${total}`],
    }),
    // to the artist: a new order to accept or decline
    // to the artist: a few hours left to answer a request
    orderRemind: (to, { name, id, items, fan, left, dashboardUrl }) => send(to, `Reminder: ${fan}'s order is waiting for you`, {
      heading: "Accept or decline soon", button: "Open the order", url: dashboardUrl,
      footer: "If you don't answer in time, the order is cancelled and the fan is told.",
      lines: [hi(name), `${fan} ordered ${items} and is waiting for your answer.`, `Order ${id}`, `You have about ${left} left to accept or decline it.`],
    }),
    orderRequest: (to, { name, id, items, total, fan, address, hours, dashboardUrl }) => send(to, `New order: ${items}`, {
      heading: "Accept or decline", button: "Open the order", url: dashboardUrl,
      footer: `If you don't answer in ${span(hours)}, the order is cancelled. ${fan} hasn't paid yet, so declining costs nobody anything.`,
      lines: [hi(name), `${fan} wants to buy ${items} (${total}).`, `Order ${id}`, `Send to: ${address}`, `Check you have it, then accept it and pick the delivery day. If it's out of stock, decline it.`],
    }),
    // to the fan: accepted, pay now
    orderAccepted: (to, { name, artist, id, items, total, itemsTotal, delivery, driverPays, changed, how, when, url, hours, link }) => send(to, `Pay for your order from ${artist}`, {
      heading: "Ready to pay", button: link ? "Pay now" : `Pay ${total}`, url,
      footer: `If it isn't paid within ${hours} hours, the order is cancelled. Buyer protection: if it never arrives or comes damaged, report it and ${artist} must show proof it was sent or refund you.`,
      lines: [hi(name), `Good news: ${artist} has your ${items} and will send it ${how}.`, ...(changed ? [`${changed} If that doesn't suit you, you can cancel for free on your order page.`] : []), ...(when ? [when] : []), `Pay within ${hours} hours to keep it.`, `Order number: ${id}`,
        ...(driverPays ? [`Delivery: ${artist} will book a driver to bring it to you. You pay the driver for delivery when it arrives. It isn't part of this payment.`]
          : itemsTotal && delivery ? [`Items: ${itemsTotal}`, `Delivery (added by ${artist}): ${delivery}`] : []), `Total: ${total}`,
        driverPays ? `Changed your mind? You can cancel on your order page. You haven't paid anything.` : `If the delivery price is more than you expected, you can cancel on your order page. You haven't paid anything.`],
    }),
    // to the fan: the artist declined
    orderDeclined: (to, { name, artist, id, items, why, url }) => send(to, `${artist} couldn't take your order`, {
      heading: "Order declined", button: "View my order", url, footer: "You weren't charged anything. " + help,
      lines: [hi(name), `Sorry, ${artist} couldn't take your order ${id} (${items}).`, `Reason: ${why}.`, `You haven't paid anything, so there's nothing to refund.`],
    }),
    // to the artist: the fan cancelled before paying
    orderCancelled: (to, { name, fan, id, items, dashboardUrl }) => send(to, `${fan} cancelled order ${id}`, {
      heading: "Order cancelled", button: "Open the order", url: dashboardUrl, footer: "No money was taken, so there's nothing to refund.",
      lines: [hi(name), `${fan} cancelled their order for ${items} before paying. Don't send it.`],
    }),
    // to the fan: nobody answered, or they didn't pay in time
    orderExpired: (to, { name, artist, id, items, unanswered, hours = 24, url }) => send(to, `Your order ${id} was cancelled`, {
      heading: "Order cancelled", button: "View my order", url, footer: "You weren't charged anything. " + help,
      lines: [hi(name), unanswered ? `${artist} didn't answer within ${span(hours)}, so your order for ${items} was cancelled.` : `Your order for ${items} wasn't paid within ${span(hours)}, so it was cancelled.`,
        `You haven't paid anything, so there's nothing to refund.`],
    }),
    orderExpiredArtist: (to, { name, fan, id, items, unanswered, hours = 24, dashboardUrl }) => send(to, `Order ${id} was cancelled`, {
      heading: "Order cancelled", button: "Open the order", url: dashboardUrl, footer: "No money was taken. Don't send it.",
      lines: [hi(name), unanswered ? `${fan}'s order for ${items} wasn't answered within ${span(hours)}, so it was cancelled. This counts on your store's record, so try to answer new orders the same day.` : `${fan} didn't pay for ${items} within ${span(hours)}, so the order was cancelled.`],
    }),
    // to the artist: their store was checked
    storeChecked: (to, { name, ok, reason, dashboardUrl, replyTo }) => send(to, ok ? "Your store is open" : "About your store", {
      heading: ok ? "Your store is open" : "Store not approved yet", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: ok ? [hi(name), "Your store is open. That was a one-time check, so fans can order from your page now.", "Accept each order within 24 hours and pick the delivery day. The fan pays after that."]
        : [hi(name), "We couldn't open your store yet.", ...(reason ? [`Reason: ${reason}`] : []), "Fix it in your dashboard (Merch), then tap Send my store for checking again. Reply to this email if you have a question."],
    }, replyTo),
    // to our support inbox: a store to check
    storeToCheck: (to, { artist, email, products, links, name, phone, city, bank, paused, ownerUrl }) => send(to, paused ? `Store paused: ${artist}` : `Store to check: ${artist}`, paused ? {
      heading: "A store was paused", button: "Open the owner page", url: ownerUrl, lines: [`${artist} (${email}) was paused automatically.`, paused, "Reopen it on the owner page (Merch) when you're happy."],
    } : {
      heading: "New store to check", button: "Open the owner page", url: ownerUrl,
      lines: [`${artist} (${email}) added ${products} product${products === 1 ? "" : "s"}.`, ...(name ? [`Name they gave: ${name}${bank ? ` · bank account: ${bank}` : ""}`, `Phone: ${phone} · sends from ${city}`] : []),
        links ? "They're paid with their own PayPal or Stripe links." : "Paid through Paystack to their bank."],
    }),
    // to the fan or the artist: what we decided about a problem report
    reportRuling: (to, { name, id, artist, fanWins, fan, amount, fanName, dashboardUrl, url, replyTo }) => send(to, `About the problem with order ${id}`, {
      heading: "Our decision", ...(dashboardUrl ? { button: "Open the order", url: dashboardUrl } : url ? { button: "View my order", url } : {}), footer: help,
      lines: fan
        ? (fanWins ? [hi(name), `We've looked at both sides. ${artist} couldn't show the order was delivered, so they must refund your ${amount} within 7 days.`, "Reply to this email if it doesn't arrive."]
          : [hi(name), `We've looked at both sides. ${artist}'s proof shows your order was delivered, so we've closed the report.`, "Reply to this email if you think we got it wrong."])
        : (fanWins ? [hi(name), `We've looked at both sides of order ${id}. There wasn't proof it was delivered, so please refund ${fanName} ${amount} within 7 days.`, "Then tap Mark as sorted in your orders. Your merch payouts stay frozen until then."]
          : [hi(name), `Good news: your proof for order ${id} shows it was delivered, so we closed the report in your favour.`, "Your merch payouts are back on."]),
    }, replyTo),
    // to the artist: a fan paid for merch, send it out
    newOrder: (to, { name, id, items, total, fan, phone, address, note, when, dashboardUrl }) => send(to, `${fan} paid. Send it out: ${items}`, {
      heading: "Paid: time to send it", button: "Open the order", url: dashboardUrl,
      footer: "Merch money is paid to your bank automatically, usually within a few working days. When you send it, tap Mark as sent in Earnings and add your proof (tracking number, a screenshot of the finished Bolt or inDrive trip, or your rider's photo at the door).",
      lines: [hi(name), `${fan} just paid ${total} for: ${items}.`, `Order ${id}`, `Send to: ${address}`, `Phone: ${phone}`, ...(when ? [`You promised: ${when}`] : []), ...(note ? [`Their note: "${note}"`] : [])],
    }),
    // to the fan: the artist marked it as sent
    orderSent: (to, { name, artist, id, items, how, pickup, driverPays, trackUrl }) => send(to, pickup ? `Your order from ${artist} is ready` : `Your order from ${artist} is on its way`, {
      heading: pickup ? "Ready for you" : "On its way", button: "View my order", url: trackUrl,
      footer: "When it arrives, open the tracking page and tap \"I got it\". Something wrong? Report it there and we'll step in.",
      lines: [hi(name), `${artist} sent your order ${id} (${items}) ${how}.`],
    }),
    // the morning of the delivery day (fan and artist)
    deliveryToday: (to, { name, artist, fan, id, items, when, pickup, courier, driverPays, fanSide, url }) => send(to, fanSide ? (pickup ? `Today: pick up your order from ${artist}` : courier ? `Today: ${artist} sends your order` : `Today: your order from ${artist} arrives`) : `Today: send ${fan}'s order`, {
      heading: "Today", button: fanSide ? "View my order" : "Open the order", url,
      footer: fanSide ? `If it isn't sent today, you can cancel and get your money back on your order page.` : `You promised this day. If it isn't sent today, ${fan} can cancel and you must refund them within 7 days. Late orders count on your record.`,
      lines: fanSide ? [hi(name), when, `Order ${id}: ${items}`, ...(driverPays ? ["You pay the driver for delivery when it arrives."] : []), `${artist} will add the ${courier ? "tracking number" : pickup ? "pickup place" : "driver's details"} to your order page.`]
        : [hi(name), when, `Order ${id}: ${items} for ${fan}`, courier ? "Give it to the courier today, then tap Mark as sent and add the tracking number." : pickup ? "Tap Mark as ready for pickup and add where and when." : `Book the ${driverPays ? "driver (tell them the receiver pays on arrival)" : "driver"}, then tap Mark as sent and add their details.`],
    }),
    // abroad: the fan says they paid with the artist's own PayPal / Stripe link
    fanSaysPaid: (to, { name, fan, id, items, amount, dashboardUrl }) => send(to, `${fan} says they paid ${amount}`, {
      heading: "Check your payment", button: "Open the order", url: dashboardUrl, footer: help,
      lines: [hi(name), `${fan} says they've paid ${amount} for order ${id} (${items}).`, `Check your PayPal or Stripe. When the money is there, open the order and tap "I've been paid". Then send it on the day you picked.`],
    }),
    // the morning after a missed delivery day (fan and artist)
    orderLate: (to, { name, artist, fan, id, items, when, fanSide, url }) => send(to, fanSide ? `${artist} hasn't sent your order yet` : `Late: ${fan}'s order hasn't been sent`, {
      heading: "Not sent yet", button: fanSide ? "View my order" : "Open the order", url, footer: help,
      lines: fanSide ? [hi(name), `${artist} promised: ${when.replace(/\.$/, "")}. It hasn't been sent yet.`, `You can wait, or cancel the order and get your money back on your order page. ${artist} must return your money within 7 days.`]
        : [hi(name), `You promised ${fan}: ${when.replace(/\.$/, "")}. It hasn't been marked as sent.`, `Send it today and tap Mark as sent. ${fan} can now cancel and ask for their money back, and late orders count on your store's record.`],
    }),
    // the fan cancelled a late order: the artist refunds from their own bank or PayPal
    lateRefund: (to, { name, artist, fan, id, items, amount, fanSide, link, url, replyTo }) => send(to, fanSide ? `Your money back for order ${id}` : `Refund ${fan}: order ${id}`, {
      heading: fanSide ? "Order cancelled" : "Refund needed", button: fanSide ? "View my order" : "Open the order", url, footer: help,
      lines: fanSide ? [hi(name), `You cancelled order ${id} (${items}) because it wasn't sent on the promised day.`, `${artist} must return your ${amount} within 7 days${link ? ", the same way you paid" : " to your bank account"}. Their store is paused until they do.`, "Reply to this email if it doesn't arrive."]
        : [hi(name), `${fan} cancelled order ${id} (${items}) because it wasn't sent on the promised day. Don't send it.`, `Please refund ${fan} ${amount} within 7 days${link ? " in PayPal or Stripe" : " from your own bank (reply to this email if you need their bank details)"}.`, `Then tap "I've refunded" on the order. Your store ${link ? "is" : "and merch payouts are"} paused until then.`],
    }, replyTo),
    // to the artist: the store was paused by its record
    // to the artist: a fan's bank disputed one of their donations, so payouts wait while we check (pen test 3, 19 Dec)
    payoutsStopped: (to, { name, amount, dashboardUrl, replyTo }) => send(to, "Your payouts are on hold while we check a donation", {
      heading: "Payouts on hold", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: [hi(name), amount ? `A fan's bank has asked about a donation of ${amount} to your page. This is a standard safety check: it often happens when someone's card was used without them knowing, and it is not a sign you did anything wrong.`
          : "We're doing a standard safety check on recent donations to your page. It is not a sign you did anything wrong.", "While we check it with Paystack, your payouts are on hold. Your money is safe and your page stays live for your fans.", "We'll update you within 2 working days. If you know this fan, reply to this email and tell us."],
    }, replyTo),
    pausedForDisputes: (to, { name, count, replyTo }) => send(to, "Your page is paused while we check some donations", {
      heading: "Page paused", footer: help,
      lines: [hi(name), `Fans' banks have now asked about ${count} donations to your page. To protect you and your fans, we've paused your page while we look into it. Fans see "coming back soon". Nothing is deleted.`,
        "This is a safety step, not a decision. Reply to this email and tell us what you know about these donations, and we'll update you within 2 working days."],
    }, replyTo),
    termsUpdated: (to, { name, date, termsUrl, dashboardUrl }) => send(to, "We've updated our terms", {
      heading: "New terms", button: "Read the new terms", url: termsUrl, footer: help,
      lines: [hi(name), "We've written full Terms of Service for myartist.page, in plain words. The main changes:",
        "• Store rules for selling merch, and how fan money and chargebacks work.", "• A one-time safety check before a new artist's first payout.",
        "• How to appeal if we ever pause something, and what we put right if we got it wrong.", "• You can't delete your account within 120 days of a fan's payment, and there's a limit on what we owe.",
        `They apply to you from ${date}. Before then, open your dashboard and tap "I agree to the new terms". If you don't agree, you can cancel before that date. Carrying on using the site does not count as agreeing.`,
        `Your dashboard: ${dashboardUrl}`],
    }),
    proofNeeded: (to, { name, artist, days, dashboardUrl, replyTo }) => send(to, "Please show us this page is yours", {
      heading: "Proof needed", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: [hi(name), `Before your first payout, we check that each new page belongs to the artist it shows${artist ? ` (${artist})` : ""}, or to someone they allow to manage it. We couldn't confirm that yet.`,
        "Please reply to this email within " + days + " days with one of these: a post on the artist's official Instagram, X or YouTube that links to your myartist.page page; a letter or email from the artist's manager or label; or proof that the bank account is in the artist's, manager's or label's name.",
        `If we don't hear back within ${days} days, or the proof shows the page isn't yours, the donations waiting for your first payout go back to the fans who paid them. Money already paid to you is never taken back this way. You can also appeal: see myartist.page/terms, section 14.`],
    }, replyTo),
    fansRefunded: (to, { name, count, replyTo }) => send(to, "We've refunded the donations to your page", {
      heading: "Donations refunded", footer: help,
      lines: [hi(name), `We didn't get proof that this page belongs to the artist it shows, so ${count} donation${count === 1 ? "" : "s"} waiting for the first payout went back to the fans who paid, through Paystack.`, "If you think this is a mistake, reply to this email with your proof."],
    }, replyTo),
    payoutsResumed: (to, { name, dashboardUrl, first = false }) => send(to, first ? "Your donation payouts are switched on" : "Your payouts are back on", {
      heading: first ? "Payouts switched on" : "Payouts back on", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: [hi(name), first ? "We've checked your new page. Donations that came in while we checked are on their way to your bank, and all future donations go to you automatically." : "We've finished checking the donation. Your payouts are back on and go to your bank as usual."],
    }),
    storePaused: (to, { name, why, dashboardUrl, replyTo }) => send(to, "Your store is paused", {
      heading: "Store paused", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: [hi(name), why, "Fans can't order until we reopen it. Reply to this email to tell us what happened and how you'll avoid it."],
    }, replyTo),
    // to our support inbox: a fan reported a problem with an order, or the artist sent proof (reply goes to them)
    orderProblem: (to, { why, msg, details, replyTo, ownerUrl }) => send(to, `Order problem: ${why}`, {
      heading: "Order problem", ...(ownerUrl && { button: "Open the owner page", url: ownerUrl }), footer: "Reply to this email to answer them directly. Decide within 2 working days.",
      lines: [why, `"${msg}"`, ...details],
    }, replyTo),
    // to the artist: a fan reported a problem
    orderProblemArtist: (to, { name, fan, id, why, msg, dashboardUrl }) => send(to, `${fan} reported a problem with order ${id}`, {
      heading: "Problem reported", button: "Open the order", url: dashboardUrl,
      footer: "Send your proof within 7 days, like a tracking number, a screenshot of the finished Bolt or inDrive trip, or your rider's photo at the door. Your merch payouts are frozen until it's sorted. You can also just sort it out with your fan.",
      lines: [hi(name), `${fan} says: ${why}.`, `"${msg}"`],
    }),
    // to the fan: we got their report
    reportReceived: (to, { name, id, artist, photos, url, replyTo }) => send(to, `We've got your report about order ${id}`, {
      heading: "We're on it", ...(url && { button: "View my order", url }), footer: help,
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
    // 30 days before we charge for another year of their domain (domains.js dailyCheck, Terms v2)
    domainRenewing: (to, { name, domain, date, amount, dashboardUrl }) => send(to, `${domain} renews on ${date}`, {
      heading: "Your domain renews soon", button: "Open your dashboard", url: dashboardUrl, footer: help,
      lines: [hi(name), `${domain} renews for another year on ${date}. We'll charge ${amount} to the card you used for it.`,
        "Want to stop it? Switch off renewal in your dashboard under Settings before that date. Nothing else changes."],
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
  const to = env.SUPPORT_EMAIL || "hannah.aboh5@gmail.com", brand = env.BRAND_NAME || "myartist.page";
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
