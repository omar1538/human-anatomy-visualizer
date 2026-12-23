// Track A: AR lighting from WebXR light estimation. The phone measures the room's light; the organ
// is then lit the same way: a light probe for the light coming from all around (spherical
// harmonics) and a directional light for the main light source (a window, a ceiling lamp).
import * as THREE from 'three/webgpu';

/**
 * Applies one WebXR light estimate to a light probe and a directional light.
 * @param {XRLightEstimate} estimate
 * @param {THREE.LightProbe} probe
 * @param {THREE.DirectionalLight} sun
 */
export function applyLightEstimate(estimate, probe, sun) {
  probe.sh.fromArray(estimate.sphericalHarmonicsCoefficients);
  const { x: r, y: g, z: b } = estimate.primaryLightIntensity;
  const strongest = Math.max(r, g, b);
  // The colour is the intensity divided by its largest channel; the strength is that channel.
  sun.intensity = strongest;
  if (strongest > 0) sun.color.setRGB(r / strongest, g / strongest, b / strongest);
  const d = estimate.primaryLightDirection; // points towards the light
  sun.position.set(d.x, d.y, d.z);
}

/**
 * @param {THREE.Scene} scene
 * @param {{ analysis?: { next: (estimate: object) => object | null, reset: () => void } }}
 * [options] `analysis` (xr-light-analysis.mjs) smooths each estimate before it is applied
 */
export function createARLighting(scene, { analysis = null } = {}) {
  const probe = new THREE.LightProbe();
  probe.name = 'ar-light-probe';
  const sun = new THREE.DirectionalLight(0xffffff, 0);
  sun.name = 'ar-main-light';
  let xrProbe = null;
  let saved = null; // the scene's own lights and their intensities, while the estimate replaces them

  function useEstimateLights() {
    saved = [];
    scene.traverse((o) => {
      if (o.isLight && o !== probe && o !== sun) {
        saved.push([o, o.intensity]);
        o.intensity = 0;
      }
    });
    scene.add(probe, sun, sun.target);
  }

  return {
    /** @returns {Promise<boolean>} whether the session gives light estimates */
    async start(session) {
      if (typeof session.requestLightProbe !== 'function') return false;
      try {
        xrProbe = await session.requestLightProbe();
        return true;
      } catch {
        xrProbe = null; // light estimation not granted
        return false;
      }
    },
    /** Call once per XR frame. The app's own lights stay on until the first estimate arrives. */
    update(frame) {
      if (!xrProbe || !frame?.getLightEstimate) return;
      const estimate = frame.getLightEstimate(xrProbe);
      if (!estimate) return;
      if (!saved) useEstimateLights();
      applyLightEstimate(analysis?.next(estimate) ?? estimate, probe, sun);
    },
    isActive: () => saved !== null,
    stop() {
      xrProbe = null;
      analysis?.reset();
      if (!saved) return;
      saved.forEach(([light, intensity]) => (light.intensity = intensity));
      saved = null;
      scene.remove(probe, sun, sun.target);
    },
  };
}
