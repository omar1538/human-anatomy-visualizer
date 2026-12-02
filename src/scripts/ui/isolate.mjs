// Track C: isolate mode, shared by the toolbar's Isolate pill and the Learn panel's name card, so
// both buttons behave the same and stay in step (each one listens to onIsolationChange).

const EVENT = 'hav:isolation';

/**
 * Shows only `id` (a structure or a group), or everything again when something is isolated.
 * A structure whose layer is off would leave nothing on screen, so its layer is turned on first.
 * @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer
 * @param {Record<string, object>} meta organs.json indexed by id
 * @param {string | null} id the selected structure or group
 */
export function toggleIsolation(viewer, meta, id) {
  if (viewer.getIsolated()) {
    viewer.isolate(null);
  } else if (id) {
    const system = meta[id]?.system;
    if (system && viewer.systems().includes(system) && !viewer.isSystemVisible(system)) {
      viewer.setSystemVisible(system, true);
    }
    viewer.isolate(id);
  }
  document.dispatchEvent(new CustomEvent(EVENT));
}

/** Calls `cb` after either Isolate button was used. Returns an unsubscribe function. */
export function onIsolationChange(cb) {
  document.addEventListener(EVENT, cb);
  return () => document.removeEventListener(EVENT, cb);
}
