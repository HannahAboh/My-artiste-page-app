// Courier list for "Mark as sent" and the fan's "Track my parcel" button.
// url(n): the courier's own tracking page, with the number filled in where the site allows it.
// GIG Logistics' own page has no link that fills the number in, so GIG opens on 17TRACK (which follows GIG parcels) with the number filled in.
export const COURIERS = [
  { name: "GIG Logistics", ng: true,  url: n => `https://t.17track.net/en#nums=${encodeURIComponent(n)}` },
  { name: "DHL",           ng: true,  intl: true, url: n => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${encodeURIComponent(n)}` },
  { name: "UPS",           ng: true,  intl: true, url: n => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}` },
  { name: "FedEx",         ng: true,  intl: true, url: n => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}` },
  { name: "USPS",          intl: true, url: n => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}` },
  { name: "Royal Mail",    intl: true, url: n => `https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(n)}` },
  { name: "Australia Post", intl: true, url: n => `https://auspost.com.au/mypost/track/details/${encodeURIComponent(n)}` },
  { name: "Canada Post",   intl: true, url: n => `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${encodeURIComponent(n)}` },
];

const safe = u => /^https:\/\/[^\s"'<>]+$/i.test(u || "") ? u : "";

// Link for the fan's "Track my parcel" button. "Other" couriers give their own link.
export function trackLink({ courier, tracking, link } = {}){
  const c = COURIERS.find(x => x.name.toLowerCase() === String(courier || "").trim().toLowerCase());
  if (c) return c.url(String(tracking || "").trim());
  return safe(String(link || "").trim());
}
