// "Continue with Google / Apple" buttons for the sign-up and log-in pages.
// They appear only for the services switched on (config.oauth), so nothing shows until the keys are set up.
import { config, oauthStart } from "/assets/app.js";

const ICONS = {
  google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7Z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24Z"/><path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.8l4-3Z"/><path fill="#EA4335" d="M12 4.8c1.7 0 3.3.6 4.5 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8Z"/></svg>',
  apple: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9a4.8 4.8 0 0 0-3.8-2c-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9a5 5 0 0 0-4.2 2.6c-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5a11 11 0 0 0 1.4-2.9 4.5 4.5 0 0 1-2.6-4.1ZM13.9 5a4.4 4.4 0 0 0 1-3.3 4.6 4.6 0 0 0-3 1.6 4.3 4.3 0 0 0-1.1 3.2c1.2.1 2.3-.6 3.1-1.5Z"/></svg>',
};
const NAMES = { google: "Google", apple: "Apple" };

/** Fills the [data-social] box. `next()` gives the path to come back to (so a half-filled form isn't lost). */
export async function socialButtons(box, next = () => location.pathname + location.search) {
  if (!box) return;
  const list = ((await config().catch(() => ({}))).oauth || []).filter(p => ICONS[p]);
  if (!list.length) return;
  box.innerHTML = `<div class="soc">${list.map(p => `<button type="button" class="sbtn" data-oauth="${p}">${ICONS[p]}Continue with ${NAMES[p]}</button>`).join("")}</div><div class="or"><span>or use your email</span></div>`;
  box.hidden = !!box.dataset.off; // "off": already signed in, so the page hid them
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-oauth]");
    if (b) { b.disabled = true; oauthStart(b.dataset.oauth, next()); }
  });
}
