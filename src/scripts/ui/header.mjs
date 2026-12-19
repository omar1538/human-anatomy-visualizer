// Track C: the top bar, as in the design: app name, mode (Explore / Quiz / View in AR), then on the
// right the organ (Heart / Lungs), search, share, About and language.
// The organ switch and Share use Track A's viewer API (organs, showOrgan, getViewState); each one
// only appears when the viewer has it, so this bar also works with an older viewer.
import {
  LANGUAGES,
  getLanguage,
  setLanguage,
  onLanguageChange,
  localized,
} from '../learn/language.mjs';
import { openAbout } from './about.mjs';

const TEXT = {
  en: {
    modes: 'Mode',
    explore: 'Explore',
    quiz: 'Quiz',
    quizTitle: 'Test yourself on this organ',
    ar: 'View in AR',
    organ: 'Organ',
    loading: 'Loading…',
    failed: 'This organ could not be loaded.',
    share: 'Share this view',
    copied: 'Link copied',
    copyFailed: 'Copy this link:',
    about: 'About, credits and AR features',
    language: 'Language',
  },
  fr: {
    modes: 'Mode',
    explore: 'Explorer',
    quiz: 'Quiz',
    quizTitle: 'Testez-vous sur cet organe',
    ar: 'Voir en RA',
    organ: 'Organe',
    loading: 'Chargement…',
    failed: "Cet organe n'a pas pu être chargé.",
    share: 'Partager cette vue',
    copied: 'Lien copié',
    copyFailed: 'Copiez ce lien :',
    about: 'À propos, crédits et fonctions de RA',
    language: 'Langue',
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

const SVG_NS = 'http://www.w3.org/2000/svg';
const SHARE_ICON =
  '<path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/><path d="M12 3v12"/><path d="M7.5 7.5 12 3l4.5 4.5"/>';
const ABOUT_ICON = '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.5v.01"/>';
function icon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '19');
  svg.setAttribute('height', '19');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`;
  return svg;
}

/**
 * The link to share: this page with only `?view=<state as JSON>`. Same format as Track A's
 * share/link.mjs (viewLink), which main.mjs reads back when the link is opened.
 */
function viewLink(state) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('view', JSON.stringify(state));
  return url.href;
}

/**
 * @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer
 * @param {{ searchToggle: HTMLElement, onEnterAR?: () => void, onMode?: (mode: 'explore' | 'quiz') => void }} options
 * `onEnterAR` only when the device supports AR; `onMode` when Explore or Quiz is pressed
 * @returns {{ element: HTMLElement, setMode(mode: 'explore' | 'quiz'): void }}
 */
export function createHeader(viewer, { searchToggle, onEnterAR, onMode }) {
  const header = el('header', 'ui-header');
  const name = el('span', 'ui-app-name', 'Human Anatomy Visualizer');

  // ---- Mode: Explore or Quiz (quizMode.mjs); View in AR where the device supports it ----
  const modes = el('div', 'ui-segmented ui-modes');
  modes.setAttribute('role', 'group');
  let mode = 'explore';
  const explore = button('ui-segment');
  explore.id = 'mode-explore';
  explore.addEventListener('click', () => onMode?.('explore'));
  const quiz = button('ui-segment');
  quiz.id = 'mode-quiz';
  quiz.addEventListener('click', () => onMode?.('quiz'));
  modes.append(explore, quiz);
  let ar = null;
  if (onEnterAR) {
    ar = button('ui-segment');
    ar.id = 'enter-ar';
    ar.addEventListener('click', onEnterAR);
    modes.append(ar);
  }

  // ---- Organ: only with Track A's organ catalogue, and only when there are several organs ----
  const organList = typeof viewer.organs === 'function' ? viewer.organs() : [];
  const organs = el('div', 'ui-segmented ui-organs');
  organs.setAttribute('role', 'group');
  organs.hidden = organList.length < 2;
  const organButtons = organList.map(({ id }) => {
    const b = button('ui-segment');
    b.dataset.organ = id;
    b.addEventListener('click', async () => {
      if (id === viewer.getModelId()) return;
      organButtons.forEach((o) => (o.disabled = true));
      say(TEXT[getLanguage()].loading, { keep: true });
      const shown = await viewer.showOrgan(id);
      organButtons.forEach((o) => (o.disabled = false));
      say(shown ? '' : TEXT[getLanguage()].failed);
      render();
    });
    return b;
  });
  organs.append(...organButtons);

  // ---- Share: copies a link to this exact view ----
  let share = null;
  if (typeof viewer.getViewState === 'function') {
    share = button('ui-round');
    share.id = 'share-view';
    share.append(icon(SHARE_ICON));
    share.addEventListener('click', async () => {
      const t = TEXT[getLanguage()];
      const link = viewLink(viewer.getViewState());
      linkBox.hidden = true;
      try {
        await navigator.clipboard.writeText(link);
        say(t.copied);
      } catch {
        // No clipboard (plain http, permission refused): show the link to copy by hand.
        say(t.copyFailed, { keep: true });
        linkBox.value = link;
        linkBox.hidden = false;
        linkBox.focus();
        linkBox.select();
      }
    });
  }

  // ---- About: credits, help and the AR features, from any mode ----
  const about = button('ui-round');
  about.id = 'header-about';
  about.append(icon(ABOUT_ICON));
  about.addEventListener('click', () => openAbout(viewer));

  // ---- Language ----
  const lang = el('div', 'ui-segmented');
  lang.setAttribute('role', 'group');
  const langButtons = LANGUAGES.map((code) => {
    const b = button('ui-segment', code.toUpperCase());
    b.dataset.lang = code;
    b.addEventListener('click', () => setLanguage(code));
    return b;
  });
  lang.append(...langButtons);

  const actions = el('div', 'ui-header-actions');
  actions.append(searchToggle);
  if (share) actions.append(share);
  actions.append(about);

  // Short messages (link copied, organ loading), under the bar on the right.
  const status = el('div', 'ui-header-status');
  status.setAttribute('role', 'status');
  const linkBox = el('input', 'ui-header-link');
  linkBox.readOnly = true;
  linkBox.hidden = true;
  status.append(el('span'), linkBox);
  let timer;
  function say(text, { keep = false } = {}) {
    clearTimeout(timer);
    status.firstChild.textContent = text;
    if (!text) linkBox.hidden = true;
    if (!keep && text) timer = setTimeout(() => say(''), 2500);
  }

  header.append(name, modes, organs, actions, lang, status);

  function render() {
    const l = getLanguage();
    const t = TEXT[l];
    modes.setAttribute('aria-label', t.modes);
    explore.textContent = t.explore;
    quiz.textContent = t.quiz;
    quiz.title = t.quizTitle;
    explore.setAttribute('aria-pressed', String(mode === 'explore'));
    quiz.setAttribute('aria-pressed', String(mode === 'quiz'));
    if (ar) ar.textContent = t.ar;
    organs.setAttribute('aria-label', t.organ);
    const current = viewer.getModelId();
    organButtons.forEach((b, i) => {
      b.textContent = localized(organList[i].name, l) || organList[i].id;
      b.setAttribute('aria-pressed', String(b.dataset.organ === current));
    });
    if (share) {
      share.title = t.share;
      share.setAttribute('aria-label', t.share);
    }
    about.title = t.about;
    about.setAttribute('aria-label', t.about);
    lang.setAttribute('aria-label', t.language);
    langButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === l)));
  }
  viewer.onModelChange(render);
  onLanguageChange(render);
  render();
  return {
    element: header,
    /** Shows which mode is on (the quiz can also close itself). */
    setMode(next) {
      mode = next;
      render();
    },
  };
}
