// Track A: blood flow, synchronised with a real cardiac cycle. The paths are built from the organ's
// own structures (their bounding boxes); the particles are moved on the GPU by the compute shader
// in shaders.mjs (createBloodFlow). Every part of a path has its own speed over the heartbeat:
// blood enters a ventricle only while its inlet valve is open, leaves it only while its outlet valve
// is open, and so on. In the heart, the atria and ventricles contract in step with the particles.
// The heart and the lungs have a flow; an organ with neither set of structures has none.
import * as THREE from 'three/webgpu';
import { createBloodFlow } from './shaders.mjs';

export const SAMPLES_PER_PATH = 96;
export const DEFAULT_PARTICLES = 4096;
export const DEFAULT_BPM = 70;
const SPREAD = 0.003; // particles are spread up to 3 mm around the path (vessels are ~1-2 cm wide)
const BLOOD_SPEED = 0.1; // average speed along a path, metres per second (model units are metres)

// ---- The cardiac cycle ----

/**
 * Parts of a path, by what moves the blood there. Their order is the region number the compute
 * shader reads, so it must not change.
 * - vein: venous return into an atrium (continuous, faster while the ventricles contract)
 * - inflow: atrium → ventricle, through the tricuspid or mitral valve (open in diastole only)
 * - outflow: ventricle → artery, through the pulmonary or aortic valve (open in ejection only)
 * - artery: the great arteries (pushed by ejection, slower in diastole)
 * - capillary: through a lung lobe (almost steady)
 */
export const REGIONS = Object.freeze(['vein', 'inflow', 'outflow', 'artery', 'capillary']);

/**
 * Phases of one beat, as fractions of the cycle (at 70 per minute one beat lasts 0.86 s):
 * atrial systole 0-0.12, isovolumic contraction 0.12-0.18 (all valves closed), ejection 0.18-0.45
 * (outlet valves open), isovolumic relaxation 0.45-0.52, rapid filling 0.52-0.72 (inlet valves
 * open), slow filling 0.72-1.
 */
export const CYCLE = Object.freeze({
  atrialSystole: [0, 0.12],
  ventricularSystole: [0.12, 0.45], // contraction: isovolumic + ejection
  ejection: [0.18, 0.45],
  rapidFilling: [0.52, 0.72],
});

/** 0 outside [start, end], a smooth hump (sine) inside, peaking at 1 in the middle. */
function hump(c, [start, end]) {
  if (c <= start || c >= end) return 0;
  return Math.sin((Math.PI * (c - start)) / (end - start));
}

/** Raw speed of each region at cycle position c (0..1), before normalisation. */
function rawSpeeds(c) {
  const ejection = hump(c, CYCLE.ejection);
  const filling = hump(c, CYCLE.rapidFilling);
  const atrialKick = hump(c, CYCLE.atrialSystole);
  const slowFilling = c >= 0.72 ? 0.25 : 0;
  // After ejection the arteries keep the blood moving (their elastic walls give back the energy).
  const runOff = c >= CYCLE.ejection[1] ? 0.35 * Math.exp(-(c - CYCLE.ejection[1]) * 3) : 0.15;
  return [
    0.5 + 0.5 * hump(c, CYCLE.ventricularSystole) - 0.3 * atrialKick, // vein
    filling + 0.45 * atrialKick + slowFilling, // inflow: E wave, A wave, slow filling
    ejection, // outflow
    ejection + runOff, // artery
    0.75 + 0.25 * ejection, // capillary
  ];
}

// Each region is scaled so that its speed averages 1 over a beat: every part of a path carries the
// same amount of blood per beat, it only moves at different moments.
const NORMALISE = (() => {
  const n = 2000;
  const sums = REGIONS.map(() => 0);
  for (let i = 0; i < n; i++) rawSpeeds(i / n).forEach((s, r) => (sums[r] += s / n));
  return sums.map((s) => 1 / s);
})();

/**
 * Where the heart is in its beat, and what that means for the flow and the walls.
 * @param {number} seconds time since the flow started
 * @param {number} [bpm] heart rate, beats per minute
 * @returns {{ phase: number, speeds: number[], atria: number, ventricles: number }} `phase`: 0..1
 * through the beat; `speeds`: one factor per region (REGIONS order), each averaging 1 over a beat;
 * `atria` and `ventricles`: how much each is contracted, 0 (relaxed) to 1 (fully contracted)
 */
export function cardiacCycle(seconds, bpm = DEFAULT_BPM) {
  const phase = ((((seconds * bpm) / 60) % 1) + 1) % 1;
  return {
    phase,
    speeds: rawSpeeds(phase).map((s, r) => s * NORMALISE[r]),
    atria: hump(phase, CYCLE.atrialSystole),
    ventricles: hump(phase, CYCLE.ventricularSystole),
  };
}

// ---- The paths ----

// Points inside a structure's box, as fractions of the box along x, y and z (0.5 = middle).
const CENTRE = [0.5, 0.5, 0.5];
const TOP = [0.5, 1, 0.5];
const BOTTOM = [0.5, 0, 0.5];
const MIN_X = [0, 0.5, 0.5];
const MAX_X = [1, 0.5, 0.5];

/**
 * The circulation through the heart. Each waypoint is [structure id, point in its box, region of
 * the stretch that leaves it]. Right side (blue): venae cavae → right atrium → tricuspid valve →
 * right ventricle → pulmonary valve → pulmonary arteries. Left side (red): pulmonary veins → left
 * atrium → mitral valve → left ventricle → aortic valve → aorta.
 */
const HEART_PATHS = [
  {
    oxygen: 'low',
    waypoints: [
      ['superior_vena_cava', TOP, 'vein'],
      ['superior_vena_cava', CENTRE, 'vein'],
      ['right_atrium', CENTRE, 'inflow'],
      ['tricuspid_valve', CENTRE, 'inflow'],
      ['right_ventricle', CENTRE, 'outflow'],
      ['pulmonary_valve', CENTRE, 'artery'],
      ['pulmonary_trunk', CENTRE, 'artery'],
      ['right_pulmonary_artery', CENTRE, 'artery'],
      ['right_pulmonary_artery', MIN_X],
    ],
  },
  {
    oxygen: 'low',
    waypoints: [
      ['inferior_vena_cava', BOTTOM, 'vein'],
      ['inferior_vena_cava', CENTRE, 'vein'],
      ['right_atrium', CENTRE, 'inflow'],
      ['tricuspid_valve', CENTRE, 'inflow'],
      ['right_ventricle', CENTRE, 'outflow'],
      ['pulmonary_valve', CENTRE, 'artery'],
      ['pulmonary_trunk', CENTRE, 'artery'],
      ['left_pulmonary_artery', CENTRE, 'artery'],
      ['left_pulmonary_artery', MAX_X],
    ],
  },
  {
    oxygen: 'high',
    waypoints: [
      ['right_pulmonary_veins', MIN_X, 'vein'],
      ['right_pulmonary_veins', CENTRE, 'vein'],
      ['left_atrium', CENTRE, 'inflow'],
      ['mitral_valve', CENTRE, 'inflow'],
      ['left_ventricle', CENTRE, 'outflow'],
      ['aortic_valve', CENTRE, 'artery'],
      ['ascending_aorta', CENTRE, 'artery'],
      ['aortic_arch', CENTRE, 'artery'],
      ['descending_aorta', BOTTOM],
    ],
  },
  {
    oxygen: 'high',
    waypoints: [
      ['left_pulmonary_veins', MAX_X, 'vein'],
      ['left_pulmonary_veins', CENTRE, 'vein'],
      ['left_atrium', CENTRE, 'inflow'],
      ['mitral_valve', CENTRE, 'inflow'],
      ['left_ventricle', CENTRE, 'outflow'],
      ['aortic_valve', CENTRE, 'artery'],
      ['ascending_aorta', CENTRE, 'artery'],
      ['aortic_arch', CENTRE, 'artery'],
      ['descending_aorta', BOTTOM],
    ],
  },
];

/**
 * The pulmonary circulation in one lobe: in from the pulmonary artery at the hilum (where the
 * bronchi enter the lung), out through the upper part of the lobe, across its capillaries to the
 * outer side, back through the lower part and out to the pulmonary veins at the hilum. The blood
 * picks up oxygen in the capillaries: blue on the way in, red on the way out.
 * `medial` is the side of the lobe that faces the heart (+X for the right lung, which is on −X).
 */
function lobePath(lobe, bronchi, medial, z) {
  const x = (f) => (medial > 0 ? f : 1 - f); // mirror the left lung
  return {
    oxygen: 'gain',
    waypoints: [
      [bronchi, [x(0.85), 0.56, 0.5], 'artery'],
      [lobe, [x(0.8), 0.66, z], 'artery'],
      [lobe, [x(0.5), 0.74, z], 'capillary'],
      [lobe, [x(0.2), 0.5, z], 'capillary'],
      [lobe, [x(0.5), 0.26, z], 'vein'],
      [lobe, [x(0.8), 0.34, z], 'vein'],
      [bronchi, [x(0.85), 0.44, 0.5]],
    ],
  };
}

const LUNG_PATHS = [
  ['right_upper_lobe', 'right_bronchi', 1],
  ['right_middle_lobe', 'right_bronchi', 1],
  ['right_lower_lobe', 'right_bronchi', 1],
  ['left_upper_lobe', 'left_bronchi', -1],
  ['left_lower_lobe', 'left_bronchi', -1],
].flatMap(([lobe, bronchi, medial]) => [
  lobePath(lobe, bronchi, medial, 0.35),
  lobePath(lobe, bronchi, medial, 0.65),
]);

/** The flows the app knows, tried in this order on each organ. */
export const FLOWS = Object.freeze([
  { organ: 'heart', beats: true, paths: HEART_PATHS },
  { organ: 'lungs', beats: false, paths: LUNG_PATHS },
]);

/** Boxes of the model's structures, measured along the model's own axes. */
function boxesOf(model) {
  model.updateWorldMatrix(true, true);
  const toModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const boxes = new Map();
  return (id) => {
    if (!boxes.has(id)) {
      const box = new THREE.Box3();
      const meshToModel = new THREE.Matrix4();
      model.getObjectByName(id)?.traverse((o) => {
        if (!o.isMesh) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        meshToModel.multiplyMatrices(toModel, o.matrixWorld);
        box.union(o.geometry.boundingBox.clone().applyMatrix4(meshToModel));
      });
      boxes.set(id, box.isEmpty() ? null : box);
    }
    return boxes.get(id);
  };
}

/**
 * One path: a smooth curve through its waypoints, cut into `samples` evenly spaced points, with
 * the region of each point and where (as a fraction of the length) each waypoint falls.
 */
function resample(points, regions, samples) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const divisions = (points.length - 1) * 64;
  const lengths = curve.getLengths(divisions);
  const total = lengths[divisions];
  // Waypoint i is at curve parameter i / (n - 1); its share of the length gives its position.
  const at = points.map((_, i) => lengths[i * 64] / total);
  const sampleRegions = new Float32Array(samples);
  for (let s = 0; s < samples; s++) {
    const u = s / (samples - 1);
    let w = 0;
    while (w < at.length - 2 && u >= at[w + 1]) w++;
    sampleRegions[s] = REGIONS.indexOf(regions[w]);
  }
  return { points: curve.getSpacedPoints(samples - 1), regions: sampleRegions, at, length: total };
}

/**
 * The flow paths of `model`, in the model's own coordinates (so the flow can be its sibling with
 * the same transform).
 * @param {THREE.Object3D} model
 * @returns {{ organ: string, beats: boolean, paths: { points: THREE.Vector3[],
 *   regions: Float32Array, length: number, ramp: [number, number] }[] } | null} null when the
 *   model has the structures of no known flow. `ramp`: where along the path (0..1) the colour goes
 *   from blue to red
 */
export function buildFlowPaths(model, samples = SAMPLES_PER_PATH) {
  const boxOf = boxesOf(model);
  for (const { organ, beats, paths: specs } of FLOWS) {
    const paths = [];
    for (const { oxygen, waypoints } of specs) {
      const boxes = waypoints.map(([id]) => boxOf(id));
      if (boxes.some((b) => !b)) break;
      const points = waypoints.map(([, f], i) => {
        const { min, max } = boxes[i];
        return new THREE.Vector3(
          min.x + (max.x - min.x) * f[0],
          min.y + (max.y - min.y) * f[1],
          min.z + (max.z - min.z) * f[2],
        );
      });
      const path = resample(
        points,
        waypoints.map(([, , region]) => region),
        samples,
      );
      // Colour ramp: always blue (starts after the end), always red (ends before the start), or
      // blue to red across the capillaries (waypoints 2 to 4 of a lobe path).
      path.ramp =
        oxygen === 'low' ? [2, 3] : oxygen === 'high' ? [-2, -1] : [path.at[2], path.at[4]];
      paths.push(path);
    }
    if (paths.length === specs.length) return { organ, beats, paths };
  }
  return null;
}

/**
 * The particle data for the compute shader.
 * @param {{ points: THREE.Vector3[], regions: Float32Array, length: number,
 *   ramp: number[] }[]} paths from buildFlowPaths
 * @param {number} count
 * @param {() => number} [random] replaced in tests
 */
export function particleData(paths, count, random = Math.random) {
  const samples = paths[0].points.length;
  const points = new Float32Array(paths.length * samples * 3);
  const regions = new Float32Array(paths.length * samples);
  paths.forEach((path, p) => {
    path.points.forEach((v, i) => v.toArray(points, (p * samples + i) * 3));
    regions.set(path.regions, p * samples);
  });
  const path = new Float32Array(count);
  const phase = new Float32Array(count);
  const speed = new Float32Array(count);
  const offset = new Float32Array(count * 3);
  const ramp = new Float32Array(count * 2);
  const direction = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const p = i % paths.length; // the same number of particles on each path
    path[i] = p;
    phase[i] = random(); // spread along the whole path from the start
    // In paths per second: the same speed in metres per second on a short or a long path.
    speed[i] = ((0.8 + 0.4 * random()) * BLOOD_SPEED) / paths[p].length;
    // A random point in a ball of radius SPREAD (more particles near the middle of the stream).
    direction.set(random() * 2 - 1, random() * 2 - 1, random() * 2 - 1).normalize();
    direction.multiplyScalar(SPREAD * random()).toArray(offset, i * 3);
    ramp[i * 2] = paths[p].ramp[0];
    ramp[i * 2 + 1] = paths[p].ramp[1];
  }
  return { points, regions, samples, path, phase, speed, offset, ramp };
}

// ---- The beating heart ----

const ATRIA = ['left_atrium', 'right_atrium'];
// The ventricles and what lies on them (coronary vessels, septum), squeezed together.
const VENTRICLES = [
  'left_ventricle',
  'right_ventricle',
  'interventricular_septum',
  'papillary_muscles',
  'anterior_interventricular_artery',
  'circumflex_artery',
  'right_coronary_artery',
  'great_cardiac_vein',
  'middle_cardiac_vein',
  'small_cardiac_vein',
  'other_cardiac_veins',
];
const ATRIA_SQUEEZE = 0.05; // fully contracted atria are 5 % smaller
const VENTRICLE_SQUEEZE = 0.07; // fully contracted ventricles are 7 % smaller

/**
 * Makes the heart's chambers contract with the cardiac cycle: each set of meshes is scaled
 * towards its common centre. The meshes' own transforms are kept and put back by reset().
 * @param {THREE.Object3D} model
 */
export function createHeartbeat(model) {
  model.updateWorldMatrix(true, true);
  const group = (ids, squeeze) => {
    const meshes = [];
    ids.forEach((id) => model.getObjectByName(id)?.traverse((o) => o.isMesh && meshes.push(o)));
    const centre = new THREE.Box3();
    meshes.forEach((m) => centre.expandByObject(m));
    const world = centre.isEmpty() ? new THREE.Vector3() : centre.getCenter(new THREE.Vector3());
    return {
      squeeze,
      parts: meshes.map((mesh) => ({
        mesh,
        matrix: mesh.matrix.clone(), // its transform at rest
        centre: mesh.parent ? mesh.parent.worldToLocal(world.clone()) : world.clone(),
      })),
    };
  };
  const groups = {
    atria: group(ATRIA, ATRIA_SQUEEZE),
    ventricles: group(VENTRICLES, VENTRICLE_SQUEEZE),
  };
  const squeeze = new THREE.Matrix4();
  const move = new THREE.Matrix4();
  let beating = false;

  /** Scales a group's meshes by `s` about the group's centre (in each mesh's parent space). */
  function scaleGroup({ parts }, s) {
    for (const { mesh, matrix, centre } of parts) {
      if (s === 1) {
        mesh.matrix.copy(matrix); // exactly at rest, no rounding
      } else {
        squeeze.makeScale(s, s, s);
        move.makeTranslation(centre.x, centre.y, centre.z).multiply(squeeze);
        move.multiply(squeeze.makeTranslation(-centre.x, -centre.y, -centre.z));
        mesh.matrix.multiplyMatrices(move, matrix);
      }
      mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
    }
  }

  return {
    /** @param {{ atria: number, ventricles: number }} cycle from cardiacCycle */
    apply(cycle) {
      beating = true;
      scaleGroup(groups.atria, 1 - groups.atria.squeeze * cycle.atria);
      scaleGroup(groups.ventricles, 1 - groups.ventricles.squeeze * cycle.ventricles);
    },
    /** Puts every mesh back at rest. */
    reset() {
      if (!beating) return;
      beating = false;
      scaleGroup(groups.atria, 1);
      scaleGroup(groups.ventricles, 1);
    },
    /** How many meshes beat (atria, ventricles), for tests and the status. */
    sizes: () => ({ atria: groups.atria.parts.length, ventricles: groups.ventricles.parts.length }),
  };
}

// ---- The flow object ----

/**
 * The blood flow of one organ: a Sprite whose `count` particles are drawn in one call, and for the
 * heart, the beating chambers.
 * @param {THREE.Object3D} model the organ (its parent will also hold the flow)
 * @param {{ count?: number }} [options]
 * @returns {ReturnType<typeof makeFlow> | null} null for an organ without a known flow
 */
export function createFlow(model, { count = DEFAULT_PARTICLES } = {}) {
  const found = buildFlowPaths(model);
  if (!found) return null;
  return makeFlow(model, found, particleData(found.paths, count));
}

function makeFlow(model, found, data) {
  const gpu = createBloodFlow(data);
  const sprite = new THREE.Sprite(gpu.material);
  sprite.name = 'blood-flow';
  sprite.count = gpu.count; // one draw call for every particle
  sprite.frustumCulled = false; // the particles' positions are only known on the GPU
  sprite.renderOrder = 900;
  sprite.visible = false;
  sprite.userData.flow = true;
  sprite.raycast = () => {}; // clicks go through the particles to the structures
  const heartbeat = found.beats ? createHeartbeat(model) : null;
  let elapsed = 0;
  let bpm = DEFAULT_BPM;
  let cycle = cardiacCycle(0, bpm);

  return {
    object: sprite,
    computeNode: gpu.compute,
    organ: found.organ,
    /** Shows the flow next to `model`, with the same transform. */
    attach() {
      model.parent?.add(sprite);
      sprite.position.copy(model.position);
      sprite.quaternion.copy(model.quaternion);
      sprite.scale.copy(model.scale);
    },
    setVisible(visible) {
      sprite.visible = visible;
      if (!visible) heartbeat?.reset(); // the heart at rest whenever the flow is off
    },
    isVisible: () => sprite.visible,
    /** @param {number} next beats per minute, 40 to 180 */
    setRate(next) {
      bpm = Math.min(Math.max(Number(next) || DEFAULT_BPM, 40), 180);
    },
    rate: () => bpm,
    /** The current point of the cardiac cycle (see cardiacCycle). */
    cycle: () => cycle,
    /**
     * Advances the beat: sets this frame's uniforms and contracts the chambers. The caller then runs
     * `renderer.compute(computeNode)`.
     * @param {number} seconds since the last frame (capped, so a hidden tab does not jump)
     */
    step(seconds) {
      const dt = Math.min(Math.max(seconds, 0), 0.05);
      elapsed += dt;
      cycle = cardiacCycle(elapsed, bpm);
      gpu.step.value = dt;
      cycle.speeds.forEach((s, r) => (gpu.speeds[r].value = s));
      heartbeat?.apply(cycle);
    },
    dispose() {
      heartbeat?.reset();
      sprite.removeFromParent();
      gpu.material.dispose();
    },
  };
}
