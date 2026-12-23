// Track C: the "AR tools" panel over the camera during AR. Buttons for the deeper WebXR features
// (place on the table found by plane detection, pin with an anchor, remember the spot with a
// persistent anchor, clear) and, below them, what the room and the device say right now
// (arInsights.mjs, from viewer.arStatus()). Closed at first, so the camera image stays free.
import '../../styles/arTools.css';
import { getLanguage, onLanguageChange } from '../learn/language.mjs';
import { insightLines } from './arInsights.mjs';

const REFRESH_MS = 500;
const NOTE_MS = 3000;

const TEXT = {
  en: {
    title: 'AR tools',
    table: 'Place on the table',
    pin: 'Pin here',
    remember: 'Remember this spot',
    clear: 'Clear',
    tableNone: 'No table or floor found yet: move the phone slowly over the room.',
    tableDone: 'Placed on the nearest surface.',
    pinNone: 'Place an organ first.',
    pinDone: 'Pinned: tap to place another one.',
    results: {
      saved: 'Spot remembered: next time in this room, the organ will be here again.',
      'nothing-placed': 'Place an organ first.',
      'no-anchor': 'This spot has no anchor yet: wait a second and try again.',
      unsupported: 'This device cannot remember spots between sessions (it needs a headset).',
      failed: 'The spot could not be remembered.',
    },
    cleared: 'Pins and remembered spots cleared.',
    insights: 'In the room',
    empty: 'Nothing detected yet.',
  },
  fr: {
    title: 'Outils RA',
    table: 'Poser sur la table',
    pin: 'Épingler ici',
    remember: 'Mémoriser cette place',
    clear: 'Effacer',
    tableNone: 'Pas encore de table ni de sol : déplacez lentement le téléphone dans la pièce.',
    tableDone: 'Posé sur la surface la plus proche.',
    pinNone: "Placez d'abord un organe.",
    pinDone: 'Épinglé : touchez pour en placer un autre.',
    results: {
      saved: "Place mémorisée : la prochaine fois dans cette pièce, l'organe sera de nouveau ici.",
      'nothing-placed': "Placez d'abord un organe.",
      'no-anchor': "Cette place n'a pas encore d'ancre : attendez une seconde et réessayez.",
      unsupported:
        "Cet appareil ne peut pas mémoriser de places d'une session à l'autre (il faut un casque).",
      failed: "La place n'a pas pu être mémorisée.",
    },
    cleared: 'Épingles et places mémorisées effacées.',
    insights: 'Dans la pièce',
    empty: "Rien n'est encore détecté.",
  },
};

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const button = (className, text) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

/**
 * @param {{ arStatus(): object, onARChange(cb: (active: boolean) => void): unknown,
 *   arAutoPlace(): boolean, arPin(): boolean, arClearPins(): void,
 *   arRememberSpot(): Promise<string>, arForgetSpots(): Promise<void> }} viewer
 */
export function createARTools(viewer) {
  const element = el('div', 'ar-tools');
  const toggle = button('ui-pill', '');
  toggle.id = 'ar-tools-toggle';
  toggle.setAttribute('aria-controls', 'ar-tools-panel');
  const panel = el('div', 'ar-tools-panel');
  panel.id = 'ar-tools-panel';

  const actions = el('div', 'ar-tools-actions');
  const table = button('ui-pill', '');
  const pin = button('ui-pill', '');
  const remember = button('ui-pill', '');
  const clear = button('ui-pill', '');
  actions.append(table, pin, remember, clear);

  const note = el('p', 'ar-tools-note');
  note.setAttribute('role', 'status');
  const heading = el('h3', 'ar-tools-heading');
  const list = el('dl', 'ar-insights');
  panel.append(actions, note, heading, list);
  element.append(toggle, panel);

  // Taps on the panel must not place the organ, and drags must not turn it (the gestures listen to
  // the whole overlay).
  element.addEventListener('beforexrselect', (e) => e.preventDefault());
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    element.addEventListener(type, (e) => e.stopPropagation());
  }

  let open = false;
  let timer = null;
  let noteTimer = null;

  function say(text) {
    note.textContent = text;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => (note.textContent = ''), NOTE_MS);
  }

  function renderInsights() {
    const lang = getLanguage();
    const lines = insightLines(viewer.arStatus(), lang);
    list.replaceChildren();
    if (!lines.length) {
      list.append(el('dd', 'ar-insight-empty', TEXT[lang].empty));
      return;
    }
    for (const line of lines) {
      const term = el('dt', 'ar-insight-label', line.label);
      const value = el('dd', 'ar-insight-text', line.text);
      term.dataset.tone = value.dataset.tone = line.tone;
      term.dataset.insight = line.id;
      list.append(term, value);
    }
  }

  function refresh() {
    const t = TEXT[getLanguage()];
    toggle.textContent = t.title;
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    table.textContent = t.table;
    pin.textContent = t.pin;
    remember.textContent = t.remember;
    clear.textContent = t.clear;
    heading.textContent = t.insights;
    if (open) renderInsights();
  }

  function setOpen(next) {
    open = next;
    clearInterval(timer);
    timer = open ? setInterval(refresh, REFRESH_MS) : null;
    refresh();
  }

  toggle.addEventListener('click', () => setOpen(!open));
  table.addEventListener('click', () => {
    const t = TEXT[getLanguage()];
    say(viewer.arAutoPlace() ? t.tableDone : t.tableNone);
  });
  pin.addEventListener('click', () => {
    const t = TEXT[getLanguage()];
    say(viewer.arPin() ? t.pinDone : t.pinNone);
  });
  remember.addEventListener('click', async () => {
    const result = await viewer.arRememberSpot();
    say(TEXT[getLanguage()].results[result] ?? result);
  });
  clear.addEventListener('click', async () => {
    viewer.arClearPins();
    await viewer.arForgetSpots();
    say(TEXT[getLanguage()].cleared);
  });

  viewer.onARChange((active) => {
    if (!active) {
      setOpen(false); // also stops the timer
      note.textContent = '';
    }
  });
  onLanguageChange(refresh);
  refresh();
  return { element };
}
