// Artwork for the front page, sign-up and log-in (no photos, Joshua 13 Dec 2026): a retro sun,
// moving sound waves, twinkles and a spinning record. Uses the brand colours from site.css, so it
// re-colours itself if the colours change. Call drawArt() once; it fills every <div class="art">.
const DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<linearGradient id="gBg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--band)"/><stop offset=".55" style="stop-color:color-mix(in srgb,var(--band) 75%,var(--acc))"/><stop offset="1" style="stop-color:var(--band)"/></linearGradient>
<linearGradient id="gSun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:color-mix(in srgb,var(--acc) 70%,#fff)"/><stop offset=".6" style="stop-color:var(--acc)"/><stop offset="1" style="stop-color:color-mix(in srgb,var(--acc) 70%,#000)"/></linearGradient>
<filter id="gGrain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1.4 -.3"/></filter>
</defs></svg>`;
const ART = `<svg viewBox="0 0 300 620" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
<rect width="300" height="620" fill="url(#gBg)"/>
<g class="drift"><circle cx="150" cy="235" r="118" fill="url(#gSun)"/>
<clipPath id="gSunClip"><circle cx="150" cy="235" r="118"/></clipPath><g fill="var(--band)" clip-path="url(#gSunClip)"><rect x="20" y="262" width="260" height="5"/><rect x="20" y="282" width="260" height="8"/><rect x="20" y="304" width="260" height="11"/><rect x="20" y="329" width="260" height="15"/></g></g>
<circle cx="150" cy="235" r="146" fill="none" stroke="var(--bandink)" stroke-opacity=".18"/>
<circle cx="150" cy="235" r="170" fill="none" stroke="var(--bandink)" stroke-opacity=".1" stroke-dasharray="2 6"/>
<g fill="none" stroke="var(--bandink)" stroke-linecap="round">
<path class="wave" stroke-opacity=".7" stroke-width="2" d="M-20 380 C 30 350, 70 410, 120 380 S 210 350, 260 380 S 330 410, 340 380"/>
<path class="wave" stroke-opacity=".45" stroke-width="1.6" d="M-20 398 C 40 372, 80 426, 140 398 S 230 372, 280 398 S 330 420, 340 398"/>
<path class="wave" stroke-opacity=".3" stroke-width="1.3" d="M-20 416 C 50 394, 90 440, 160 416 S 250 394, 300 416 S 330 432, 340 416"/>
<path class="wave" stroke-opacity=".18" stroke-width="1" d="M-20 434 C 60 414, 100 452, 180 434 S 270 414, 340 434"/>
</g>
<path d="M28 120 q10 -14 20 0 t20 0 t20 0" fill="none" stroke="var(--acc)" stroke-width="4" stroke-linecap="round"/>
<path class="tw" d="M248 92 l5 15 15 5 -15 5 -5 15 -5 -15 -15 -5 15 -5z" fill="var(--bandink)"/>
<path class="tw b" d="M58 330 l3 9 9 3 -9 3 -3 9 -3 -9 -9 -3 9 -3z" fill="var(--acc)"/>
<circle cx="236" cy="168" r="3" fill="var(--bandink)" opacity=".7"/><circle cx="72" cy="196" r="2" fill="var(--bandink)" opacity=".5"/>
<g class="spin" transform="translate(262 540)"><circle r="78" fill="#0b0b0e"/><circle r="70" fill="none" stroke="#fff" stroke-opacity=".08" stroke-dasharray="1 3"/><circle r="56" fill="none" stroke="#fff" stroke-opacity=".08"/><circle r="42" fill="none" stroke="#fff" stroke-opacity=".08"/><circle r="22" fill="var(--acc)"/><circle r="3" fill="#0b0b0e"/><path d="M-60 -40 A72 72 0 0 1 10 -70" stroke="#fff" stroke-opacity=".18" stroke-width="5" fill="none"/></g>
<rect width="300" height="620" filter="url(#gGrain)" opacity=".22" style="mix-blend-mode:overlay"/>
</svg>`;
export function drawArt() {
  const arts = document.querySelectorAll(".art");
  if (!arts.length) return;
  if (!document.getElementById("gBg")) document.body.insertAdjacentHTML("afterbegin", DEFS);
  // each picture gets its own clip id (a hidden copy's clip would otherwise blank the others)
  arts.forEach((a, i) => { if (!a.firstChild) a.innerHTML = ART.replaceAll("gSunClip", `gSunClip${i}`); });
}
