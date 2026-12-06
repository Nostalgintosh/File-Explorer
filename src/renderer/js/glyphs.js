/**
 * UI glyphs, drawn to match Segoe Fluent Icons.
 *
 * Windows draws these from a font we can't ship, so they're hand-built SVG on a
 * 16×16 grid with a 1.2px stroke — the weight Segoe Fluent uses at 16px. Keeping
 * them as paths (rather than a font) also means they inherit `currentColor` and
 * stay crisp at any zoom.
 */

/** Stroke-style glyph. */
const s = (d, extra = '') =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;

/** Filled glyph, for solid shapes like the window buttons and radio dots. */
const f = (d, extra = '') =>
  `<svg viewBox="0 0 16 16" fill="currentColor" ${extra}>${d}</svg>`;

/** macOS traffic-light mark, on the 12px grid of the light it sits in. */
const mac = (d) =>
  `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

/** The same, for the solid wedges on the green light. */
const macFill = (d) =>
  `<svg viewBox="0 0 12 12" fill="currentColor" stroke="currentColor" stroke-width=".5" stroke-linejoin="round">${d}</svg>`;

export const glyphs = {
  /* ------------------------------------------------------------ navigation */
  back: s('<path d="M10 3 5 8l5 5"/>'),
  forward: s('<path d="M6 3l5 5-5 5"/>'),
  up: s('<path d="M8 12.5V3.5M4 7.5 8 3.5l4 4"/>'),
  down: s('<path d="M8 3.5v9M4 8.5l4 4 4-4"/>'),
  refresh: s('<path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 2.2V5h-2.8"/>'),

  chevronRight: s('<path d="M6 3.5 10.5 8 6 12.5"/>'),
  chevronLeft: s('<path d="M10 3.5 5.5 8 10 12.5"/>'),
  chevronDown: s('<path d="M3.5 6 8 10.5 12.5 6"/>'),
  chevronUp: s('<path d="M3.5 10 8 5.5 12.5 10"/>'),

  /* -------------------------------------------------------- window buttons */
  /* Exact Windows metrics: a 10px line, a 10px square, a 10px cross. */
  winMinimize: s('<path d="M3 8h10"/>', 'stroke-width="1"'),
  winMaximize: s('<rect x="3.5" y="3.5" width="9" height="9" rx="1.2"/>', 'stroke-width="1"'),
  winRestore: s('<rect x="3.5" y="5.5" width="7" height="7" rx="1"/><path d="M5.5 3.5h5a2 2 0 0 1 2 2v5"/>', 'stroke-width="1"'),
  winClose: s('<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>', 'stroke-width="1"'),

  close: s('<path d="M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4"/>'),
  add: s('<path d="M8 3.2v9.6M3.2 8h9.6"/>'),
  minus: s('<path d="M3.2 8h9.6"/>'),

  /* --------------------------------------------------- macOS traffic lights */
  /*
   * Not Segoe, so not on the 16px grid: these sit on a 12px one, the size of
   * the light itself, with the proportions measured off the macos-titlebar
   * reference art — a 1.7px mark a little under half the circle across, and a
   * pair of wedges for full screen that turn inwards to leave it.
   */
  macClose: mac('<path d="M4.2 4.2 7.8 7.8M7.8 4.2 4.2 7.8"/>'),
  macMinimize: mac('<path d="M3.4 6h5.2"/>'),
  macZoom: mac('<path d="M6 3.4v5.2M3.4 6h5.2"/>'),
  macFullScreen: macFill('<path d="M8.6 3.4v3.75L4.85 3.4ZM3.4 8.6V4.85L7.15 8.6Z"/>'),
  macExitFullScreen: macFill('<path d="M6 2.1 9.9 6H6ZM6 9.9 2.1 6H6Z"/>'),

  /* -------------------------------------------------------- command bar */
  newItem: s('<path d="M8 3.2v9.6M3.2 8h9.6"/>'),
  cut: s('<path d="M4.2 3.2 11 11.4M11.8 3.2 5 11.4"/><circle cx="4" cy="12.4" r="1.6"/><circle cx="12" cy="12.4" r="1.6"/>'),
  copy: s('<rect x="5.5" y="5.5" width="8" height="8" rx="1.4"/><path d="M10.5 3.5H3.9A1.4 1.4 0 0 0 2.5 4.9v6.6"/>'),
  paste: s('<rect x="3.5" y="3" width="9" height="10.5" rx="1.4"/><path d="M6 3V2.2A.7.7 0 0 1 6.7 1.5h2.6a.7.7 0 0 1 .7.7V3"/><path d="M6 7.5h4M6 10h2.5"/>'),
  rename: s('<path d="M2.5 12.2 3 9.6l7-7 2.4 2.4-7 7z"/><path d="M9.2 3.4l2.4 2.4"/>'),
  share: s('<circle cx="12" cy="3.8" r="1.8"/><circle cx="4" cy="8" r="1.8"/><circle cx="12" cy="12.2" r="1.8"/><path d="M5.6 7.1 10.4 4.7M5.6 8.9l4.8 2.4"/>'),
  delete: s('<path d="M2.8 4.2h10.4"/><path d="M6.4 4.2V3a.8.8 0 0 1 .8-.8h1.6a.8.8 0 0 1 .8.8v1.2"/><path d="M4.2 4.2l.6 8.2a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-8.2"/><path d="M6.6 6.6v4M9.4 6.6v4"/>'),
  sort: s('<path d="M3 4.5h9M3 8h6M3 11.5h3"/>'),
  view: s('<rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="1"/><rect x="2.4" y="9" width="4.6" height="4.6" rx="1"/><rect x="9" y="9" width="4.6" height="4.6" rx="1"/>'),
  filter: s('<path d="M2.5 3.6h11L9.2 8.5v4.2l-2.4 1.2V8.5z"/>'),
  ellipsis: f('<circle cx="3.4" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="12.6" cy="8" r="1.25"/>'),
  detailsPane: s('<rect x="1.8" y="3" width="12.4" height="10" rx="1.4"/><path d="M10 3v10"/>'),
  previewPane: s('<rect x="1.8" y="3" width="12.4" height="10" rx="1.4"/><path d="M6 3v10"/>'),
  navPane: s('<rect x="1.8" y="3" width="12.4" height="10" rx="1.4"/><path d="M6 3v10M3 6h1.4M3 8h1.4"/>'),
  search: s('<circle cx="7.2" cy="7.2" r="4.3"/><path d="M10.4 10.4 13.5 13.5"/>'),
  undo: s('<path d="M3 7.5h7a3 3 0 0 1 0 6H6.5"/><path d="M5.6 4.6 2.7 7.5l2.9 2.9"/>'),
  redo: s('<path d="M13 7.5H6a3 3 0 0 0 0 6h3.5"/><path d="M10.4 4.6l2.9 2.9-2.9 2.9"/>'),
  selectAll: s('<rect x="2.5" y="2.5" width="11" height="11" rx="1.4" stroke-dasharray="2.4 1.8"/><path d="M5.4 8.1 7.2 9.9l3.6-3.8"/>'),

  /* ----------------------------------------------------------- view modes */
  viewDetails: s('<path d="M2.5 4h2M6.5 4h7M2.5 8h2M6.5 8h7M2.5 12h2M6.5 12h7"/>'),
  viewList: s('<path d="M2.5 4h4M9.5 4h4M2.5 8h4M9.5 8h4M2.5 12h4M9.5 12h4"/>'),
  viewTiles: s('<rect x="2.2" y="3" width="5" height="4.2" rx="0.8"/><rect x="2.2" y="8.8" width="5" height="4.2" rx="0.8"/><path d="M8.8 4.4h5M8.8 6.2h3M8.8 10.2h5M8.8 12h3"/>'),
  viewContent: s('<rect x="2.2" y="2.6" width="11.6" height="4.6" rx="1"/><rect x="2.2" y="8.8" width="11.6" height="4.6" rx="1"/>'),
  viewIconsSmall: s('<rect x="2.2" y="2.2" width="2.8" height="2.8" rx="0.6"/><rect x="6.6" y="2.2" width="2.8" height="2.8" rx="0.6"/><rect x="11" y="2.2" width="2.8" height="2.8" rx="0.6"/><rect x="2.2" y="6.6" width="2.8" height="2.8" rx="0.6"/><rect x="6.6" y="6.6" width="2.8" height="2.8" rx="0.6"/><rect x="11" y="6.6" width="2.8" height="2.8" rx="0.6"/><rect x="2.2" y="11" width="2.8" height="2.8" rx="0.6"/><rect x="6.6" y="11" width="2.8" height="2.8" rx="0.6"/><rect x="11" y="11" width="2.8" height="2.8" rx="0.6"/>'),
  viewIconsMedium: s('<rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="1"/><rect x="2.4" y="9" width="4.6" height="4.6" rx="1"/><rect x="9" y="9" width="4.6" height="4.6" rx="1"/>'),
  viewIconsLarge: s('<rect x="2.4" y="2.4" width="11.2" height="11.2" rx="1.4"/>'),

  /* -------------------------------------------------------------- markers */
  check: s('<path d="M3.2 8.4 6.4 11.6 12.8 4.8"/>', 'stroke-width="1.5"'),
  radioDot: f('<circle cx="8" cy="8" r="8"/>'),
  pin: s('<path d="M9.6 1.8 14.2 6.4l-2 .5-1.2 3.4-3.5-3.5-4.7 4.7 4.7-4.7L4 3.3l3.4-1.2z"/>'),
  pinFilled: f('<path d="M9.7 1.6a.6.6 0 0 0-1 .3l-.9 2.6-3.4 1.2a.6.6 0 0 0-.2 1l2.9 2.9-3.9 3.9a.6.6 0 0 0 .85.85l3.9-3.9 2.9 2.9a.6.6 0 0 0 1-.2l1.2-3.4 2.6-.9a.6.6 0 0 0 .3-1z"/>'),
  star: s('<path d="M8 2.2l1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.6l-3.6 1.9.7-4.1-3-2.9 4.1-.6z"/>'),
  starFilled: f('<path d="M8 1.9l1.85 3.75 4.15.6-3 2.93.71 4.13L8 11.36l-3.71 1.95.71-4.13-3-2.93 4.15-.6z"/>'),
  clock: s('<circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.2 1.6"/>'),
  people: s('<circle cx="6" cy="5.6" r="2.4"/><path d="M2 13.2c0-2.2 1.8-3.6 4-3.6s4 1.4 4 3.6"/><path d="M10.6 3.6a2.4 2.4 0 0 1 0 4.6M11.4 9.9c1.6.35 2.6 1.5 2.6 3.3"/>'),
  cloud: s('<path d="M4.6 12.4A2.9 2.9 0 0 1 4.3 6.7a3.9 3.9 0 0 1 7.5-.6 2.9 2.9 0 0 1-.4 6.3z"/>'),
  info: s('<circle cx="8" cy="8" r="6"/><path d="M8 7.3v4M8 5.1h.01"/>'),
  error: s('<circle cx="8" cy="8" r="6"/><path d="M8 4.6v4.2M8 11.2h.01"/>'),
  success: s('<circle cx="8" cy="8" r="6"/><path d="M5.4 8.2 7.2 10l3.4-3.8"/>'),
  warning: s('<path d="M8 2.4 14.4 13H1.6z"/><path d="M8 6.4v3.2M8 11.6h.01"/>'),
  shortcut: s('<path d="M6 10 10.5 5.5"/><path d="M7.4 5.2h3.4v3.4"/>'),
  lock: s('<rect x="3.4" y="7" width="9.2" height="6.4" rx="1.4"/><path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7"/>'),

  /* --------------------------------------------------------- context menu */
  openWith: s('<path d="M2.6 4.2h4l1.2 1.6h5.6v6.4a1.2 1.2 0 0 1-1.2 1.2H3.8a1.2 1.2 0 0 1-1.2-1.2z"/>'),
  newWindow: s('<rect x="2.4" y="3.4" width="11.2" height="9.2" rx="1.4"/><path d="M2.4 6.2h11.2"/>'),
  newTab: s('<rect x="2.4" y="3.4" width="11.2" height="9.2" rx="1.4"/><path d="M8 6.6v3.6M6.2 8.4h3.6"/>'),
  terminal: s('<rect x="1.8" y="3" width="12.4" height="10" rx="1.4"/><path d="M4.4 6.4 6.6 8.2 4.4 10"/><path d="M8.4 10.4h3"/>'),
  properties: s('<circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.6M8 12.6v1.6M14.2 8h-1.6M3.4 8H1.8M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1M12.4 12.4l-1.1-1.1M4.7 4.7 3.6 3.6"/>'),
  personalize: s('<path d="M9.4 2.6 13.4 6.6 6 14H2v-4z"/><path d="M8 4l4 4"/>'),
  display: s('<rect x="1.8" y="2.8" width="12.4" height="8.4" rx="1.2"/><path d="M5.6 13.6h4.8M8 11.2v2.4"/>'),
  compress: s('<rect x="2.6" y="2.4" width="10.8" height="11.2" rx="1.4"/><path d="M7 2.4v1.6h2V2.4M7 5.6v1.6h2V5.6M7 8.8v1.6h2V8.8"/>'),
  history: s('<path d="M2.6 8a5.4 5.4 0 1 0 1.7-3.9"/><path d="M2.4 2.6v2.8h2.8"/><path d="M8 5.2V8l2 1.4"/>'),
  monitor: s('<rect x="1.6" y="2.6" width="12.8" height="9" rx="1.2"/><path d="M5.4 14h5.2M8 11.6V14"/>'),
  network: s('<circle cx="8" cy="8" r="6"/><path d="M2 8h12"/><path d="M8 2a9 9 0 0 1 0 12A9 9 0 0 1 8 2z"/>'),
  folder: s('<path d="M1.8 4.6a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.8h5.8a1.2 1.2 0 0 1 1.2 1.2v5.8a1.2 1.2 0 0 1-1.2 1.2H3a1.2 1.2 0 0 1-1.2-1.2z"/>'),
  home: s('<path d="M2.4 7.2 8 2.4l5.6 4.8"/><path d="M3.8 8.2v5h8.4v-5"/>'),
  document: s('<path d="M3.4 2.4h5.4l3.8 3.8v7.4H3.4z"/><path d="M8.8 2.4v3.8h3.8"/>'),
  drive: s('<rect x="1.8" y="4.4" width="12.4" height="7.2" rx="1.4"/><path d="M4.4 8h4"/><circle cx="11.6" cy="8" r="0.8" fill="currentColor" stroke="none"/>'),
  spinner: s('<path d="M8 2.4a5.6 5.6 0 1 1-5.6 5.6" />'),
};

/**
 * Inflate a glyph into a detached SVG element.
 * @param {keyof glyphs} name
 * @returns {SVGElement|null}
 */
export function icon(name) {
  const markup = glyphs[name];
  if (!markup) return null;
  const wrap = document.createElement('div');
  wrap.innerHTML = markup;
  const svg = wrap.firstElementChild;
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  return svg;
}

/** Raw markup, for building strings. Falls back to an empty string. */
export function iconHTML(name) {
  return glyphs[name] || '';
}
