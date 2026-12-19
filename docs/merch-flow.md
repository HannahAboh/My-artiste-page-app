# Merch orders: the agreed flow (18 Dec 2026)

This is everything Joshua agreed for merch orders. PR 77 builds it.

**There are two versions. The ONLY difference is when the fan pays:**

| | Now (before CAC) | After CAC (Paystack Registered Business) |
|---|---|---|
| Payment | Fan orders first and pays nothing. They pay only **after the artist accepts**. | Fan **pays when ordering**. The money is held by the platform, not paid out yet. |
| Artist accepts | The fan gets a Pay button and has 24 hours to pay. | The held money goes to the artist (Paystack Transfer). |
| Artist declines / no answer in 24 h | The order is cancelled. Nothing to refund. | **Instant full refund** from the held money. |
| Fan cancels before accept | Free (nothing paid). | Instant full refund. |

**Everything below stays exactly the same in both versions.** When the CAC version is built, change only the payment step and keep every rule and screen here. That includes every change made on 18 Dec (and any later tweak to this file): delivery fee at Mark as sent, trip link, WhatsApp/Email on both sides, ticked ways only, the store check tip, the calm Track an order page.

## Checkout (fan)
- The fan picks how it comes, from the ways the artist ticked. No prices are shown.
- **Only the ticked ways, ever (Joshua, 18 Dec 23:14):** the store check ticks (Bolt / inDrive, Courier, Dispatch rider or Local delivery, Pickup) are the only choices fans see. An unticked way, pickup included, never shows at checkout, the server refuses it, and Accept only offers ticked ways (plus whatever that fan asked for). The artist can change the ticks later in Merch > Delivery; the change applies at once.
- **Couriers have no time limit (Joshua, 19 Dec):** the 7-day limit is only for Bolt / inDrive, riders and pickup. GIG, DHL and couriers abroad pick any "arrives by" day. The order counts as delivered after 21 days, or 7 days after the arrives-by day if that is later, so the fan can still report a problem on a long international delivery.
- **Store check comes first (Joshua, 19 Dec):** a new store's Merch page opens with 1. About you and how you send (name, phone, city, ticks), then 2. Your products, then 3. Send (checklist, promise, Send my store for checking). A SAVED product counts; no Publish needed first. Sending also publishes the page, so we check the real page and fans see the products once approved.
- **Store check tip (Nigeria):** if Bolt and rider are both unticked, the form says "Selling in your own city? Adding Bolt or a rider is usually faster and cheaper." (GIG and DHL do deliver inside a city, just slower and pricier.)
- **A Nigerian store with no courier ticked:** a fan abroad sees "<artist> only delivers inside Nigeria. You can still order for someone there."
- **Bolt / inDrive and dispatch riders (Nigeria):** the fan pays the driver for delivery when it arrives. The order is the merch price only.
- **Couriers (GIG, DHL; abroad USPS, UPS…):** the artist adds the courier price on Accept, and the fan pays it with the merch.
- **Pickup:** free, and no address is needed.
- Products show "Sent within N days", which the artist picks from 1 to 7 days.
- **A fan abroad on a Nigerian store** sees prices in naira with "about £X" in their own money. Courier (DHL etc.) comes first and is already picked; the phone asks for a country code. They pay by card with Paystack.
- **Abroad artists:** Courier (USPS, UPS, DHL…, any address, also other countries), Local delivery and Pickup. No Bolt.

## Accept (artist, within 24 hours)
- The fan's choice is preselected. The artist can switch it and pick a reason. The fan is told and can cancel for free.
- **Drivers, riders and pickup:** a day within the artist's 1–7 days (later days are greyed out) and a time window. Pickup also needs **Where**.
- **Couriers:** pick the courier (chips), then a "send on" day (any day) and an "arrives by" day.
- If there's no answer in 24 hours, the order is cancelled and it counts on the store's record.

## Sending
- **Bolt / inDrive:** a trip link (optional, so the fan can track the trip live), the driver's name, the car and plate, and the driver's **phone** (required, so the fan gets a Call button).
- **Delivery fee (Bolt / inDrive and riders, Nigeria):** on Mark as sent the artist types the fee the app or rider quoted (required). The fan sees "Delivery fee (Bolt or inDrive) ₦X" with "Please have it ready to pay the driver when your order arrives", on the order page and in the on-its-way email. Checkout still shows no delivery prices.
- **Trip link:** must be a real link (bolt.eu/... gets https:// added). Plain words show "That trip link isn't a link. In Bolt or inDrive, tap Share trip…".
- **Rider:** the rider's name and phone. The fan gets a Call button.
- **Courier:** the courier and tracking number. The fan gets "Track my parcel", which opens the courier's own page.
- **Pickup:** "Ready for pickup" (where and when), then "Collected" with an optional photo.
- Proof is optional but recommended: a trip screenshot, a tracking screenshot or a door photo.
- Reminder emails go out on the morning of the delivery day, to the fan and the artist.

## Talking
- WhatsApp and Email buttons on BOTH sides, from accept until delivered: the fan sees the artist's "WhatsApp for buyers" number (optional in Merch > Delivery) and email; the artist sees the fan's phone and email.
- No SMS.
- **No pay links in chats.** Fans pay only from their order page, which they reach from the email or "Track an order", because fake links on WhatsApp are a common scam.

## Store rules
- Accept or decline within 24 hours.
- Send on the promised day.
- Only sell what you have.
- **Late:** the fan can cancel and get their money back. The artist refunds within 7 days, and the store is paused until they tap "I've refunded" and the owner checks it with the fan (pen test rule, 18 Dec). (After CAC this refund comes from the held money, if the artist hasn't been paid yet.)
- **Record:** out-of-stock declines, orders not answered and late sends all count, over 90 days. A warning at 5%. The store pauses at 10% (once it has 10 or more orders). The owner reopens paused stores in /owner > Merch.

## Delivered and problems
- An order counts as delivered if the fan doesn't tap "I got it": 1 day after Bolt/inDrive, 3 days after a rider, local delivery or pickup, and 21 days after a courier (or when tracking says delivered).
- Fans can report a problem within 3 days, with photos for damaged or wrong items. The artist shows proof, sends it again, or refunds within 7 days. False reporters are blocked.

## Abroad (PayPal / Stripe links)
- The same flow. The fan pays with the artist's own link, then taps **I've paid**. The artist checks and taps **I've been paid**.
- These orders are never cancelled by the clock.

## Look and words (Joshua's rules)
- Calm screens: one headline, thin-line rows, one dark button, small grey text, and white space instead of boxes.
- No paragraphs on action screens. Use one label per question, and show help text only when something is wrong. Say it in 1–2 sentences.
- Every email has a button to the exact order: "View my order" for the fan, "Open the order" for the artist.
- Both Nigeria and abroad, on every screen shape.
