// Track C: the "AR features" list: which WebXR features the AR mode uses, live. Shown in two places:
// - over the camera image during AR (createARFeaturesOverlay), refreshed while it is open;
// - in a window outside AR (createARDialog): what AR needs when this device cannot start it, what
//   the last session was granted, and the marker card to print.
// The states come from viewer.arStatus(); the logic is in arFeatures.mjs.
import '../../styles/arPanel.css';
import { getLanguage, onLanguageChange } from '../learn/language.mjs';
import { FEATURES, countStates, featureStates, unsupportedReason } from './arFeatures.mjs';

const REFRESH_MS = 500;
const MARKER_WIDTH_CM = 15; // render/xr-marker.mjs MARKER_WIDTH_M: the size the phone expects

const MARKS = { used: '✓', ready: '●', refused: '✕', unknown: '–' };

const TEXT = {
  en: {
    title: 'AR features',
    close: 'Close',
    states: { used: 'in use', ready: 'ready', refused: 'not available', unknown: 'not known yet' },
    summary: (c) => `${c.used} in use · ${c.ready} ready · ${c.refused} not available`,
    reasons: {
      'no-webxr': 'This browser has no WebXR, so AR cannot start here.',
      'no-binding':
        'This browser has WebXR, but not together with WebGPU (XRGPUBinding), so AR cannot start here.',
      'no-device':
        'This browser is ready for AR, but this device has no AR (no ARCore, no headset).',
    },
    needs:
      'AR needs an Android phone with ARCore and Chrome, with these turned on in chrome://flags: WebXR Projection Layers, WebXR/WebGPU Bindings, WebXR Incubations.',
    before: 'Start AR to see which features this device grants.',
    after: 'What this device granted in the last AR session:',
    list: 'What the AR mode uses',
    markerTitle: 'Marker card',
    marker: `Print it ${MARKER_WIDTH_CM} cm wide and put it on a table: in AR, the organ stands on the card and follows it.`,
    print: 'Print the card',
    download: 'Download it',
    markerAlt: 'Marker card: a black frame around coloured blocks and circles',
    turntableTitle: 'Turntable card',
    turntable: `Print it ${MARKER_WIDTH_CM} cm wide too. In AR, turn it on the table: the placed organ turns with it.`,
    turntableAlt: 'Turntable card: another pattern of coloured blocks in a black frame',
  },
  fr: {
    title: 'Fonctions de RA',
    close: 'Fermer',
    states: {
      used: 'utilisée',
      ready: 'prête',
      refused: 'indisponible',
      unknown: 'pas encore connue',
    },
    summary: (c) => `${c.used} utilisées · ${c.ready} prêtes · ${c.refused} indisponibles`,
    reasons: {
      'no-webxr': "Ce navigateur n'a pas WebXR : la RA ne peut pas démarrer ici.",
      'no-binding':
        'Ce navigateur a WebXR, mais pas avec WebGPU (XRGPUBinding) : la RA ne peut pas démarrer ici.',
      'no-device':
        "Ce navigateur est prêt pour la RA, mais cet appareil n'en a pas (ni ARCore, ni casque).",
    },
    needs:
      'La RA demande un téléphone Android avec ARCore et Chrome, avec ces options activées dans chrome://flags : WebXR Projection Layers, WebXR/WebGPU Bindings, WebXR Incubations.',
    before: 'Lancez la RA pour voir les fonctions que cet appareil accorde.',
    after: 'Ce que cet appareil a accordé pendant la dernière session de RA :',
    list: 'Ce que le mode RA utilise',
    markerTitle: 'Carte marqueur',
    marker: `Imprimez-la en ${MARKER_WIDTH_CM} cm de large et posez-la sur une table : en RA, l'organe se pose sur la carte et la suit.`,
    print: 'Imprimer la carte',
    download: 'La télécharger',
    markerAlt: 'Carte marqueur : un cadre noir autour de blocs et de cercles colorés',
    turntableTitle: 'Carte plateau tournant',
    turntable: `Imprimez-la aussi en ${MARKER_WIDTH_CM} cm de large. En RA, tournez-la sur la table : l'organe placé tourne avec elle.`,
    turntableAlt: 'Carte plateau tournant : un autre motif de blocs colorés dans un cadre noir',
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

/** The list itself: one row per feature. `update(status)` refreshes it in place. */
function createFeatureList() {
  const list = el('ul', 'ar-features');
  const rows = FEATURES.map((feature) => {
    const row = el('li', 'ar-feature');
    row.dataset.feature = feature.id;
    const mark = el('span', 'ar-mark');
    mark.setAttribute('aria-hidden', 'true'); // the state is also written in words
    const words = el('div', 'ar-feature-words');
    const name = el('strong');
    const use = el('span', 'ar-feature-use');
    words.append(name, use);
    const state = el('span', 'ar-feature-state');
    row.append(mark, words, state);
    list.append(row);
    return { feature, row, mark, name, use, state };
  });
  return {
    element: list,
    update(status) {
      const lang = getLanguage();
      const states = featureStates(status);
      rows.forEach((r, i) => {
        const { state } = states[i];
        const [name, use] = r.feature[lang];
        r.row.dataset.state = state;
        r.mark.textContent = MARKS[state];
        r.name.textContent = name;
        r.use.textContent = use;
        r.state.textContent = TEXT[lang].states[state];
      });
      return countStates(states);
    },
  };
}

/**
 * The button and list shown over the camera during AR. Put `element` in the AR overlay.
 * Closed at first, so the camera image stays free.
 * @param {{ arStatus(): object, onARChange(cb: (active: boolean) => void): unknown }} viewer
 */
export function createARFeaturesOverlay(viewer) {
  const element = el('div', 'ar-overlay-features');
  const toggle = button('ui-pill', '');
  toggle.id = 'ar-features-toggle';
  toggle.setAttribute('aria-controls', 'ar-features-live');
  const panel = el('div', 'ar-live');
  panel.id = 'ar-features-live';
  const summary = el('p', 'ar-summary');
  const list = createFeatureList();
  panel.append(summary, list.element);
  element.append(toggle, panel);
  // Without this, tapping the button or scrolling the list would also place the organ, and a drag
  // on the list would turn it (the gestures listen to the whole overlay).
  element.addEventListener('beforexrselect', (e) => e.preventDefault());
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    element.addEventListener(type, (e) => e.stopPropagation());
  }

  let open = false;
  let timer = null;
  function refresh() {
    const t = TEXT[getLanguage()];
    toggle.textContent = t.title;
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) summary.textContent = t.summary(list.update(viewer.arStatus()));
  }
  function setOpen(next) {
    open = next;
    clearInterval(timer);
    timer = open ? setInterval(refresh, REFRESH_MS) : null;
    refresh();
  }
  toggle.addEventListener('click', () => setOpen(!open));
  viewer.onARChange((active) => {
    if (!active) setOpen(false); // also stops the timer
  });
  onLanguageChange(refresh);
  refresh();
  return { element };
}

/** Prints only the card, at its real size, from a hidden frame (the app's page is not printed). */
function printMarker(canvas) {
  const frame = el('iframe', 'ar-print-frame');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  document.body.append(frame);
  const doc = frame.contentDocument;
  const image = doc.createElement('img');
  image.alt = '';
  image.style.cssText = `width:${MARKER_WIDTH_CM}cm;height:${MARKER_WIDTH_CM}cm;display:block`;
  doc.body.style.margin = '1cm';
  doc.body.append(image);
  image.addEventListener('load', () => {
    frame.contentWindow.addEventListener('afterprint', () => frame.remove(), { once: true });
    frame.contentWindow.focus();
    frame.contentWindow.print();
  });
  image.src = canvas.toDataURL('image/png');
}

/**
 * The window shown outside AR. `open()` shows it.
 * @param {{ arSupported: boolean, arStatus(): object, arMarker?(): HTMLCanvasElement,
 *   arCard?(id: string): HTMLCanvasElement }} viewer
 */
export function createARDialog(viewer) {
  const dialog = el('dialog', 'ui-about ar-dialog');
  dialog.id = 'ar-dialog';
  document.body.append(dialog);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close(); // the dark backdrop
  });
  const list = createFeatureList();
  let card = null; // drawn the first time the window opens
  let turntable = null;

  function render() {
    const t = TEXT[getLanguage()];
    dialog.setAttribute('aria-label', t.title);
    const close = button('ui-about-close', '×');
    close.setAttribute('aria-label', t.close);
    close.addEventListener('click', () => dialog.close());
    const header = el('div', 'ui-about-header');
    header.append(el('h2', null, t.title), close);

    const status = viewer.arStatus();
    list.update(status);
    const reason = unsupportedReason({
      arSupported: viewer.arSupported,
      hasWebXR: Boolean(navigator.xr),
      hasBinding: typeof globalThis.XRGPUBinding !== 'undefined',
    });
    const parts = [header];
    if (reason) {
      parts.push(el('p', 'ui-notice', t.reasons[reason]), el('p', 'ui-muted', t.needs));
    } else {
      parts.push(el('p', 'ui-notice', status.features.length ? t.after : t.before));
    }
    parts.push(el('h3', null, t.list), list.element);

    if (typeof viewer.arMarker === 'function') {
      card ??= viewer.arMarker();
      card.className = 'ar-card';
      card.setAttribute('role', 'img');
      card.setAttribute('aria-label', t.markerAlt);
      const print = button('ui-pill', t.print);
      print.id = 'ar-marker-print';
      print.addEventListener('click', () => printMarker(card));
      const download = button('ui-pill', t.download);
      download.id = 'ar-marker-download';
      download.addEventListener('click', () => {
        const a = el('a');
        a.href = card.toDataURL('image/png');
        a.download = 'ar-marker-card.png';
        a.click();
      });
      const actions = el('div', 'ar-card-actions');
      actions.append(print, download);
      const words = el('div', 'ar-card-words');
      words.append(el('p', null, t.marker), actions);
      const marker = el('div', 'ar-marker');
      marker.append(card, words);
      parts.push(el('h3', null, t.markerTitle), marker);
    }
    // The second card (render/xr-markers.mjs): turning it turns the placed organ.
    if (typeof viewer.arCard === 'function') {
      turntable ??= viewer.arCard('turntable');
      turntable.className = 'ar-card';
      turntable.setAttribute('role', 'img');
      turntable.setAttribute('aria-label', t.turntableAlt);
      const print = button('ui-pill', t.print);
      print.id = 'ar-turntable-print';
      print.addEventListener('click', () => printMarker(turntable));
      const download = button('ui-pill', t.download);
      download.id = 'ar-turntable-download';
      download.addEventListener('click', () => {
        const a = el('a');
        a.href = turntable.toDataURL('image/png');
        a.download = 'ar-turntable-card.png';
        a.click();
      });
      const actions = el('div', 'ar-card-actions');
      actions.append(print, download);
      const words = el('div', 'ar-card-words');
      words.append(el('p', null, t.turntable), actions);
      const block = el('div', 'ar-marker');
      block.append(turntable, words);
      parts.push(el('h3', null, t.turntableTitle), block);
    }
    dialog.replaceChildren(...parts);
  }

  onLanguageChange(() => {
    if (dialog.open) render();
  });
  return {
    open() {
      render();
      dialog.showModal();
    },
  };
}
