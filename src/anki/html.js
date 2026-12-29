/**
 * html.js — turn an Anki note field (HTML) into readable text plus media refs.
 *
 * Anki stores every field as HTML, with sounds as `[sound:name.mp3]` and images
 * as `<img src="name.jpg">`. `stripAnki` is pure and DOM-free, so both the
 * browser and the Node tests can use it:
 *
 *   stripAnki('<b>你</b>好<br>[sound:a.mp3]<img src="b.png">')
 *     -> { text: '你好', sounds: ['a.mp3'], images: ['b.png'] }
 *
 * Bold/italic text is kept as plain text (no markup), `<br>` and block tags
 * become spaces, entities are decoded, whitespace is collapsed.
 */

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '\u00ad',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', times: '×', divide: '÷', middot: '·', deg: '°', copy: '©', reg: '®',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü',
  iexcl: '¡', iquest: '¿', szlig: 'ß', agrave: 'à', egrave: 'è', ccedil: 'ç',
};

/** Decode the named and numeric HTML entities Anki fields commonly contain. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const BLOCK = /<\s*\/?\s*(br|div|p|li|tr|h[1-6]|ul|ol|table)\b[^>]*>/gi;

/**
 * Clean one Anki field. Returns `{ text, sounds, images }`:
 * `text` has no markup, `sounds` are `[sound:x]` names, `images` are `<img src>`.
 */
export function stripAnki(html) {
  const sounds = [];
  const images = [];
  let body = String(html ?? '');
  body = body.replace(/\[sound:([^\]]+)\]/gi, (_, name) => {
    sounds.push(name.trim());
    return ' ';
  });
  body = body.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (src) images.push((src[1] ?? src[2] ?? src[3]).trim());
    return ' ';
  });
  body = body.replace(BLOCK, ' ');
  body = body.replace(/<[^>]*>/g, '');
  body = decodeEntities(body);
  body = body.replace(/\s+/g, ' ').trim();
  return { text: body, sounds, images };
}
