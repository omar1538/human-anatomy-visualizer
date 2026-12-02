// Track C: Learn mode. Selecting a structure in 3D shows its organs.json record (name, function,
// location, key facts) in English or French, as a column of widgets: on the left on wide
// screens, as a bottom sheet on phones. The name widget can isolate the structure or fly to it.
import '../../styles/learnMode.css';
import { LANGUAGES, getLanguage, onLanguageChange, localized } from './language.mjs';
import { openAbout } from '../ui/about.mjs';

const TEXT = {
  en: {
    region: 'Structure details',
    hintTitle: 'Explore the organ',
    hint: 'Tap or click a structure to learn about it.',
    close: 'Close',
    function: 'Function',
    location: 'Location',
    facts: 'Key facts',
    contains: 'Structures in this group',
    draft: 'Draft content, not yet reviewed by a medical reader.',
    missing: 'No details for this structure yet.',
    notice: 'Educational use only, not a medical tool.',
    isolate: 'Isolate',
    isolateTitle: 'Show only this structure',
    showAll: 'Show all',
    showAllTitle: 'Show the whole organ again',
    flyTo: 'Fly to',
    flyToTitle: 'Move the camera to this structure',
    about: 'About and credits',
  },
  fr: {
    region: 'Détails de la structure',
    hintTitle: "Explorer l'organe",
    hint: 'Touchez ou cliquez sur une structure pour en savoir plus.',
    close: 'Fermer',
    function: 'Fonction',
    location: 'Localisation',
    facts: 'À retenir',
    contains: 'Structures de ce groupe',
    draft: 'Contenu provisoire, pas encore relu par un spécialiste.',
    missing: 'Pas encore de fiche pour cette structure.',
    notice: 'Usage pédagogique uniquement, pas un outil médical.',
    isolate: 'Isoler',
    isolateTitle: 'Afficher seulement cette structure',
    showAll: 'Tout afficher',
    showAllTitle: "Réafficher tout l'organe",
    flyTo: 'Y aller',
    flyToTitle: 'Amener la caméra sur cette structure',
    about: 'À propos et crédits',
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
 * @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer
 * @param {Record<string, object>} meta organs.json indexed by id (from loadOrganIndex)
 */
export function mountLearnMode(viewer, meta = {}) {
  let currentId = null;

  // Structures of each group, in organs.json order, for the "Structures in this group" list.
  const membersOf = new Map();
  for (const record of Object.values(meta)) {
    if (!record.system || record.system === record.id) continue;
    if (!membersOf.has(record.system)) membersOf.set(record.system, []);
    membersOf.get(record.system).push(record.id);
  }

  const panel = el('aside', 'learn-panel');
  panel.id = 'learn-panel';
  const body = el('div', 'learn-body');
  body.setAttribute('aria-live', 'polite'); // announce the new structure to screen readers
  panel.append(body);
  document.body.append(panel);

  const widget = (...children) => {
    const w = el('section', 'learn-widget');
    w.append(...children);
    return w;
  };

  const textWidget = (title, content) => {
    const w = widget(el('h3', 'learn-label', title));
    if (typeof content === 'string') w.append(el('p', 'learn-text', content));
    else w.append(content);
    return w;
  };

  const structureButton = (id, lang) => {
    const b = button('learn-chip', localized(meta[id]?.name, lang) || id);
    b.dataset.select = id;
    b.addEventListener('click', () => viewer.select(id));
    return b;
  };

  /** Shows only the current structure; a hidden layer would leave nothing on screen, so it is turned on. */
  function toggleIsolate() {
    if (viewer.getIsolated()) {
      viewer.isolate(null);
    } else {
      const system = meta[currentId]?.system;
      if (system && viewer.systems().includes(system) && !viewer.isSystemVisible(system)) {
        viewer.setSystemVisible(system, true);
      }
      viewer.isolate(currentId);
    }
    render();
  }

  function nameWidget(organ, lang, t) {
    const close = button('learn-close', '×');
    close.setAttribute('aria-label', t.close);
    close.addEventListener('click', () => viewer.select(null));

    // Breadcrumb: the organ, then the group the structure belongs to (a button that selects it).
    const crumbs = el('div', 'learn-crumbs');
    const organRecord = meta[organ.organ];
    if (organRecord && organRecord.id !== organ.id)
      crumbs.append(el('span', null, localized(organRecord.name, lang)));
    if (organ.system && organ.system !== organ.id && meta[organ.system]) {
      if (crumbs.childNodes.length) crumbs.append(el('span', 'learn-crumb-sep', '›'));
      crumbs.append(structureButton(organ.system, lang));
    }

    const title = el('h2', 'learn-title', localized(organ.name, lang) || organ.id);
    const others = LANGUAGES.filter((l) => l !== lang)
      .map((l) => organ.name?.[l])
      .filter(Boolean);
    const subtitle = el('p', 'learn-subtitle', others.join(' · '));
    subtitle.lang = LANGUAGES.find((l) => l !== lang) ?? '';

    const isolated = viewer.getIsolated() !== null;
    const isolate = button('learn-action', isolated ? t.showAll : t.isolate);
    isolate.title = isolated ? t.showAllTitle : t.isolateTitle;
    isolate.setAttribute('aria-pressed', String(isolated));
    isolate.addEventListener('click', toggleIsolate);
    const fly = button('learn-action', t.flyTo);
    fly.title = t.flyToTitle;
    fly.addEventListener('click', () => viewer.flyTo(organ.id));
    const actions = el('div', 'learn-actions');
    actions.append(isolate, fly);

    const top = el('div', 'learn-name-top');
    top.append(crumbs, close);
    const w = widget(top, title);
    if (others.length) w.append(subtitle);
    w.append(actions);
    w.classList.add('learn-name');
    return w;
  }

  function render() {
    const lang = getLanguage();
    const t = TEXT[lang];
    panel.setAttribute('aria-label', t.region);
    panel.classList.toggle('is-open', Boolean(currentId));
    body.replaceChildren();

    if (!currentId) {
      // The notice is visible from the first screen, as the cahier des charges requires.
      body.append(
        widget(
          el('h2', 'learn-title learn-title-small', t.hintTitle),
          el('p', 'learn-text learn-muted', t.hint),
          noticeLine(t.notice, t),
        ),
      );
      return;
    }
    const organ = viewer.organ(currentId);
    if (!organ) {
      body.append(widget(el('h2', 'learn-title', currentId), el('p', 'learn-muted', t.missing)));
      return;
    }

    body.append(nameWidget(organ, lang, t));
    const fn = localized(organ.function, lang);
    if (fn) body.append(textWidget(t.function, fn));
    const location = localized(organ.location, lang);
    if (location) body.append(textWidget(t.location, location));

    const facts = (organ.facts ?? []).map((f) => localized(f, lang)).filter(Boolean);
    if (facts.length) {
      const list = el('ul', 'learn-facts');
      facts.forEach((fact) => list.append(el('li', null, fact)));
      body.append(textWidget(t.facts, list));
    }

    if (membersOf.has(organ.id)) {
      const list = el('div', 'learn-chips');
      membersOf.get(organ.id).forEach((id) => list.append(structureButton(id, lang)));
      body.append(textWidget(t.contains, list));
    }

    body.append(noticeLine(organ.status === 'reviewed' ? t.notice : `${t.draft} ${t.notice}`, t));
  }

  /** The "not a medical tool" line, with the way to the About window and the credits. */
  function noticeLine(text, t) {
    const line = el('p', 'learn-notice', `${text} `);
    const about = button('learn-about', t.about);
    about.id = 'about-open';
    about.addEventListener('click', openAbout);
    line.append(about);
    return line;
  }

  viewer.onSelect((id) => {
    currentId = id;
    render();
    body.scrollTop = 0;
  });
  onLanguageChange(render);
  // A new organ clears the isolation: the Isolate button must say so.
  viewer.onModelChange(render);

  // Escape closes the panel, unless the user is typing in a field or a window (About) is open:
  // then Escape closes that window only.
  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest?.('input, textarea, select');
    if (e.key === 'Escape' && currentId && !typing && !document.querySelector('dialog[open]')) {
      viewer.select(null);
    }
  });

  // The panel is not part of the AR overlay, so hide it during an AR session.
  viewer.onARChange((active) => (panel.hidden = active));

  render();
}
