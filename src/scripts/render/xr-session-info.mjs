// Track A: the parts of the WebXR Device API about the session itself, not about the room:
// - visibilityState and the 'visibilitychange' event: 'visible-blurred' (a system menu is over the
//   app) or 'hidden' pauses the gestures, so a menu opened mid-grab does not drop the organ far away;
// - frame rate (supportedFrameRates, updateTargetFrameRate): headsets can run at 72, 90 or 120 Hz.
//   An anatomy model barely moves, so the app asks for 72 Hz where offered: smooth enough, and
//   cooler and longer on battery than 90 or 120;
// - the reference space's 'reset' event: after the user recentres the headset (or tracking is
//   lost and found again), the origin moves; the AR mode then forgets its smoothed reticle and
//   anchors the organ again;
// - environmentBlendMode ('alpha-blend' on phones and passthrough headsets, 'additive' on see-through
//   glasses) and interactionMode ('screen-space' for a phone, 'world-space' for a headset): on a
//   headset the DOM overlay is not over the eyes, so the hand menu is the way to the commands;
// - domOverlayState.type: how the browser shows the overlay ('screen', 'floating', 'head-locked').

const PREFERRED_RATE_HZ = 72;
const MIN_RATE_HZ = 60;

/**
 * The frame rate to ask for among those the device offers: 72 Hz if offered, else the lowest one
 * at or above 60 Hz, else null (keep the default).
 * @param {ArrayLike<number> | null | undefined} rates session.supportedFrameRates
 * @param {number} [preferred]
 */
export function pickFrameRate(rates, preferred = PREFERRED_RATE_HZ) {
  const list = Array.from(rates ?? []).filter((r) => Number.isFinite(r) && r > 0);
  if (!list.length) return null;
  if (list.some((r) => Math.abs(r - preferred) < 0.5)) return preferred;
  const enough = list.filter((r) => r >= MIN_RATE_HZ).sort((a, b) => a - b);
  return enough[0] ?? null;
}

/**
 * What kind of device runs the session, from the session's own attributes.
 * @returns {'phone' | 'headset' | 'glasses' | 'unknown'}
 */
export function deviceKind(session) {
  if (session?.environmentBlendMode === 'additive') return 'glasses';
  if (session?.interactionMode === 'screen-space') return 'phone';
  if (session?.interactionMode === 'world-space') return 'headset';
  return 'unknown';
}

/**
 * A frame time meter: the average of the last frames, in milliseconds.
 * @param {number} [size] frames kept
 */
export function createFrameMeter(size = 60) {
  const times = [];
  let last = null;
  return {
    add(t) {
      if (last !== null) {
        times.push(t - last);
        if (times.length > size) times.shift();
      }
      last = t;
    },
    /** Frames per second over the kept frames, or null before two frames. */
    fps() {
      if (!times.length) return null;
      const mean = times.reduce((s, x) => s + x, 0) / times.length;
      return mean > 0 ? Math.round(1000 / mean) : null;
    },
    reset() {
      times.length = 0;
      last = null;
    },
  };
}

/**
 * @param {object} [options]
 * @param {(visible: boolean) => void} [options.onVisibility] false while the app is covered
 * @param {() => void} [options.onReset] the reference space's origin moved
 * @param {() => number} [options.now]
 */
export function createSessionInfo({
  onVisibility = () => {},
  onReset = () => {},
  now = () => performance.now(),
} = {}) {
  let session = null;
  let space = null;
  let visibility = 'visible';
  let targetRate = null;
  let resets = 0;
  const meter = createFrameMeter();

  function onVisibilityChange() {
    visibility = session?.visibilityState ?? 'visible';
    onVisibility(visibility === 'visible');
  }
  function onSpaceReset() {
    resets += 1;
    onReset();
  }

  return {
    /**
     * @param {XRSession} xrSession
     * @param {XRReferenceSpace | null} referenceSpace
     */
    async start(xrSession, referenceSpace) {
      session = xrSession;
      space = referenceSpace;
      visibility = xrSession.visibilityState ?? 'visible';
      meter.reset();
      xrSession.addEventListener('visibilitychange', onVisibilityChange);
      referenceSpace?.addEventListener?.('reset', onSpaceReset);
      const rate = pickFrameRate(xrSession.supportedFrameRates);
      if (rate !== null && typeof xrSession.updateTargetFrameRate === 'function') {
        try {
          await xrSession.updateTargetFrameRate(rate);
          targetRate = rate;
        } catch {
          targetRate = null; // the device keeps its own rate
        }
      }
    },

    /** Call once per XR frame. */
    update() {
      if (session) meter.add(now());
    },

    status() {
      return {
        visibility,
        device: deviceKind(session),
        blendMode: session?.environmentBlendMode ?? null,
        interactionMode: session?.interactionMode ?? null,
        overlay: session?.domOverlayState?.type ?? null,
        frameRate: session?.frameRate ?? null,
        targetRate,
        fps: meter.fps(),
        resets,
        depthUsage: session?.depthUsage ?? null,
        depthFormat: session?.depthDataFormat ?? null,
      };
    },

    stop() {
      session?.removeEventListener?.('visibilitychange', onVisibilityChange);
      space?.removeEventListener?.('reset', onSpaceReset);
      session = space = null;
      visibility = 'visible';
      targetRate = null;
      resets = 0;
      meter.reset();
    },
  };
}
