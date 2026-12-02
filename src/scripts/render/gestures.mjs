// Track A: touch gestures for the organ placed in AR, as plain maths on screen points.
//   one finger dragged sideways  -> turn the organ around its vertical axis
//   two fingers pinched          -> make it bigger or smaller
//   two fingers twisted          -> turn it as well
// A tap is not a gesture: it still places or moves the organ (xr.mjs). No GPU, no DOM: covered by
// src/scripts/tests/gestures.test.mjs.

export const DRAG_THRESHOLD_PX = 10; // below this, a touch is a tap, not a drag
export const TURN_RAD_PER_PX = Math.PI / 400; // a 400 px drag turns the organ half a turn

/** Angle difference brought into [-π, π], so crossing ±180° does not jump by a full turn. */
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * @param {object} handlers
 * @param {(radians: number) => void} handlers.onTurn positive turns the organ's front to the right
 * @param {(factor: number) => void} handlers.onScale multiply the current size by `factor`
 */
export function createGestureTracker({ onTurn, onScale }) {
  const points = new Map(); // pointer id -> { x, y }
  let start = null; // where the single finger went down, for the tap/drag threshold
  let gesture = false; // whether the current touch (until all fingers are up) is a gesture
  let pair = null; // { distance, angle } of the two fingers at the last move

  const measurePair = () => {
    const [a, b] = [...points.values()];
    return { distance: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  };

  return {
    down(id, x, y) {
      if (points.size === 0) {
        gesture = false;
        start = { x, y };
      }
      if (points.size >= 2) return; // a third finger is ignored
      points.set(id, { x, y });
      if (points.size === 2) {
        gesture = true; // two fingers are never a tap
        pair = measurePair();
      }
    },

    move(id, x, y) {
      const point = points.get(id);
      if (!point) return;
      const dx = x - point.x;
      point.x = x;
      point.y = y;
      if (points.size === 1) {
        if (!gesture && Math.hypot(x - start.x, y - start.y) < DRAG_THRESHOLD_PX) return;
        gesture = true;
        if (dx) onTurn(dx * TURN_RAD_PER_PX);
        return;
      }
      const now = measurePair();
      if (pair.distance > 0 && now.distance > 0 && now.distance !== pair.distance) {
        onScale(now.distance / pair.distance);
      }
      // Screen y points down, so a clockwise twist increases the angle: turn the organ clockwise
      // as seen from above, which is a negative turn around the vertical axis.
      const twist = wrap(now.angle - pair.angle);
      if (twist) onTurn(-twist);
      pair = now;
    },

    up(id) {
      if (!points.delete(id)) return;
      pair = points.size === 2 ? measurePair() : null;
      // One finger left after a pinch: it carries on turning from where it is.
      if (points.size === 1) start = { ...points.values().next().value };
    },

    /** Whether the current or last touch was a gesture (then its end must not place the organ). */
    isGesture: () => gesture,
    /** Fingers on the screen right now. */
    count: () => points.size,
  };
}
