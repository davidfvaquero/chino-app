/**
 * Anki screen — #/extras/anki.
 *
 * Sections:
 *   1. Import a package (.apkg / .colpkg): file picker read in slices, preview
 *      (decks tree, states, note types with fields/templates, warnings, FSRS,
 *      optional field mapping to app word cards), progress bar and cancel.
 *   2. My Anki collections: imported date, cards, media space, undo, update
 *      from a new package, persistent storage and space warning.
 *   3. Export to .apkg (legacy collection.anki2 + media, keeps planning,
 *      history and original note types).
 *   4. The classic TSV export/import sections and the beginner note.
 *
 * Logic lives in src/anki/*.js; this file is UI only. The Anki engine (and its
 * vendored SQLite / zstd) is imported dynamically on file read / export, so
 * other screens never download it. Every string via t('anki.*').
 */
import { t, getLocale } from '../i18n.js';
import { h, reset } from '../dom.js';
import { getSettings } from '../settings.js';
import {
  loadCards,
  sourcesOf,
  exportCards,
  exportFilename,
  parseAnkiTsv,
  previewImport,
  importCards,
  undoImport,
} from '../anki.js';
import { persist as persistMedia } from '../anki/media-store.js';
import { createOperationQueue } from '../anki/operation.js';

export const titleKey = 'anki.title';

const STYLE_ID = 'anki-style';
const CSS = `
.anki-filter-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin: 0.5rem 0; }
.anki-filter-row select { min-height: 44px; padding: 0 0.5rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: var(--ink); font: inherit; }
.anki-count, .anki-hint { margin: 0.25rem 0; font-size: 0.875rem; color: var(--ink-soft); }
.anki-preview { margin-top: 0.75rem; padding: 0.75rem; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--surface); }
.anki-preview p { margin: 0 0 0.5rem; }
.anki-preview h3 { margin: 0.75rem 0 0.25rem; font-size: 1rem; }
.anki-preview ul { margin: 0.25rem 0; padding-left: 1.25rem; }
.anki-status { min-height: 1.25rem; margin: 0.5rem 0 0; font-size: 0.875rem; color: var(--ink-soft); }
.anki-status.error { color: var(--danger); }
.anki-status.warn { color: var(--warning, var(--danger)); }
.anki-progress { margin: 0.5rem 0; display: grid; gap: 0.25rem; }
.anki-progress[hidden] { display: none; }
.anki-deck-tree { list-style: none; margin: 0; padding-left: 0; }
.anki-deck-tree ul { list-style: none; margin: 0; padding-left: 1.25rem; }
.anki-deck-tree label { display: flex; align-items: center; gap: 0.5rem; min-height: 44px; cursor: pointer; }
.anki-deck-tree input[type="checkbox"], .anki-mode input[type="radio"] { width: 20px; height: 20px; accent-color: var(--accent); }
.anki-deck-meta { color: var(--ink-soft); font-size: 0.8125rem; }
.anki-model { margin: 0.5rem 0; padding: 0.5rem 0; border-top: 1px solid var(--line); }
.anki-model:first-child { border-top: 0; }
.anki-mode { display: grid; gap: 0.25rem; margin: 0.25rem 0; }
.anki-mode label { display: flex; align-items: center; gap: 0.5rem; min-height: 44px; cursor: pointer; }
.anki-map-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: 0.5rem; margin: 0.5rem 0; }
.anki-map-grid label { display: grid; gap: 0.25rem; font-size: 0.875rem; }
.anki-map-grid select { min-height: 44px; padding: 0 0.5rem; border: 1.5px solid var(--edge); border-radius: var(--r-md); background: var(--surface); color: var(--ink); font: inherit; }
.anki-template-preview { margin: 0.25rem 0; font-size: 0.8125rem; }
.anki-template-preview pre { margin: 0.25rem 0 0; padding: 0.5rem; background: var(--inset); border-radius: var(--r-sm); overflow-x: auto; font-size: 0.75rem; max-height: 8rem; }
.anki-warnings { margin: 0.5rem 0; padding: 0.5rem; border-left: 3px solid var(--warning, var(--danger)); background: var(--inset); border-radius: var(--r-sm); }
.anki-collection { display: grid; gap: 0.5rem; padding: 0.75rem 0; border-top: 1px solid var(--line); }
.anki-collection:first-child { border-top: 0; }
.anki-collection h3 { margin: 0; font-size: 1rem; }
.anki-collection p { margin: 0; font-size: 0.875rem; color: var(--ink-soft); }
.anki-collection .btn-row { margin-top: 0.25rem; }
.anki-help ol { margin: 0; padding-left: 1.25rem; line-height: 1.6; }
.anki-help li { margin-bottom: 0.5rem; }
`;

function ensureStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
}

/** Browser download of a text file via Blob (no library). */
function downloadFile(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Browser download of binary bytes (the .apkg export). */
function downloadBytes(bytes, name, type = 'application/zip') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function formatBytes(bytes) {
  const value = Number(bytes ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '0 KB';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDate(ts) {
  try {
    return new Date(Number(ts)).toLocaleDateString(getLocale?.() ?? 'es', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return new Date(Number(ts)).toISOString().slice(0, 10);
  }
}

export function render(container) {
  ensureStyles(document);
  reset(container);

  // ---------------------------------------------------------------- status
  const sourceSelect = h('select', { class: 'anki-source', 'aria-label': t('anki.export.filter') });
  const countEl = h('p', { class: 'anki-count' });
  const exportBtn = h('button', {
    type: 'button',
    class: 'btn primary anki-export',
    text: t('anki.export.button'),
    onclick: doExport,
  });
  const statusEl = h('p', { class: 'anki-status', role: 'status', 'aria-live': 'polite' });
  const previewEl = h('div', { class: 'anki-preview-area' });

  const fileInput = h('input', {
    type: 'file',
    class: 'anki-file',
    accept: '.txt,.tsv,text/plain,text/tab-separated-values',
    hidden: true,
    onchange: (event) => onFile(event.target.files?.[0]),
  });

  let parsed = null;
  /** File read + preview + target: one immutable operation per preview. */
  const operations = createOperationQueue();
  let mappingControls = [];
  let updateTarget = null;
  let busy = false;
  let cancelFlag = false;
  let cancelRequested = false;

  function setStatus(kind, message) {
    statusEl.className = kind ? `anki-status ${kind}` : 'anki-status';
    statusEl.textContent = message ?? '';
  }

  // ----------------------------------------------------- package UI elements
  const packageStatus = h('p', { class: 'anki-status', role: 'status', 'aria-live': 'polite' });
  const packagePreview = h('div', { class: 'anki-preview-area' });
  // The bar takes its accessible name from the progress text next to it.
  const progressLabel = h('span', { class: 'anki-hint', id: 'anki-progress-label' });
  const progressBar = h('div', {
    class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100',
    'aria-labelledby': 'anki-progress-label',
  });
  const progressFill = h('span');
  progressBar.append(progressFill);
  const cancelButton = h('button', {
    type: 'button',
    class: 'btn secondary anki-package-cancel',
    text: t('anki.package.cancel'),
    hidden: true,
    onclick: () => {
      cancelFlag = true;
      cancelRequested = true;
      packageStatus.className = 'anki-status';
      packageStatus.textContent = t('anki.package.cancelling');
    },
  });
  const progressBox = h('div', { class: 'anki-progress', hidden: true }, progressBar, progressLabel, cancelButton);

  const packageInput = h('input', {
    type: 'file',
    class: 'anki-package-file',
    accept: '.apkg,.colpkg,application/zip,application/octet-stream',
    hidden: true,
    onchange: (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      onPackage(file);
    },
  });

  function setPackageStatus(kind, message) {
    packageStatus.className = kind ? `anki-status ${kind}` : 'anki-status';
    packageStatus.textContent = message ?? '';
  }

  /** Shows/hides the progress bar. `value` null -> indeterminate. */
  function showProgress(visible, value = null, label = '') {
    progressBox.hidden = !visible;
    progressLabel.textContent = label;
    if (!visible) return;
    if (value === null) {
      progressBar.removeAttribute('aria-valuenow');
      progressFill.style.width = '100%';
      progressBar.style.opacity = '0.5';
    } else {
      const pct = Math.max(0, Math.min(100, Math.round(value)));
      progressBar.setAttribute('aria-valuenow', String(pct));
      progressFill.style.width = `${pct}%`;
      progressBar.style.opacity = '1';
    }
  }

  function setBusy(value) {
    busy = value;
    cancelButton.hidden = !value;
    cancelButton.disabled = false;
    if (value) cancelFlag = false;
  }

  function clearPreview() {
    operations.clear();
    mappingControls = [];
    packagePreview.replaceChildren();
    packageInput.value = '';
  }

  // ------------------------------------------------------- collections list
  const collectionsList = h('div', { class: 'anki-collections' });
  const spaceEl = h('p', { class: 'anki-hint anki-space' });

  /** Hidden file input used by «Actualizar desde un paquete nuevo». */
  const updateInput = h('input', {
    type: 'file',
    class: 'anki-update-file',
    accept: '.apkg,.colpkg,application/zip,application/octet-stream',
    hidden: true,
    onchange: (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file || !updateTarget) return;
      onPackage(file, updateTarget);
      updateTarget = null;
    },
  });

  async function refreshCollections() {
    try {
      const { listCollections } = await import('../anki/importer.js');
      const list = await listCollections();
      collectionsList.replaceChildren();
      const media = await import('../anki/media-store.js');
      if (!list.length) {
        collectionsList.append(h('p', { class: 'anki-hint', text: t('anki.collections.empty') }));
      }
      for (const entry of list) {
        const undoBtn = h('button', {
          type: 'button',
          class: 'btn danger anki-undo-collection',
          text: t('anki.collections.undo'),
          onclick: async () => {
            const ok = typeof window.confirm === 'function'
              ? window.confirm(t('anki.collections.undoConfirm', { count: entry.cards, name: entry.name }))
              : true;
            if (!ok) return;
            undoBtn.disabled = true;
            try {
              const { undoCollection } = await import('../anki/importer.js');
              const result = await undoCollection(entry.id);
              setPackageStatus(null, t('anki.collections.undoDone', { name: entry.name, count: result.removed, files: result.media.files }));
              media.revokeAll?.();
              await refreshCollections();
              await refresh();
            } catch (err) {
              console.error('anki: undo collection failed', err);
              setPackageStatus('error', t('anki.collections.undoError'));
              undoBtn.disabled = false;
            }
          },
        });
        const updateBtn = h('button', {
          type: 'button',
          class: 'btn secondary anki-update-collection',
          text: t('anki.collections.update'),
          onclick: () => {
            updateTarget = { id: entry.id, name: entry.name };
            setPackageStatus(null, t('anki.package.reading'));
            updateInput.click();
          },
        });
        collectionsList.append(
          h(
            'article',
            { class: 'anki-collection', dataset: { collectionId: entry.id } },
            h('h3', { text: entry.name }),
            h('p', { text: t('anki.collections.imported', { date: formatDate(entry.importedAt) }) }),
            h('p', { text: `${t('anki.collections.cards', { count: entry.cards })} · ${t('anki.collections.media', { size: formatBytes(entry.mediaBytes) })}` }),
            h('div', { class: 'btn-row' }, undoBtn, updateBtn),
          ),
        );
      }
      await updateSpace();
    } catch (err) {
      console.error('anki: collections list failed', err);
    }
  }

  async function updateSpace() {
    try {
      const estimate = await globalThis.navigator?.storage?.estimate?.();
      if (!estimate || !estimate.quota) {
        spaceEl.className = 'anki-hint anki-space';
        spaceEl.textContent = t('anki.collections.spaceUnknown');
        return;
      }
      const used = Number(estimate.usage ?? 0);
      const quota = Number(estimate.quota ?? 0);
      const ratio = quota ? used / quota : 0;
      const warn = ratio >= 0.8;
      spaceEl.className = warn ? 'anki-status warn anki-space' : 'anki-hint anki-space';
      spaceEl.textContent = warn
        ? t('anki.collections.spaceWarn', { used: formatBytes(used), quota: formatBytes(quota) })
        : t('anki.collections.space', { used: formatBytes(used), quota: formatBytes(quota) });
    } catch {
      spaceEl.textContent = '';
    }
  }

  // ------------------------------------------------------------ reading file
  async function onPackage(file, target = null) {
    if (busy || !file) return;
    // Every read gets its own token: a slower earlier preview cannot replace
    // the operation (file, target, options) of a newer one.
    const token = operations.begin();
    clearPreview();
    setPackageStatus(null, t('anki.package.reading'));
    showProgress(true, null, t('anki.package.reading'));
    setBusy(true);
    let result;
    try {
      const { readAnkiPackage } = await import('../anki/package.js');
      result = await readAnkiPackage(file, { isCancelled: () => cancelFlag });
    } catch (err) {
      console.error('anki: package read failed', err);
      setBusy(false);
      showProgress(false);
      if (operations.isCurrent(token)) setPackageStatus('error', t('anki.package.error', { code: 'read' }));
      return;
    }
    setBusy(false);
    showProgress(false);
    if (!operations.isCurrent(token)) return;
    if (!result.ok) {
      if (result.error.code === 'cancelled') {
        setPackageStatus(null, t('anki.package.cancelled'));
        return;
      }
      setPackageStatus('error', t('anki.package.error', { code: result.error.code }));
      return;
    }
    const name = target?.name ?? file.name.replace(/\.(apkg|colpkg)$/i, '');
    setPackageStatus(null);
    try {
      await renderPreview(result, { name, targetCollectionId: target?.id ?? null, token });
    } catch (err) {
      console.error('anki: preview failed', err);
      if (operations.isCurrent(token)) setPackageStatus('error', t('anki.package.failed'));
    }
  }

  // --------------------------------------------------------------- preview UI
  async function renderPreview(result, { name, targetCollectionId, token }) {
    const { previewPackage } = await import('../anki/importer.js');
    const preview = await previewPackage(result, { name, targetCollectionId });
    // A newer read started while this preview was being computed.
    if (!operations.isCurrent(token)) return;
    mappingControls = [];

    const summary = h(
      'div',
      { class: 'anki-preview anki-package-preview' },
      h('h3', { text: t('anki.package.previewTitle') }),
      h('p', { text: t('anki.package.preview', { name, notes: preview.notes, cards: preview.cards, media: preview.mediaCount }) }),
      h('p', { text: t('anki.package.states', preview.states) }),
      h('p', { text: t('anki.package.mediaSummary', { count: preview.mediaCount, size: formatBytes(preview.mediaBytes) }) }),
      preview.revlog ? h('p', { text: t('anki.package.revlogSummary', { count: preview.revlog }) }) : null,
      h('p', { text: preview.fsrs ? t('anki.package.fsrs') : t('anki.package.sm2') }),
      preview.existing
        ? h('p', { class: 'anki-hint', text: t('anki.package.existing', { count: preview.existing }) })
        : null,
    );

    // Warnings.
    const warnings = [];
    if (preview.warnings.jsTemplates.length) {
      warnings.push(t('anki.package.warningJs', { names: preview.warnings.jsTemplates.join(', ') }));
    }
    if (preview.warnings.addons) warnings.push(t('anki.package.warningAddons'));
    if (preview.warnings.unsupportedModels.length) {
      warnings.push(t('anki.package.warningUnsupported', { names: preview.warnings.unsupportedModels.join(', ') }));
    }
    const unused = preview.warnings.unusedFields.map((entry) => `${entry.model}: ${entry.field}`).join(', ');
    if (unused) warnings.push(t('anki.package.warningUnused', { names: unused }));
    if (warnings.length) {
      summary.append(
        h('div', { class: 'anki-warnings', role: 'note' },
          h('strong', { text: t('anki.package.warningTitle') }),
          h('ul', null, ...warnings.map((line) => h('li', { text: line }))),
        ),
      );
    }

    // Deck tree.
    const deckChecks = [];
    const updateCount = () => {
      const count = selectedCount();
      confirmBtn.textContent = preview.existing
        ? t('anki.package.confirmUpdate', { count: count })
        : t('anki.package.confirm', { count });
      confirmBtn.disabled = count === 0;
    };
    const renderTree = (nodes) => h(
      'ul',
      { class: 'anki-deck-tree' },
      ...nodes.map((node) => {
        const check = h('input', { type: 'checkbox', dataset: { deckId: String(node.id) } });
        check.checked = true;
        deckChecks.push({ check, node });
        const childChecks = [];
        const meta = t('anki.package.deckCount', { cards: node.cards, existing: node.existing });
        const el = h(
          'li',
          null,
          h('label', null, check, h('span', { text: node.fullName }), h('span', { class: 'anki-deck-meta', text: `· ${meta}` })),
          node.children.length ? renderTree(node.children) : null,
        );
        check.addEventListener('change', () => {
          const toggle = (list, value) => {
            for (const child of list) {
              child.check.checked = value;
              child.check.dispatchEvent(new Event('change'));
            }
          };
          if (!check.checked) toggle(childChecks, false);
          updateCount();
        });
        // Collect direct children for parent toggling.
        for (const item of deckChecks) if (node.children.includes(item.node)) childChecks.push(item);
        return el;
      }),
    );
    const selectedCount = () => {
      const ids = new Set(deckChecks.filter((item) => item.check.checked).map((item) => Number(item.node.id)));
      return preview.cardsList.filter((card) => ids.has(Number(card.anki?.deckId))).length;
    };

    summary.append(
      h('h3', { text: t('anki.package.decksTitle') }),
      renderTree(preview.decks),
      h('h3', { text: t('anki.package.modelsTitle') }),
    );

    // Note types + mapping.
    for (const model of preview.models) {
      const fieldNames = (model.fields ?? []).map((field) => field.name);
      const templateNames = (model.templates ?? []).map((template) => template.name).filter(Boolean);
      const modeName = `anki-mode-${model.id}`;
      const templateRadio = h('input', { type: 'radio', name: modeName, value: 'template' });
      templateRadio.checked = true;
      const convertRadio = h('input', { type: 'radio', name: modeName, value: 'convert' });
      const selects = {};
      const mapGrid = h('div', { class: 'anki-map-grid', hidden: true });
      const addSelect = (key, labelKey) => {
        const select = h('select', { 'aria-label': t(labelKey) });
        select.append(h('option', { value: '', text: t('anki.package.mapNone') }));
        for (const fieldName of fieldNames) select.append(h('option', { value: fieldName, text: fieldName }));
        if (model.mapping?.[key]) select.value = model.mapping[key];
        selects[key] = select;
        mapGrid.append(h('label', null, h('span', { text: t(labelKey) }), select));
      };
      addSelect('hanzi', 'anki.package.mapHanzi');
      addSelect('traditional', 'anki.package.mapTraditional');
      addSelect('pinyin', 'anki.package.mapPinyin');
      addSelect('meaning', 'anki.package.mapMeaning');
      addSelect('example', 'anki.package.mapExample');
      addSelect('audio', 'anki.package.mapAudio');
      convertRadio.addEventListener('change', () => { mapGrid.hidden = !convertRadio.checked; });
      templateRadio.addEventListener('change', () => { mapGrid.hidden = true; });
      mappingControls.push({ modelId: model.id, convert: convertRadio, template: templateRadio, selects });

      const templatesBox = h(
        'details',
        { class: 'anki-template-preview' },
        h('summary', { text: t('anki.package.templatesLabel', { names: templateNames.join(', ') || '—' }) }),
        ...(model.templates ?? []).map((template) => h(
          'div',
          null,
          h('strong', { text: t('anki.package.templateSummary', { name: template.name }) }),
          h('pre', { text: `${template.qfmt ?? ''}\n---\n${template.afmt ?? ''}` }),
        )),
      );

      summary.append(
        h(
          'div',
          { class: 'anki-model', dataset: { modelId: String(model.id) } },
          h('strong', { text: model.name }),
          h('p', { class: 'anki-hint', text: t('anki.package.fieldsLabel', { names: fieldNames.join(', ') }) }),
          templatesBox,
          h('div', { class: 'anki-mode', role: 'radiogroup', 'aria-label': model.name },
            h('label', null, templateRadio, h('span', { text: t('anki.package.modeTemplate') })),
            h('label', null, convertRadio, h('span', { text: t('anki.package.modeConvert') })),
          ),
          mapGrid,
        ),
      );
    }

    // The button acts on THIS operation (its file, target, options and
    // preview), never on mutable screen state that a newer preview may own.
    let operation = null;
    const confirmBtn = h('button', {
      type: 'button',
      class: 'btn primary anki-package-confirm',
      text: t('anki.package.confirm', { count: preview.cardsList.length }),
      onclick: () => {
        if (!operation || operations.current() !== operation) return;
        applyPackage(operation);
      },
    });
    updateCount();
    summary.append(
      h('div', { class: 'btn-row' },
        confirmBtn,
        h('button', {
          type: 'button',
          class: 'btn secondary',
          text: t('anki.package.cancel'),
          onclick: () => {
            clearPreview();
            setPackageStatus(null);
          },
        }),
      ),
    );
    operation = operations.accept(token, { result, preview, name, targetCollectionId });
    if (!operation) return; // stale preview: keep whichever one is current
    packagePreview.replaceChildren(summary);
  }

  /** Reads the deck checkboxes + mapping radios into importCollection options. */
  function collectOptions(preview) {
    const ids = new Set(
      [...packagePreview.querySelectorAll('input[data-deck-id]:checked')].map((input) => Number(input.dataset.deckId)),
    );
    const deckIds = preview.decks.length ? [...ids] : undefined;
    const mapping = {};
    for (const control of mappingControls) {
      if (!control.convert.checked) continue;
      mapping[control.modelId] = {
        convert: true,
        fields: {
          hanzi: control.selects.hanzi.value || null,
          traditional: control.selects.traditional.value || null,
          pinyin: control.selects.pinyin.value || null,
          meaning: control.selects.meaning.value || null,
          example: control.selects.example.value || null,
          audio: control.selects.audio.value || null,
        },
      };
    }
    return { deckIds, mapping: Object.keys(mapping).length ? mapping : undefined };
  }

  async function applyPackage(operation) {
    // Refuse a preview the screen no longer shows (cancelled or replaced).
    if (busy || operations.current() !== operation) return;
    const { result, preview } = operation;
    const { deckIds, mapping } = collectOptions(preview);
    if (deckIds && deckIds.length === 0) return;
    setBusy(true);
    setPackageStatus(null, t('anki.package.importing'));
    showProgress(true, 0, t('anki.package.importing'));
    try {
      const { importCollection } = await import('../anki/importer.js');
      const summary = await importCollection(result, {
        name: preview.name,
        targetCollectionId: preview.collectionId && preview.existingCollection ? preview.collectionId : undefined,
        deckIds,
        mapping,
        onProgress: ({ phase, done, total }) => {
          if (busy && cancelFlag) return;
          if (phase === 'media') {
            showProgress(true, total ? (done / total) * 50 : 0, t('anki.package.mediaProgress', { done, total }));
          } else if (phase === 'cards') {
            showProgress(true, 50 + (total ? (done / total) * 50 : 50), t('anki.package.cardsProgress', { done, total }));
          }
        },
        isCancelled: () => cancelFlag,
      });
      setBusy(false);
      showProgress(false);
      if (summary.cancelled) {
        setPackageStatus('error', t('anki.package.cancelled'));
        clearPreview();
      } else {
        const msg = summary.updated
          ? t('anki.package.doneUpdated', { added: summary.added, updated: summary.updated, skipped: summary.skipped })
          : t('anki.package.done', { added: summary.added, skipped: summary.skipped });
        setPackageStatus(null, msg);
        clearPreview();
      }
      await refreshCollections();
      await refresh();
    } catch (err) {
      console.error('anki: package import failed', err);
      setBusy(false);
      showProgress(false);
      setPackageStatus('error', t('anki.package.failed'));
    }
  }

  // ------------------------------------------------------------------ export
  const exportApkgStatus = h('p', { class: 'anki-status', role: 'status', 'aria-live': 'polite' });
  const exportApkgBtn = h('button', {
    type: 'button',
    class: 'btn primary anki-export-apkg',
    text: t('anki.package.exportApkg.button'),
    onclick: doExportPackage,
  });

  async function doExportPackage() {
    exportApkgBtn.disabled = true;
    exportApkgStatus.className = 'anki-status';
    exportApkgStatus.textContent = t('anki.package.importing');
    try {
      const { exportPackage } = await import('../anki/exporter.js');
      const result = await exportPackage();
      if (!result.stats.cards) {
        exportApkgStatus.className = 'anki-status error';
        exportApkgStatus.textContent = t('anki.package.exportApkg.empty');
        return;
      }
      downloadBytes(result.bytes, result.filename);
      exportApkgStatus.textContent = t('anki.package.exportApkg.done', result.stats);
    } catch (err) {
      console.error('anki: .apkg export failed', err);
      exportApkgStatus.className = 'anki-status error';
      exportApkgStatus.textContent = t('anki.package.exportApkg.error');
    } finally {
      exportApkgBtn.disabled = false;
    }
  }

  // --------------------------------------------------------- classic TSV part
  function clearImport() {
    parsed = null;
    fileInput.value = '';
    previewEl.replaceChildren();
  }

  async function refresh() {
    const cards = await loadCards();
    const current = sourceSelect.value;
    sourceSelect.replaceChildren(
      h('option', { value: '', text: t('anki.export.all') }),
      ...sourcesOf(cards).map((source) => h('option', { value: source, text: source })),
    );
    sourceSelect.value = sourcesOf(cards).includes(current) ? current : '';
    const shown = sourceSelect.value ? cards.filter((c) => (c.source || 'unknown') === sourceSelect.value) : cards;
    countEl.textContent = t('anki.export.count', { count: shown.length });
  }

  async function doExport() {
    exportBtn.disabled = true;
    setStatus(null);
    try {
      const cards = await loadCards(undefined, { source: sourceSelect.value || undefined });
      if (cards.length === 0) {
        setStatus('error', t('anki.export.empty'));
        return;
      }
      downloadFile(exportCards(cards), exportFilename());
      setStatus(null, t('anki.export.done', { count: cards.length }));
    } catch (err) {
      console.error('anki: export failed', err);
      setStatus('error', t('anki.export.error'));
    } finally {
      exportBtn.disabled = false;
    }
  }

  async function onFile(file) {
    clearImport();
    setStatus(null);
    if (!file) return;

    let text;
    try {
      text = await file.text();
    } catch {
      setStatus('error', t('anki.import.error.read'));
      return;
    }

    const result = parseAnkiTsv(text);
    if (result.entries.length === 0) {
      setStatus('error', t('anki.import.error.none'));
      return;
    }
    parsed = result.entries;
    const counts = await previewImport(parsed);
    const importable = counts.new + counts.review;
    const { newPerDay } = await getSettings();
    const perDay = Math.max(1, Math.floor(Number(newPerDay) || 20));
    const days = counts.new ? Math.ceil(counts.new / perDay) : 0;

    const confirmBtn = h('button', {
      type: 'button',
      class: 'btn primary anki-confirm',
      text: t('anki.import.confirm', { count: importable }),
      disabled: importable === 0,
      onclick: applyImport,
    });
    previewEl.replaceChildren(
      h(
        'div',
        { class: 'anki-preview' },
        h('p', { text: t('anki.import.preview', { total: parsed.length, new: counts.new, review: counts.review, existing: counts.existing }) }),
        importable > 0
          ? h('p', {
              class: 'anki-hint',
              text: days > 1
                ? t('anki.import.previewReview', { new: counts.new, perDay, days })
                : t('anki.import.previewReviewShort', { new: counts.new, perDay }),
            })
          : null,
        result.errors.length
          ? h('p', { class: 'anki-hint', text: t('anki.import.skipped', { count: result.errors.length }) })
          : null,
        h('div', { class: 'btn-row' },
          confirmBtn,
          h('button', { type: 'button', class: 'btn secondary', text: t('anki.import.cancel'), onclick: () => { clearImport(); setStatus(null); } }),
        ),
      ),
    );
  }

  /** Undo block: removes exactly the cards this import wrote, by id. */
  function showUndo(ids) {
    const button = h('button', {
      type: 'button',
      class: 'btn danger anki-undo',
      text: t('anki.import.undo.button'),
      onclick: async () => {
        button.disabled = true;
        try {
          const removed = (await undoImport(ids)).removed;
          setStatus(null, t('anki.import.undo.done', { count: removed }));
          previewEl.replaceChildren();
          await refresh();
        } catch (err) {
          console.error('anki: undo failed', err);
          setStatus('error', t('anki.import.undo.error'));
          button.disabled = false;
        }
      },
    });
    previewEl.replaceChildren(
      h(
        'div',
        { class: 'anki-preview anki-undo-area' },
        h('p', { text: t('anki.import.undo.hint', { count: ids.length }) }),
        h('div', { class: 'btn-row' }, button),
      ),
    );
  }

  async function applyImport() {
    if (!parsed) return;
    const entries = parsed;
    clearImport();
    try {
      const result = await importCards(entries);
      setStatus(null, t('anki.import.done', result));
      showUndo(result.ids);
    } catch (err) {
      console.error('anki: import failed', err);
      setStatus('error', t('anki.import.error.apply'));
    }
    await refresh();
  }

  // ------------------------------------------------------------ first paint
  sourceSelect.addEventListener('change', refresh);

  container.append(
    h(
      'section',
      { class: 'card anki-package-section' },
      h('h2', { text: t('anki.package.title') }),
      h('p', { class: 'anki-hint', text: t('anki.package.notice') }),
      h('div', { class: 'btn-row' },
        h('button', {
          type: 'button',
          class: 'btn primary anki-package-button',
          text: t('anki.package.button'),
          onclick: () => packageInput.click(),
        }),
        packageInput,
      ),
      progressBox,
      packagePreview,
      packageStatus,
    ),
    h(
      'section',
      { class: 'card anki-collections-section' },
      h('h2', { text: t('anki.collections.title') }),
      spaceEl,
      collectionsList,
      updateInput,
    ),
    h(
      'section',
      { class: 'card anki-export-apkg-section' },
      h('h2', { text: t('anki.package.exportApkg.title') }),
      h('p', { class: 'anki-hint', text: t('anki.package.exportApkg.notice') }),
      h('div', { class: 'btn-row' }, exportApkgBtn),
      exportApkgStatus,
    ),
    h(
      'section',
      { class: 'card anki-export-section' },
      h('h2', { text: t('anki.export.title') }),
      h('p', { class: 'anki-hint', text: t('anki.export.notice') }),
      h('div', { class: 'anki-filter-row' }, h('span', { text: t('anki.export.filter') }), sourceSelect),
      countEl,
      h('div', { class: 'btn-row' }, exportBtn),
    ),
    h(
      'section',
      { class: 'card anki-import-section' },
      h('h2', { text: t('anki.import.title') }),
      h('p', { class: 'anki-hint', text: t('anki.import.notice') }),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn secondary', text: t('anki.import.button'), onclick: () => fileInput.click() }),
        fileInput,
      ),
      previewEl,
    ),
    statusEl,
    h(
      'section',
      { class: 'card anki-help' },
      h('h2', { text: t('anki.help.title') }),
      h(
        'ol',
        null,
        h('li', { text: t('anki.help.step1') }),
        h('li', { text: t('anki.help.step2') }),
        h('li', { text: t('anki.help.step3') }),
        h('li', { text: t('anki.help.step4') }),
      ),
    ),
  );

  persistMedia?.().catch?.(() => {});
  refresh().catch((err) => console.error('anki: list failed', err));
  refreshCollections().catch((err) => console.error('anki: collections failed', err));
  container.focus({ preventScroll: true });
}
