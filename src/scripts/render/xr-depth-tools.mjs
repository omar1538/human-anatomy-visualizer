// Track A: WebXR depth sensing used for more than occlusion (xr-depth.mjs hides the organ behind
// real objects). With the same CPU depth image:
// - a ruler: the real distance from the phone to what is in the middle of the screen, shown in the
//   overlay ("1.2 m"), and a "too close" warning under 25 cm, where the tracking fails;
// - placement without hit testing: some phones give depth but no hit test; the depth at the
//   screen centre, turned back into a 3D point, is where a tap puts the organ;
// - the depth image's quality (share of pixels with a depth, nearest and median distance), on a
//   coarse grid every few frames, for the overlay and the occlusion's debug view.
// Depth is read with XRCPUDepthInformation.getDepthInMeters(x, y) when the browser has it, or from
// the raw buffer with the normDepthBufferFromNormView matrix otherwise.
import * as THREE from 'three/webgpu';

const GRID_X = 16;
const GRID_Y = 12;
const STATS_EVERY = 10; // frames between two quality measurements
export const TOO_CLOSE_M = 0.25;
const MAX_DEPTH_M = 8; // beyond this, phone depth is mostly noise

/**
 * Applies the column-major 4x4 `matrix` to the 2D point (u, v), as WebXR does for
 * normDepthBufferFromNormView.
 * @returns {[number, number]}
 */
export function transformUV(matrix, u, v) {
  const m = matrix;
  const w = m[3] * u + m[7] * v + m[15] || 1;
  return [(m[0] * u + m[4] * v + m[12]) / w, (m[1] * u + m[5] * v + m[13]) / w];
}

/**
 * The depth in metres at a point of the view, or 0 where there is none.
 * @param {object} info an XRCPUDepthInformation (or a plain object of the same shape)
 * @param {string} format the session's depthDataFormat
 * @param {number} u 0..1 across the view, from the left
 * @param {number} v 0..1 down the view, from the top
 */
export function depthAt(info, format, u, v) {
  if (!info) return 0;
  if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
  if (typeof info.getDepthInMeters === 'function') {
    try {
      return info.getDepthInMeters(u, v) || 0;
    } catch {
      return 0; // the frame is no longer active
    }
  }
  if (!info.data || !info.width || !info.height) return 0;
  const matrix = info.normDepthBufferFromNormView?.matrix;
  const [du, dv] = matrix ? transformUV(matrix, u, v) : [u, v];
  const x = Math.min(info.width - 1, Math.max(0, Math.floor(du * info.width)));
  const y = Math.min(info.height - 1, Math.max(0, Math.floor(dv * info.height)));
  const index = y * info.width + x;
  const raw =
    format === 'float32'
      ? new Float32Array(info.data, index * 4, 1)[0]
      : new Uint16Array(info.data, index * 2, 1)[0];
  return raw * info.rawValueToMeters || 0;
}

/**
 * The 3D point (in the reference space) seen at (u, v) of a view, `metres` in front of it.
 * Depth is measured along the view's optical axis (view space -Z).
 * @param {{ projectionMatrix: ArrayLike<number>, transform: { matrix: ArrayLike<number> } }} view
 * @returns {THREE.Vector3}
 */
export function unprojectView(view, u, v, metres) {
  const projection = new THREE.Matrix4().fromArray(view.projectionMatrix);
  const ndc = new THREE.Vector3(u * 2 - 1, 1 - v * 2, -1);
  const point = ndc.applyMatrix4(projection.invert()); // on the near plane, in view space
  point.multiplyScalar(metres / -point.z); // along the same ray, at the measured depth
  return point.applyMatrix4(new THREE.Matrix4().fromArray(view.transform.matrix));
}

/**
 * Quality of a depth image from samples taken on a grid.
 * @param {number[]} samples metres, 0 where the image has no depth
 * @returns {{ coverage: number, nearest: number | null, median: number | null }}
 */
export function depthQuality(samples) {
  const valid = samples.filter((m) => m > 0 && m < MAX_DEPTH_M).sort((a, b) => a - b);
  if (!valid.length) return { coverage: 0, nearest: null, median: null };
  return {
    coverage: valid.length / samples.length,
    nearest: valid[0],
    median: valid[Math.floor(valid.length / 2)],
  };
}

/** Reads the depth image every frame, for the ruler, the placement fallback and the quality. */
export function createDepthProbe() {
  let session = null;
  let centre = 0; // metres at the screen centre, 0 if unknown
  let centrePoint = null;
  let quality = { coverage: 0, nearest: null, median: null };
  let frames = 0;

  return {
    start(xrSession) {
      session = xrSession;
      frames = 0;
    },

    /** Call once per XR frame. */
    update(frame, referenceSpace) {
      if (!session || !frame?.getDepthInformation || !referenceSpace) return;
      let view;
      let info;
      try {
        view = frame.getViewerPose(referenceSpace)?.views?.[0];
        info = view ? frame.getDepthInformation(view) : null;
      } catch {
        info = null;
      }
      if (!info) {
        centre = 0;
        centrePoint = null;
        return;
      }
      const format = session.depthDataFormat;
      centre = depthAt(info, format, 0.5, 0.5);
      centrePoint =
        centre > 0 && centre < MAX_DEPTH_M && view.projectionMatrix
          ? unprojectView(view, 0.5, 0.5, centre)
          : null;
      if (frames++ % STATS_EVERY === 0) {
        const samples = [];
        for (let y = 0; y < GRID_Y; y++) {
          for (let x = 0; x < GRID_X; x++) {
            samples.push(depthAt(info, format, (x + 0.5) / GRID_X, (y + 0.5) / GRID_Y));
          }
        }
        quality = depthQuality(samples);
      }
    },

    /** Metres to the real surface in the middle of the screen, or null. */
    distance: () => (centre > 0 && centre < MAX_DEPTH_M ? centre : null),
    /** That surface's point in the reference space, or null: where a tap places without hit test. */
    centrePoint: () => centrePoint?.clone() ?? null,
    /** Whether something real is closer than tracking can handle. */
    tooClose: () => quality.nearest !== null && quality.nearest < TOO_CLOSE_M,
    quality: () => ({ ...quality }),

    stop() {
      session = null;
      centre = 0;
      centrePoint = null;
      quality = { coverage: 0, nearest: null, median: null };
    },
  };
}
