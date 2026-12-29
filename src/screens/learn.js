/**
 * Learn hub. `#/learn` shows a menu of the areas; `#/learn/<area>` (and
 * `#/learn/<area>/<rest>`) hands off to that area's module.
 *
 * Contract for every src/learn/*.js module — same shape as a screen:
 *   export const titleKey = '...'            // i18n key, used as its menu label
 *   export function render(container, ctx)   // may return a cleanup function
 * `ctx` is the router context ({ route, navigate }); `route.segments` holds
 * everything after `learn/`, so an area can read its own sub-route.
 *
 * Menu cards: the first <span> is the title (`hubs.learn.<area>` when the
 * locale shard defines one, otherwise the module's own `titleKey`) and the
 * optional second <span class="muted"> is the one-line description
 * `hubs.learn.descriptions.<area>`. Both shards live in
 * src/locales/{en,es}.d/hubs.json.
 */
import { t, has } from '../i18n.js';
import { h, reset } from '../dom.js';

export const titleKey = 'screens.learn.title';

const HUB = 'learn';
const AREAS = [
  'session',
  'lessons',
  'tones',
  'tone-pairs',
  'pinyin-chart',
  'strokes',
  'palabra',
  'sentences',
  'dialogues',
  'themes',
  'dictation',
  'games',
  'radicals',
  'hardwords',
  'grammar',
  'plan',
  'exam',
  'typing',
  'hsk-lists',
];

const load = (area) => import(`../learn/${area}.js`);

/**
 * Retired routes (REVIEW-app-chino §2.4/§2.5): there is one guided path now
 * (the Home lesson path), so `#/learn/plan` opens Home; dialogues live inside
 * Leer as the "Diálogos" filter, so the old dialogue URLs forward there.
 */
export const REDIRECTS = {
  plan: () => 'home',
  // «Hanzi del día» is gone: the route now opens «Descomponer una palabra».
  'hanzi-del-dia': () => 'learn/palabra',
  dialogues: (ctx) => {
    const id = ctx?.route?.segments?.[1];
    const level = ctx?.route?.params?.level;
    const query = level ? `?level=${encodeURIComponent(level)}` : '';
    return id ? `read/dialogue/${encodeURIComponent(id)}${query}` : `read?kind=dialogues${level ? `&level=${encodeURIComponent(level)}` : ''}`;
  },
};

/** Menu blocks, in reading order. Only the visible cards live here; retired
 *  routes (REDIRECTS) stay in AREAS so the hub still accepts and redirects them.
 *  P2-1: kept to <= 4 tiles per block (chunking), so "Practice" is split.
 *  `start` runs 5: tone-pairs sits right after tones, its natural contrast. */
const GROUPS = [
  { key: 'start', areas: ['lessons', 'tones', 'tone-pairs', 'pinyin-chart', 'strokes'] },
  { key: 'practice', areas: ['palabra', 'sentences', 'themes', 'dictation'] },
  { key: 'more', areas: ['games', 'hardwords', 'typing', 'hsk-lists'] },
  { key: 'deepen', areas: ['radicals', 'grammar', 'exam'] },
];

/** The menu itself, for tests: routes the hub accepts and the blocks it paints. */
export const MENU = { areas: AREAS, groups: GROUPS };

/** Hanzi emblem per area (styles.css owns the old ones; the new areas get
 *  theirs here because that file is frozen). One line per area. */
const EMBLEMS = { plan: '计', exam: '考', typing: '打', dialogues: '话', 'hsk-lists': '词' };
let emblemsAdded = false;
function addEmblems() {
  if (emblemsAdded || typeof document === 'undefined') return;
  emblemsAdded = true;
  const style = document.createElement('style');
  style.textContent = Object.entries(EMBLEMS)
    .map(([area, ch]) => `.menu > [data-area="${area}"].card.field::before { content: "${ch}" / ""; }`)
    .join('\n');
  document.head.append(style);
}

/** Menu label: `hubs.<HUB>.<area>` when the active locale defines it. */
const labelKey = (area, module) => (has(`hubs.${HUB}.${area}`) ? `hubs.${HUB}.${area}` : module.titleKey);

/** One-line menu description (only rendered when the locale defines it). */
const descriptionKey = (area) => `hubs.${HUB}.descriptions.${area}`;

export async function render(container, ctx) {
  const area = ctx?.route?.segments?.[0];
  if (REDIRECTS[area]) {
    const target = REDIRECTS[area](ctx);
    if (typeof ctx?.navigate === 'function') ctx.navigate(target, { replace: true });
    else location.replace(`#/${target}`);
    return;
  }
  if (area === 'hanzi-del-dia') return (await load(area)).render(container, ctx);
  if (area === 'placement') return (await load(area)).render(container, ctx);
  if (area === 'tone-trainer') return (await load(area)).render(container, ctx);
  if (AREAS.includes(area)) return (await load(area)).render(container, ctx);

  const modules = await Promise.all(AREAS.map((name) => load(name)));
  const byArea = new Map(AREAS.map((name, index) => [name, modules[index]]));
  addEmblems();
  reset(container);
  container.append(
    h('button', { type: 'button', class: 'btn block', 'data-area': 'placement', text: t('placement.title'), onclick: () => ctx.navigate('learn/placement') }),
    ...GROUPS.map((group) =>
      h(
        'section',
        { class: 'menu-group', 'aria-labelledby': `learn-group-${group.key}` },
        h('h2', { class: 'menu-group-title', id: `learn-group-${group.key}`, text: t(`hubs.${HUB}.groups.${group.key}`) }),
        group.key === 'start'
          ? h('button', {
            type: 'button',
            class: 'btn primary block',
            'data-area': 'tone-trainer',
            text: t('toneTrainer.title'),
            onclick: () => ctx.navigate('learn/tone-trainer'),
          })
          : null,
        h(
          'div',
          { class: 'menu' },
          ...group.areas.map((name) => {
            const module = byArea.get(name);
            const description = descriptionKey(name);
            return h(
              'button',
              {
                type: 'button',
                class: 'card field',
                'data-area': name,
                onclick: () => ctx.navigate(`learn/${name}`),
              },
              h('span', { text: t(labelKey(name, module)) }),
              has(description) ? h('span', { class: 'muted', text: t(description) }) : null,
            );
          }),
        ),
      ),
    ),
  );
  container.focus({ preventScroll: true });
}
