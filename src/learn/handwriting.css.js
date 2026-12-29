/**
 * handwriting.css.js — the handwriting board's styles (src/learn/hanzi-write-board.js),
 * injected once per document by the screen that shows the board («Descomponer una
 * palabra»). Class names keep the historical `hanzi-dia-` prefix the board's SVGs
 * use.
 */
const CSS = `
.hanzi-dia h2, .hanzi-dia h3, .hanzi-dia p { margin: 0; }
.hanzi-dia-controls { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
.hanzi-dia-controls label, .hanzi-dia label { font-weight: 600; }
.hanzi-dia-intro { display: flex; align-items: center; flex-wrap: wrap; gap: .75rem; justify-content: space-between; }
.hanzi-dia-info { display: flex; align-items: center; gap: .75rem; }
.hanzi-dia-info .hz-cell { flex: none; }
.hanzi-dia-board.hz-cell { --cs: min(100%, 20rem); box-sizing: border-box; height: auto; aspect-ratio: 1; margin-inline: auto; border: 1px solid var(--edge); }
.hanzi-dia-board.hz-cell::before { mask-size: 100% 100%; }
.hanzi-dia-board > svg, .hanzi-dia-board > canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.hanzi-dia-board > svg { pointer-events: none; }
.hanzi-dia-board > canvas { touch-action: none; user-select: none; color: var(--ink); cursor: crosshair; }
.hanzi-dia-board > canvas:focus-visible { outline: 3px solid currentColor; outline-offset: 2px; }
.hanzi-dia-accepted { fill: var(--ink); }
.hanzi-dia-next { fill: var(--edge); }
.hanzi-dia-arrow { fill: var(--ink); stroke: var(--ink); stroke-width: 7; }
.hanzi-dia-animation .stroke-pen { fill: none; stroke: var(--ink); stroke-width: 28; stroke-linecap: round; stroke-linejoin: round; }
.hanzi-dia-status { min-block-size: 1.5em; font-weight: 600; }
.hanzi-dia-examples ul { margin-block: .25rem 0; padding-inline-start: 1.25rem; }
.hanzi-dia [aria-disabled="true"] { opacity: .7; cursor: default; }
`;

export function ensureHandwritingStyles(doc) {
  const id = 'handwriting-styles';
  if (doc.getElementById(id)) return;
  const style = doc.createElement('style');
  style.id = id;
  style.textContent = CSS;
  doc.head.append(style);
}
