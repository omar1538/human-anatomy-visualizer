// Track A: blood flow through the heart. The paths are built from the heart's own structures (their
// bounding boxes), so they follow the model; the particles are moved on the GPU by the compute
// shader in shaders.mjs (createBloodFlow). Organs without these structures (the lungs) get no flow.
import * as THREE from 'three/webgpu';
import { createBloodFlow } from './shaders.mjs';

export const SAMPLES_PER_PATH = 64;
export const DEFAULT_PARTICLES = 4096;
const SPREAD = 0.003; // particles are spread up to 3 mm around the path (vessels are ~1-2 cm wide)
const SECONDS_PER_TRIP = 3; // average time to go along a whole path, at the resting heartbeat
const BEATS_PER_SECOND = 70 / 60; // 70 beats per minute

/**
 * The circulation through the heart, as lists of waypoints. Each waypoint is a structure id and
 * where to take the point in its box: 'centre', 'top', 'bottom', 'left' (−X) or 'right' (+X).
 * Right side (deoxygenated, blue): venae cavae → right atrium → tricuspid valve → right
 * ventricle → pulmonary valve → pulmonary trunk → pulmonary arteries (to the lungs).
 * Left side (oxygenated, red): pulmonary veins → left atrium → mitral valve → left ventricle →
 * aortic valve → aorta (to the body).
 */
export const CIRCULATION = Object.freeze([
  {
    oxygenated: false,
    waypoints: [
      ['superior_vena_cava', 'top'],
      ['superior_vena_cava', 'centre'],
      ['right_atrium', 'centre'],
      ['tricuspid_valve', 'centre'],
      ['right_ventricle', 'centre'],
      ['pulmonary_valve', 'centre'],
      ['pulmonary_trunk', 'centre'],
      ['right_pulmonary_artery', 'centre'],
      ['right_pulmonary_artery', 'left'],
    ],
  },
  {
    oxygenated: false,
    waypoints: [
      ['inferior_vena_cava', 'bottom'],
      ['inferior_vena_cava', 'centre'],
      ['right_atrium', 'centre'],
      ['tricuspid_valve', 'centre'],
      ['right_ventricle', 'centre'],
      ['pulmonary_valve', 'centre'],
      ['pulmonary_trunk', 'centre'],
      ['left_pulmonary_artery', 'centre'],
      ['left_pulmonary_artery', 'right'],
    ],
  },
  {
    oxygenated: true,
    waypoints: [
      ['right_pulmonary_veins', 'left'],
      ['right_pulmonary_veins', 'centre'],
      ['left_atrium', 'centre'],
      ['mitral_valve', 'centre'],
      ['left_ventricle', 'centre'],
      ['aortic_valve', 'centre'],
      ['ascending_aorta', 'centre'],
      ['aortic_arch', 'centre'],
      ['descending_aorta', 'bottom'],
    ],
  },
  {
    oxygenated: true,
    waypoints: [
      ['left_pulmonary_veins', 'right'],
      ['left_pulmonary_veins', 'centre'],
      ['left_atrium', 'centre'],
      ['mitral_valve', 'centre'],
      ['left_ventricle', 'centre'],
      ['aortic_valve', 'centre'],
      ['ascending_aorta', 'centre'],
      ['aortic_arch', 'centre'],
      ['descending_aorta', 'bottom'],
    ],
  },
]);

/** A point of a box: its centre, or the centre of one of its faces. */
function boxPoint(box, where) {
  const p = box.getCenter(new THREE.Vector3());
  if (where === 'top') p.y = box.max.y;
  else if (where === 'bottom') p.y = box.min.y;
  else if (where === 'left') p.x = box.min.x;
  else if (where === 'right') p.x = box.max.x;
  return p;
}

/**
 * The flow paths of `model`, in the model's own coordinates (so the flow can be its sibling with
 * the same transform), each resampled to evenly spaced points along a smooth curve.
 * @param {THREE.Object3D} model
 * @returns {{ points: THREE.Vector3[], oxygenated: boolean }[] | null} null when a structure the
 * paths need is missing (another organ)
 */
export function buildFlowPaths(model, samples = SAMPLES_PER_PATH) {
  model.updateWorldMatrix(true, true);
  const toModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const boxes = new Map();
  // Boxes measured along the model's own axes, so "top" means the organ's top even when the
  // model is turned.
  const boxOf = (id) => {
    if (!boxes.has(id)) {
      const object = model.getObjectByName(id);
      const box = new THREE.Box3();
      const meshToModel = new THREE.Matrix4();
      object?.traverse((o) => {
        if (!o.isMesh) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        meshToModel.multiplyMatrices(toModel, o.matrixWorld);
        box.union(o.geometry.boundingBox.clone().applyMatrix4(meshToModel));
      });
      boxes.set(id, box.isEmpty() ? null : box);
    }
    return boxes.get(id);
  };
  const paths = [];
  for (const { oxygenated, waypoints } of CIRCULATION) {
    const points = [];
    for (const [id, where] of waypoints) {
      const box = boxOf(id);
      if (!box) return null;
      points.push(boxPoint(box, where));
    }
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
    paths.push({ points: curve.getSpacedPoints(samples - 1), oxygenated });
  }
  return paths;
}

/**
 * Heartbeat speed factor over time: blood moves fast while the ventricles contract (systole, the
 * first third of each beat) and slowly the rest of the time. Its average over a beat is 1.
 * @param {number} seconds
 */
export function heartbeat(seconds) {
  const t = (seconds * BEATS_PER_SECOND) % 1;
  // Average over a beat: 0.4 + (1/3) × 0.9π × (2/π) = 0.4 + 0.6 = 1.
  if (t < 1 / 3) return 0.4 + 0.9 * Math.PI * Math.sin(t * 3 * Math.PI); // 0.4 → 3.2 → 0.4
  return 0.4;
}

/**
 * The particle data for the compute shader.
 * @param {ReturnType<typeof buildFlowPaths>} paths
 * @param {number} count
 * @param {() => number} [random] replaced in tests
 */
export function particleData(paths, count, random = Math.random) {
  const samples = paths[0].points.length;
  const points = new Float32Array(paths.length * samples * 3);
  paths.forEach((path, p) =>
    path.points.forEach((v, i) => v.toArray(points, (p * samples + i) * 3)),
  );
  const path = new Float32Array(count);
  const phase = new Float32Array(count);
  const speed = new Float32Array(count);
  const offset = new Float32Array(count * 3);
  const direction = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    path[i] = i % paths.length; // the same number of particles on each path
    phase[i] = random(); // spread along the whole path from the start
    speed[i] = (0.8 + 0.4 * random()) / SECONDS_PER_TRIP;
    // A random point in a ball of radius SPREAD (more particles near the middle of the stream).
    direction.set(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
    direction.multiplyScalar(SPREAD * random()).toArray(offset, i * 3);
  }
  const oxygenated = new Set(paths.flatMap((p, i) => (p.oxygenated ? [i] : [])));
  return { points, samples, path, phase, speed, offset, oxygenated };
}

/**
 * The blood flow of one organ: a Sprite whose `count` particles are drawn in one call.
 * @param {THREE.Object3D} model the organ (its parent will also hold the flow)
 * @param {{ count?: number }} [options]
 * @returns {ReturnType<typeof makeFlow> | null} null for an organ without the heart's structures
 */
export function createFlow(model, { count = DEFAULT_PARTICLES } = {}) {
  const paths = buildFlowPaths(model);
  return paths ? makeFlow(model, particleData(paths, count)) : null;
}

function makeFlow(model, data) {
  const gpu = createBloodFlow(data);
  const sprite = new THREE.Sprite(gpu.material);
  sprite.name = 'blood-flow';
  sprite.count = gpu.count; // one draw call for every particle
  sprite.frustumCulled = false; // the particles' positions are only known on the GPU
  sprite.renderOrder = 900;
  sprite.visible = false;
  sprite.userData.flow = true;
  sprite.raycast = () => {}; // clicks go through the particles to the structures
  let elapsed = 0;

  return {
    object: sprite,
    computeNode: gpu.compute,
    /** Shows the flow next to `model`, with the same transform. */
    attach() {
      model.parent?.add(sprite);
      sprite.position.copy(model.position);
      sprite.quaternion.copy(model.quaternion);
      sprite.scale.copy(model.scale);
    },
    setVisible(visible) {
      sprite.visible = visible;
    },
    isVisible: () => sprite.visible,
    /**
     * Sets this frame's uniforms. The caller then runs `renderer.compute(computeNode)`.
     * @param {number} seconds since the last frame (capped, so a hidden tab does not jump)
     */
    step(seconds) {
      const dt = Math.min(Math.max(seconds, 0), 0.05);
      elapsed += dt;
      gpu.step.value = dt;
      gpu.beat.value = heartbeat(elapsed);
    },
    dispose() {
      sprite.removeFromParent();
      gpu.material.dispose();
    },
  };
}
