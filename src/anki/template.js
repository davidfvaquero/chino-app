/**
 * template.js — render an Anki card template to safe HTML. Pure: no DOM, no
 * storage, no network, so Node tests render exactly what the browser shows.
 *
 * Supported syntax (Anki's, minus the parts that run code):
 *   {{Field}} {{text:Field}} {{furigana:Field}} {{kana:Field}} {{kanji:Field}}
 *   {{{Field}}}            — same as {{Field}}: the field is HTML, inserted as is
 *   {{FrontSide}}          — the rendered front, on the back template
 *   {{#Field}}…{{/Field}}  — only when the field has text
 *   {{^Field}}…{{/Field}}  — only when the field is empty
 *   {{type:Field}}         — text box for a typed answer (compare with compareTyped)
 *   {{hint:Field}}         — <details> hint built from the field's <div class=hint>
 *   {{Tags}} {{Deck}} {{Card}}
 *   {{cloze:Field}}        — {{c1::text::hint}} holes: active one shows [...] on
 *                            the front and the text on the back; other holes stay
 *                            as text (Anki's behaviour)
 *   [sound:x.mp3]          — a play button (the caller plays it)
 *   <img src="x.jpg">      — kept as a media reference, never as a remote URL
 *
 * SECURITY: the output is sanitised with an allow-list of tags and attributes.
 * <script>, <style>, <iframe>, <object>, <embed>, <form>, event handlers
 * (onclick, onerror…), style attributes and javascript:/http(s) URLs are
 * dropped, so an imported deck cannot run code or fetch anything remote. The
 * deck's own JavaScript is never executed — it is not even parsed. What a
 * template can do is lay out text, tables, images and sounds that live in the
 * local media store.
 *
 * Exports:
 *   renderNote({ model, note, card, side, frontSide, mediaUrl, hintLabel,
 *                typePlaceholder }) -> { html, sounds, typeFields, answers }
 *   renderTemplate(template, ctx) -> { html, sounds, typeFields }
 *   sanitizeHtml(html) / sanitizeCss(css) / plainText(html) / decodeEntities
 *   compareTyped(input, expected) -> { match, close }
 *   clozeIndexes(fields) -> number[]   (1-based cloze numbers present)
 *   extractMedia(html) -> string[]     (data-media names)
 */
import { decodeEntities } from './html.js';

export { decodeEntities };

const MAX_CONDITIONAL_PASSES = 60;

/** Strip markup, sounds and images, decode entities, collapse whitespace. */
export function plainText(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/\[sound:[^\]]*\]/gi, ' ')
      .replace(/<\s*(br|div|p|li|tr|h[1-6])\b[^>]*>/gi, ' ')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
}

/** 1-based cloze numbers found in any of the given field values. */
export function clozeIndexes(values) {
  const found = new Set();
  for (const value of Array.isArray(values) ? values : [values]) {
    for (const match of String(value ?? '').matchAll(/\{\{c(\d+)::/g)) found.add(Number(match[1]));
  }
  return [...found].filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
}

/** Media names referenced by a rendered side (images and sounds). */
export function extractMedia(html) {
  const names = new Set();
  for (const match of String(html ?? '').matchAll(/data-media="([^"]*)"/g)) names.add(decodeEntities(match[1]));
  for (const match of String(html ?? '').matchAll(/data-sound="([^"]*)"/g)) names.add(decodeEntities(match[1]));
  return [...names];
}

// ------------------------------------------------------------------ sanitizer

/** Tags a card may use. Anything else is unwrapped (text kept, tag dropped). */
const ALLOWED_TAGS = new Set([
  'a', 'b', 'big', 'blockquote', 'br', 'button', 'center', 'cite', 'code', 'dd', 'details', 'div', 'dl', 'dt',
  'em', 'hr', 'i', 'img', 'input', 'kbd', 'li', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong',
  'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]);
/** Tags dropped together with their content. */
const DROP_WITH_CONTENT = ['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'form', 'video', 'audio', 'svg', 'math'];
/** Attributes kept when a tag allows them. */
const GLOBAL_ATTRS = new Set(['class', 'lang', 'dir', 'title', 'aria-label', 'data-media', 'data-sound', 'data-field', 'data-anki']);
const TAG_ATTRS = {
  img: ['alt', 'width', 'height', 'src'],
  button: ['type'],
  input: ['type', 'placeholder', 'inputmode', 'autocomplete', 'autocapitalize', 'autocorrect', 'spellcheck', 'aria-label', 'value', 'maxlength'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan'],
  a: ['href'],
  details: ['open'],
};

const escapeAttr = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const isSafeUrl = (value) => {
  const cleaned = String(value).trim().replace(/[\u0000-\u001f\u007f\s]/g, '').toLowerCase();
  return !/^(javascript|vbscript|data:text\/html|file):/.test(cleaned);
};
/** Only local media URLs are allowed on an <img>: blob: from the media store. */
const isLocalMediaUrl = (value) => /^(blob:|data:image\/)/i.test(String(value).trim());

function parseAttrs(source) {
  const attrs = [];
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>`]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    attrs.push({ name: match[1].toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? '' });
  }
  return attrs;
}

function cleanTag(raw, closing) {
  const nameMatch = /^<\s*\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw);
  if (!nameMatch) return '';
  const name = nameMatch[1].toLowerCase();
  if (!ALLOWED_TAGS.has(name)) return '';
  if (closing) return `</${name}>`;

  const body = raw.slice(nameMatch[0].length).replace(/\/?>$/, '');
  const allowed = new Set([...(TAG_ATTRS[name] ?? []), ...GLOBAL_ATTRS]);
  const kept = [];
  for (const { name: attr, value } of parseAttrs(body)) {
    if (!allowed.has(attr)) continue; // drops every on* handler, style, etc.
    // A deck may only link inside its own card: fragments. Resolving a path
    // (absolute, relative or protocol-relative) can land on another origin.
    if (attr === 'href' && !/^#[A-Za-z0-9_.:\-]*$/.test(value.trim())) continue;
    if (attr === 'src' && !isLocalMediaUrl(value)) continue;
    if (attr === 'type' && name === 'input' && value.toLowerCase() !== 'text') continue;
    kept.push(`${attr}="${escapeAttr(value)}"`);
  }
  return `<${name}${kept.length ? ` ${kept.join(' ')}` : ''}>`;
}

/**
 * Allow-list sanitiser. Removes dangerous elements with their content, drops
 * unknown tags (keeping text) and every attribute not explicitly allowed.
 */
export function sanitizeHtml(html) {
  let out = String(html ?? '');
  // 1. Remove comments and the elements that must not survive at all.
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  for (const tag of DROP_WITH_CONTENT) {
    out = out.replace(new RegExp(`<\\s*${tag}\\b[^>]*>[\\s\\S]*?<\\s*/\\s*${tag}\\s*>`, 'gi'), '');
    out = out.replace(new RegExp(`<\\s*/?\\s*${tag}\\b[^>]*>`, 'gi'), '');
  }
  // 2. Rebuild every remaining tag from the allow-list.
  out = out.replace(/<[^>]*>/g, (raw) => cleanTag(raw, /^<\s*\//.test(raw)));
  // 3. `javascript:` left as plain text is harmless, but strip the obvious form.
  return out.replace(/javascript\s*:/gi, '');
}

/** Sanitise a deck's CSS: no imports, no remote URLs, no expression(). */
export function sanitizeCss(css) {
  return String(css ?? '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\(/gi, '(')
    .replace(/url\(\s*['"]?(?!(data:|blob:))[^)]*\)/gi, 'none')
    .replace(/javascript\s*:/gi, '');
}

// ------------------------------------------------------------- media rewriting

const SOUND_RE = /\[sound:([^\]\n]+)\]/gi;

function rewriteMedia(html, { mediaUrl, sounds }) {
  let out = String(html ?? '').replace(SOUND_RE, (_whole, rawName) => {
    const name = rawName.trim();
    if (!name) return '';
    sounds.add(name);
    return `<button type="button" class="anki-sound" data-sound="${escapeAttr(name)}" aria-label="${escapeAttr(name)}">▶</button>`;
  });
  out = out.replace(/<img\b([^>]*)>/gi, (whole, attrsRaw) => {
    const attrs = parseAttrs(attrsRaw);
    const src = attrs.find((attr) => attr.name === 'src')?.value ?? '';
    const altRaw = attrs.find((attr) => attr.name === 'alt')?.value ?? '';
    if (!src) return whole; // nothing to resolve
    // Remote or inline images are never loaded: the deck's own files are local.
    if (/^(https?:|\/\/|javascript:|data:)/i.test(src.trim())) {
      return `<span class="anki-media-missing" title="${escapeAttr(src)}">🖼</span>`;
    }
    const name = src.trim();
    const url = typeof mediaUrl === 'function' ? mediaUrl(name) : null;
    const alt = escapeAttr(altRaw || name);
    if (url) return `<img class="anki-img" data-media="${escapeAttr(name)}" src="${escapeAttr(url)}" alt="${alt}">`;
    return `<img class="anki-img anki-media-missing" data-media="${escapeAttr(name)}" alt="${alt}">`;
  });
  return out;
}

// --------------------------------------------------------------- conditionals

function valueOf(name, ctx) {
  const key = String(name).trim();
  if (key === 'FrontSide') return ctx.frontSide ?? '';
  if (key === 'Tags') return (ctx.tags ?? []).join(' ');
  if (key === 'Deck') return ctx.deckName ?? '';
  if (key === 'Card') return ctx.cardName ?? '';
  return ctx.fields?.[key] ?? '';
}

const isTruthy = (value) => plainText(value) !== '';

/** Expands {{#X}}…{{/X}} and {{^X}}…{{/X}}, honouring nesting of the same name. */
function expandConditionals(template, ctx, passes = 0) {
  if (passes > MAX_CONDITIONAL_PASSES) return template;
  const open = /\{\{([#^])\s*([^{}]+?)\s*\}\}/.exec(template);
  if (!open) return template;
  const name = open[2].trim();
  const start = open.index;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const markRe = new RegExp(`\\{\\{\\s*([#^/]?)\\s*${escaped}\\s*\\}\\}`, 'g');
  markRe.lastIndex = start + open[0].length;
  let depth = 1;
  let match;
  while ((match = markRe.exec(template))) {
    if (match[1] === '#') depth += 1;
    else if (match[1] === '/') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (!match) return template; // unclosed: leave it for the field pass
  const inner = template.slice(start + open[0].length, match.index);
  const show = open[1] === '#' ? isTruthy(valueOf(name, ctx)) : !isTruthy(valueOf(name, ctx));
  const next = template.slice(0, start) + (show ? inner : '') + template.slice(match.index + match[0].length);
  return expandConditionals(next, ctx, passes + 1);
}

// ------------------------------------------------------------------- cloze

function renderCloze(text, ordinal, reveal) {
  return String(text ?? '').replace(
    /\{\{c(\d+)::([\s\S]*?)(?:::(.*?))?\}\}/g,
    (_whole, number, body) => {
      const active = Number(number) === Number(ordinal);
      if (!active) return body;
      return `<span class="cloze">${reveal ? body : '[...]'}</span>`;
    },
  );
}

/** A {{hint:X}} is a <details> built from the field's hint divs, no script. */
function renderHint(fieldName, ctx) {
  const raw = String(valueOf(fieldName, ctx) ?? '');
  const hints = [...raw.matchAll(/<div[^>]*class=["'][^"']*hint[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi)].map((m) => m[1]);
  const body = hints.length ? hints.join(' ') : '';
  const label = escapeAttr(ctx.hintLabel ?? 'Show hint');
  return `<details class="anki-hint"><summary>${label}</summary>${body}</details>`;
}

function renderTyping(fieldName, ctx) {
  const field = escapeAttr(fieldName);
  const placeholder = escapeAttr(ctx.typePlaceholder ?? '');
  ctx.typeFields?.add(fieldName);
  return `<input type="text" class="anki-type" data-field="${field}" placeholder="${placeholder}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="${field}">`;
}

const FILTERS = new Set(['text', 'furigana', 'kana', 'kanji', 'cloze', 'type', 'hint']);

/**
 * One template string with contexts: `{ fields, tags, deckName, cardName,
 * frontSide, clozeOrd, reveal, mediaUrl, hintLabel, typePlaceholder }`.
 * Returns `{ html, sounds, typeFields }` (html sanitised).
 */
export function renderTemplate(template, ctx = {}) {
  const sounds = new Set();
  const typeFields = new Set();
  const local = { ...ctx, typeFields, hintLabel: ctx.hintLabel, typePlaceholder: ctx.typePlaceholder };
  let out = expandConditionals(String(template ?? ''), local);

  out = out.replace(/\{\{\{([^{}]+)\}\}\}|\{\{([^{}]+)\}\}/g, (whole, triple, normal) => {
    const raw = (triple ?? normal ?? '').trim();
    const match = /^([a-zA-Z]+)\s*:\s*(.*)$/.exec(raw);
    let filter = '';
    let name = raw;
    if (match && FILTERS.has(match[1].toLowerCase())) {
      filter = match[1].toLowerCase();
      name = match[2].trim();
    }
    if (!name) return '';
    if (filter === 'cloze') {
      const value = valueOf(name, local);
      return renderCloze(value, ctx.clozeOrd ?? 1, Boolean(ctx.reveal));
    }
    if (filter === 'type') return renderTyping(name, local);
    if (filter === 'hint') return renderHint(name, local);
    const value = String(valueOf(name, local) ?? '');
    return filter === 'text' ? plainText(value) : value;
  });

  out = rewriteMedia(out, { mediaUrl: ctx.mediaUrl, sounds });
  return { html: sanitizeHtml(out), sounds: [...sounds].filter(Boolean), typeFields: [...typeFields] };
}

/**
 * Renders one side of one card. `model.tmpls[ord]` carries qfmt/afmt.
 * Cloze models (type 1) get `clozeOrd` = card.ord + 1 and reveal on the back.
 */
export function renderNote({ model, note, card: cardInfo = {}, side = 'front', mediaUrl, hintLabel, typePlaceholder } = {}) {
  const fields = {};
  const names = (model?.flds ?? []).slice().sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0)).map((f) => f.name);
  (Array.isArray(note?.flds) ? note.flds : []).forEach((value, index) => {
    const name = names[index];
    if (name) fields[name] = String(value ?? '');
  });
  const template = (model?.tmpls ?? [])[cardInfo.ord ?? 0] ?? (model?.tmpls ?? [])[0] ?? { qfmt: '', afmt: '' };
  const isCloze = Number(model?.type) === 1;
  const base = {
    fields,
    tags: note?.tags ?? [],
    deckName: note?.deckName ?? '',
    cardName: template.name ?? '',
    mediaUrl,
    hintLabel,
    typePlaceholder,
  };

  if (side === 'front') {
    return renderTemplate(template.qfmt, {
      ...base,
      clozeOrd: isCloze ? Number(cardInfo.ord ?? 0) + 1 : 1,
      reveal: false,
    });
  }
  // The back renders its own template and may include the front with
  // {{FrontSide}}.
  const front = renderTemplate(template.qfmt, {
    ...base,
    clozeOrd: isCloze ? Number(cardInfo.ord ?? 0) + 1 : 1,
    reveal: false,
  });
  return renderTemplate(template.afmt, {
    ...base,
    frontSide: front.html,
    clozeOrd: isCloze ? Number(cardInfo.ord ?? 0) + 1 : 1,
    reveal: true,
  });
}

/** Anki's typed-answer check: case, spacing and markup do not matter. */
export function compareTyped(input, expected) {
  const norm = (value) =>
    plainText(value)
      .normalize('NFC')
      .toLowerCase()
      .replace(/[\s\u00a0]+/g, ' ')
      .trim();
  const want = norm(expected);
  const got = norm(input);
  return { match: want !== '' && got === want, expected: want };
}
