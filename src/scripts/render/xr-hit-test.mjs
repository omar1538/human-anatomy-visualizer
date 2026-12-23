// Track A: WebXR hit testing beyond the screen centre. Three kinds of hit test sources:
// - viewer: a ray from the middle of the phone screen (or the headset's gaze), for the reticle;
// - transient input (phones): a ray through the point the finger touches, so a tap places the
//   organ where the finger is, not where the reticle is (requestHitTestSourceForTransientInput);
// - tracked pointers (headsets): a ray along each controller or hand, so the reticle follows what
//   the user points at instead of their gaze.
// Each result's pose has +Y along the surface normal: it says whether the surface is a floor or a
// table (the organ stands on it), a wall (it floats in front of it) or a ceiling (it hangs below).
// The reticle is smoothed, so it does not shake with the tracking noise.
import * as THREE from 'three/webgpu';

/** What a hit test may hit, most useful first. Browsers that do not know a type refuse the list. */
export const ENTITY_TYPES = Object.freeze(['plane', 'point', 'mesh']);
const TOUCH_PROFILE = 'generic-touchscreen';
const HORIZONTAL_COS = Math.cos(THREE.MathUtils.degToRad(20)); // within 20° of vertical normal
const VERTICAL_COS = Math.cos(THREE.MathUtils.degToRad(70)); // normal within 20° of horizontal
const WALL_GAP_M = 0.05; // between a wall and the back of an organ placed against it
const SMOOTHING = 0.35; // share of the way to the new pose the reticle moves each frame
const SNAP_M = 0.3; // a jump larger than this (another surface) is not smoothed

const UP = new THREE.Vector3(0, 1, 0);

/**
 * The kind of surface a hit pose lies on, from its normal (the pose's +Y axis).
 * @param {ArrayLike<number> | THREE.Matrix4} matrix the hit pose, column-major
 * @returns {'floor' | 'wall' | 'ceiling' | 'slope'} 'floor' means any upward surface (floor,
 * table, seat): the organ can stand on it
 */
export function surfaceKind(matrix) {
  const m = matrix instanceof THREE.Matrix4 ? matrix : new THREE.Matrix4().fromArray(matrix);
  const normal = new THREE.Vector3().setFromMatrixColumn(m, 1).normalize();
  const up = normal.dot(UP);
  if (up >= HORIZONTAL_COS) return 'floor';
  if (up <= -HORIZONTAL_COS) return 'ceiling';
  if (Math.abs(up) <= VERTICAL_COS) return 'wall';
  return 'slope';
}

/**
 * Where an organ goes for a hit on a surface: standing on an upward surface, floating in front of
 * a wall (centred on the hit point), hanging under a ceiling.
 * @param {ArrayLike<number> | THREE.Matrix4} matrix the hit pose
 * @param {{ height: number, depth: number }} organ its size in metres (depth: front to back)
 * @returns {{ position: THREE.Vector3, kind: string, normal: THREE.Vector3 }} `position` is the
 * organ's base (its origin, as buildPlacement makes it)
 */
export function placementOnSurface(matrix, { height, depth }) {
  const m = matrix instanceof THREE.Matrix4 ? matrix : new THREE.Matrix4().fromArray(matrix);
  const kind = surfaceKind(m);
  const point = new THREE.Vector3().setFromMatrixPosition(m);
  const normal = new THREE.Vector3().setFromMatrixColumn(m, 1).normalize();
  const position = point.clone();
  if (kind === 'wall') {
    position.addScaledVector(normal, depth / 2 + WALL_GAP_M);
    position.y -= height / 2;
  } else if (kind === 'ceiling') {
    position.y -= height + WALL_GAP_M;
  } else if (kind === 'slope' && normal.y < 0) {
    position.y -= height + WALL_GAP_M; // an overhang: treat it as a ceiling
  }
  return { position, kind, normal };
}

/**
 * Moves `current` part of the way to `target` (both column-major 4x4 pose matrices), or all the
 * way when the target jumped (another surface) or there was no current pose.
 * @param {THREE.Matrix4 | null} current changed in place when given
 * @param {THREE.Matrix4} target
 * @param {number} [amount] 0..1
 * @returns {THREE.Matrix4} the smoothed pose
 */
export function smoothPose(current, target, amount = SMOOTHING) {
  if (!current) return target.clone();
  const p0 = new THREE.Vector3();
  const q0 = new THREE.Quaternion();
  const s0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const q1 = new THREE.Quaternion();
  const s1 = new THREE.Vector3();
  current.decompose(p0, q0, s0);
  target.decompose(p1, q1, s1);
  if (p0.distanceTo(p1) > SNAP_M) return current.copy(target);
  p0.lerp(p1, amount);
  q0.slerp(q1, amount);
  return current.compose(p0, q0, s1);
}

/**
 * Asks for a hit test source with the entity types, then without them if the browser refuses
 * (some only know the default, 'plane').
 * @param {(options: object) => Promise<object>} request
 * @param {object} options
 */
async function requestWithTypes(request, options) {
  try {
    return await request({ ...options, entityTypes: [...ENTITY_TYPES] });
  } catch {
    return request(options);
  }
}

/**
 * @param {object} [options]
 * @param {() => XRReferenceSpace | null} [options.getReferenceSpace]
 */
export function createHitTester({ getReferenceSpace = () => null } = {}) {
  let session = null;
  let viewerSource = null;
  let transientSource = null;
  // Tracked pointers (controllers, hands): input source -> its hit test source.
  const pointerSources = new Map();
  let pointerRequests = 0; // sources still being asked for
  let reticle = null; // smoothed THREE.Matrix4
  let state = { visible: false, kind: null, from: null, result: null };
  let lastTransient = new Map(); // input source -> its first result this frame

  function onInputSourcesChange(event) {
    for (const source of event.removed ?? []) {
      pointerSources.get(source)?.cancel?.();
      pointerSources.delete(source);
    }
    for (const source of event.added ?? []) addPointer(source);
  }

  function addPointer(source) {
    if (source.targetRayMode !== 'tracked-pointer' || pointerSources.has(source)) return;
    if (typeof session?.requestHitTestSource !== 'function') return;
    const asked = session;
    pointerRequests += 1;
    requestWithTypes((o) => asked.requestHitTestSource(o), { space: source.targetRaySpace })
      .then((hitSource) => {
        if (asked === session) pointerSources.set(source, hitSource);
        else hitSource?.cancel?.();
      })
      .catch(() => {}) // this pointer has no hit test: it still selects, it just has no reticle
      .finally(() => (pointerRequests -= 1));
  }

  /** The first hit for a tracked pointer, preferring the right hand (most users' main hand). */
  function pointerHit(frame) {
    const sources = [...pointerSources.keys()].sort(
      (a, b) => (b.handedness === 'right') - (a.handedness === 'right'),
    );
    for (const source of sources) {
      const result = frame.getHitTestResults(pointerSources.get(source))[0];
      if (result) return { result, from: source.hand ? 'hand' : 'controller' };
    }
    return null;
  }

  return {
    /** Starts the three kinds of hit test the session offers; none of them is required. */
    async start(xrSession) {
      session = xrSession;
      if (typeof xrSession.requestHitTestSource !== 'function') return this.status();
      xrSession.addEventListener('inputsourceschange', onInputSourcesChange);
      for (const source of xrSession.inputSources ?? []) addPointer(source);
      try {
        const space = await xrSession.requestReferenceSpace('viewer');
        const source = await requestWithTypes((o) => xrSession.requestHitTestSource(o), {
          space,
        });
        if (session === xrSession) viewerSource = source;
      } catch (error) {
        console.warn('AR surface detection is unavailable:', error);
      }
      if (typeof xrSession.requestHitTestSourceForTransientInput === 'function') {
        try {
          const source = await requestWithTypes(
            (o) => xrSession.requestHitTestSourceForTransientInput(o),
            { profile: TOUCH_PROFILE },
          );
          if (session === xrSession) transientSource = source;
        } catch {
          transientSource = null; // taps then place on the reticle
        }
      }
      return this.status();
    },

    /**
     * Call once per XR frame. A pointer's hit wins over the gaze's: on a headset the user points.
     * @returns {{ visible: boolean, matrix: THREE.Matrix4 | null, kind: string | null,
     *   from: 'viewer' | 'controller' | 'hand' | null, result: XRHitTestResult | null }}
     */
    update(frame) {
      const space = getReferenceSpace();
      lastTransient = new Map();
      if (!session || !frame || !space) {
        state = { visible: false, kind: null, from: null, result: null };
        return { ...state, matrix: null };
      }
      if (transientSource && frame.getHitTestResultsForTransientInput) {
        for (const entry of frame.getHitTestResultsForTransientInput(transientSource)) {
          if (entry.results?.[0]) lastTransient.set(entry.inputSource, entry.results[0]);
        }
      }
      let hit = pointerSources.size ? pointerHit(frame) : null;
      if (!hit && viewerSource) {
        const result = frame.getHitTestResults(viewerSource)[0];
        if (result) hit = { result, from: 'viewer' };
      }
      const pose = hit?.result.getPose(space);
      if (!pose) {
        reticle = null;
        state = { visible: false, kind: null, from: null, result: null };
        return { ...state, matrix: null };
      }
      reticle = smoothPose(reticle, new THREE.Matrix4().fromArray(pose.transform.matrix));
      state = { visible: true, kind: surfaceKind(reticle), from: hit.from, result: hit.result };
      return { ...state, matrix: reticle };
    },

    /**
     * The surface under one input: the finger of a screen tap (transient hit test), or the ray of
     * a controller or hand. Use it in that input's select event, while its frame is active.
     * @returns {{ result: XRHitTestResult, matrix: THREE.Matrix4, kind: string } | null}
     */
    hitFor(frame, inputSource) {
      const space = getReferenceSpace();
      if (!frame || !inputSource || !space) return null;
      let result = null;
      let fresh = true; // from this frame: it can make an anchor (an older one cannot)
      if (inputSource.targetRayMode === 'screen') {
        if (transientSource && frame.getHitTestResultsForTransientInput) {
          const entry = frame
            .getHitTestResultsForTransientInput(transientSource)
            .find((e) => e.inputSource === inputSource);
          result = entry?.results?.[0] ?? null;
        }
        if (!result) {
          // The finger may already be up: the last frame's result still says where it was.
          result = lastTransient.get(inputSource) ?? null;
          fresh = false;
        }
      } else if (pointerSources.has(inputSource)) {
        result = frame.getHitTestResults(pointerSources.get(inputSource))[0] ?? null;
      }
      let pose;
      try {
        pose = result?.getPose(space) ?? null;
      } catch {
        pose = null; // a result from a frame that is no longer active
      }
      if (!pose) return null;
      const matrix = new THREE.Matrix4().fromArray(pose.transform.matrix);
      return { result: fresh ? result : null, matrix, kind: surfaceKind(matrix) };
    },

    /**
     * The gaze (screen centre) hit in `frame`, read again so that its result belongs to this
     * frame and can make an anchor. Null when there is none.
     * @returns {{ result: XRHitTestResult, matrix: THREE.Matrix4 } | null}
     */
    viewerHit(frame) {
      const space = getReferenceSpace();
      if (!viewerSource || !frame?.getHitTestResults || !space) return null;
      const result = frame.getHitTestResults(viewerSource)[0];
      const pose = result?.getPose(space);
      if (!pose) return null;
      return { result, matrix: new THREE.Matrix4().fromArray(pose.transform.matrix) };
    },

    /** Forget the smoothed reticle (after the reference space was reset, for example). */
    resetSmoothing() {
      reticle = null;
    },

    status: () => ({
      viewer: viewerSource !== null,
      atFinger: transientSource !== null,
      pointers: pointerSources.size,
      pending: pointerRequests,
      surface: state.visible ? state.kind : null,
      from: state.from,
    }),

    stop() {
      session?.removeEventListener?.('inputsourceschange', onInputSourcesChange);
      // The browser cancels every hit test source when its session ends; cancel them anyway when
      // the module stops first.
      viewerSource?.cancel?.();
      transientSource?.cancel?.();
      pointerSources.forEach((s) => s.cancel?.());
      pointerSources.clear();
      session = viewerSource = transientSource = reticle = null;
      lastTransient = new Map();
      state = { visible: false, kind: null, from: null, result: null };
    },
  };
}
