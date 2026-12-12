export const styles = `
.wkng-pulse {
  /* Close the gap BB adds below bare banners. */
  margin-bottom: -8px;
  position: relative;
  height: 39px;
  overflow: clip;
  transition: height 180ms ease-out;
  container: pulse / inline-size;
  min-width: 0;
  width: 100%;
  color: #b6b5ba;
  font: 11px/14px Menlo, monospace;
}
.wkng-pulse[data-expanded=false] { height: 8px }
.wkng-pulse[data-expanded=false] .wp-strip { opacity: 0 }
.wp-toggle {
  all: unset;
  position: absolute;
  z-index: 1;
  right: 10px;
  bottom: 0;
  display: grid;
  place-items: center;
  width: 22px;
  height: 100%;
  color: #aaa9ae;
  cursor: pointer;
  opacity: 0;
  transition: opacity 180ms ease-out;
}
.wkng-pulse:is(:hover,:focus-within) .wp-toggle { opacity: 1 }
.wp-toggle:hover { color: #fff }
.wp-toggle:focus-visible { outline: 1px solid #ab9ff2; outline-offset: -2px }
.wkng-pulse[data-expanded=false] .wp-toggle { right: 0; width: 100% }
.wkng-pulse[data-expanded=false] .wp-toggle svg { display: none }
@media (hover: none) { .wp-toggle { opacity: 1 } }
.wp-strip {
  transition: opacity 180ms ease-out;
  display: flex;
  align-items: center;
  gap: 30px;
  margin: 0 12px;
  padding: 0 16px;
  height: 39px;
  box-sizing: border-box;
  background: #181818;
  border: 1px solid #303033;
  border-bottom: none;
  border-radius: 10px 10px 0 0;
}
.wkng-pulse [data-pressure] {
  color: #ab9ff2;
  transition: color 240ms ease-in-out;
}
.wkng-pulse [data-pressure=warning] { color: #f6a257 }
.wkng-pulse [data-pressure=danger] { color: #f47e76 }
.wp-edge {
  position: absolute;
  inset: 0 32px auto;
  z-index: 1;
  pointer-events: none;
  height: 1px;
  opacity: .45;
  background: linear-gradient(90deg, transparent, currentColor 30% 70%, transparent);
}
/* Keep the hover target above the composer, with only its bottom pixel lit. */
.wkng-pulse .wp-edge {
  transition: color 240ms ease-in-out, transform 180ms ease-out;
}
.wkng-pulse[data-expanded=false] .wp-edge {
  transform: translateY(7px) scaleX(.35);
}
.wp-group { min-width: 0 }
.wp-group:last-child { margin-left: auto; text-align: right }
.wp-group:last-child button { margin-left: auto }
.wp-group > button {
  all: unset;
  display: block;
  max-width: 100%;
  white-space: nowrap;
  border-radius: 4px;
  cursor: default;
}
.wp-group > button:is(:hover,:focus-visible), .wp-group:has(:popover-open) > button {
  background: #222;
  box-shadow: 0 0 0 5px #222;
}
.wp-group > button:focus-visible { outline: 1px solid #ab9ff2 }
.wp-label {
  display: block;
  margin-bottom: 3px;
  color: #a9a5ae;
  text-transform: uppercase;
  letter-spacing: .065em;
  font: 500 10px/11px Inter, system-ui, sans-serif;
}
.wp-value, .wp-reading, .wp-row { display: flex; align-items: center }
.wp-value { overflow: hidden }
.wp-reading { gap: 6px }
.wp-reading:first-child:last-child { gap: 8px }
.wp-reading + .wp-reading { margin-left: 22px }
.wp-count, .wp-window { color: #b6b5ba }
.wp-window, .wp-group strong { overflow: hidden; text-overflow: ellipsis; max-width: 85px }
.wp-window { max-width: 38px }
.wp-group strong { font-weight: 500; color: #f3f3f3 }
.wp-group:last-child strong, .wp-card strong { font: 500 12px/14px Inter, system-ui, sans-serif; max-width: 100% }
.wp-cost { margin-left: 8px }
.wp-muted, .wp-card footer { color: #929196 }
.wp-unit { white-space: pre }
.wp-meter { display: block; flex: none }
.wp-meter circle { fill: #48474d; transition: fill 150ms ease-out }
.wp-meter .used { fill: currentColor }
.wp-meter .lead { fill: color-mix(in srgb, currentColor 40%, white); r: 1.1px }
.wp-meter .pulse { animation: wp-breathe 1.6s ease-in-out infinite }
@keyframes wp-breathe { 0%, 100% { opacity: 1 } 50% { opacity: .45 } }
@media (prefers-reduced-motion: reduce) {
  .wkng-pulse, .wp-toggle, .wp-strip, .wp-meter circle, .wkng-pulse [data-pressure] { transition: none }
  .wp-meter .pulse { animation: none }
}
/* Keep the visible gap inside the popover's pointer hit area. */
.wp-popover {
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 0 0 6px;
  background: transparent;
  border: none;
  overflow: visible;
}
.wp-card {
  display: grid;
  gap: 12px;
  overscroll-behavior: contain;
  text-align: left;
  box-sizing: border-box;
  width: min(272px, 100vw - 16px);
  max-height: inherit;
  overflow: auto;
  padding: 14px;
  border-radius: 10px;
  background: #1c1c1c;
  border: 1px solid #303033;
  box-shadow: 0 8px 26px #0006;
  color: #b6b5ba;
  font: 11px/14px Menlo, monospace;
}
.wp-card[data-wide=true] { width: min(354px, 100vw - 16px) }
.wp-compact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #aaa9ae;
  font: 11px/15px Inter, system-ui, sans-serif;
  overflow-wrap: anywhere;
}
.wp-compact button {
  all: unset;
  cursor: pointer;
  border-radius: 6px;
  padding: 5px 10px;
  color: #d3caff;
  background: #ab9ff21c;
  font-weight: 500;
}
.wp-compact button[aria-disabled=true] { color: #aaa9ae; background: #282828; cursor: default }
.wp-compact button:not(:disabled,[aria-disabled=true]):hover { background: #ab9ff235 }
.wp-compact button:focus-visible, .wp-compact a:focus-visible, .wp-reset span:focus-visible { outline: 1px solid #ab9ff2; outline-offset: 2px }
.wp-compact button:disabled { opacity: .6; cursor: default }
.wp-reset { gap: 8px; height: 24px }
.wp-time { display: flex; align-items: center; gap: 5px; margin-right: auto; font-family: Menlo, monospace }
.wp-balance { color: #d4d4d4; border-bottom: 1px dotted #777780; cursor: help }
.wp-balance:is(:hover, :focus), .wp-fallback a { color: #c9bfff }
.wp-reset button { width: 50px; border: 1px solid #39393c; padding: 0; height: 22px; background: #202020; color: #ddd; text-align: center }
.wp-check { min-height: 16px; gap: 4px }
.wp-card .wp-check[data-resets=true] { padding-top: 6px }
/* Let the tallest hint size the footer before hover, even when dates wrap. */
.wp-preview { display: grid; align-items: center; min-width: 0 }
.wp-preview > span { grid-area: 1 / 1 }
.wp-preview > [aria-hidden=true] { visibility: hidden }
.wp-card .wp-check strong { display: block; font-size: 11px; line-height: 15px }
.wp-check button { display: grid; place-items: center; background: transparent; padding: 5px; margin: -4px; color: #aaa9ae }
.wp-confirm { display: flex; flex-direction: column; justify-content: space-between; min-height: 200px; gap: 14px; font: 11px/15px Inter, system-ui, sans-serif; color: #aaa9ae; overflow-wrap: anywhere }
.wp-confirm strong { display: block; font-size: 14px; line-height: 18px; margin-bottom: 5px }
.wp-confirm p { color: #ddd; margin: 0; font-size: 12px; line-height: 17px }
.wp-confirm footer { justify-content: flex-end }
.wp-confirm button { color: #ddd; background: transparent; font-size: 12px; padding: 6px 12px }
.wp-confirm button:last-child { background: #ab9ff2; color: #141414 }
.wp-confirm button:last-child:not(:disabled):hover { background: #c9bfff }
.wp-sources { border-top: 1px solid #333; padding-top: 12px }
.wp-sources p { margin: 6px 0; color: #aaa9ae; font: 11px/15px Inter, system-ui, sans-serif }
.wp-source { display: flex; justify-content: space-between; gap: 10px; padding: 5px 0 }
.wp-source > span:first-child { overflow-wrap: anywhere }
.wp-source > span:last-child { white-space: nowrap; color: #c9bfff }
.wp-sources summary { cursor: pointer; display: flex; align-items: center; gap: 5px; color: #eee }
.wp-sources summary::before { content: "›"; color: #ab9ff2; font-size: 15px }
.wp-sources details[open] > summary::before { transform: rotate(90deg) }
.wp-sources summary .wp-source { flex: 1; min-width: 0 }
.wp-sources details > .wp-source { margin-left: 12px; padding-left: 8px; border-left: 1px solid #414048 }
.wp-sources summary:hover { background: #282828 }
.wp-row { justify-content: space-between; gap: 10px }
.wp-limit .wp-row span:first-child { overflow-wrap: anywhere }
.wp-limit .wp-row span:last-child { flex-shrink: 0; max-width: 70% }
.wp-row span:first-child, .wp-card footer { font-family: Inter, system-ui, sans-serif; color: #aaa9ae }
.wp-row span:last-child { overflow-wrap: anywhere; text-align: right }
.wp-card > .wp-row:first-child span:first-child { font-size: 12px; color: #f3f3f3 }
.wp-card [data-pressure] .wp-row span:first-child { text-transform: uppercase; letter-spacing: .065em; font-size: 9.5px }
.wp-card .wp-meter { width: 100%; margin: 6px 0 }
.wp-card footer { padding-top: 10px; border-top: 1px solid #282828 }
@container pulse (width < 800px) {
  .wp-strip { margin: 0 10px; padding: 0 12px; gap: 20px }
  .wp-reading + .wp-reading { margin-left: 10px }
}
@container pulse (width < 720px) {
  .wp-unit { display: none }
  .wp-strip { margin: 0 4px; padding: 0 10px; gap: 15px }
  .wp-count, .wp-value .wp-muted { display: none }
}
@container pulse (width < 560px) {
  .wp-window + .wp-meter, .wp-cost { display: none }
}
@container pulse (width < 440px) {
  .wp-value .wp-meter { display: none }
  .wp-strip { gap: 9px; margin: 0; padding: 0 6px }
  .wp-reading { gap: 3px }
}
@container pulse (width < 340px) {
  .wp-reading + .wp-reading { display: none }
  .wp-label { font-size: 9px; letter-spacing: 0 }
}
.wkng-pulse .wp-strip { padding-right: 24px }
@container pulse (width < 720px) { .wp-toggle { right: 4px } }
@container pulse (width < 440px) { .wp-toggle { right: 0 } }
`;
