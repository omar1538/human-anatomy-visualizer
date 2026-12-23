// Track A: WebXR image tracking with more than one card. The session is given every card at once
// (XRSessionInit.trackedImages); each frame's results (XRFrame.getImageTrackingResults) say which
// card (by its index) is seen, where, and at what printed size:
// - card 0, "stand": the organ stands on it (xr-marker.mjs and xr.mjs, as before);
// - card 1, "turntable": turning this card on the table turns the placed organ by the same angle,
//   a physical knob for the 3D model, handy when the organ stands on a table out of reach;
// - every card's measuredWidthInMeters: the size the phone measures the card at. Printed at the
//   wrong size, the card is still tracked but placed at the wrong distance; the overlay says
//   "printed at 80 %" so the user can print it again at 15 cm.
// Tracking states: 'tracked' (seen now) and 'emulated' (out of view, the browser guesses where it
// is): the turntable only turns while its card is really seen.
import * as THREE from 'three/webgpu';
import { drawMarker, MARKER_PIXELS, MARKER_WIDTH_M } from './xr-marker.mjs';

/** The cards, in the order given to the session (their index in the results). */
export const MARKERS = Object.freeze([
  Object.freeze({ id: 'stand', seed: 20261205 }),
  Object.freeze({ id: 'turntable', seed: 20261219 }),
]);
const DEADBAND = THREE.MathUtils.degToRad(1.5); // ignore the tracking's small jitter
const FOLLOW = 0.5; // share of the card's turn applied each frame (smooth, still quick)

/**
 * Every card's tracked-image entry, for the session request. [] where images cannot be made.
 * @returns {Promise<{ image: ImageBitmap, widthInMeters: number }[]>}
 */
export async function allTrackedImages() {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return [];
  try {
    const images = [];
    for (const { seed } of MARKERS) {
      const canvas = new OffscreenCanvas(MARKER_PIXELS, MARKER_PIXELS);
      drawMarker(canvas.getContext('2d'), MARKER_PIXELS, seed);
      images.push({ image: await createImageBitmap(canvas), widthInMeters: MARKER_WIDTH_M });
    }
    return images;
  } catch {
    return [];
  }
}

/**
 * One card as a canvas, to show, print or download.
 * @param {'stand' | 'turntable'} id
 * @param {Document} [doc]
 */
export function createCardCanvas(id, doc = globalThis.document) {
  const marker = MARKERS.find((m) => m.id === id) ?? MARKERS[0];
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = MARKER_PIXELS;
  drawMarker(canvas.getContext('2d'), MARKER_PIXELS, marker.seed);
  return canvas;
}

/**
 * The card's turn about the vertical axis, from its pose. The card's X axis lies in the card
 * whatever the browser's convention for its other axes, so its direction on the horizontal
 * plane gives the turn, for a card lying flat as well as one held upright.
 * @param {ArrayLike<number>} matrix the card's pose, column-major
 * @returns {number | null} radians, or null when the card's X axis points straight up or down
 */
export function cardYaw(matrix) {
  const x = new THREE.Vector3().setFromMatrixColumn(new THREE.Matrix4().fromArray(matrix), 0);
  if (Math.hypot(x.x, x.z) < 0.2) return null;
  return Math.atan2(-x.z, x.x);
}

/** The signed smallest difference between two angles, in -PI..PI. */
export function angleDelta(from, to) {
  let d = (to - from) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * The printed size compared with the expected 15 cm, from the browser's measurement.
 * @param {number | undefined} measured measuredWidthInMeters
 * @returns {number | null} 1 = right size; null when the browser does not measure
 */
export function printScale(measured, expected = MARKER_WIDTH_M) {
  return Number.isFinite(measured) && measured > 0 ? measured / expected : null;
}

/** Turns the placed organ with the turntable card, and reports every card's state. */
export function createMarkerSet() {
  let active = false;
  let lastYaw = null; // the card's turn in the previous frame it was seen
  let turned = 0; // radians the card has turned the organ, for the status
  const states = MARKERS.map(() => 'off');
  const scales = MARKERS.map(() => null);

  return {
    start() {
      active = true;
      states.fill('searching');
    },

    /**
     * Call once per XR frame.
     * @param {XRFrame} frame
     * @param {XRReferenceSpace} referenceSpace
     * @param {THREE.Object3D | null} organ the placed organ, turned by the turntable card
     */
    update(frame, referenceSpace, organ) {
      if (!active || !frame?.getImageTrackingResults || !referenceSpace) return;
      let results;
      try {
        results = frame.getImageTrackingResults();
      } catch {
        return;
      }
      MARKERS.forEach((_, i) => {
        const r = results.find((x) => x.index === i);
        states[i] = r ? r.trackingState : 'searching';
        if (r) scales[i] = printScale(r.measuredWidthInMeters) ?? scales[i];
      });
      const card = results.find((r) => r.index === 1 && r.trackingState === 'tracked');
      const pose = card ? frame.getPose(card.imageSpace, referenceSpace) : null;
      const yaw = pose ? cardYaw(pose.transform.matrix) : null;
      if (yaw === null) {
        lastYaw = null; // lost: the next sighting starts again from where the card is then
        return;
      }
      if (lastYaw === null) {
        lastYaw = yaw;
        return;
      }
      const delta = angleDelta(lastYaw, yaw);
      if (Math.abs(delta) < DEADBAND) return;
      const step = delta * FOLLOW;
      lastYaw += step;
      turned += step;
      if (organ) organ.rotation.y += step;
    },

    /** @returns {{ stand: string, turntable: string, printScale: number | null, turned: number }} */
    status: () => ({
      stand: states[0],
      turntable: states[1],
      printScale: scales.find((s) => s !== null) ?? null,
      turned,
    }),

    stop() {
      active = false;
      lastYaw = null;
      turned = 0;
      states.fill('off');
      scales.fill(null);
    },
  };
}
