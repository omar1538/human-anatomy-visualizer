// Track A: WebXR augmented reality. Places the selected organ (or the whole model)
// in the user's real space, on a detected surface or floating in front of the phone.
// With an overlay, touch gestures turn and resize the placed organ (gestures.mjs).
// A tap on the placed organ selects the part under the finger (the tap's WebXR input ray); a tap
// anywhere else places or moves the organ.
// The session asks for every WebXR feature the AR mode uses (xr-features.mjs); each one is
// switched on only if the browser grants it: anchors (here), light estimation (xr-lighting.mjs),
// depth occlusion (xr-depth.mjs), plane and mesh detection (xr-environment.mjs), hand tracking
// (xr-hands.mjs), image tracking (xr-marker.mjs) and a quad layer for the label (xr-label.mjs).
import * as THREE from 'three/webgpu';
import { createGestureTracker } from './gestures.mjs';
import { buildSessionInits, featureReport, mayUse, requestARSession } from './xr-features.mjs';
import { createARLighting } from './xr-lighting.mjs';
import { createDepthOcclusion } from './xr-depth.mjs';
import { createEnvironmentView } from './xr-environment.mjs';
import { createHands } from './xr-hands.mjs';
import { createMarkerTracker, markerTrackedImages } from './xr-marker.mjs';
import { createLabelLayer } from './xr-label.mjs';

const DEFAULT_SIZE_M = 0.4; // an organ at life size is too small to study on a phone
const FLOAT_DISTANCE_M = 0.8; // used when no surface has been detected yet
const SUPPORT_CHECK_TIMEOUT_MS = 3000;
// Pinch limits, relative to the size it was placed at (0.4 m by default: from 10 cm to 1.6 m).
export const MIN_AR_SCALE = 0.25;
export const MAX_AR_SCALE = 4;
const HIGHLIGHT = new THREE.Color(0xffb703); // the same orange as the 3D view's selection
const HIGHLIGHT_INTENSITY = 0.6;

/** Whether `object` is `ancestor` or inside it. */
function isInside(object, ancestor) {
  for (let o = object; o; o = o.parent) if (o === ancestor) return true;
  return false;
}

/** Whether `object` and its parents up to `root` are all visible (hidden layers are not hit). */
function isShownIn(object, root) {
  for (let o = object; o && o !== root; o = o.parent) if (!o.visible) return false;
  return root.visible;
}

/**
 * The name of the structure a WebXR input ray hits on the placed copy, or null.
 * The ray comes from the input source's target ray pose: on a phone, a line from the screen
 * through the point the finger touched; with a headset controller or a hand, where it points.
 * @param {{ transform: { matrix: ArrayLike<number> } } | null} rayPose
 * @param {THREE.Object3D} object the placed copy
 * @param {THREE.Raycaster} [raycaster]
 * @returns {string | null}
 */
export function structureOnRay(rayPose, object, raycaster = new THREE.Raycaster()) {
  if (!rayPose || !object) return null;
  const matrix = new THREE.Matrix4().fromArray(rayPose.transform.matrix);
  raycaster.ray.origin.setFromMatrixPosition(matrix);
  raycaster.ray.direction.set(0, 0, -1).transformDirection(matrix); // a ray points along its -Z
  object.updateMatrixWorld(true);
  const hit = raycaster
    .intersectObject(object, true)
    .find((h) => h.object.isMesh && isShownIn(h.object, object));
  return hit?.object.name || null;
}

/**
 * Some browsers never answer the support check. The app waits for this result before it
 * starts, so a time limit keeps the 3D viewer working there, without AR.
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>} whether this browser and device can start an AR session
 */
export async function isARSupported(timeoutMs = SUPPORT_CHECK_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    const check = navigator.xr?.isSessionSupported('immersive-ar');
    return (await Promise.race([check, timeout])) === true;
  } catch {
    return false; // for example blocked by a permissions policy
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds a copy of `source` that stands on its pivot's origin, facing +Z,
 * with its largest dimension equal to `size` metres. The original is not modified.
 * The copy gets its own materials, so later highlights on the original do not show on it.
 * @param {THREE.Object3D} source
 * @param {{ size?: number, showAll?: boolean }} [options] `showAll` also shows meshes hidden by a
 * layer (used for an explicit selection); otherwise hidden layers stay hidden in the copy
 * @returns {{ object: THREE.Group, height: number, dispose: () => void }}
 */
export function buildPlacement(source, { size = DEFAULT_SIZE_M, showAll = false } = {}) {
  source.updateWorldMatrix(true, false);
  const copy = source.clone(true);
  copy.visible = true; // the original may be hidden during the session
  // Slicing helpers (cut-surface fills) are not part of the anatomy: leave them out of the copy.
  const helpers = [];
  copy.traverse((o) => o.userData.sliceHelper && helpers.push(o));
  helpers.forEach((o) => o.removeFromParent());
  const materials = [];
  copy.traverse((o) => {
    if (showAll) o.visible = true;
    if (o.isMesh && o.material && !Array.isArray(o.material)) {
      o.material = o.material.clone();
      materials.push(o.material);
    }
  });
  source.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);

  const box = new THREE.Box3().setFromObject(copy);
  const dimensions = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const scale = size / (Math.max(dimensions.x, dimensions.y, dimensions.z) || 1);

  const inner = new THREE.Group();
  inner.add(copy);
  inner.scale.setScalar(scale);
  inner.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);

  const object = new THREE.Group();
  object.add(inner);

  return {
    object,
    height: dimensions.y * scale,
    // Geometry is shared with the original, so only the materials made for this copy are released.
    dispose: () => materials.forEach((m) => m.dispose()),
  };
}

function createReticle() {
  const geometry = new THREE.RingGeometry(0.06, 0.08, 32).rotateX(-Math.PI / 2);
  const reticle = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0xffffff }));
  reticle.matrixAutoUpdate = false; // set directly from the hit test pose
  reticle.visible = false;
  return reticle;
}

/**
 * @param {object} options
 * @param {THREE.WebGPURenderer} options.renderer
 * @param {THREE.Scene} options.scene
 * @param {THREE.PerspectiveCamera} options.camera
 * @param {THREE.Object3D} [options.model] placed when no organ is selected
 * @param {() => THREE.Object3D} [options.getModel] the current model, when the viewer can swap it
 * @param {ReturnType<typeof import('./picking.mjs').createPicker>} options.picker
 * @param {(active: boolean) => void} options.onChange called when a session starts or ends
 * @param {() => string | null} [options.labelText] the name shown above the placed organ
 * @param {(id: string) => void} [options.onPick] a tap on the placed organ hit this structure
 */
export function createAR({
  renderer,
  scene,
  camera,
  model,
  getModel = () => model,
  picker,
  onChange,
  // Puts the model's normal look back while the copy is made (index.mjs adds x-ray to this).
  prepareCopy = (fn) => picker.withoutHighlight(fn),
  labelText = () => null,
  // The tracked-image entries for image tracking (replaced in tests, where there is no canvas).
  markerImages = markerTrackedImages,
  // The label's 2D canvas (replaced in tests); undefined keeps the module's default.
  makeLabelCanvas,
  // A tap on a part of the placed organ selects it, like a click in the 3D view.
  onPick = (id) => picker.selectById(id),
}) {
  const reticle = createReticle();
  const target = new THREE.Vector3();
  const cameraPosition = new THREE.Vector3();
  const cameraDirection = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  // The copy's materials lit up for the selected part: material -> its emissive before.
  let marked = new Map();

  let session = null;
  let hitTestSource = null;
  let saved = null;
  let size = DEFAULT_SIZE_M;
  let placed = null;
  let placedSource = null;
  let gestureRoot = null; // the overlay element that receives the touches, during a session
  let savedTouchAction = '';
  let features = []; // featureReport() of the current session
  let referenceSpace = null;

  // Anchors: the placed organ follows an XRAnchor, which the browser keeps on the same real spot.
  let anchor = null;
  let anchorRequest = 0; // the latest request wins; older promises delete their anchor
  let reanchor = false; // set after a hand grab: anchor again on the next frame

  // Image tracking: while the printed marker is seen, the organ stands on it. A tap takes it off
  // the card until the card is lost and found again.
  let onMarker = false;
  let markerWasTracked = false;

  // Built before the first session so the marker image is ready when the user taps "View in AR".
  let trackedImages = null;
  const lighting = createARLighting(scene);
  const depth = createDepthOcclusion();
  const environment = createEnvironmentView();
  const marker = createMarkerTracker();
  const label = createLabelLayer({ renderer, scene, makeCanvas: makeLabelCanvas });
  const hands = createHands({
    renderer,
    scene,
    getPlaced: () => placed?.object ?? null,
    onGrab(grabbing) {
      if (grabbing) {
        dropAnchor(); // the hand moves it now
        onMarker = false;
      } else {
        reanchor = true;
      }
    },
  });

  const gestures = createGestureTracker({
    onTurn(radians) {
      if (placed) placed.object.rotation.y += radians;
    },
    onScale(factor) {
      if (!placed) return;
      const scale = placed.object.scale.x * factor;
      placed.object.scale.setScalar(Math.min(Math.max(scale, MIN_AR_SCALE), MAX_AR_SCALE));
    },
  });
  const pointerHandlers = {
    pointerdown: (e) => gestures.down(e.pointerId, e.clientX, e.clientY),
    pointermove: (e) => gestures.move(e.pointerId, e.clientX, e.clientY),
    pointerup: (e) => gestures.up(e.pointerId),
    pointercancel: (e) => gestures.up(e.pointerId),
  };
  function listenToGestures(root) {
    gestureRoot = root;
    savedTouchAction = root.style.touchAction;
    root.style.touchAction = 'none'; // the browser must not scroll or zoom the page instead
    for (const [type, fn] of Object.entries(pointerHandlers)) root.addEventListener(type, fn);
  }
  function stopGestures() {
    if (!gestureRoot) return;
    for (const [type, fn] of Object.entries(pointerHandlers))
      gestureRoot.removeEventListener(type, fn);
    gestureRoot.style.touchAction = savedTouchAction;
    gestureRoot = null;
  }

  function dropAnchor() {
    anchorRequest += 1; // an anchor still being created is deleted when it arrives
    anchor?.delete?.();
    anchor = null;
  }

  /**
   * Anchors the placed organ where it stands now. On a detected surface the anchor is made from
   * the hit test result, so the browser ties it to that surface; otherwise at the organ's pose.
   * Must run while `frame` is active (during a select event or an animation frame).
   */
  function anchorPlaced(frame, hit = null) {
    dropAnchor();
    if (!placed || !frame || !mayUse(features, 'anchors')) return;
    const request = anchorRequest;
    let promise;
    try {
      if (hit?.createAnchor) {
        promise = hit.createAnchor();
      } else if (frame.createAnchor && typeof XRRigidTransform === 'function') {
        const { position: p, quaternion: q } = placed.object;
        const pose = new XRRigidTransform(
          { x: p.x, y: p.y, z: p.z },
          { x: q.x, y: q.y, z: q.z, w: q.w },
        );
        promise = frame.createAnchor(pose, referenceSpace);
      }
    } catch (error) {
      console.warn('AR anchor could not be created:', error);
      return;
    }
    Promise.resolve(promise)
      .then((created) => {
        if (!created) return;
        if (request !== anchorRequest || !session) created.delete?.();
        else anchor = created;
      })
      .catch((error) => console.warn('AR anchor could not be created:', error));
  }

  /** Each frame: puts the organ back on its anchor, which the browser may have refined. */
  function followAnchor(frame) {
    if (!anchor || !frame.trackedAnchors?.has(anchor)) return;
    const pose = frame.getPose(anchor.anchorSpace, referenceSpace);
    if (pose) placed?.object.position.copy(pose.transform.position);
  }

  /** Puts the current selection on the marker card (placing it first if needed). */
  function putOnMarker(position) {
    if (!placed) {
      const current = currentSource();
      placed = buildCopy(current);
      placedSource = current.source;
      scene.add(placed.object);
      const pose = renderer.xr.getCamera().matrixWorld;
      cameraPosition.setFromMatrixPosition(pose);
      placed.object.rotation.y = Math.atan2(
        cameraPosition.x - position.x,
        cameraPosition.z - position.z,
      );
    }
    dropAnchor(); // the card moves: the organ follows the card, not a fixed spot
    placed.object.position.set(position.x, position.y, position.z);
  }

  function unmark() {
    marked.forEach(({ color, intensity }, material) => {
      material.emissive.copy(color);
      material.emissiveIntensity = intensity;
    });
    marked = new Map();
  }

  /** Lights up `selection` on the placed copy, which has its own materials (buildPlacement). */
  function mark(selection) {
    unmark();
    if (!placed || !selection || selection === placedSource) return;
    placed.object.getObjectByName(selection.name)?.traverse((o) => {
      const material = o.isMesh ? o.material : null;
      if (!material?.emissive || marked.has(material)) return;
      marked.set(material, {
        color: material.emissive.clone(),
        intensity: material.emissiveIntensity,
      });
      material.emissive.copy(HIGHLIGHT);
      material.emissiveIntensity = HIGHLIGHT_INTENSITY;
    });
  }

  function removePlaced() {
    if (!placed) return;
    unmark();
    dropAnchor();
    scene.remove(placed.object);
    placed.dispose();
    placed = null;
    placedSource = null;
  }

  /** What a tap puts in the room: the selection (organ or group), or the whole model. */
  function currentSource() {
    const selection = picker.selected();
    return { selection, source: selection ?? getModel() };
  }
  function buildCopy({ selection, source }) {
    // Copied without the highlight or x-ray, so it shows the structure's real colours.
    return prepareCopy(() => buildPlacement(source, { size, showAll: Boolean(selection) }));
  }

  /**
   * After the selection changed. A part of what is already placed (a tap on it), or no selection,
   * is lit up on the copy, which stays. Anything else replaces the copy, at the same place, angle
   * and size. Nothing happens before the first tap.
   */
  function syncPlacement() {
    if (!placed) return;
    const current = currentSource();
    if (!current.selection || isInside(current.selection, placedSource)) {
      mark(current.selection);
      return;
    }
    const old = placed.object;
    const next = buildCopy(current);
    next.object.position.copy(old.position);
    next.object.quaternion.copy(old.quaternion);
    next.object.scale.copy(old.scale);
    removePlaced();
    placed = next;
    placedSource = current.source;
    scene.add(placed.object);
  }

  /** Tap: puts the current selection in the room, or moves it there if already placed. */
  function place(event) {
    if (gestures.isGesture()) return; // the end of a drag or a pinch, not a tap
    // A hand's pinch also sends "select": once the organ is placed, hands grab it instead.
    if (event?.inputSource?.hand && placed) return;
    if (hands.isGrabbing()) return;
    // A tap on the placed organ: learn about the part under the finger, the organ stays put.
    const space = event?.inputSource?.targetRaySpace;
    if (placed && space && event.frame && referenceSpace) {
      const id = structureOnRay(
        event.frame.getPose(space, referenceSpace),
        placed.object,
        raycaster,
      );
      if (id) {
        onPick(id);
        return;
      }
    }
    onMarker = false; // a tap takes the organ off the marker card
    const first = !placed;
    if (first) {
      const current = currentSource();
      placed = buildCopy(current);
      placedSource = current.source;
      scene.add(placed.object);
    } else {
      syncPlacement();
    }

    // The XR camera's matrixWorld holds the phone's pose for the current frame.
    const pose = renderer.xr.getCamera().matrixWorld;
    cameraPosition.setFromMatrixPosition(pose);
    if (reticle.visible) {
      target.setFromMatrixPosition(reticle.matrix);
    } else {
      cameraDirection.set(0, 0, -1).transformDirection(pose);
      target.copy(cameraPosition).addScaledVector(cameraDirection, FLOAT_DISTANCE_M);
      target.y -= (placed.height * placed.object.scale.y) / 2;
    }
    placed.object.position.copy(target);
    // Upright, facing the user when first placed. A move keeps the angle the user turned it to.
    if (first) {
      placed.object.rotation.y = Math.atan2(
        cameraPosition.x - target.x,
        cameraPosition.z - target.z,
      );
    }
    // The select event's frame is active during the event: anchor the organ where it now is.
    const frame = event?.frame;
    const hit =
      reticle.visible && hitTestSource && frame?.getHitTestResults
        ? frame.getHitTestResults(hitTestSource)[0]
        : null;
    anchorPlaced(frame, hit);
  }

  function cleanup() {
    if (!session) return;
    session = null;
    hitTestSource = null; // the browser cancels hit test sources when the session ends
    stopGestures();
    removePlaced();
    scene.remove(reticle);
    reticle.visible = false;
    lighting.stop();
    depth.stop();
    environment.stop();
    hands.stop();
    marker.stop();
    label.stop();
    scene.remove(depth.mesh, environment.group);
    referenceSpace = null;
    onMarker = false;
    markerWasTracked = false;
    reanchor = false;

    scene.background = saved.background;
    saved.model.visible = saved.modelVisible;
    camera.position.copy(saved.position);
    camera.quaternion.copy(saved.quaternion);
    camera.near = saved.near;
    camera.far = saved.far;
    camera.fov = saved.fov;
    camera.updateProjectionMatrix();
    onChange(false);
  }

  return {
    isActive: () => session !== null,

    /** Must be called from a user gesture such as a click: browsers require it. */
    async enter({ overlay, size: requestedSize = DEFAULT_SIZE_M } = {}) {
      if (session) return;
      // The renderer is WebGPU only, so 'webgpu' (the WebXR/WebGPU binding) is required; every
      // other feature is optional, and the request falls back to fewer features if refused.
      trackedImages ??= await markerImages();
      const { session: xrSession, init } = await requestARSession(
        navigator.xr,
        buildSessionInits({ overlay, trackedImages }),
      );
      features = featureReport(xrSession, init.optionalFeatures);
      if (session) {
        // enter() was called twice quickly: keep the first session.
        await xrSession.end().catch(() => {});
        return;
      }

      session = xrSession;
      size = requestedSize;
      saved = {
        background: scene.background,
        model: getModel(),
        modelVisible: getModel().visible,
        position: camera.position.clone(),
        quaternion: camera.quaternion.clone(),
        near: camera.near,
        far: camera.far,
        fov: camera.fov,
      };
      scene.background = null; // transparent, so the phone's camera image shows through
      saved.model.visible = false;
      scene.add(reticle);
      if (overlay) listenToGestures(overlay);
      xrSession.addEventListener('select', place);
      xrSession.addEventListener('end', cleanup);

      try {
        renderer.xr.setReferenceSpaceType('local');
        await renderer.xr.setSession(xrSession);
      } catch (error) {
        cleanup();
        await xrSession.end().catch(() => {});
        throw error;
      }
      referenceSpace = renderer.xr.getReferenceSpace();
      onChange(true);

      // Each feature module starts only if its feature was granted; a failure switches off that
      // feature alone, never the session.
      scene.add(depth.mesh, environment.group);
      if (mayUse(features, 'depth-sensing')) depth.start(xrSession);
      if (mayUse(features, 'hand-tracking')) hands.start();
      // The label always starts: a WebXR quad layer if 'layers' was granted, else a panel.
      label.start(xrSession, referenceSpace);
      const starts = [];
      if (mayUse(features, 'light-estimation')) starts.push(lighting.start(xrSession));
      if (mayUse(features, 'image-tracking')) starts.push(marker.start(xrSession));
      await Promise.allSettled(starts);

      try {
        const viewerSpace = await xrSession.requestReferenceSpace('viewer');
        const source = await xrSession.requestHitTestSource({ space: viewerSpace });
        if (session === xrSession) hitTestSource = source;
      } catch (error) {
        // Surface detection is optional: a tap then places the organ in front of the phone.
        console.warn('AR surface detection is unavailable:', error);
      }
    },

    exit: () => session?.end(),

    /**
     * What the AR session uses right now: each WebXR feature (asked for, granted) and what the
     * modules are doing with it. Empty `features` before the first session.
     */
    status() {
      return {
        active: session !== null,
        features: features.map((f) => ({ ...f })),
        live: {
          surfaceUnderReticle: reticle.visible,
          anchored: anchor !== null,
          lightEstimate: lighting.isActive(),
          depthOcclusion: depth.isActive(),
          ...environment.counts(),
          handsTracked: hands.tracked(),
          marker: marker.state(),
          label: label.mode(),
        },
      };
    },

    /** Debug views: the depth image as grey levels, and the plane grid / room wireframe. */
    setDebug({ depthView, environment: showEnvironment } = {}) {
      if (depthView !== undefined) depth.setDebug(depthView);
      if (showEnvironment !== undefined) environment.setVisible(showEnvironment);
    },

    /** Call when the selection changes: the placed organ becomes the new selection, in place. */
    selectionChanged() {
      if (session) syncPlacement();
    },

    /** The placed copy's root (position, rotation.y, scale), or null before the first tap. */
    placedObject: () => placed?.object ?? null,

    /**
     * Call once per XR frame. Moves the reticle onto the surface the phone points at, and runs
     * every feature module for this frame.
     */
    update(frame) {
      const results = hitTestSource && frame ? frame.getHitTestResults(hitTestSource) : [];
      const pose = results[0]?.getPose(renderer.xr.getReferenceSpace());
      reticle.visible = Boolean(pose);
      if (pose) reticle.matrix.fromArray(pose.transform.matrix);
      if (!session || !frame) return;

      lighting.update(frame);
      depth.update(frame, referenceSpace);
      environment.update(frame, referenceSpace);
      hands.update();

      const card = marker.update(frame, referenceSpace);
      if (card && !markerWasTracked) onMarker = true; // the card was just found (again)
      // The card was just lost: leave the organ where the card was last seen, anchored there.
      if (!card && markerWasTracked && onMarker && placed) anchorPlaced(frame);
      markerWasTracked = Boolean(card);
      if (card && onMarker && !hands.isGrabbing()) putOnMarker(card);
      else if (!hands.isGrabbing()) followAnchor(frame);

      if (reanchor && placed && !hands.isGrabbing()) {
        reanchor = false;
        anchorPlaced(frame);
      }

      const viewer = renderer.xr.getCamera().matrixWorld;
      cameraPosition.setFromMatrixPosition(viewer);
      let top = null;
      if (placed) {
        const box = new THREE.Box3().setFromObject(placed.object);
        top = { x: (box.min.x + box.max.x) / 2, y: box.max.y, z: (box.min.z + box.max.z) / 2 };
      }
      label.update(frame, { text: placed ? labelText() : null, top, viewer: cameraPosition });
    },

    dispose() {
      session?.end();
      reticle.geometry.dispose();
      reticle.material.dispose();
      depth.dispose();
      environment.dispose();
      hands.dispose();
    },
  };
}
