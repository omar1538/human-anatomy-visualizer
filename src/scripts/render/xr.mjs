// Track A: WebXR augmented reality. Places the selected organ (or the whole model)
// in the user's real space, on a detected surface or floating in front of the phone.
// With an overlay, touch gestures turn and resize the placed organ (gestures.mjs).
// A tap on the placed organ selects the part under the finger (the tap's WebXR input ray); a tap
// anywhere else places or moves the organ.
// The session asks for every WebXR feature the AR mode uses (xr-features.mjs); each one is
// switched on only if the browser grants it: anchors (here), light estimation (xr-lighting.mjs),
// depth occlusion (xr-depth.mjs), plane and mesh detection (xr-environment.mjs), hand tracking
// (xr-hands.mjs), image tracking (xr-marker.mjs) and a quad layer for the label (xr-label.mjs).
// Each feature is also used further by its own module: hit tests at the finger and along
// controllers (xr-hit-test.mjs), persistent anchors and pins (xr-anchors.mjs), smoothed light,
// colour temperature and contact shadow (xr-light-analysis.mjs), the depth ruler and placement by
// depth (xr-depth-tools.mjs), floors, tables and walls (xr-planes.mjs), room-mesh occlusion
// (xr-room-mesh.mjs), the turntable card (xr-markers.mjs), two-hand pinch, poke and hand menu
// (xr-hand-gestures.mjs), controllers with squeeze, thumbstick and haptics (xr-input.mjs), and the
// session's visibility, frame rate and reference space resets (xr-session-info.mjs).
// docs/WEBXR.md describes them all.
import * as THREE from 'three/webgpu';
import { createGestureTracker } from './gestures.mjs';
import { buildSessionInits, featureReport, mayUse, requestARSession } from './xr-features.mjs';
import { createARLighting } from './xr-lighting.mjs';
import { createDepthOcclusion } from './xr-depth.mjs';
import { createEnvironmentView } from './xr-environment.mjs';
import { createHands } from './xr-hands.mjs';
import { createMarkerTracker } from './xr-marker.mjs';
import { createLabelLayer } from './xr-label.mjs';
import { createHitTester, placementOnSurface } from './xr-hit-test.mjs';
import { canPersist, createPins, createSpotStore } from './xr-anchors.mjs';
import { createContactShadow, createLightAnalysis } from './xr-light-analysis.mjs';
import { createDepthProbe } from './xr-depth-tools.mjs';
import { createPlaneUnderstanding } from './xr-planes.mjs';
import { createRoomMesh } from './xr-room-mesh.mjs';
import { allTrackedImages, createMarkerSet } from './xr-markers.mjs';
import { createHandGestures } from './xr-hand-gestures.mjs';
import { createControllers } from './xr-input.mjs';
import { createSessionInfo } from './xr-session-info.mjs';

const DEFAULT_SIZE_M = 0.4; // an organ at life size is too small to study on a phone
const FLOAT_DISTANCE_M = 0.8; // used when no surface has been detected yet
const SUPPORT_CHECK_TIMEOUT_MS = 3000;
// Pinch limits, relative to the size it was placed at (0.4 m by default: from 10 cm to 1.6 m).
export const MIN_AR_SCALE = 0.25;
export const MAX_AR_SCALE = 4;
const HIGHLIGHT = new THREE.Color(0xffb703); // the same orange as the 3D view's selection
const HIGHLIGHT_INTENSITY = 0.6;
const MENU_STEP = 1.25; // the hand menu's bigger / smaller buttons
// The reticle's colour says what the surface under it is.
const RETICLE_COLOURS = { floor: 0xffffff, wall: 0xffa94d, ceiling: 0xb197fc, slope: 0xffe066 };
/**
 * The hand menu's buttons. Symbols, so the menu needs no translation; createAR's `menuLabels`
 * can replace them.
 */
export const HAND_MENU = Object.freeze([
  { id: 'bigger', label: '+' },
  { id: 'smaller', label: '−' },
  { id: 'pin', label: '📌' },
  { id: 'exit', label: '✕' },
]);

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
  // The tracked-image entries for image tracking (replaced in tests, where there is no canvas):
  // the stand card and the turntable card (xr-markers.mjs).
  markerImages = allTrackedImages,
  // The label's 2D canvas (replaced in tests); undefined keeps the module's default.
  makeLabelCanvas,
  // A tap on a part of the placed organ selects it, like a click in the 3D view.
  onPick = (id) => picker.selectById(id),
  // Where remembered spots are kept (persistent anchors); replaced in tests.
  storage = globalThis.localStorage ?? null,
  // The hand menu's canvas (replaced in tests) and its button labels, in HAND_MENU's order.
  makeMenuCanvas,
  menuLabels = HAND_MENU.map((a) => a.label),
}) {
  const reticle = createReticle();
  const target = new THREE.Vector3();
  const cameraPosition = new THREE.Vector3();
  const cameraDirection = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  // The copy's materials lit up for the selected part: material -> its emissive before.
  let marked = new Map();

  let session = null;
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
  // Whether the placed organ stands on a real surface (for its shadow), and whether the session is
  // in front of the user (not under a system menu).
  let onSurface = false;
  let visible = true;
  let restoredSpots = 0;
  const lightAnalysis = createLightAnalysis();
  const lighting = createARLighting(scene, { analysis: lightAnalysis });
  const shadow = createContactShadow();
  const depth = createDepthOcclusion();
  const depthProbe = createDepthProbe();
  const planes = createPlaneUnderstanding();
  const environment = createEnvironmentView({ kindOf: (plane) => planes.kindOf(plane) });
  const room = createRoomMesh();
  const hitTester = createHitTester({ getReferenceSpace: () => referenceSpace });
  const marker = createMarkerTracker();
  const markers = createMarkerSet();
  const spots = createSpotStore({ storage });
  const pins = createPins({ scene });
  const label = createLabelLayer({ renderer, scene, makeCanvas: makeLabelCanvas });
  const getPlaced = () => placed?.object ?? null;
  const limits = { min: MIN_AR_SCALE, max: MAX_AR_SCALE };

  /** A hand or a controller holds the organ (true), or let it go (false). */
  function onHeld(grabbing) {
    if (grabbing) {
      dropAnchor(); // the hand moves it now
      onMarker = false;
      onSurface = false; // in the air: no shadow
    } else {
      reanchor = true;
    }
  }
  const hands = createHands({
    renderer,
    scene,
    getPlaced,
    onGrab: onHeld,
    paused: () => handGestures.isTwoHanded(),
  });
  const handGestures = createHandGestures({
    renderer,
    scene,
    getPlaced,
    onPick: (id) => onPick(id),
    onTwoHands(active) {
      if (active) onHeld(true);
      else {
        hands.rebase(); // a hand still pinching holds the organ from where it is now
        if (!hands.isGrabbing()) onHeld(false);
      }
    },
    actions: HAND_MENU.map((a, i) => ({ id: a.id, label: menuLabels[i] ?? a.label })),
    onAction: runAction,
    limits,
    makeCanvas: makeMenuCanvas,
  });
  const controllers = createControllers({
    renderer,
    scene,
    getPlaced,
    limits,
    onGrab: onHeld,
    onAction: runAction,
  });
  const sessionInfo = createSessionInfo({
    onVisibility(isVisible) {
      visible = isVisible;
    },
    onReset() {
      // The origin moved: the smoothed reticle is wrong, and the organ needs a new anchor.
      hitTester.resetSmoothing();
      if (placed) reanchor = true;
    },
  });

  /** The commands of the hand menu and the controller buttons. */
  function runAction(id) {
    const organ = getPlaced();
    if (id === 'pin') pinPlaced();
    else if (id === 'exit') session?.end();
    else if (organ && (id === 'bigger' || id === 'smaller')) {
      const factor = id === 'bigger' ? MENU_STEP : 1 / MENU_STEP;
      organ.scale.setScalar(THREE.MathUtils.clamp(organ.scale.x * factor, limits.min, limits.max));
    }
  }

  /**
   * Leaves the placed organ in the room on its anchor; the next tap places a new copy.
   * @returns {boolean} false when nothing is placed
   */
  function pinPlaced() {
    if (!placed) return false;
    unmark();
    anchorRequest += 1; // an anchor still on its way is deleted when it arrives
    pins.add(placed, anchor, { id: placedSource?.name ?? null });
    anchor = null;
    placed = null;
    placedSource = null;
    onMarker = false;
    onSurface = false;
    return true;
  }

  /** The placed organ's size: height and front-to-back depth, metres. */
  function placedSize() {
    const size = new THREE.Box3().setFromObject(placed.object).getSize(new THREE.Vector3());
    return { height: size.y, depth: size.z };
  }

  /** Places a copy of the remembered structure on a restored persistent anchor. */
  function placeOnSpot(spot, restoredAnchor) {
    const model = getModel();
    if (spot.organ && model?.name && spot.organ !== model.name) return null; // another organ
    const source = spot.id ? model.getObjectByName(spot.id) : model;
    if (!source) return null;
    const copy = prepareCopy(() => buildPlacement(source, { size: spot.size, showAll: true }));
    copy.object.rotation.y = spot.yaw;
    copy.object.scale.setScalar(spot.scale);
    copy.anchor = restoredAnchor;
    copy.source = source;
    return copy;
  }

  /** Gets back the remembered spots: the newest becomes the placed organ, the others pins. */
  async function restoreSpots(xrSession) {
    const restored = await spots.restore(xrSession).catch(() => []);
    if (session !== xrSession) {
      restored.forEach((r) => r.anchor.delete?.());
      return;
    }
    let count = 0;
    for (const { anchor: restoredAnchor, spot } of restored.reverse()) {
      const copy = placeOnSpot(spot, restoredAnchor);
      if (!copy) {
        restoredAnchor.delete?.();
        continue;
      }
      count += 1;
      if (!placed) {
        placed = copy;
        placedSource = copy.source;
        anchor = restoredAnchor;
        onSurface = true;
        scene.add(placed.object);
      } else {
        pins.add(copy, restoredAnchor, { id: spot.id, spot: spot.uuid });
      }
    }
    restoredSpots = count;
  }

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
    const frame = event?.frame;
    const spot = placementTarget(frame, event?.inputSource);
    let facing = null; // a wall's normal: the organ then faces out of the wall
    if (spot) {
      target.copy(spot.position);
      onSurface = spot.kind === 'floor';
      if (spot.kind === 'wall') facing = spot.normal;
    } else {
      cameraDirection.set(0, 0, -1).transformDirection(pose);
      target.copy(cameraPosition).addScaledVector(cameraDirection, FLOAT_DISTANCE_M);
      target.y -= (placed.height * placed.object.scale.y) / 2;
      onSurface = false;
    }
    placed.object.position.copy(target);
    // Upright, facing the user when first placed. A move keeps the angle the user turned it to.
    if (facing) {
      placed.object.rotation.y = Math.atan2(facing.x, facing.z);
    } else if (first) {
      placed.object.rotation.y = Math.atan2(
        cameraPosition.x - target.x,
        cameraPosition.z - target.z,
      );
    }
    // The select event's frame is active during the event: anchor the organ where it now is, on
    // the hit test result when there is one (the browser then ties the anchor to that surface).
    anchorPlaced(frame, spot?.result ?? null);
  }

  /**
   * Where a tap puts the organ, best source first: the surface under the finger (transient hit
   * test) or along the controller or hand that tapped; the reticle's surface; the depth image at
   * the screen centre; the room mesh along the input's ray. Null: nothing known, it floats.
   * @returns {{ position: THREE.Vector3, kind: string, normal?: THREE.Vector3,
   *   result: XRHitTestResult | null } | null}
   */
  function placementTarget(frame, inputSource) {
    const size = placedSize();
    const own = hitTester.hitFor(frame, inputSource);
    if (own) return { ...placementOnSurface(own.matrix, size), result: own.result };
    if (reticle.visible) {
      const fresh = hitTester.viewerHit(frame);
      const matrix = fresh?.matrix ?? reticle.matrix;
      return { ...placementOnSurface(matrix, size), result: fresh?.result ?? null };
    }
    const byDepth = depthProbe.centrePoint();
    if (byDepth) return { position: byDepth, kind: 'floor', result: null };
    const space = inputSource?.targetRaySpace;
    const ray = space && frame && referenceSpace ? frame.getPose(space, referenceSpace) : null;
    const onRoom = room.hit(ray);
    if (onRoom) {
      const up = onRoom.normal.y > 0.8;
      const position = onRoom.point.clone();
      if (!up) {
        // In front of the scanned wall or furniture side, centred on the point aimed at.
        position.addScaledVector(onRoom.normal, size.depth / 2 + 0.05);
        position.y -= size.height / 2;
      }
      return { position, kind: up ? 'floor' : 'wall', normal: onRoom.normal, result: null };
    }
    return null;
  }

  function cleanup() {
    if (!session) return;
    session = null;
    hitTester.stop(); // the browser also cancels hit test sources when the session ends
    stopGestures();
    removePlaced();
    pins.clear();
    scene.remove(reticle);
    reticle.visible = false;
    lighting.stop();
    depth.stop();
    depthProbe.stop();
    environment.stop();
    planes.stop();
    room.stop();
    hands.stop();
    handGestures.stop();
    controllers.stop();
    marker.stop();
    markers.stop();
    label.stop();
    sessionInfo.stop();
    shadow.update(null, null);
    scene.remove(depth.mesh, environment.group, room.group, shadow.mesh);
    referenceSpace = null;
    onMarker = false;
    markerWasTracked = false;
    reanchor = false;
    onSurface = false;
    visible = true;
    restoredSpots = 0;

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
      scene.add(depth.mesh, environment.group, room.group, shadow.mesh);
      if (mayUse(features, 'depth-sensing')) {
        depth.start(xrSession);
        depthProbe.start(xrSession);
      }
      if (mayUse(features, 'hand-tracking')) {
        hands.start();
        handGestures.start();
      }
      // Controllers need no feature: every immersive session has input sources.
      controllers.start(xrSession);
      // The label always starts: a WebXR quad layer if 'layers' was granted, else a panel.
      label.start(xrSession, referenceSpace);
      const starts = [sessionInfo.start(xrSession, referenceSpace)];
      if (mayUse(features, 'light-estimation')) starts.push(lighting.start(xrSession));
      if (mayUse(features, 'image-tracking')) {
        starts.push(marker.start(xrSession));
        markers.start();
      }
      // Remembered spots come back on their persistent anchors (headsets that keep them).
      if (mayUse(features, 'anchors') && canPersist(xrSession))
        starts.push(restoreSpots(xrSession));
      await Promise.allSettled(starts);

      // Surface detection is optional: without it a tap places the organ by depth, on the room
      // mesh, or in front of the phone.
      if (session === xrSession) await hitTester.start(xrSession);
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
          // What the deeper use of each feature is doing (docs/WEBXR.md).
          hitTest: hitTester.status(),
          anchors: {
            pins: pins.count(),
            lost: pins.lost(),
            saved: spots.list().length,
            restored: restoredSpots,
            canPersist: canPersist(session),
          },
          light: lightAnalysis.summary(),
          shadow: shadow.isActive(),
          depth: {
            distance: depthProbe.distance(),
            tooClose: depthProbe.tooClose(),
            ...depthProbe.quality(),
          },
          room: planes.summary(),
          surface: planes.surfaceAt(
            reticle.visible ? new THREE.Vector3().setFromMatrixPosition(reticle.matrix) : null,
          ),
          roomMesh: { occluding: room.isOccluding(), meshes: room.count(), labels: room.labels() },
          cards: markers.status(),
          gestures: handGestures.status(),
          controllers: controllers.controllers(),
          inputs: controllers.inputs(),
          session: sessionInfo.status(),
        },
      };
    },

    /**
     * Leaves the placed organ where it is, on its own anchor; the next tap places a new copy.
     * @returns {boolean} false when nothing is placed
     */
    pin: () => pinPlaced(),
    /** Removes every pinned organ. */
    clearPins: () => pins.clear(),

    /**
     * Places the organ by itself on the best surface found (the nearest table, else the floor).
     * @returns {boolean} false when no table or floor has been detected yet
     */
    autoPlace() {
      if (!session) return false;
      const viewer = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
      const footprint = placed ? Math.max(placedSize().depth, 0.1) : size; // the organ's largest dimension, before it is built
      const best = planes.bestSpot(viewer, footprint);
      if (!best) return false;
      onMarker = false;
      if (!placed) {
        const current = currentSource();
        placed = buildCopy(current);
        placedSource = current.source;
        scene.add(placed.object);
      }
      dropAnchor();
      placed.object.position.copy(best.position);
      placed.object.rotation.y = Math.atan2(viewer.x - best.position.x, viewer.z - best.position.z);
      onSurface = true;
      reanchor = true; // anchored on the next frame, while a frame is active
      return true;
    },

    /**
     * Remembers the placed organ's spot with a persistent anchor, so the next session in this
     * room shows it there again.
     * @returns {Promise<'saved' | 'nothing-placed' | 'no-anchor' | 'unsupported' | 'failed'>}
     */
    async rememberSpot() {
      if (!placed) return 'nothing-placed';
      if (!canPersist(session) || typeof anchor?.requestPersistentHandle !== 'function') {
        return anchor ? 'unsupported' : 'no-anchor';
      }
      try {
        const uuid = await spots.remember(anchor, {
          // A structure is remembered by its id; the whole organ by null.
          id: placedSource && placedSource !== getModel() ? placedSource.name : null,
          organ: getModel()?.name || null,
          yaw: placed.object.rotation.y,
          scale: placed.object.scale.x,
          size,
        });
        return uuid ? 'saved' : 'failed';
      } catch (error) {
        console.warn('AR spot could not be remembered:', error);
        return 'failed';
      }
    },
    /** Forgets every remembered spot, here and in the browser. */
    forgetSpots: () => spots.forgetAll(session),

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
      const hit = hitTester.update(frame);
      reticle.visible = hit.visible;
      if (hit.visible) {
        reticle.matrix.copy(hit.matrix);
        reticle.material.color.setHex(RETICLE_COLOURS[hit.kind] ?? RETICLE_COLOURS.floor);
      }
      if (!session || !frame) return;
      sessionInfo.update();

      lighting.update(frame);
      depth.update(frame, referenceSpace);
      depthProbe.update(frame, referenceSpace);
      planes.update(frame, referenceSpace);
      environment.update(frame, referenceSpace);
      // The room mesh hides the organ only where the depth image does not already.
      room.update(frame, referenceSpace, { occlude: !depth.isActive() });
      pins.update(frame, referenceSpace);
      // Under a system menu the hands and controllers are not the user's to read.
      if (visible) {
        hands.update();
        handGestures.update();
        controllers.update((slot) => {
          const matrix = slot.ray.matrixWorld.elements;
          return room.hit({ transform: { matrix } })?.distance ?? null;
        });
      }
      const held = hands.isGrabbing() || controllers.isGrabbing() || handGestures.isTwoHanded();

      const card = marker.update(frame, referenceSpace);
      if (card && !markerWasTracked) onMarker = true; // the card was just found (again)
      // The card was just lost: leave the organ where the card was last seen, anchored there.
      if (!card && markerWasTracked && onMarker && placed) anchorPlaced(frame);
      markerWasTracked = Boolean(card);
      if (card && onMarker && !held) {
        putOnMarker(card);
        onSurface = true; // the card lies on something
      } else if (!held) followAnchor(frame);
      // The turntable card turns the placed organ (not while a hand holds it).
      markers.update(frame, referenceSpace, held ? null : getPlaced());

      if (reanchor && placed && !held) {
        reanchor = false;
        anchorPlaced(frame);
      }
      shadow.update(getPlaced(), lightAnalysis.summary(), onSurface && !held);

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
      handGestures.stop();
      controllers.dispose();
      room.dispose();
      shadow.dispose();
    },
  };
}
