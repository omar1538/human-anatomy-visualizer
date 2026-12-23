// Track A: what more the WebXR light estimate (XRLightEstimate) tells us, beyond lighting the organ
// (xr-lighting.mjs does that):
// - smoothing: the estimate changes a little every frame, which makes the organ flicker; an
//   exponential filter keeps the room's light without the noise, and still follows a lamp
//   switched on or off within a second;
// - the room's brightness, from the ambient (order 0) spherical harmonic: a dark room is the first
//   reason why tracking and surface detection fail, so the overlay says so;
// - the colour temperature of the main light (warm lamp ~2700 K, daylight ~6500 K), from its RGB
//   intensity, for the "Room light" line of the overlay;
// - a soft contact shadow under the organ, cast away from the estimated main light: without a
//   shadow, a virtual object seems to float above the real table.
import * as THREE from 'three/webgpu';
import { createContactShadowMaterial } from './shaders.mjs';

const SH_COUNT = 27; // 9 coefficients x RGB
const DEFAULT_HALF_LIFE_S = 0.25;
// Ambient luminance thresholds (in the estimate's units, linear). Measured on phones: a lit
// classroom gives about 0.5 to 1.5, a room with only a screen on about 0.05.
const DARK = 0.08;
const DIM = 0.25;
// The order 0 basis function's constant: L0 x Y00 is the average light from all directions.
const Y00 = 0.282095;

/**
 * Blending weight for one frame of an exponential filter with the given half-life.
 * @param {number} dt seconds since the last estimate
 * @param {number} halfLife seconds after which an old value counts half
 */
export function smoothingWeight(dt, halfLife = DEFAULT_HALF_LIFE_S) {
  if (!(dt > 0)) return 1;
  return 1 - Math.pow(0.5, dt / halfLife);
}

/**
 * A light estimate filter. The first estimate is taken as it is; later ones are blended in.
 * @param {{ halfLife?: number }} [options]
 */
export function createLightSmoother({ halfLife = DEFAULT_HALF_LIFE_S } = {}) {
  let sh = null;
  const intensity = new THREE.Vector3();
  const direction = new THREE.Vector3(0, 1, 0);
  const next = new THREE.Vector3();

  return {
    /**
     * @param {{ sphericalHarmonicsCoefficients: ArrayLike<number>,
     *   primaryLightIntensity: { x: number, y: number, z: number },
     *   primaryLightDirection: { x: number, y: number, z: number } }} estimate
     * @param {number} dt seconds since the previous call
     * @returns {object} an estimate of the same shape, smoothed
     */
    next(estimate, dt) {
      const raw = estimate.sphericalHarmonicsCoefficients;
      const { x, y, z } = estimate.primaryLightIntensity;
      const d = estimate.primaryLightDirection;
      if (!sh) {
        sh = Float32Array.from(raw);
        intensity.set(x, y, z);
        direction.set(d.x, d.y, d.z).normalize();
      } else {
        const w = smoothingWeight(dt, halfLife);
        for (let i = 0; i < SH_COUNT && i < raw.length; i++) sh[i] += (raw[i] - sh[i]) * w;
        intensity.lerp(next.set(x, y, z), w);
        // Directions are blended, then made unit length again (a small-angle slerp).
        next.set(d.x, d.y, d.z).normalize();
        if (next.lengthSq() > 0) direction.lerp(next, w).normalize();
      }
      return {
        sphericalHarmonicsCoefficients: sh,
        primaryLightIntensity: { x: intensity.x, y: intensity.y, z: intensity.z },
        primaryLightDirection: { x: direction.x, y: direction.y, z: direction.z },
      };
    },
    reset() {
      sh = null;
    },
  };
}

/**
 * The room's average brightness, from the order 0 spherical harmonic (Rec. 709 luminance).
 * @param {ArrayLike<number>} sh 27 coefficients, RGB for each of the 9
 * @returns {{ luminance: number, level: 'dark' | 'dim' | 'bright' }}
 */
export function ambientLevel(sh) {
  const luminance = Math.max(0, (0.2126 * sh[0] + 0.7152 * sh[1] + 0.0722 * sh[2]) * Y00);
  const level = luminance < DARK ? 'dark' : luminance < DIM ? 'dim' : 'bright';
  return { luminance, level };
}

/**
 * The correlated colour temperature of a light given as linear RGB, in kelvin: sRGB primaries to
 * CIE XYZ, then McCamy's formula on the chromaticity. Null for a black or nearly grey-less input
 * where the formula has no meaning.
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {number | null} rounded to 100 K, clamped to 1500..12000
 */
export function colourTemperature(r, g, b) {
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const sum = X + Y + Z;
  if (!(sum > 1e-6)) return null;
  const x = X / sum;
  const y = Y / sum;
  const n = (x - 0.332) / (0.1858 - y);
  const cct = 449 * n ** 3 + 3525 * n ** 2 + 6823.3 * n + 5520.33;
  if (!Number.isFinite(cct)) return null;
  return Math.round(THREE.MathUtils.clamp(cct, 1500, 12000) / 100) * 100;
}

/**
 * Where the contact shadow falls and how dark it is. The shadow slides away from the light: a
 * high light (a ceiling lamp) gives a shadow right under the organ, a low one (a window) a longer
 * shadow to the side.
 * @param {{ x: number, y: number, z: number }} direction towards the main light (unit)
 * @param {number} primary strength of the main light (its largest channel)
 * @param {number} ambient the room's luminance (ambientLevel)
 * @param {number} height the organ's height, metres
 * @returns {{ offsetX: number, offsetZ: number, stretch: number, opacity: number }}
 */
export function shadowParams(direction, primary, ambient, height) {
  const up = Math.max(direction.y, 0.25); // below ~15° the shadow would be endless: cap it
  const reach = Math.min((height * 0.5 * Math.sqrt(1 - up * up)) / up, height);
  const flat = Math.hypot(direction.x, direction.z);
  const offsetX = flat > 1e-6 ? (-direction.x / flat) * reach : 0;
  const offsetZ = flat > 1e-6 ? (-direction.z / flat) * reach : 0;
  // Hard light (strong main light, little ambient) gives a darker shadow.
  const contrast = primary / (primary + ambient * 4 + 1e-6);
  const opacity = THREE.MathUtils.clamp(0.15 + 0.5 * contrast, 0.15, 0.65);
  return { offsetX, offsetZ, stretch: 1 + reach / Math.max(height, 1e-6), opacity };
}

/**
 * The shadow under the placed organ. It lies on the surface the organ stands on (the organ's
 * base is its origin, buildPlacement), and is updated from the smoothed light estimate.
 */
export function createContactShadow() {
  const { material, opacity } = createContactShadowMaterial();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), material);
  mesh.name = 'ar-contact-shadow';
  mesh.renderOrder = -100; // after the occlusion pass, before the organ
  mesh.visible = false;
  const box = new THREE.Box3();
  const size = new THREE.Vector3();

  return {
    mesh,
    /**
     * @param {THREE.Object3D | null} organ the placed organ (standing on its origin)
     * @param {{ direction: object, primary: number, ambient: number } | null} light
     * @param {boolean} [onSurface] false while it floats in the air, where no shadow should show
     */
    update(organ, light, onSurface = true) {
      if (!organ || !organ.visible || !onSurface) {
        mesh.visible = false;
        return;
      }
      box.setFromObject(organ).getSize(size);
      const footprint = Math.max(size.x, size.z) * 1.3;
      const p = light
        ? shadowParams(light.direction, light.primary, light.ambient, size.y)
        : { offsetX: 0, offsetZ: 0, stretch: 1, opacity: 0.35 };
      mesh.position.set(organ.position.x + p.offsetX, organ.position.y + 0.002, organ.position.z);
      mesh.position.z += p.offsetZ;
      // Stretch along the direction the shadow is cast.
      mesh.rotation.y = Math.atan2(p.offsetX, p.offsetZ);
      mesh.scale.set(footprint, 1, footprint * p.stretch);
      opacity.value = p.opacity;
      mesh.visible = true;
    },
    isActive: () => mesh.visible,
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * Light estimation analysis for the overlay and the shadow, fed with each frame's estimate.
 * @param {{ now?: () => number }} [options] the clock, in milliseconds (replaced in tests)
 */
export function createLightAnalysis({ now = () => performance.now() } = {}) {
  const smoother = createLightSmoother();
  let last = null;
  let summary = null;

  return {
    /**
     * @param {object | null} estimate this frame's XRLightEstimate
     * @returns {object | null} the smoothed estimate, to light the organ with
     */
    next(estimate) {
      if (!estimate) return null;
      const t = now();
      const smoothed = smoother.next(estimate, last === null ? 0 : (t - last) / 1000);
      last = t;
      const { x, y, z } = smoothed.primaryLightIntensity;
      const ambient = ambientLevel(smoothed.sphericalHarmonicsCoefficients);
      summary = {
        level: ambient.level,
        ambient: ambient.luminance,
        primary: Math.max(x, y, z),
        kelvin: colourTemperature(x, y, z),
        direction: { ...smoothed.primaryLightDirection },
      };
      return smoothed;
    },
    /** The last summary, or null before the first estimate. */
    summary: () => (summary ? { ...summary, direction: { ...summary.direction } } : null),
    reset() {
      smoother.reset();
      last = null;
      summary = null;
    },
  };
}
