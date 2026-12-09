// Track A: the WebXR Device API features the AR session asks for, and which ones it was given.
// Every feature is optional: the browser grants what the device can do, and each module of the AR
// mode switches itself on only when its feature was granted. 'webgpu' is the only required feature,
// because the renderer is WebGPU only (WebXR/WebGPU binding, XRGPUBinding).

/** The AR features, in the order the status list shows them. `use` says what each one does here. */
export const AR_FEATURES = Object.freeze([
  { id: 'hit-test', use: 'finds the real surface under the reticle, where a tap places the organ' },
  { id: 'dom-overlay', use: 'keeps the app interface (buttons, Learn panel) over the camera view' },
  { id: 'anchors', use: 'locks the placed organ to its real spot while tracking improves' },
  {
    id: 'light-estimation',
    use: 'lights the organ like the real room (direction, colour, strength)',
  },
  { id: 'depth-sensing', use: 'real objects in front of the organ hide it (occlusion shader)' },
  { id: 'plane-detection', use: 'shows the detected floors, tables and walls as a grid' },
  { id: 'mesh-detection', use: 'shows the scanned shape of the room as a wireframe' },
  { id: 'hand-tracking', use: 'shows the hand joints; pinch near the organ to grab and move it' },
  { id: 'image-tracking', use: 'puts the organ on the printed marker card and follows the card' },
  { id: 'layers', use: 'draws the name label as a sharp WebXR quad layer above the organ' },
]);

/**
 * Depth data on the CPU: it does not depend on the graphics API, so it works with the WebGPU
 * binding. Chrome names the 16-bit format 'luminance-alpha'; 'float32' is the other one.
 */
export const DEPTH_SENSING = Object.freeze({
  usagePreference: ['cpu-optimized'],
  dataFormatPreference: ['luminance-alpha', 'float32'],
});

// Features whose extra options or newness can make a browser refuse the whole request.
const FRAGILE = new Set(['depth-sensing', 'image-tracking', 'plane-detection', 'mesh-detection']);

/**
 * The session options to try, most features first. If a browser refuses one (for example it does
 * not know an option value), the next one asks for less, and the last one only for the basics.
 * @param {{ overlay?: object, trackedImages?: object[] }} [options] `trackedImages`: WebXR
 * image tracking entries ({ image: ImageBitmap, widthInMeters })
 * @returns {object[]} XRSessionInit objects
 */
export function buildSessionInits({ overlay, trackedImages = [] } = {}) {
  const ids = AR_FEATURES.map((f) => f.id).filter(
    (id) =>
      (id !== 'dom-overlay' || overlay) && (id !== 'image-tracking' || trackedImages.length > 0),
  );
  const make = (list) => {
    const init = { requiredFeatures: ['webgpu'], optionalFeatures: list };
    if (list.includes('dom-overlay')) init.domOverlay = { root: overlay };
    if (list.includes('depth-sensing')) init.depthSensing = DEPTH_SENSING;
    if (list.includes('image-tracking')) init.trackedImages = trackedImages;
    return init;
  };
  const inits = [
    make(ids),
    make(ids.filter((id) => !FRAGILE.has(id))),
    make(ids.filter((id) => id === 'hit-test' || id === 'dom-overlay')),
  ];
  // Drop an attempt that asks for the same features as the one before it.
  return inits.filter(
    (init, i) => i === 0 || init.optionalFeatures.join() !== inits[i - 1].optionalFeatures.join(),
  );
}

/**
 * Starts an immersive-ar session with the first options the browser accepts.
 * A SecurityError (no user gesture) is not retried: every attempt would fail the same way.
 * @param {XRSystem} xr navigator.xr
 * @param {object[]} inits from buildSessionInits
 * @returns {Promise<{ session: XRSession, init: object }>}
 */
export async function requestARSession(xr, inits) {
  let lastError = new Error('no session options to try');
  for (const init of inits) {
    try {
      return { session: await xr.requestSession('immersive-ar', init), init };
    } catch (error) {
      lastError = error;
      if (error?.name === 'SecurityError') break;
    }
  }
  throw lastError;
}

/**
 * Which features were asked for and which the session has. `enabled` is null when the browser
 * does not say (no `session.enabledFeatures`): the modules then find out by trying.
 * @param {XRSession} session
 * @param {string[]} requested the optionalFeatures that were asked for
 * @returns {{ id: string, use: string, requested: boolean, enabled: boolean | null }[]}
 */
export function featureReport(session, requested) {
  const enabled = Array.isArray(session?.enabledFeatures) ? session.enabledFeatures : null;
  return AR_FEATURES.map((f) => ({
    id: f.id,
    use: f.use,
    requested: requested.includes(f.id),
    enabled: enabled ? enabled.includes(f.id) : null,
  }));
}

/**
 * Whether a module may use a feature: granted, or the browser does not say (then the module
 * tries, and a failure switches it off).
 * @param {ReturnType<typeof featureReport>} report
 * @param {string} id
 */
export function mayUse(report, id) {
  const entry = report.find((f) => f.id === id);
  return Boolean(entry?.requested) && entry.enabled !== false;
}
