// Track C: main interface. The top bar (header.mjs) and the tools over the 3D view (layers,
// slicing, x-ray, labels, reset view), plus the AR overlay. (Slicing controls added by Track A; they call viewer.setSlice / clearSlice.)
// Replaces the temporary dev panel (still available with ?dev in the URL).
// Inter: the iOS-like font for non-Apple devices, bundled so it works offline (base.css).
import '@fontsource-variable/inter';
import '../../styles/ui.css';
import { getLanguage, onLanguageChange, localized } from '../learn/language.mjs';
import { createHeader } from './header.mjs';
import { createSearch } from './search.mjs';
import { toggleIsolation, onIsolationChange } from './isolate.mjs';
import { createQuiz } from '../quiz/quizMode.mjs';
import { createARFeaturesOverlay } from './arPanel.mjs';
import { createARCard } from './arCard.mjs';
import { createARTools } from './arTools.mjs';
// Last, so its button styles win over ui.css, learnMode.css and quiz.css.
import './liquidGlass.mjs';

const TEXT = {
  en: {
    toolbar: 'Controls',
    layers: 'Layers',
    showHide: (name) => `Show or hide: ${name}`,
    select: (name) => `Select ${name} and read about it`,
    reset: 'Reset view',
    labels: 'Labels',
    labelsTitle: 'Show the names on the model',
    arHint:
      'Point at a surface and tap to place. Tap the organ to learn about a part; tap elsewhere to move it.',
    arExit: 'Exit AR',
    arFailed: 'AR could not start:',
    notice: 'Educational use only, not a medical tool.',
    slice: 'Slice',
    sliceTitle: 'Cut the organ to see inside',
    sliceAxes: { '': 'Off', z: 'Front-back', x: 'Left-right', y: 'Top-bottom' },
    slicePosition: 'Cut position',
    sliceFlip: 'Keep the other half',
    xray: 'X-ray',
    xrayTitle: 'See through the structures (outlines only)',
    flow: 'Blood flow',
    flowTitle: 'Show the blood flowing with the heartbeat',
    isolate: 'Isolate',
    isolateTitle: 'Show only the selected structure',
    isolateNone: 'Select a structure first, then show it alone',
    showAll: 'Show all',
    showAllTitle: 'Show the whole organ again',
  },
  fr: {
    toolbar: 'Commandes',
    layers: 'Calques',
    showHide: (name) => `Afficher ou masquer : ${name}`,
    select: (name) => `Sélectionner ${name} et lire sa fiche`,
    reset: 'Réinitialiser la vue',
    labels: 'Étiquettes',
    labelsTitle: 'Afficher les noms sur le modèle',
    arHint:
      "Visez une surface et touchez pour placer. Touchez l'organe pour découvrir une partie ; touchez ailleurs pour le déplacer.",
    arExit: 'Quitter la RA',
    arFailed: "La RA n'a pas pu démarrer :",
    notice: 'Usage pédagogique uniquement, pas un outil médical.',
    slice: 'Coupe',
    sliceTitle: "Couper l'organe pour voir l'intérieur",
    sliceAxes: { '': 'Aucune', z: 'Avant-arrière', x: 'Gauche-droite', y: 'Haut-bas' },
    slicePosition: 'Position de la coupe',
    sliceFlip: "Garder l'autre moitié",
    xray: 'Rayons X',
    xrayTitle: 'Voir à travers les structures (contours seulement)',
    flow: 'Flux sanguin',
    flowTitle: 'Montrer le sang qui circule au rythme du cœur',
    isolate: 'Isoler',
    isolateTitle: 'Afficher seulement la structure sélectionnée',
    isolateNone: "Sélectionnez d'abord une structure pour l'afficher seule",
    showAll: 'Tout afficher',
    showAllTitle: "Réafficher tout l'organe",
  },
};

const SLICE_AXES = ['', 'z', 'x', 'y']; // '' = no cut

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

// Phones start with the layers list closed, so the model gets the screen.
const isNarrow = () => window.matchMedia('(max-width: 640px)').matches;

/**
 * @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer
 * @param {Record<string, object>} meta organs.json indexed by id
 */
export function mountUI(viewer, meta = {}) {
  const root = el('div', 'ui-root');
  root.id = 'ui';

  // ---- Tools over the 3D view: layers, slice, x-ray ----
  const bar = el('div', 'ui-tools');
  bar.setAttribute('role', 'toolbar');
  const layersToggle = button('ui-pill', '');
  layersToggle.id = 'layers-toggle';
  layersToggle.setAttribute('aria-controls', 'layers');
  const reset = button('ui-round ui-glass', '⟲');
  reset.id = 'reset-view';
  reset.addEventListener('click', () => viewer.resetView());
  const sliceToggle = button('ui-pill', '');
  sliceToggle.id = 'slice-toggle';
  sliceToggle.setAttribute('aria-controls', 'slice-panel');
  // Search: a pick can turn a hidden layer back on; reflect it in the switches.
  const search = createSearch(viewer, meta, { onChange: () => syncBoxes() });
  search.toggle.className = 'ui-round';
  // X-ray: see-through structures with bright outlines (viewer.setXRay). Stays on across organs.
  const xrayButton = button('ui-pill', '');
  xrayButton.id = 'xray-toggle';
  xrayButton.addEventListener('click', () => {
    viewer.setXRay(!viewer.isXRay());
    syncXRay();
  });
  // Blood flow (Track A's setBloodFlow): off until pressed; only for organs that have one.
  let flowButton = null;
  if (typeof viewer.setBloodFlow === 'function') {
    flowButton = button('ui-pill', '');
    flowButton.id = 'flow-toggle';
    flowButton.addEventListener('click', () => {
      viewer.setBloodFlow(!viewer.isBloodFlow());
      syncFlow();
    });
  }
  // Labels: names on the model (Track A's setLabels), only when the viewer has them.
  let labelsButton = null;
  const labelText = (id) => localized(viewer.organ(id)?.name, getLanguage()) || id;
  if (typeof viewer.setLabels === 'function') {
    labelsButton = button('ui-pill', '');
    labelsButton.id = 'labels-toggle';
    labelsButton.addEventListener('click', () => {
      viewer.setLabels(!viewer.areLabelsOn(), { text: labelText });
      render();
    });
  }
  // Isolate: shows only the selected structure; pressed again, shows everything. The Learn panel's
  // name card has the same button (isolate.mjs keeps the two in step).
  const isolateButton = button('ui-pill', '');
  isolateButton.id = 'isolate-toggle';
  let selectedId = null;
  isolateButton.addEventListener('click', () => {
    if (viewer.getIsolated() || selectedId) toggleIsolation(viewer, meta, selectedId);
  });
  viewer.onSelect((id) => {
    selectedId = id;
    syncIsolate();
  });
  onIsolationChange(() => {
    syncBoxes(); // isolating can turn a hidden layer back on
    syncIsolate();
  });
  bar.append(layersToggle, sliceToggle, isolateButton, xrayButton);
  if (flowButton) bar.append(flowButton);
  if (labelsButton) bar.append(labelsButton);
  bar.append(reset);

  // ---- Layers list ----
  const layers = el('div', 'ui-layers');
  layers.id = 'layers';
  let layersOpen = !isNarrow();
  layersToggle.addEventListener('click', () => {
    layersOpen = !layersOpen;
    render();
  });
  // One row per layer of the organ on screen. Rebuilt when the organ changes (onModelChange),
  // since every organ has its own layers (heart: chambers, valves...; lungs: lobes, bronchi).
  const layerRow = (system) => {
    const row = el('div', 'ui-layer');
    const box = el('input');
    box.type = 'checkbox';
    box.className = 'ui-switch';
    box.setAttribute('role', 'switch');
    box.id = `layer-${system}`;
    box.dataset.system = system;
    box.checked = viewer.isSystemVisible(system);
    box.addEventListener('change', () => viewer.setSystemVisible(system, box.checked));
    const name = button('ui-layer-name', '');
    name.dataset.selectGroup = system;
    name.addEventListener('click', () => {
      // Selecting a hidden layer would highlight nothing: show it first.
      if (!viewer.isSystemVisible(system)) {
        viewer.setSystemVisible(system, true);
        box.checked = true;
      }
      viewer.select(system);
    });
    row.append(box, name);
    return { system, box, name, row };
  };
  const layerList = el('div', 'ui-layer-list');
  let rows = [];
  function buildRows() {
    rows = viewer.systems().map(layerRow);
    layerList.replaceChildren(...rows.map((r) => r.row));
  }
  buildRows();
  const notice = el('p', 'ui-notice-line');
  layers.append(layerList, notice);

  // ---- Slicing (Track A API: viewer.setSlice / clearSlice / getSlice) ----
  const slicePanel = el('div', 'ui-slice');
  slicePanel.id = 'slice-panel';
  let sliceOpen = false;
  sliceToggle.addEventListener('click', () => {
    sliceOpen = !sliceOpen;
    render();
  });
  const axisGroup = el('div', 'ui-segmented ui-slice-axes');
  axisGroup.setAttribute('role', 'group');
  const axisButtons = SLICE_AXES.map((axis) => {
    const b = button('ui-segment', '');
    b.dataset.sliceAxis = axis;
    b.addEventListener('click', () => {
      sliceAxis = axis;
      applySlice();
    });
    return b;
  });
  axisGroup.append(...axisButtons);
  const positionLabel = el('label', 'ui-slice-row');
  const positionText = el('span');
  const position = el('input');
  position.type = 'range';
  position.id = 'slice-position-ui';
  position.min = '0';
  position.max = '100';
  position.value = '50';
  position.addEventListener('input', applySlice);
  positionLabel.append(positionText, position);
  const flipLabel = el('label', 'ui-slice-row ui-slice-flip');
  const flip = el('input');
  flip.type = 'checkbox';
  flip.id = 'slice-flip-ui';
  flip.addEventListener('change', applySlice);
  const flipText = el('span');
  flipLabel.append(flip, flipText);
  slicePanel.append(axisGroup, positionLabel, flipLabel);
  let sliceAxis = '';

  function applySlice() {
    if (sliceAxis) {
      viewer.setSlice({
        axis: sliceAxis,
        position: Number(position.value) / 100,
        flip: flip.checked,
      });
    } else {
      viewer.clearSlice();
    }
    syncSlice();
  }

  // Reflects the viewer's current cut, which the ?dev panel can also change.
  function syncSlice() {
    const current = viewer.getSlice();
    sliceAxis = current ? current.axis : '';
    if (current) {
      position.value = String(Math.round(current.position * 100));
      flip.checked = current.flip;
    }
    axisButtons.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.sliceAxis === sliceAxis)),
    );
    position.disabled = !sliceAxis;
    flip.disabled = !sliceAxis;
  }

  // ---- AR (only where the device supports it): started from the top bar's "View in AR" ----
  let startAR = null;
  let arStatus = null;
  let arHint = null;
  let arExit = null;
  if (viewer.arSupported) {
    arStatus = el('p', 'ui-ar-status');
    arStatus.setAttribute('role', 'status');
    // Stays visible over the camera image during the session.
    const overlay = el('div', 'ui-ar-overlay');
    overlay.id = 'ar-overlay';
    arHint = el('p');
    arExit = button('ui-pill', '');
    // Without this, tapping the button would also place the organ.
    arExit.addEventListener('beforexrselect', (e) => e.preventDefault());
    arExit.addEventListener('click', () => viewer.exitAR());
    overlay.append(arHint, arExit);
    // The live list of WebXR features (Track A's viewer.arStatus).
    if (typeof viewer.arStatus === 'function') {
      overlay.append(createARFeaturesOverlay(viewer).element);
    }
    // Place on the table, pin, remember the spot, and what the room says (Track A's AR tools).
    if (typeof viewer.arPin === 'function') overlay.append(createARTools(viewer).element);
    // The tapped part's name and role (render/xr.mjs selects it).
    overlay.append(createARCard(viewer, meta).element);
    document.body.append(overlay);
    startAR = () => {
      arStatus.textContent = '';
      viewer.enterAR({ overlay }).catch((error) => {
        arStatus.textContent = `${TEXT[getLanguage()].arFailed} ${error.message}`;
      });
    };
    viewer.onARChange((active) => overlay.classList.toggle('is-active', active));
  }

  // Quiz mode takes the Learn panel's place while it is open; the top bar's Explore / Quiz
  // buttons open and close it.
  const quiz = createQuiz(viewer, meta, { onClose: () => header.setMode('explore') });
  const header = createHeader(viewer, {
    searchToggle: search.toggle,
    onEnterAR: startAR,
    onMode(mode) {
      if (mode === 'quiz') quiz.open();
      else quiz.close();
      header.setMode(mode);
    },
  });
  root.append(header.element, bar, search.panel, layers, slicePanel);
  if (arStatus) root.append(arStatus);

  document.body.append(root);
  viewer.onARChange((active) => (root.hidden = active));

  // Keep the checkboxes right if visibility changes elsewhere (for example the ?dev panel).
  const syncBoxes = () => rows.forEach((r) => (r.box.checked = viewer.isSystemVisible(r.system)));

  function render() {
    const lang = getLanguage();
    const t = TEXT[lang];
    bar.setAttribute('aria-label', t.toolbar);
    layersToggle.textContent = t.layers;
    layersToggle.setAttribute('aria-expanded', String(layersOpen));
    layers.hidden = !layersOpen;
    reset.title = t.reset;
    reset.setAttribute('aria-label', t.reset);
    if (labelsButton) {
      labelsButton.textContent = t.labels;
      labelsButton.title = t.labelsTitle;
      labelsButton.setAttribute('aria-pressed', String(viewer.areLabelsOn()));
      // The labels follow the interface language.
      if (viewer.areLabelsOn()) viewer.setLabels(true, { text: labelText });
    }
    for (const r of rows) {
      const label = localized(meta[r.system]?.name, lang) || r.system;
      r.name.textContent = label;
      r.name.title = t.select(label);
      r.box.setAttribute('aria-label', t.showHide(label));
    }
    notice.textContent = t.notice;
    sliceToggle.textContent = t.slice;
    sliceToggle.title = t.sliceTitle;
    sliceToggle.setAttribute('aria-expanded', String(sliceOpen));
    slicePanel.hidden = !sliceOpen;
    axisGroup.setAttribute('aria-label', t.slice);
    axisButtons.forEach((b) => (b.textContent = t.sliceAxes[b.dataset.sliceAxis]));
    positionText.textContent = t.slicePosition;
    flipText.textContent = t.sliceFlip;
    syncSlice();
    if (arHint) {
      arHint.textContent = t.arHint;
      arExit.textContent = t.arExit;
    }
    syncBoxes();
    syncXRay();
    syncFlow();
    syncIsolate();
  }

  // Reflects the viewer's isolation, which a shared link or the ?dev panel can also change.
  function syncIsolate() {
    const t = TEXT[getLanguage()];
    const isolated = viewer.getIsolated() !== null;
    isolateButton.textContent = isolated ? t.showAll : t.isolate;
    isolateButton.title = isolated ? t.showAllTitle : selectedId ? t.isolateTitle : t.isolateNone;
    isolateButton.setAttribute('aria-pressed', String(isolated));
    // Not `disabled`: a disabled button shows no tooltip, and the tooltip says what to do.
    isolateButton.setAttribute('aria-disabled', String(!isolated && !selectedId));
  }

  // Reflects the viewer's x-ray mode, which a shared link or the ?dev panel can also change.
  function syncXRay() {
    const t = TEXT[getLanguage()];
    xrayButton.textContent = t.xray;
    xrayButton.title = t.xrayTitle;
    xrayButton.setAttribute('aria-pressed', String(viewer.isXRay()));
  }

  // Reflects the blood flow; hidden for organs without one.
  function syncFlow() {
    if (!flowButton) return;
    const t = TEXT[getLanguage()];
    flowButton.hidden = !viewer.hasBloodFlow();
    flowButton.textContent = t.flow;
    flowButton.title = t.flowTitle;
    flowButton.setAttribute('aria-pressed', String(viewer.isBloodFlow()));
  }

  // The viewer has no "visibility changed" event, so refresh the boxes whenever the user comes
  // back to the interface (pointer or keyboard).
  root.addEventListener('pointerenter', syncBoxes);
  root.addEventListener('focusin', syncBoxes);
  root.addEventListener('pointerenter', syncSlice);
  root.addEventListener('focusin', syncSlice);
  root.addEventListener('pointerenter', syncXRay);
  root.addEventListener('focusin', syncXRay);
  root.addEventListener('pointerenter', syncFlow);
  root.addEventListener('focusin', syncFlow);
  root.addEventListener('pointerenter', syncIsolate);
  root.addEventListener('focusin', syncIsolate);

  // Another organ: new layers list; setModel also cleared the cut, so the slice panel follows.
  viewer.onModelChange(() => {
    buildRows();
    render();
  });

  onLanguageChange(render);
  render();
}
