// Track C: zoom buttons (+ / −) and keys (+ / − / 0) for the 3D view, on top of the mouse wheel
// and pinch that the camera controls already handle. Built on the viewer's public
// getViewState / setViewState, so the zoom limits set by the renderer (Track A) still apply.
import { getLanguage, onLanguageChange } from '../learn/language.mjs';
import { ZOOM_STEP, zoomCamera } from './zoomCamera.mjs';

const DURATION = 220; // ms, eased

const TEXT = {
  en: { group: 'Zoom', in: 'Zoom in (+)', out: 'Zoom out (−)' },
  fr: { group: 'Zoom', in: 'Zoomer (+)', out: 'Dézoomer (−)' },
};

const ease = (t) => 1 - (1 - t) ** 3;

/** Whether a key press was typed into a text field (then it is not a shortcut). */
function isTyping(event) {
  const t = event.target;
  return Boolean(t?.closest?.('input, textarea, select, [contenteditable="true"]'));
}

/**
 * @param {{ getViewState(): object, setViewState(s: object): boolean, onARChange?: Function }} viewer
 * @param {{ resetView?: () => void }} [options] the 0 key resets the view
 * @returns {{ element: HTMLElement, zoom(factor: number): void }}
 */
export function createZoom(viewer, { resetView } = {}) {
  const group = document.createElement('div');
  group.className = 'ui-zoom';
  group.setAttribute('role', 'group');
  const zoomIn = makeButton('+');
  const zoomOut = makeButton('−');
  zoomIn.id = 'zoom-in';
  zoomOut.id = 'zoom-out';
  group.append(zoomIn, zoomOut);

  let frame = 0;
  function zoom(factor) {
    const state = viewer.getViewState();
    if (!state?.camera) return;
    cancelAnimationFrame(frame);
    const from = state.camera;
    const to = zoomCamera(from, factor);
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const start = performance.now();
    const step = (now) => {
      const t = reduced ? 1 : Math.min((now - start) / DURATION, 1);
      const k = ease(t);
      const position = from.position.map((p, i) => p + (to.position[i] - p) * k);
      viewer.setViewState({ camera: { position, target: to.target } });
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  zoomIn.addEventListener('click', () => zoom(ZOOM_STEP));
  zoomOut.addEventListener('click', () => zoom(1 / ZOOM_STEP));

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e) || group.closest('[hidden]')) return;
    if (e.key === '+' || e.key === '=') zoom(ZOOM_STEP);
    else if (e.key === '-' || e.key === '_') zoom(1 / ZOOM_STEP);
    else if (e.key === '0' && resetView) resetView();
    else return;
    e.preventDefault();
  });

  function render() {
    const text = TEXT[getLanguage()] ?? TEXT.en;
    group.setAttribute('aria-label', text.group);
    for (const [b, label] of [
      [zoomIn, text.in],
      [zoomOut, text.out],
    ]) {
      b.title = label;
      b.setAttribute('aria-label', label);
    }
  }
  render();
  onLanguageChange(render);

  return { element: group, zoom };
}

function makeButton(symbol) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ui-round ui-glass';
  b.textContent = symbol;
  return b;
}
