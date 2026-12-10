// Track A: blood flow, built from the organ's own anatomy and timed by a real cardiac cycle.
// The paths and the timing are in flow-paths.mjs (plain JavaScript, built in a Web Worker); this
// file reads the organ's triangles, makes the particles (the compute shader in shaders.mjs,
// createBloodFlow) and makes the heart's chambers beat in step with them.
import * as THREE from 'three/webgpu';
import { createBloodFlow } from './shaders.mjs';
import {
  DEFAULT_BPM,
  DEFAULT_PARTICLES,
  SAMPLES_PER_PATH,
  cardiacCycle,
  flowOf,
  particleData,
  pathsFromTriangles,
} from './flow-paths.mjs';

export {
  CYCLE,
  DEFAULT_BPM,
  DEFAULT_PARTICLES,
  FLOWS,
  REGIONS,
  SAMPLES_PER_PATH,
  cardiacCycle,
  flowOf,
  particleData,
} from './flow-paths.mjs';

// ---- From the model to triangles ----

/**
 * The organ's own meshes under `object`. The slicer adds a hidden copy inside each closed mesh (the
 * cut surface, slicing.mjs). Those must be left out: with every surface there twice, the inside of
 * a structure counts as outside, and a copy already moves with its mesh when the heart beats.
 */
function ownMeshes(object) {
  const meshes = [];
  object?.traverse((o) => o.isMesh && !o.userData.sliceHelper && meshes.push(o));
  return meshes;
}

/**
 * Triangles of each structure the organ's flow uses, in the model's own coordinates (9 numbers per
 * triangle), ready to send to the worker.
 * @param {THREE.Object3D} model
 * @param {string[]} ids
 * @returns {Record<string, Float32Array>}
 */
export function trianglesOf(model, ids) {
  model.updateWorldMatrix(true, true);
  const toModel = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const out = {};
  for (const id of ids) {
    const list = [];
    for (const o of ownMeshes(model.getObjectByName(id))) {
      m.multiplyMatrices(toModel, o.matrixWorld);
      const pos = o.geometry.attributes.position;
      const index = o.geometry.index;
      const count = index ? index.count : pos.count;
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(m);
        list.push(v.x, v.y, v.z);
      }
    }
    out[id] = Float32Array.from(list);
  }
  return out;
}

/** The paths with Vector3 points (handier in tests and tools). */
function withVectors(found) {
  if (!found) return null;
  const vectors = (list) => list.map((p) => new THREE.Vector3(...p));
  return {
    ...found,
    paths: found.paths.map((p) => ({
      ...p,
      points: vectors(p.points),
      normals: vectors(p.normals),
      binormals: vectors(p.binormals),
    })),
  };
}

/**
 * The flow paths of `model`, built here on the main thread (createFlow builds them in a worker).
 * @param {THREE.Object3D} model
 * @param {number} [samples]
 * @returns {{ organ: string, beats: boolean, paths: object[] } | null} see pathsFromTriangles;
 *   `points`, `normals` and `binormals` are Vector3s
 */
export function buildFlowPaths(model, samples = SAMPLES_PER_PATH) {
  const flow = flowOf(model);
  if (!flow) return null;
  return withVectors(pathsFromTriangles(flow.organ, trianglesOf(model, flow.structures), samples));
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
// The chambers are the blood volumes (the model has no muscle walls): fully contracted, the
// ventricles are 14 % smaller across (about 36 % less volume, a little under a normal ejection
// fraction), the atria 8 %.
const ATRIA_SQUEEZE = 0.08;
const VENTRICLE_SQUEEZE = 0.14;

/**
 * Makes the heart's chambers contract with the cardiac cycle: each set of meshes is scaled
 * towards its common centre. The meshes' own transforms are kept and put back by reset().
 * @param {THREE.Object3D} model
 */
export function createHeartbeat(model) {
  model.updateWorldMatrix(true, true);
  const group = (ids, squeeze) => {
    const meshes = ids.flatMap((id) => ownMeshes(model.getObjectByName(id)));
    const box = new THREE.Box3();
    meshes.forEach((m) => box.expandByObject(m));
    const world = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    return {
      squeeze,
      centre: model.worldToLocal(world.clone()), // in the model's coordinates, for the particles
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
    /** Scale factors for a moment of the cycle: 1 at rest, smaller when contracted. */
    scales: (cycle) => ({
      atria: 1 - groups.atria.squeeze * cycle.atria,
      ventricles: 1 - groups.ventricles.squeeze * cycle.ventricles,
    }),
    /** @param {{ atria: number, ventricles: number }} cycle from cardiacCycle */
    apply(cycle) {
      beating = true;
      const s = this.scales(cycle);
      scaleGroup(groups.atria, s.atria);
      scaleGroup(groups.ventricles, s.ventricles);
    },
    /** Puts every mesh back at rest. */
    reset() {
      if (!beating) return;
      beating = false;
      scaleGroup(groups.atria, 1);
      scaleGroup(groups.ventricles, 1);
    },
    /** The centres the chambers contract towards, in the model's coordinates. */
    centres: () => ({ atria: groups.atria.centre, ventricles: groups.ventricles.centre }),
    /** How many meshes beat (atria, ventricles), for tests and the status. */
    sizes: () => ({ atria: groups.atria.parts.length, ventricles: groups.ventricles.parts.length }),
  };
}

// ---- The flow object ----

/** Builds the paths in a Web Worker when the browser has one; resolves to null on failure. */
function buildInWorker(organ, triangles) {
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(new URL('./flow.worker.mjs', import.meta.url), { type: 'module' });
    } catch {
      resolve(undefined); // no worker here: the caller builds on the main thread
      return;
    }
    worker.onmessage = ({ data }) => {
      worker.terminate();
      resolve(data);
    };
    worker.onerror = () => {
      worker.terminate();
      resolve(undefined);
    };
    worker.postMessage({ organ, triangles });
  });
}

/**
 * The blood flow of one organ: a Sprite whose `count` particles are drawn in one call, and for the
 * heart, the beating chambers. The paths are built the first time the flow is shown, in a Web
 * Worker where there is one (one to three seconds, without freezing the page); the particles
 * appear when they are ready.
 * @param {THREE.Object3D} model the organ (its parent will also hold the flow)
 * @param {{ count?: number, worker?: boolean }} [options] `worker: false` builds on the main thread
 *   (tests, or a browser without workers)
 * @returns {object | null} null for an organ without a known flow
 */
export function createFlow(model, { count = DEFAULT_PARTICLES, worker = true } = {}) {
  const known = flowOf(model);
  if (!known) return null;
  let state = 'idle'; // idle → building → ready | failed
  let built = null; // { sprite, gpu, heartbeat, paths }
  let attached = false;
  let visible = false;
  let disposed = false;
  let elapsed = 0;
  let bpm = DEFAULT_BPM;
  let cycle = cardiacCycle(0, bpm);
  let onReady = null;

  function finish(found) {
    if (disposed) return;
    if (!found) {
      state = 'failed';
      return;
    }
    const gpu = createBloodFlow(particleData(found.paths, count), {
      size: known.organ === 'heart' ? 0.0016 : 0.0024,
    });
    const sprite = new THREE.Sprite(gpu.material);
    sprite.name = 'blood-flow';
    sprite.count = gpu.count; // one draw call for every particle
    sprite.frustumCulled = false; // the particles' positions are only known on the GPU
    sprite.renderOrder = 900;
    sprite.visible = visible;
    sprite.userData.flow = true;
    sprite.raycast = () => {}; // clicks go through the particles to the structures
    const heartbeat = found.beats ? createHeartbeat(model) : null;
    if (heartbeat) {
      const { atria, ventricles } = heartbeat.centres();
      gpu.centres.atria.value.copy(atria);
      gpu.centres.ventricles.value.copy(ventricles);
    }
    built = { sprite, gpu, heartbeat, paths: found.paths.length };
    state = 'ready';
    if (attached) place();
    onReady?.();
  }

  function start() {
    if (state !== 'idle') return;
    state = 'building';
    const triangles = trianglesOf(model, known.structures);
    const onMain = () => finish(pathsFromTriangles(known.organ, triangles));
    if (!worker || typeof Worker === 'undefined') {
      onMain();
      return;
    }
    buildInWorker(known.organ, triangles).then((found) =>
      found === undefined ? onMain() : finish(found),
    );
  }

  function place() {
    if (!built) return;
    model.parent?.add(built.sprite);
    built.sprite.position.copy(model.position);
    built.sprite.quaternion.copy(model.quaternion);
    built.sprite.scale.copy(model.scale);
  }

  return {
    organ: known.organ,
    /** The particles, once built (null before, or if the paths could not be built). */
    get object() {
      return built?.sprite ?? null;
    },
    /** The compute shader to run each frame, once built (null before). */
    get computeNode() {
      return built?.gpu.compute ?? null;
    },
    /** 'idle', 'building', 'ready' or 'failed'. */
    status: () => state,
    /** How many paths the particles follow (0 until built). */
    pathCount: () => built?.paths ?? 0,
    /** Called once the particles are ready (to redraw). */
    onReady(fn) {
      onReady = fn;
    },
    /** Shows the flow next to `model`, with the same transform. */
    attach() {
      attached = true;
      place();
    },
    setVisible(next) {
      visible = Boolean(next);
      if (visible) start();
      if (built) built.sprite.visible = visible;
      if (!visible) built?.heartbeat?.reset(); // the heart at rest whenever the flow is off
    },
    /** Whether the flow is switched on (it may still be building). */
    isVisible: () => visible && state !== 'failed',
    /** @param {number} next beats per minute, 40 to 180 */
    setRate(next) {
      bpm = Math.min(Math.max(Number(next) || DEFAULT_BPM, 40), 180);
    },
    rate: () => bpm,
    /** The current point of the cardiac cycle (see cardiacCycle). */
    cycle: () => cycle,
    /**
     * Advances the beat: sets this frame's uniforms and contracts the chambers. The caller then runs
     * `renderer.compute(computeNode)` (when it is not null).
     * @param {number} seconds since the last frame (capped, so a hidden tab does not jump)
     */
    step(seconds) {
      const dt = Math.min(Math.max(seconds, 0), 0.05);
      elapsed += dt;
      cycle = cardiacCycle(elapsed, bpm);
      if (!built) return;
      const { gpu, heartbeat } = built;
      gpu.step.value = dt;
      cycle.speeds.forEach((s, r) => (gpu.speeds[r].value = s));
      if (heartbeat) {
        const s = heartbeat.scales(cycle);
        gpu.scales.value.set(s.atria, s.ventricles);
        heartbeat.apply(cycle);
      }
    },
    dispose() {
      disposed = true;
      if (!built) return;
      built.heartbeat?.reset();
      built.sprite.removeFromParent();
      built.gpu.material.dispose();
    },
  };
}
