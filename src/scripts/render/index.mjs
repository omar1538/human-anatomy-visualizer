// Track A: public API of the rendering layer. Tracks B and C only use this file.
import * as THREE from 'three/webgpu';
import { createRenderer } from './renderer.mjs';
import { createScene, computeFraming, frameObject } from './scene.mjs';
import { createControls } from './controls.mjs';
import { createLayers } from './layers.mjs';
import { createPicker } from './picking.mjs';
import { createAR } from './xr.mjs';
import { createMarkerCanvas } from './xr-marker.mjs';
import { createCardCanvas } from './xr-markers.mjs';
import { createFlow, CYCLE, DEFAULT_BPM } from './flow.mjs';
import { createSlicer } from './slicing.mjs';
import { createXRay } from './xray.mjs';
import { createFrameMeter } from './perf.mjs';
import { createFlight, framingFor } from './camera.mjs';
import { captureViewState, parseViewState } from './viewstate.mjs';
import { createOrganCache, isOrganId, organCatalogue, organModelUrl } from './catalogue.mjs';
import { loadGLB } from './loader.mjs';
import { createLabelLayer, labelTargets } from './labels.mjs';

const FLY_DURATION_MS = 700;
const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * @param {object} options
 * @param {HTMLElement} options.container element that will hold the canvas
 * @param {import('three').Object3D} options.model root of the loaded model (GLB scene or placeholder)
 * @param {Record<string, {system?: string}>} [options.meta] organ metadata by id (organs.json)
 * @param {string | null} [options.modelId] id of the first organ (for getModelId)
 * @param {(id: string, onProgress?: (ratio: number) => void) => Promise<import('three').Object3D>}
 * [options.loadOrgan] how showOrgan() gets an organ's model (default: its GLB, see catalogue.mjs)
 */
export async function createViewer({
  container,
  model,
  meta = {},
  modelId = null,
  loadOrgan = (id, onProgress) => loadGLB(organModelUrl(id), onProgress),
}) {
  const { renderer, backend, arSupported } = await createRenderer(container);
  const { scene, camera } = createScene(container.clientWidth / container.clientHeight);
  // The stage always holds the current organ. Picking and the render loop work on the stage, so
  // they survive an organ switch; layers, slicing and x-ray are rebuilt for each organ (attach).
  const stage = new THREE.Group();
  stage.name = 'stage';
  scene.add(stage);
  let currentId = modelId;
  // organs.json for every organ: showOrgan() passes it to each organ it shows.
  const allMeta = meta;
  const organs = createOrganCache(loadOrgan);
  if (modelId) organs.set(modelId, model); // the first organ is already loaded
  let organRequest = 0; // the latest showOrgan() call wins; setModel() cancels them all
  let disposed = false;

  // The default view depends on the screen shape, so it is recomputed when the screen changes.
  let home = frameObject(camera, model);
  const controls = createControls(camera, renderer.domElement);
  controls.target.copy(home.target);
  // Zoom limits follow the model's size: a 15 cm heart needs a much closer camera than a body.
  const applyZoomLimits = () => {
    const homeDistance = home.position.distanceTo(home.target);
    controls.minDistance = homeDistance * 0.15;
    controls.maxDistance = homeDistance * 6;
  };
  applyZoomLimits();
  controls.update();
  // Until the user rotates, zooms or pans, a resize or rotation re-fits the model. After that,
  // their view is kept and only the default view used by "Reset view" is updated.
  let userMoved = false;
  controls.addEventListener('start', () => (userMoved = true));

  let layers, slicer, xray;
  let flow = null; // blood-flow particles (flow.mjs); null for an organ without them
  let flowOn = false; // what the user asked for; kept across organ switches
  let flowClock = 0; // performance.now() of the last flow step
  let flowRate = DEFAULT_BPM; // heart rate of the flow, kept across organ switches
  let isolatedId = null; // id passed to isolate(), or null
  /** Builds the per-organ parts for `organ` and puts it on the stage. */
  function attach(organ, organMeta) {
    model = organ;
    meta = organMeta;
    stage.add(organ);
    layers = createLayers(organ, organMeta);
    slicer = createSlicer({ scene: stage, model: organ }); // moves the organ into its clipping group
    xray = createXRay({ model: organ });
    flow = createFlow(organ); // next to the organ, in its clipping group: the cut applies to it
    flow?.attach();
    flow?.onReady(() => (needsRender = true));
    flow?.setRate(flowRate);
    flow?.setVisible(flowOn);
    flowClock = performance.now();
  }
  /** Removes the current organ and undoes everything attach() changed on it. */
  function detach() {
    flow?.dispose(); // before the slicer removes the clipping group it is in
    flow = null;
    xray.dispose(); // puts the normal materials back
    slicer.dispose(); // removes the cut fills and the clipping group
    layers.reset(); // a cached organ must come back with all its layers on
    stage.remove(model);
  }
  attach(model, meta);
  const modelListeners = new Set();

  // Name labels over the model (off by default). `labelText` gives the text for an id.
  const nameOf = (id) => {
    const name = (meta[id] ?? allMeta[id])?.name;
    return (typeof name === 'string' ? name : name?.en) || id;
  };
  const labels = createLabelLayer({ container, camera });
  let labelsOn = false;
  let labelText = nameOf;
  const listeners = new Set();
  let needsRender = true;
  // The wheel moves the camera inside its own event, so the loop's controls.update() may see no
  // movement left: without this, a zoom only shows at the next movement or tap.
  controls.addEventListener('change', () => (needsRender = true));

  const picker = createPicker({
    camera,
    domElement: renderer.domElement,
    root: stage,
    // A click goes through the parts the slicing plane has removed.
    accept: (hit) => slicer.keeps(hit.point),
    onChange: (id, mesh) => {
      needsRender = true;
      // Choosing another structure during AR swaps the organ already placed in the room.
      if (ar.isActive()) ar.selectionChanged();
      listeners.forEach((cb) => cb(id, mesh));
    },
  });

  const arListeners = new Set();
  const ar = createAR({
    renderer,
    scene,
    camera,
    getModel: () => model,
    picker,
    // The copy placed in AR always uses the normal materials: no highlight, no x-ray.
    prepareCopy: (fn) => picker.withoutHighlight(() => xray.withoutXRay(fn)),
    // The label layer shows the placed structure's name, in the language setLabels() was given.
    labelText: () => {
      const id = picker.selected()?.name ?? currentId;
      return id ? labelText(id) : null;
    },
    onChange(active) {
      controls.enabled = !active; // in AR the camera follows the phone
      flow?.setVisible(flowOn && !active); // the flow stays with the 3D view, not the AR copy
      labels.setVisible(labelsOn && !active); // HTML labels cannot follow the organ in AR
      needsRender = true;
      arListeners.forEach((cb) => cb(active));
    },
  });

  // Camera flight in progress (flyTo), advanced by the render loop below.
  let flight = null; // { path, resolve }
  function endFlight(reachedEnd) {
    if (!flight) return;
    const { resolve } = flight;
    flight = null;
    resolve(reachedEnd);
  }
  // The user grabbing the view stops the flight where it is.
  controls.addEventListener('start', () => endFlight(false));

  function setXRay(enabled) {
    // The highlight is moved from the old materials to the new ones.
    picker.withoutHighlight(() => xray.set(enabled));
    slicer.refresh(); // open meshes: give the normal materials their slicing side again
    needsRender = true;
  }

  function isolate(id) {
    const object = id ? model.getObjectByName(id) : null;
    let hasMesh = false;
    object?.traverse((o) => (hasMesh ||= o.isMesh));
    if (id && !hasMesh) return false; // unknown id, or nothing to show: keep the current view
    isolatedId = id || null;
    layers.isolate(id ? object : null);
    needsRender = true;
    return true;
  }

  let measuring = null; // { meter, promise, resolve } while measureFps() runs
  function endMeasure(result) {
    if (!measuring) return;
    const { resolve } = measuring;
    measuring = null;
    resolve(result);
  }
  function countFrame() {
    if (measuring?.meter.add(performance.now())) endMeasure(measuring.meter.result());
  }

  // Render on demand: draw only when the camera moved or the state changed (saves battery).
  renderer.setAnimationLoop((time, frame) => {
    if (ar.isActive()) {
      // The phone is always moving in AR, so every frame must be drawn.
      ar.update(frame);
      renderer.render(scene, camera);
      countFrame();
      return;
    }
    if (flight) {
      const step = flight.path.at(performance.now());
      camera.position.copy(step.position);
      controls.target.copy(step.target);
      needsRender = true;
      if (step.done) endFlight(true);
    }
    if (flow?.isVisible()) {
      // The particles move every frame: step the compute shader on the GPU, then draw.
      const now = performance.now();
      flow.step((now - flowClock) / 1000);
      flowClock = now;
      // Null while the paths are still being built (in a worker, the first time it is shown).
      const node = flow.computeNode;
      if (node) renderer.compute(node);
      needsRender = true;
    }
    const moved = controls.update();
    if (moved || needsRender || measuring) {
      renderer.render(scene, camera);
      if (labelsOn) updateLabels();
      countFrame();
      needsRender = false;
    }
  });

  function updateLabels() {
    const targets = labelTargets(
      layers.systems(),
      (s) => layers.isSystemVisible(s),
      picker.selected()?.name ?? null,
    );
    labels.update(targets, (id) => model.getObjectByName(id), labelText);
  }

  /** Puts `organ` on screen in place of the current model (setModel and showOrgan). */
  function replaceModel(organ, organMeta, id) {
    if (organ === model) {
      currentId = id;
      return true;
    }
    endFlight(false);
    const keepXRay = xray.isEnabled();
    picker.clear(); // unhighlights the old organ and tells onSelect listeners
    isolatedId = null;
    detach();
    labels.clear(); // the new organ has other ids
    attach(organ, organMeta);
    if (keepXRay) setXRay(true);
    currentId = id;
    home = frameObject(camera, model);
    controls.target.copy(home.target);
    applyZoomLimits();
    controls.update();
    userMoved = false;
    needsRender = true;
    modelListeners.forEach((cb) => cb(id));
    return true;
  }

  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // In AR the phone drives the camera: leave the 3D view alone until AR ends.
    if (!ar.isActive()) {
      if (userMoved) {
        home = computeFraming(camera, model);
      } else {
        home = frameObject(camera, model);
        controls.target.copy(home.target);
        applyZoomLimits();
        controls.update();
      }
    }
    needsRender = true;
  });
  resize.observe(container);

  return {
    /** 'WebGPU' or 'WebGL 2' */
    backend,
    /** Whether this device can start an AR session. */
    arSupported,
    /**
     * Starts AR. Call it from a user gesture such as a click. In AR, each tap places the
     * selected organ (or the whole model if none is selected), or moves it if already placed.
     * @param {{ overlay?: HTMLElement, size?: number }} [options] `overlay` stays visible during
     * the session; `size` is the placed object's largest dimension in metres
     */
    enterAR(options) {
      if (!arSupported) return Promise.reject(new Error('AR is not available on this device'));
      return ar.enter(options);
    },
    exitAR: () => ar.exit(),
    isInAR: () => ar.isActive(),
    /**
     * The WebXR features of the AR mode: for each, whether it was asked for and granted
     * (`enabled` is null when the browser does not say), and what is live right now (planes and
     * meshes detected, light estimate, depth occlusion, anchor, hands, marker, label layer).
     * For an "AR features" panel in the overlay. See docs/RENDERING_API.md#ar-features.
     */
    arStatus: () => ar.status(),
    /**
     * AR debug views. `depthView`: the depth image as grey levels (to check occlusion lines up).
     * `environment`: show or hide the detected planes grid and the room wireframe (default shown).
     * @param {{ depthView?: boolean, environment?: boolean }} options
     */
    setARDebug: (options) => ar.setDebug(options),
    /**
     * The marker card for AR image tracking, as a canvas to show, print (15 cm wide) or download
     * with `canvas.toDataURL()`. While the phone sees the printed card, the organ stands on it.
     * @returns {HTMLCanvasElement}
     */
    arMarker: () => createMarkerCanvas(),
    /**
     * One of the AR cards as a canvas: 'stand' (the organ stands on it, same as arMarker) or
     * 'turntable' (turning it turns the placed organ). Both print 15 cm wide.
     * @param {'stand' | 'turntable'} id
     * @returns {HTMLCanvasElement}
     */
    arCard: (id) => createCardCanvas(id),
    /**
     * Leaves the placed organ in the room on its own anchor; the next tap places a new copy.
     * @returns {boolean} false when nothing is placed
     */
    arPin: () => ar.pin(),
    /** Removes the organs pinned with arPin. */
    arClearPins: () => ar.clearPins(),
    /**
     * Places the organ by itself on the nearest detected table (else the floor).
     * @returns {boolean} false while no table or floor has been detected
     */
    arAutoPlace: () => ar.autoPlace(),
    /**
     * Remembers where the placed organ stands (WebXR persistent anchor): the next AR session in
     * this room shows it there again.
     * @returns {Promise<'saved' | 'nothing-placed' | 'no-anchor' | 'unsupported' | 'failed'>}
     */
    arRememberSpot: () => ar.rememberSpot(),
    /** Forgets the spots remembered with arRememberSpot. */
    arForgetSpots: () => ar.forgetSpots(),
    /** Called with true or false when AR starts or ends. Returns an unsubscribe function. */
    onARChange(cb) {
      arListeners.add(cb);
      return () => arListeners.delete(cb);
    },
    /** @returns {string[]} system ids present in the model */
    systems: () => layers.systems(),
    setSystemVisible(system, visible) {
      layers.setSystemVisible(system, visible);
      needsRender = true;
    },
    isSystemVisible: (system) => layers.isSystemVisible(system),
    /**
     * Shows only one organ or group and hides everything else; null shows everything again.
     * Layers still apply on top: a structure whose layer is off stays hidden.
     * @param {string | null} id organ or group id
     * @returns {boolean} false for an unknown id (nothing changes)
     */
    isolate,
    /** @returns {string | null} the id of the isolated organ or group, or null */
    getIsolated: () => isolatedId,
    /**
     * Cuts the model with a plane and fills the cut surface.
     * @param {{ axis?: 'x' | 'y' | 'z', position?: number, flip?: boolean }} [options]
     * `axis`: 'x' left-right, 'y' top-bottom, 'z' front-back (default). `position` goes from 0 to 1
     * across the model (default 0.5). By default the part towards +axis is removed; `flip` swaps sides.
     */
    setSlice(options) {
      slicer.set(options);
      needsRender = true;
    },
    clearSlice() {
      slicer.clear();
      needsRender = true;
    },
    /** @returns {{ axis: string, position: number, flip: boolean } | null} the current cut */
    getSlice: () => slicer.get(),
    /**
     * X-ray mode: every structure becomes see-through with a bright outline (shaders.mjs).
     * Selection, layers and slicing keep working; organs placed in AR keep their normal look.
     * @param {boolean} enabled
     */
    setXRay,
    /** @returns {boolean} whether x-ray mode is on */
    isXRay: () => xray.isEnabled(),
    /**
     * Blood flow: thousands of particles moved by a WebGPU compute shader, in step with a real
     * cardiac cycle. Heart: blue on the right side (to the lungs), red on the left (to the body);
     * blood crosses each valve only while it is open, and the atria then the ventricles contract.
     * Lungs: blue in from the pulmonary arteries, turning red in each lobe's capillaries, out
     * through the pulmonary veins, pulsing with each heartbeat. Drawn over the walls. Stays on
     * across organ switches; organs without a known flow show none.
     * @param {boolean} enabled
     * @param {{ bpm?: number }} [options] heart rate, 40 to 180 beats per minute (default 70)
     * @returns {boolean} whether the organ on screen has a blood flow
     */
    setBloodFlow(enabled, { bpm } = {}) {
      flowOn = Boolean(enabled);
      if (bpm !== undefined) flowRate = bpm;
      flow?.setRate(flowRate);
      flow?.setVisible(flowOn && !ar.isActive());
      flowClock = performance.now();
      needsRender = true;
      return flow !== null;
    },
    /** @returns {boolean} whether blood flow is on (and the organ on screen has one) */
    isBloodFlow: () => flowOn && flow !== null,
    /** @returns {boolean} whether the organ on screen has a blood flow to show */
    hasBloodFlow: () => flow !== null,
    /**
     * The heartbeat driving the flow, for a display such as "70 bpm · systole".
     * @returns {{ bpm: number, phase: number, stage: string } | null} `phase`: 0..1 through the
     * beat; `stage`: 'atrial systole', 'ventricular systole' or 'diastole'. null without a flow
     */
    heartbeat() {
      if (!flow) return null;
      const { phase } = flow.cycle();
      const stage =
        phase < CYCLE.atrialSystole[1]
          ? 'atrial systole'
          : phase < CYCLE.ventricularSystole[1]
            ? 'ventricular systole'
            : 'diastole';
      return { bpm: flow.rate(), phase, stage };
    },
    /** Selects an organ or a group (for example 'valves') by id; pass null to clear. */
    select: (id) => picker.selectById(id),
    /**
     * Metadata record for an organ or group id, from organs.json, or null if there is none.
     * Used by Learn mode to show the name, function and facts in English or French.
     */
    organ: (id) => meta[id] ?? allMeta[id] ?? null,
    /**
     * Called with (id | null, object | null) whenever the selection changes. `object` is the
     * selected mesh, or a group when a group id was selected. Returns an unsubscribe function.
     */
    onSelect(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /**
     * Moves the camera smoothly to frame an organ or a group, keeping the current viewing angle.
     * Used by Track C's search. It does not select: call `select(id)` too if needed.
     * The flight stops if the user grabs the view. Instant when the user prefers reduced motion.
     * @param {string} id organ or group id
     * @param {{ duration?: number }} [options] flight time in milliseconds (default 700, 0 = jump)
     * @returns {Promise<boolean>} true once the camera arrived; false for an unknown id, a structure
     * with nothing visible, or a flight that was interrupted
     */
    flyTo(id, { duration = FLY_DURATION_MS } = {}) {
      const object = id ? model.getObjectByName(id) : null;
      const direction = camera.position.clone().sub(controls.target);
      const goal = object && framingFor(object, camera.fov, direction);
      if (!goal || ar.isActive()) return Promise.resolve(false);
      endFlight(false);
      userMoved = true; // a deliberate view: a resize must not re-fit the whole model over it
      const ms = prefersReducedMotion() ? 0 : Math.max(0, duration);
      return new Promise((resolve) => {
        flight = {
          path: createFlight(
            { position: camera.position, target: controls.target },
            goal,
            ms,
            performance.now(),
          ),
          resolve,
        };
        needsRender = true;
      });
    },
    /**
     * The current view as plain data (camera, selection, hidden layers, slice, x-ray), small
     * enough to put in a link. See docs/RENDERING_API.md#view-state.
     */
    getViewState: () =>
      captureViewState({
        camera: { position: camera.position, target: controls.target },
        selection: picker.selected()?.name ?? null,
        systems: layers.systems(),
        isSystemVisible: (s) => layers.isSystemVisible(s),
        slice: slicer.get(),
        xray: xray.isEnabled(),
        isolated: isolatedId,
        organ: currentId,
      }),
    /**
     * Restores a view from `getViewState()`, for example from a lesson link. Accepts the object
     * or its JSON text. Invalid parts are ignored, missing parts are left as they are.
     * A view of another organ is refused: call `await showOrgan(state.organ)` first.
     * @returns {boolean} false if the state could not be used at all, or is for another organ
     */
    setViewState(input) {
      const state = parseViewState(input);
      if (!state) return false;
      if (state.organ && state.organ !== currentId) return false;
      endFlight(false);
      if (state.camera) {
        camera.position.fromArray(state.camera.position);
        controls.target.fromArray(state.camera.target);
        controls.update();
        userMoved = true; // the link's view must survive a resize or a phone rotation
      }
      if (state.hidden) {
        const hidden = new Set(state.hidden);
        for (const system of layers.systems()) layers.setSystemVisible(system, !hidden.has(system));
      }
      if (state.slice === null) slicer.clear();
      else if (state.slice) slicer.set(state.slice);
      if (state.xray !== undefined) setXRay(state.xray);
      if (state.isolated !== undefined) isolate(state.isolated);
      if (state.selection !== undefined) picker.selectById(state.selection);
      needsRender = true;
      return true;
    },
    /** Fits the whole model to the current screen shape and forgets the user's view. */
    resetView() {
      endFlight(false);
      home = frameObject(camera, model);
      controls.target.copy(home.target);
      applyZoomLimits();
      controls.update();
      userMoved = false;
      needsRender = true;
    },
    /**
     * Replaces the organ on screen, for example when the user picks another organ. Selection,
     * isolation and the cut are cleared; x-ray mode stays as it is. The new organ is framed.
     * The old one is not disposed, so it can be shown again later without loading it again.
     * @param {import('three').Object3D} organ the new model (GLB scene)
     * @param {Record<string, object>} [organMeta] its organs.json, indexed by id
     * @param {{ id?: string | null }} [options] the organ's id, returned by getModelId()
     * @returns {boolean} false during AR (the organ cannot change during a session)
     */
    setModel(organ, organMeta = {}, { id = null } = {}) {
      if (!organ?.isObject3D) throw new TypeError('setModel needs a Three.js object');
      if (ar.isActive()) return false;
      organRequest += 1; // an organ still downloading for showOrgan() must not replace this one
      return replaceModel(organ, organMeta, id);
    },
    /**
     * Shows an organ of the catalogue by id, for example `'lungs'`. Its model is downloaded the first
     * time (`assets/models/<id>.glb`) and kept, so showing it again is instant. Same rules as
     * setModel: selection, isolation and the cut are cleared, x-ray stays, the organ is framed.
     * @param {string} id organ id, from organs()
     * @param {{ onProgress?: (ratio: number) => void }} [options] download progress, 0 to 1
     * @returns {Promise<boolean>} true once the organ is on screen (or already was); false for an
     * invalid id, a download that failed, during AR, or when another organ was asked for meanwhile
     */
    async showOrgan(id, { onProgress } = {}) {
      if (!isOrganId(id) || ar.isActive()) return false;
      if (id === currentId) return true;
      const request = ++organRequest;
      let organ;
      try {
        organ = await organs.get(id, onProgress);
      } catch (error) {
        console.error(`Organ "${id}" could not be loaded:`, error);
        return false;
      }
      if (request !== organRequest || disposed || ar.isActive()) return false;
      return replaceModel(organ, allMeta, id);
    },
    /**
     * The organs the app can show, from organs.json (one record per organ root, data contract v2).
     * With organs.json v1.0, only the heart.
     * @returns {{ id: string, name: { en: string, fr: string } }[]}
     */
    organs: () => organCatalogue(allMeta),
    /**
     * Name labels on the model: every visible layer, and the selected structure (highlighted).
     * Hidden during AR. Call again with a new `text` when the interface language changes.
     * @param {boolean} enabled
     * @param {{ text?: (id: string) => string }} [options] the label text for an id; default:
     * the English name from organs.json, else the id
     */
    setLabels(enabled, { text } = {}) {
      labelsOn = Boolean(enabled);
      if (text) labelText = text;
      labels.setVisible(labelsOn && !ar.isActive());
      needsRender = true; // the labels are placed after the next frame is drawn
    },
    /** @returns {boolean} whether the labels are on */
    areLabelsOn: () => labelsOn,
    /** @returns {string | null} the id given for the organ on screen */
    getModelId: () => currentId,
    /**
     * Called with the new organ's id after setModel. The layers list changes with the organ, so a
     * layers panel should rebuild itself here. Returns an unsubscribe function.
     */
    onModelChange(cb) {
      modelListeners.add(cb);
      return () => modelListeners.delete(cb);
    },
    /** Visible triangles and meshes (one draw call each), for performance budgets. */
    stats() {
      let triangles = 0;
      let drawCalls = 0;
      model.traverse((o) => {
        if (!o.isMesh || !o.visible || o.userData.sliceHelper) return;
        const g = o.geometry;
        triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
        drawCalls += 1;
      });
      return { triangles, drawCalls };
    },
    /**
     * Measures the frame rate (docs/TEST_PLAN.md). Every frame is drawn while it runs, then
     * drawing on demand resumes. Rotate the model meanwhile, and keep the tab visible: browsers
     * stop drawing hidden tabs. A second call while measuring returns the same promise.
     * @param {{ seconds?: number }} [options] default 10
     * @returns {Promise<{ fps: number, avgFrameMs: number, worstFrameMs: number, frames: number, slowFrames: number } | null>}
     * null if the viewer was disposed meanwhile; slowFrames counts frames over 50 ms
     */
    measureFps({ seconds = 10 } = {}) {
      if (!(seconds > 0 && seconds <= 120)) {
        return Promise.reject(new RangeError('seconds must be between 0 and 120'));
      }
      if (!measuring) {
        let resolve;
        const promise = new Promise((r) => (resolve = r));
        measuring = { meter: createFrameMeter(seconds * 1000), promise, resolve };
      }
      return measuring.promise;
    },
    dispose() {
      disposed = true;
      labels.dispose();
      endFlight(false);
      endMeasure(null);
      ar.dispose();
      xray.dispose();
      slicer.dispose();
      resize.disconnect();
      picker.dispose();
      controls.dispose();
      renderer.setAnimationLoop(null);
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
