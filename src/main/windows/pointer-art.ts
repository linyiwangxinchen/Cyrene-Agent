// The pointed tip stays at (48, 48) throughout the press animation.
// Only static vector artwork is allowed in this click-through window.
export const pointerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
<defs>
  <linearGradient id="ink" x1=".06" y1=".08" x2=".4" y2="1">
    <stop stop-color="#ffd5eb"/><stop offset=".42" stop-color="#ff8eb6"/>
    <stop offset=".68" stop-color="#fb568e"/><stop offset="1" stop-color="#924fca"/>
  </linearGradient>
  <linearGradient id="facet" x2=".92" y2=".36"><stop stop-color="#fff8fb"/><stop offset=".67" stop-color="#ffd3e6"/><stop offset="1" stop-color="#f6b0ec"/></linearGradient>
  <path id="tip" d="M48 48L77 66.5Q78.2 67.5 76.5 67.6L61 67L51.8 80Q50.8 81.5 50.7 79.5Z" stroke-linejoin="round"/>
  <path id="glint" d="M0-6Q.8-.9 5 0Q.8.9 0 6Q-.8.9-5 0Q-.8-.9 0-6Z"/>
  <filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="3.1"/></filter>
</defs>
<g class="pulse" opacity="0" fill="url(#facet)" stroke="#f969a1" stroke-width=".9">
  <use href="#glint" transform="translate(46 24) scale(.9)"/>
  <use href="#glint" transform="translate(24 49) scale(.75)"/>
  <path d="M29 29L40 38L38 40Z M62 41L72 36L64 43Z M41 62L39 71L38 64Z"/>
</g>
<g class="arrow">
  <g class="trail" fill="url(#facet)" stroke="#fff4fa" stroke-width=".8">
    <path d="M69 73Q77 73 78 80Q71 80 69 73Z M66 78L69 82L68 85L65 81Z"/>
    <use href="#glint" transform="translate(83 85) scale(.58)"/>
  </g>
  <use href="#tip" filter="url(#glow)" fill="#ff609b" opacity=".54"/>
  <use href="#tip" stroke="#fff9fc" stroke-width="3.5" fill="none"/>
  <use href="#tip" stroke="#a93d79" stroke-width="1" fill="url(#ink)" fill-opacity=".83"/>
  <path d="M49.8 50L75.5 66.4L61.3 65.9Z" fill="url(#facet)" opacity=".86"/>
  <path d="M50 52L52.3 77.6L55.8 69.9Z" fill="#fff9fc" opacity=".73"/>
  <path d="M52.3 77.6L60.9 66.7L56.1 69.5Z" fill="#c5c8ff" opacity=".85"/>
  <path d="M50 50L61.2 66.5L73 66.7" stroke="#fff6fb" stroke-width=".9" fill="none"/>
  <use href="#glint" transform="translate(60.7 65.8) scale(.94)" fill="#fffcec" stroke="#f87baa" stroke-width=".55"/>
  <use href="#glint" transform="translate(72 55) scale(.91)" fill="#b6dfff" stroke="#fff9ff" stroke-width="1.2"/>
  <path d="M65 49L66.5 52L65 54L63.5 52Z" fill="#ff95c4" stroke="#fff6fe" stroke-width=".7"/>
</g></svg>`;

export const pointerStyle = `
[data-edge="x"] svg{transform:scaleX(-1)}
[data-edge="y"] svg{transform:scaleY(-1)}
[data-edge="xy"] svg{transform:scale(-1)}
.arrow{filter:drop-shadow(0 1px 1.2px #72244e80);transform-origin:48px 48px}
@media(prefers-reduced-motion:no-preference){.arrow use[filter]{animation:glimmer 2.6s ease-in-out infinite alternate}}
@keyframes glimmer{from{opacity:.35}to{opacity:.85}}
.trail{opacity:0}
.moving .trail{animation:trail .5s both}
.clicked .pulse{transform-origin:48px 48px;animation:spark .30s ease-out both}
.clicked .arrow{animation:press .25s both}
@keyframes spark{0%{opacity:1;transform:scale(.26)}40%{opacity:1}100%{opacity:0;transform:scale(1.25)}}
@keyframes press{35%{transform:scale(.84)}75%{transform:scale(1.04)}}
@keyframes trail{0%{opacity:0;transform:translate(-5px,-6px)}32%{opacity:1}100%{opacity:0;transform:translate(3px,4px)}}
@media(prefers-reduced-motion:reduce){.trail{display:none}.clicked .arrow,.clicked .pulse{animation:none}}
`;
export const pointerDocument = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>body{margin:0;overflow:hidden}${pointerStyle}</style><body>${pointerSvg}</body>`;
