// Application entry point.
import { createViewer } from './render/index.mjs';
import { loadGLB, loadOrganIndex } from './render/loader.mjs';
import { isOrganId, organModelUrl } from './render/catalogue.mjs';
import { createPlaceholderBody } from './render/placeholder.mjs';
import { mountDevPanel } from './dev/devPanel.mjs';
import { registerServiceWorker } from './pwa/register.mjs';
import { mountLearnMode } from './learn/learnMode.mjs';
import { mountUI } from './ui/toolbar.mjs';
import { mountViewBar } from './ui/viewBar.mjs';
import { readViewParam } from './share/link.mjs';
import { showWebGPUUnavailable } from './ui/unsupported.mjs';

// Registered first, so the app shell is cached even if the viewer fails to start.
registerServiceWorker();

const container = document.getElementById('viewer');

// The models and their metadata follow docs/DATA_CONTRACT.md (Track B). The heart opens first;
// ?organ=<id> opens another organ of the catalogue (assets/models/<id>.glb).
// ?view=<state> is a shared lesson link (share/link.mjs): its organ opens first, then its view.
// ?model=<url> loads any GLB, and ?model=placeholder shows the stand-in body.
const DEFAULT_ORGAN = 'heart';
const ORGANS_URL = 'assets/data/organs.json';

/** @returns {Promise<{ model: object, id: string | null }>} id null: not an organ of the catalogue */
async function loadModel(url, id) {
  if (url === 'placeholder') return { model: createPlaceholderBody(), id: null };
  try {
    return { model: await loadGLB(url), id };
  } catch (error) {
    console.error(`Model ${url} could not be loaded, showing the placeholder body:`, error);
    return { model: createPlaceholderBody(), id: null };
  }
}

const params = new URLSearchParams(location.search);
const sharedView = readViewParam(location.search);
const askedOrgan = sharedView?.organ ?? params.get('organ');
const organId = isOrganId(askedOrgan) ? askedOrgan : DEFAULT_ORGAN;
const [first, meta] = await Promise.all([
  params.has('model')
    ? loadModel(params.get('model'), null)
    : loadModel(organModelUrl(organId), organId),
  loadOrganIndex(ORGANS_URL),
]);

let viewer;
try {
  viewer = await createViewer({ container, model: first.model, meta, modelId: first.id });
} catch (error) {
  // WebGPU only: without it there is no viewer, so explain why instead of a blank page.
  if (error?.name !== 'WebGPUUnavailableError') throw error;
  console.error(error);
  showWebGPUUnavailable(container, error);
}

if (viewer) {
  mountUI(viewer, meta);
  mountViewBar(viewer); // before Learn mode, whose bottom sheet must cover it on phones
  mountLearnMode(viewer, meta);
  // After the interface, so Learn mode opens the shared selection's record.
  if (sharedView && !viewer.setViewState(sharedView)) {
    console.warn('The shared view could not be applied (its organ could not be loaded).');
  }
  // The developer panel (backend, raw ids, test controls) only with ?dev in the URL.
  if (params.has('dev')) mountDevPanel(viewer);

  // Handy for debugging and automated tests.
  window.viewer = viewer;
}
