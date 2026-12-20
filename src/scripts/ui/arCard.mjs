// Track C: the card shown over the camera image in AR when the student taps a part of the placed
// organ (render/xr.mjs selects it through viewer.select). It gives the part's name and what it
// does, from organs.json, like a small Learn panel; the Learn panel itself is not visible in AR.
import { getLanguage, onLanguageChange, localized } from '../learn/language.mjs';

const TEXT = {
  en: { close: 'Close', region: 'Selected structure' },
  fr: { close: 'Fermer', region: 'Structure sélectionnée' },
};

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

/**
 * Put `element` in the AR overlay. Hidden until a structure is selected during AR.
 * @param {{ onSelect(cb: (id: string | null) => void): unknown, onARChange(cb: (active: boolean)
 *   => void): unknown, isInAR(): boolean, select(id: string | null): void,
 *   organ(id: string): object | null }} viewer
 * @param {Record<string, object>} [meta] organs.json indexed by id
 */
export function createARCard(viewer, meta = {}) {
  const element = el('section', 'ar-info');
  element.id = 'ar-info';
  element.setAttribute('aria-live', 'polite');
  const close = el('button', 'ui-about-close', '×');
  close.type = 'button';
  const name = el('h2', 'ar-info-name');
  const other = el('p', 'ar-info-other'); // the name in the other language
  const text = el('p', 'ar-info-text');
  const header = el('div', 'ar-info-header');
  header.append(name, close);
  element.append(header, other, text);

  // Taps on the card must not reach the AR session (they would move the organ) or the gestures.
  element.addEventListener('beforexrselect', (e) => e.preventDefault());
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    element.addEventListener(type, (e) => e.stopPropagation());
  }
  close.addEventListener('click', () => viewer.select(null));

  let id = null;
  function render() {
    const lang = getLanguage();
    const record = id ? (meta[id] ?? viewer.organ(id)) : null;
    element.hidden = !record || !viewer.isInAR();
    if (element.hidden) return;
    const t = TEXT[lang];
    element.setAttribute('aria-label', t.region);
    close.setAttribute('aria-label', t.close);
    name.textContent = localized(record.name, lang) || id;
    other.textContent = localized(record.name, lang === 'en' ? 'fr' : 'en') || '';
    text.textContent = localized(record.function, lang) || '';
  }

  viewer.onSelect((selected) => {
    id = selected;
    render();
  });
  viewer.onARChange(render);
  onLanguageChange(render);
  render();
  return { element };
}
