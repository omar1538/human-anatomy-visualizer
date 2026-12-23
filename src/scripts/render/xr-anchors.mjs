// Track A: more from WebXR anchors than one anchor for the placed organ.
// - Persistent anchors: "remember this spot" asks the browser for a persistent handle (a UUID) of
//   the organ's anchor (XRAnchor.requestPersistentHandle). The handle, with what was placed and
//   how (structure, turn, size), is kept in localStorage. In the next AR session in the same room,
//   the browser gives the anchor back (XRSession.restorePersistentAnchor) and the organ reappears
//   on the same table, the next day too. Headsets have it (Quest Browser); elsewhere the button
//   says it is not available.
// - Pins: the placed organ can be pinned, which leaves it in the room on its own anchor, and the
//   next tap places a new copy: heart and lungs side by side, or a whole heart next to one valve.
// - Tracking state: an anchor the browser stops tracking (frame.trackedAnchors no longer has it)
//   is "lost": its organ is hidden until it is found again, rather than drifting.
import * as THREE from 'three/webgpu';

export const STORAGE_KEY = 'hav.ar.spots.v1';
export const MAX_SPOTS = 8; // the browser keeps a few persistent anchors per origin
const LOST_FRAMES = 45; // about 0.75 s at 60 fps before a lost anchor hides its organ

/**
 * Reads the remembered spots. Anything malformed is dropped, so a bad entry never breaks AR.
 * @param {Storage | null | undefined} storage
 * @returns {{ uuid: string, id: string | null, organ: string | null, yaw: number,
 *   scale: number, size: number, savedAt: number }[]}
 */
export function loadSpots(storage) {
  try {
    const list = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(list)) return [];
    return list.filter(
      (s) =>
        s &&
        typeof s.uuid === 'string' &&
        s.uuid.length > 0 &&
        Number.isFinite(s.yaw) &&
        Number.isFinite(s.scale) &&
        Number.isFinite(s.size),
    );
  } catch {
    return [];
  }
}

/** Writes the spots, newest last, at most MAX_SPOTS. @returns the list kept */
export function saveSpots(storage, spots) {
  const kept = spots.slice(-MAX_SPOTS);
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(kept));
  } catch {
    // Private browsing or a full storage: the spot is not remembered, AR goes on.
  }
  return kept;
}

/**
 * Whether this session can keep anchors from one session to the next.
 * @param {XRSession | null} session
 */
export function canPersist(session) {
  return typeof session?.restorePersistentAnchor === 'function';
}

/**
 * The yaw (turn about the vertical axis) of a quaternion, in radians.
 * @param {{ x: number, y: number, z: number, w: number }} q
 */
export function yawOf(q) {
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(
    new THREE.Quaternion(q.x, q.y, q.z, q.w),
  );
  return Math.atan2(forward.x, forward.z);
}

/**
 * The remembered spots, kept in localStorage and matched with the browser's persistent anchors.
 * @param {{ storage?: Storage | null }} [options]
 */
export function createSpotStore({ storage = globalThis.localStorage ?? null } = {}) {
  let spots = loadSpots(storage);

  return {
    /** @returns {ReturnType<typeof loadSpots>} */
    list: () => spots.map((s) => ({ ...s })),

    /**
     * Makes `anchor` persistent and remembers what stands on it.
     * @param {XRAnchor} anchor
     * @param {{ id: string | null, organ: string | null, yaw: number, scale: number,
     *   size: number }} what
     * @returns {Promise<string | null>} the handle, or null where anchors cannot persist
     */
    async remember(anchor, what) {
      if (typeof anchor?.requestPersistentHandle !== 'function') return null;
      const uuid = await anchor.requestPersistentHandle();
      if (typeof uuid !== 'string' || !uuid) return null;
      spots = saveSpots(storage, [
        ...spots.filter((s) => s.uuid !== uuid),
        { uuid, ...what, savedAt: Date.now() },
      ]);
      return uuid;
    },

    /**
     * Gets back the anchors of the remembered spots. A spot the browser no longer knows (it is not
     * in session.persistentAnchors, or restoring it fails) is forgotten.
     * @param {XRSession} session
     * @returns {Promise<{ anchor: XRAnchor, spot: object }[]>}
     */
    async restore(session) {
      if (!canPersist(session) || spots.length === 0) return [];
      const known = session.persistentAnchors ? new Set(session.persistentAnchors) : null;
      const restored = [];
      const forgotten = new Set();
      for (const spot of spots) {
        if (known && !known.has(spot.uuid)) {
          forgotten.add(spot.uuid);
          continue;
        }
        try {
          const anchor = await session.restorePersistentAnchor(spot.uuid);
          if (anchor) restored.push({ anchor, spot: { ...spot } });
        } catch {
          forgotten.add(spot.uuid); // another room, or the browser cleared it
        }
      }
      if (forgotten.size)
        spots = saveSpots(
          storage,
          spots.filter((s) => !forgotten.has(s.uuid)),
        );
      return restored;
    },

    /**
     * Forgets every spot, here and in the browser.
     * @param {XRSession | null} session
     */
    async forgetAll(session) {
      const uuids = spots.map((s) => s.uuid);
      spots = saveSpots(storage, []);
      if (typeof session?.deletePersistentAnchor !== 'function') return;
      await Promise.allSettled(uuids.map((uuid) => session.deletePersistentAnchor(uuid)));
    },
  };
}

/**
 * Organs left in the room, each on its own anchor (or, without anchors, at a fixed pose).
 * @param {{ scene: THREE.Scene }} options
 */
export function createPins({ scene }) {
  /** @type {{ object: THREE.Object3D, anchor: XRAnchor | null, dispose: () => void,
   *   lostFrames: number, id: string | null, spot: string | null }[]} */
  const pins = [];

  function remove(pin) {
    scene.remove(pin.object);
    pin.anchor?.delete?.();
    pin.dispose();
  }

  return {
    /**
     * Leaves an organ in the room. The pins own its anchor from now on.
     * @param {{ object: THREE.Object3D, dispose: () => void }} placed from buildPlacement
     * @param {XRAnchor | null} anchor
     * @param {{ id?: string | null, spot?: string | null }} [about]
     */
    add(placed, anchor, { id = null, spot = null } = {}) {
      pins.push({
        object: placed.object,
        anchor,
        dispose: placed.dispose,
        lostFrames: 0,
        id,
        spot,
      });
      if (!placed.object.parent) scene.add(placed.object);
    },

    /** Call once per XR frame: each organ follows its anchor and hides while it is lost. */
    update(frame, referenceSpace) {
      if (!frame || !referenceSpace) return;
      for (const pin of pins) {
        if (!pin.anchor) continue;
        const tracked = frame.trackedAnchors?.has(pin.anchor);
        const pose = tracked ? frame.getPose(pin.anchor.anchorSpace, referenceSpace) : null;
        if (pose) {
          pin.lostFrames = 0;
          pin.object.position.copy(pose.transform.position);
          pin.object.visible = true;
        } else if (++pin.lostFrames >= LOST_FRAMES) {
          pin.object.visible = false;
        }
      }
    },

    /** The pin a structure belongs to, so a tap on a pinned organ can select its part too. */
    objects: () => pins.map((p) => p.object),

    count: () => pins.length,
    /** How many pinned organs the browser is not tracking right now. */
    lost: () => pins.filter((p) => p.anchor && p.lostFrames >= LOST_FRAMES).length,

    /** Removes the last pin, or every pin. */
    removeLast() {
      const pin = pins.pop();
      if (pin) remove(pin);
      return Boolean(pin);
    },
    clear() {
      while (pins.length) remove(pins.pop());
    },
  };
}
