// Track C: search a structure by name (EN or FR) and fly the camera to it.
// Mounted by the toolbar (toolbar.mjs): it adds the button to the bar and the panel below it.
// Picking a result calls viewer.select(id), then viewer.flyTo(id) (docs/RENDERING_API.md).
import { getLanguage, onLanguageChange } from '../learn/language.mjs';
import { searchRecords, displayName } from './searchMatch.mjs';

const TEXT = {
  en: {
    open: 'Search a structure (/)',
    label: 'Search a structure',
    placeholder: 'e.g. mitral valve',
    results: 'Results',
    none: 'No structure with that name.',
    count: (n) => (n === 1 ? '1 result' : `${n} results`),
    failed: (name) => `${name} is not visible here.`,
  },
  fr: {
    open: 'Rechercher une structure (/)',
    label: 'Rechercher une structure',
    placeholder: 'ex. valve mitrale',
    results: 'Résultats',
    none: 'Aucune structure de ce nom.',
    count: (n) => (n === 1 ? '1 résultat' : `${n} résultats`),
    failed: (name) => `${name} n'est pas visible ici.`,
  },
};

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Magnifying glass, drawn in the text colour so it follows the theme. */
function searchIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML =
    '<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/>' +
    '<line x1="15.5" y1="15.5" x2="21" y2="21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>';
  return svg;
}

/**
 * @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer
 * @param {Record<string, object>} meta organs.json indexed by id
 * @param {{ onChange?: () => void }} [options] `onChange` runs after a pick changed the layers,
 * so the toolbar can refresh its checkboxes
 * @returns {{ toggle: HTMLButtonElement, panel: HTMLElement, open: () => void, close: () => void }}
 */
export function createSearch(viewer, meta = {}, { onChange } = {}) {
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'ui-btn ui-icon';
  toggle.id = 'search-toggle';
  toggle.setAttribute('aria-controls', 'search-panel');
  toggle.append(searchIcon());

  const panel = document.createElement('div');
  panel.className = 'ui-search';
  panel.id = 'search-panel';
  panel.setAttribute('role', 'search');
  panel.hidden = true;

  const input = document.createElement('input');
  input.type = 'search';
  input.id = 'search-input';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'search-results');
  input.setAttribute('aria-expanded', 'false');

  const list = document.createElement('ul');
  list.className = 'ui-search-results';
  list.id = 'search-results';
  list.setAttribute('role', 'listbox');
  list.hidden = true;

  const status = document.createElement('p');
  status.className = 'ui-search-status';
  status.setAttribute('role', 'status');

  panel.append(input, list, status);

  let results = [];
  let active = -1; // index of the highlighted result, -1 = none

  function update() {
    const lang = getLanguage();
    results = searchRecords(meta, input.value, { lang, organ: viewer.getModelId() });
    active = results.length ? 0 : -1;
    list.replaceChildren(
      ...results.map(({ id, record, lang: matched }, i) => {
        const option = document.createElement('li');
        option.id = `search-option-${i}`;
        option.className = 'ui-search-option';
        option.setAttribute('role', 'option');
        option.dataset.id = id;
        option.textContent = displayName(record, id, lang);
        // Found through the other language: show that name too, so the match makes sense.
        if (matched && matched !== lang && record.name?.[matched]) {
          const other = document.createElement('span');
          other.className = 'ui-search-other';
          other.lang = matched;
          other.textContent = record.name[matched];
          option.append(' ', other);
        }
        // pointerdown, not click: the input must not lose focus (and close the list) first.
        option.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          pick(i);
        });
        return option;
      }),
    );
    const t = TEXT[lang];
    const hasQuery = input.value.trim() !== '';
    list.hidden = !results.length;
    input.setAttribute('aria-expanded', String(results.length > 0));
    status.textContent = hasQuery ? (results.length ? t.count(results.length) : t.none) : '';
    highlight();
  }

  function highlight() {
    [...list.children].forEach((option, i) =>
      option.setAttribute('aria-selected', String(i === active)),
    );
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `search-option-${active}`);
      list.children[active].scrollIntoView?.({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  /** Makes the structure visible if a layer or isolation hides it, selects it and flies to it. */
  async function pick(i) {
    const hit = results[i];
    if (!hit) return;
    const { id, record } = hit;
    const isolated = viewer.getIsolated();
    if (isolated && isolated !== id && isolated !== record.system) viewer.isolate(null);
    const system = record.system;
    if (system && viewer.systems().includes(system) && !viewer.isSystemVisible(system)) {
      viewer.setSystemVisible(system, true);
    }
    onChange?.();
    viewer.select(id);
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    status.textContent = '';
    const arrived = await viewer.flyTo(id);
    // false also when the user grabs the view mid-flight; then the panel is already closed.
    if (!arrived && !panel.hidden) {
      status.textContent = TEXT[getLanguage()].failed(displayName(record, id, getLanguage()));
      return;
    }
    close({ focusToggle: document.activeElement === input });
  }

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      active = (active + step + results.length) % results.length;
      highlight();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0) pick(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // First Escape clears the text, the second one closes the panel.
      if (input.value) {
        input.value = '';
        update();
      } else {
        close({ focusToggle: true });
      }
    }
  });

  function render() {
    const t = TEXT[getLanguage()];
    toggle.title = t.open;
    toggle.setAttribute('aria-label', t.open);
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    input.placeholder = t.placeholder;
    input.setAttribute('aria-label', t.label);
    list.setAttribute('aria-label', t.results);
    if (!panel.hidden) update();
  }

  function open() {
    panel.hidden = false;
    render();
    input.focus();
    input.select();
  }

  function close({ focusToggle = false } = {}) {
    panel.hidden = true;
    render();
    if (focusToggle) toggle.focus();
  }

  toggle.addEventListener('click', () => (panel.hidden ? open() : close()));

  // "/" or Ctrl+K (Cmd+K on a Mac) opens the search, unless the user is typing somewhere.
  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
    const shortcut =
      (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) ||
      (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey));
    if (!shortcut || viewer.isInAR()) return;
    e.preventDefault();
    open();
  });

  onLanguageChange(render);
  // Results only cover the organ on screen: refresh them when it changes.
  viewer.onModelChange(render);
  render();
  return { toggle, panel, open, close };
}
