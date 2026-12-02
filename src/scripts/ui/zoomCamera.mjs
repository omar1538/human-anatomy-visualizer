// Track C: zoom maths, no DOM, so Node can test it (tests/zoom.test.mjs). Used by ui/zoom.mjs.

export const ZOOM_STEP = 1.25; // one click or key press: 25 % closer, or 25 % further

/**
 * Moves the camera along its line of sight, towards the point it looks at (factor > 1) or away
 * from it (factor < 1). The point looked at does not move.
 * @param {{ position: number[], target: number[] }} camera
 * @param {number} factor
 * @returns {{ position: number[], target: number[] }}
 */
export function zoomCamera(camera, factor) {
  const { position, target } = camera;
  if (!(factor > 0) || !Number.isFinite(factor)) {
    return { position: [...position], target: [...target] };
  }
  return {
    position: position.map((p, i) => target[i] + (p - target[i]) / factor),
    target: [...target],
  };
}
