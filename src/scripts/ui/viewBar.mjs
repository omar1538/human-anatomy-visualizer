// Bottom-right bar: choose the organ (heart, lungs, ...), x-ray mode, name labels on the model, and
// share the current view as a link.
// Own file and own styles, so the toolbar (toolbar.mjs) can take these controls over later
// without a merge conflict.
import '../../styles/viewBar.css';
import { getLanguage, onLanguageChange, localized } from '../learn/language.mjs';
import { viewLink } from '../share/link.mjs';

const TEXT = {
  en: {
    organ: 'Organ',
    loading: (p) => (p == null ? 'Loading…' : `Loading… ${p} %`),
    failed: 'This organ could not be loaded.',
    xray: 'X-ray',
    xrayTitle:
      'See through the structures, with a bright outline (shows how they sit inside each other)',
    labels: 'Labels',
    labelsTitle: 'Show the names of the layers and of the selected structure on the model',
    share: 'Share',
    shareTitle: 'Copy a link to this exact view (organ, angle, layers, cut, selection)',
    copied: 'Link copied',
    copyFailed: 'Copy this link:',
  },
  fr: {
    organ: 'Organe',
    loading: (p) => (p == null ? 'Chargement…' : `Chargement… ${p} %`),
    failed: "Cet organe n'a pas pu être chargé.",
    xray: 'Rayons X',
    xrayTitle:
      'Voir à travers les structures, avec un contour lumineux (montre comment elles s’emboîtent)',
    labels: 'Étiquettes',
    labelsTitle: 'Afficher les noms des calques et de la structure sélectionnée sur le modèle',
    share: 'Partager',
    shareTitle: 'Copier un lien vers cette vue exacte (organe, angle, calques, coupe, sélection)',
    copied: 'Lien copié',
    copyFailed: 'Copiez ce lien :',
  },
};

const el = (tag, className) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
};

/** @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer */
export function mountViewBar(viewer) {
  const bar = el('div', 'view-bar');
  bar.id = 'view-bar';

  // ---- Organ menu (only when there is more than one organ) ----
  const organs = viewer.organs();
  const organLabel = el('label', 'view-bar-organ');
  const organText = el('span', 'view-bar-label');
  const select = el('select', 'view-bar-select');
  select.id = 'organ-select';
  organLabel.append(organText, select);
  organLabel.hidden = organs.length < 2;

  // ---- X-ray ----
  const xray = el('button', 'view-bar-btn');
  xray.type = 'button';
  xray.id = 'xray-toggle';
  xray.addEventListener('click', () => {
    viewer.setXRay(!viewer.isXRay());
    sync();
  });

  // ---- Labels ----
  const labels = el('button', 'view-bar-btn');
  labels.type = 'button';
  labels.id = 'labels-toggle';
  const labelText = (id) => localized(viewer.organ(id)?.name, getLanguage()) || id;
  labels.addEventListener('click', () => {
    viewer.setLabels(!viewer.areLabelsOn(), { text: labelText });
    render();
  });

  // ---- Share ----
  const share = el('button', 'view-bar-btn');
  share.type = 'button';
  share.id = 'share-view';

  const status = el('div', 'view-bar-status');
  status.setAttribute('role', 'status'); // read out by screen readers
  const linkBox = el('input', 'view-bar-link');
  linkBox.readOnly = true;
  linkBox.hidden = true;

  bar.append(organLabel, xray, labels, share, status, linkBox);
  document.body.append(bar);

  let statusTimer;
  function say(text, { keep = false } = {}) {
    clearTimeout(statusTimer);
    status.textContent = text;
    if (!keep && text) statusTimer = setTimeout(() => (status.textContent = ''), 2500);
  }

  select.addEventListener('change', async () => {
    const t = TEXT[getLanguage()];
    const id = select.value;
    select.disabled = true;
    say(t.loading(null), { keep: true });
    const shown = await viewer.showOrgan(id, {
      onProgress: (r) => say(TEXT[getLanguage()].loading(Math.round(r * 100)), { keep: true }),
    });
    select.disabled = false;
    if (shown) say('');
    else {
      say(TEXT[getLanguage()].failed);
      select.value = viewer.getModelId() ?? '';
    }
  });
  viewer.onModelChange((id) => (select.value = id ?? ''));

  share.addEventListener('click', async () => {
    const t = TEXT[getLanguage()];
    const link = viewLink(viewer.getViewState(), location.href);
    linkBox.hidden = true;
    try {
      await navigator.clipboard.writeText(link);
      say(t.copied);
    } catch {
      // No clipboard (plain http, permission refused): show the link so it can be copied by hand.
      say(t.copyFailed, { keep: true });
      linkBox.value = link;
      linkBox.hidden = false;
      linkBox.focus();
      linkBox.select();
    }
  });

  viewer.onARChange((active) => (bar.hidden = active));

  // Pressed states. X-ray can also change through a shared link or the console, and the viewer has
  // no event for it, so it is read again whenever the user comes back to the bar.
  function sync() {
    xray.setAttribute('aria-pressed', String(viewer.isXRay()));
    labels.setAttribute('aria-pressed', String(viewer.areLabelsOn()));
  }
  bar.addEventListener('pointerenter', sync);
  bar.addEventListener('focusin', sync);

  function render() {
    const lang = getLanguage();
    const t = TEXT[lang];
    organText.textContent = t.organ;
    const current = viewer.getModelId() ?? '';
    select.replaceChildren(
      ...organs.map(({ id, name }) => {
        const option = el('option');
        option.value = id;
        option.textContent = localized(name, lang) || id;
        return option;
      }),
    );
    select.value = current;
    xray.textContent = t.xray;
    xray.title = t.xrayTitle;
    labels.textContent = t.labels;
    labels.title = t.labelsTitle;
    sync();
    // The labels follow the interface language.
    if (viewer.areLabelsOn()) viewer.setLabels(true, { text: labelText });
    share.textContent = t.share;
    share.title = t.shareTitle;
  }
  onLanguageChange(render);
  render();
}
