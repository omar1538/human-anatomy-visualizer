// Track A: tests for the blood flow. The compute shader runs on the GPU; these tests check what is
// built for it on the CPU, on the real heart.glb and lungs.glb: the cardiac cycle, the paths
// through the real cavities, valves and vessels, the particle data, the beating heart, and how the
// flow is attached next to the organ.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  buildFlowPaths,
  cardiacCycle,
  createFlow,
  createHeartbeat,
  CYCLE,
  flowOf,
  particleData,
  REGIONS,
  SAMPLES_PER_PATH,
} from '../render/flow.mjs';
import { createSlicer } from '../render/slicing.mjs';
import { createGrid, fillSurface, findPath, wallDistance } from '../render/voxels.mjs';

/** Loads one of the app's organ models, without a browser. */
function loadOrgan(name) {
  const buf = readFileSync(new URL(`../../assets/models/${name}.glb`, import.meta.url));
  const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((resolve, reject) =>
    new GLTFLoader().parse(data, '', (gltf) => resolve(gltf.scene), reject),
  );
}

/** Box of a structure, in the model's coordinates. */
const boxOf = (model, id) => {
  model.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(model.getObjectByName(id));
};
const near = (point, box, margin) => box.clone().expandByScalar(margin).containsPoint(point);
const centreOf = (model, id) => boxOf(model, id).getCenter(new THREE.Vector3());
const closest = (path, p) => Math.min(...path.points.map((q) => q.distanceTo(p)));
/** Radius of a valve's opening: about 0.3 of its leaflets' size (as flow.mjs builds it). */
const opening = (model, id) => {
  const size = boxOf(model, id).getSize(new THREE.Vector3());
  return 0.3 * ((size.x + size.y + size.z) / 3);
};
/** Whether the path goes through the valve's opening. */
const through = (path, model, id) => closest(path, centreOf(model, id)) < opening(model, id);
const order = (path) => [...new Set(path.regions)].map((r) => REGIONS[r]);

const at = (phase) => cardiacCycle(phase * (60 / 70)); // a moment of the beat, at 70 bpm
const speed = (phase, region) => at(phase).speeds[REGIONS.indexOf(region)];
const average = (fn, n = 4000) => {
  let sum = 0;
  for (let i = 0; i < n; i++) sum += fn(i / n);
  return sum / n;
};

describe('cardiac cycle', () => {
  test('every region carries the same blood per beat: its speed averages 1', () => {
    REGIONS.forEach((region) => {
      const mean = average((c) => speed(c, region));
      assert.ok(Math.abs(mean - 1) < 0.01, `${region}: ${mean}`);
    });
  });

  test('outlet valves: blood leaves the ventricles only during ejection, peaking early', () => {
    assert.equal(speed(0.05, 'outflow'), 0, 'atrial systole');
    assert.equal(speed(0.15, 'outflow'), 0, 'isovolumic contraction: all valves closed');
    assert.equal(speed(0.6, 'outflow'), 0, 'diastole');
    assert.ok(speed(0.27, 'outflow') > speed(0.38, 'outflow'), 'fast rise, slower fall');
    assert.ok(speed(0.27, 'outflow') > 2.5, 'a jet');
  });

  test('inlet valves: closed in systole; E wave larger than A wave (E/A about 1.5)', () => {
    assert.equal(speed(0.3, 'inflow'), 0, 'closed during ventricular systole');
    const e = Math.max(...[0.55, 0.58, 0.6, 0.62, 0.65].map((c) => speed(c, 'inflow')));
    const a = speed(0.06, 'inflow');
    assert.ok(a > 0 && e / a > 1.3 && e / a < 1.9, `E/A ${e / a}`);
    assert.ok(speed(0.85, 'inflow') > 0, 'slow filling (diastasis)');
  });

  test('veins: S and D waves, and a small backflow when the atrium contracts', () => {
    assert.ok(speed(0.3, 'vein') > 1, 'S wave');
    assert.ok(speed(0.62, 'vein') > 1, 'D wave');
    assert.ok(speed(0.06, 'vein') < 0, 'atrial reversal');
  });

  test('the ventricles empty during ejection and refill in diastole', () => {
    assert.ok(at(0.06).atria > 0.9 && at(0.06).ventricles < 0.2, 'atrial kick');
    assert.equal(at(0.15).ventricles, 0, 'full at the start of contraction');
    assert.equal(at(0.48).ventricles, 1, 'smallest after ejection');
    assert.ok(at(0.65).ventricles < at(0.55).ventricles, 'rapid filling');
    assert.equal(at(0.3).atria, 0, 'atria relaxed while the ventricles contract');
  });

  test('the heart rate sets the length of a beat', () => {
    assert.equal(cardiacCycle(0.5, 60).phase, 0.5);
    assert.ok(Math.abs(cardiacCycle(0.5, 120).phase) < 1e-9, 'one full beat in 0.5 s at 120 bpm');
    assert.ok(CYCLE.ejection[0] > CYCLE.ventricularSystole[0], 'isovolumic contraction first');
  });
});

describe('voxels', () => {
  test('a closed box is filled, its wall distance peaks in the middle, a path goes round a wall', () => {
    const box = new THREE.BoxGeometry(0.02, 0.02, 0.02).toNonIndexed();
    const bounds = { min: { x: -0.01, y: -0.01, z: -0.01 }, max: { x: 0.01, y: 0.01, z: 0.01 } };
    const grid = createGrid(bounds, 0.001);
    const inside = new Uint8Array(grid.size);
    fillSurface(grid, box.attributes.position.array, inside, 1);
    const filled = inside.reduce((s, v) => s + v, 0);
    assert.ok(Math.abs(filled - 20 ** 3) <= 2 * 20 * 20, `${filled} cells`);
    const depth = wallDistance(grid, inside);
    const middle = grid.cellAt([0, 0, 0]);
    assert.ok(depth[middle] >= 9 && depth[middle] <= 11, `${depth[middle]}`);
    // A wall across the middle with one hole: the path must go through the hole.
    const allowed = inside.slice();
    for (let c = 0; c < grid.size; c++) {
      const [x, y, z] = grid.centre(c);
      if (Math.abs(x) < 0.001 && !(y > 0.006 && z > 0.006)) allowed[c] = 0;
    }
    const cost = new Float32Array(grid.size).fill(1);
    const from = grid.cellAt([-0.008, -0.008, 0]);
    const cells = findPath(grid, allowed, cost, from, grid.cellAt([0.008, -0.008, 0]));
    assert.ok(
      cells.some((c) => grid.centre(c)[1] > 0.006),
      'through the hole',
    );
  });
});

describe('heart flow (real heart.glb)', () => {
  let heart;
  let found;
  before(async () => {
    heart = await loadOrgan('heart');
    found = buildFlowPaths(heart);
  });

  test('eight paths: 2 venae cavae × 2 pulmonary arteries, 4 pulmonary veins → the aorta', () => {
    assert.equal(found.organ, 'heart');
    assert.equal(found.beats, true);
    assert.equal(found.paths.length, 8);
    for (const p of found.paths) {
      assert.equal(p.points.length, SAMPLES_PER_PATH);
      assert.deepEqual(order(p), ['vein', 'inflow', 'outflow', 'artery']);
    }
  });

  test('right heart: from a vena cava, through the tricuspid and pulmonary valves', () => {
    for (const p of found.paths.slice(0, 4)) {
      const start = p.points[0];
      const end = p.points.at(-1);
      assert.ok(
        near(start, boxOf(heart, 'superior_vena_cava'), 0.003) ||
          near(start, boxOf(heart, 'inferior_vena_cava'), 0.003),
      );
      assert.ok(
        near(end, boxOf(heart, 'right_pulmonary_artery'), 0.003) ||
          near(end, boxOf(heart, 'left_pulmonary_artery'), 0.003),
      );
      assert.ok(through(p, heart, 'tricuspid_valve'), 'through the tricuspid valve');
      assert.ok(through(p, heart, 'pulmonary_valve'), 'through the pulmonary valve');
      assert.ok(p.ramp[0] > 1, 'deoxygenated all the way (blue)');
    }
  });

  test('left heart: from a pulmonary vein, through the mitral and aortic valves, to the aorta', () => {
    const left = found.paths.slice(4);
    const descending = boxOf(heart, 'descending_aorta');
    for (const p of left) {
      const start = p.points[0];
      assert.ok(
        near(start, boxOf(heart, 'right_pulmonary_veins'), 0.003) ||
          near(start, boxOf(heart, 'left_pulmonary_veins'), 0.003),
      );
      assert.ok(Math.abs(p.points.at(-1).y - descending.min.y) < 0.02, 'bottom of the aorta');
      assert.ok(through(p, heart, 'mitral_valve'), 'through the mitral valve');
      assert.ok(through(p, heart, 'aortic_valve'), 'through the aortic valve');
      // Over the arch: the path climbs above the top of the ascending aorta.
      assert.ok(Math.max(...p.points.map((q) => q.y)) > boxOf(heart, 'ascending_aorta').max.y);
      assert.ok(p.ramp[1] < 0, 'oxygenated all the way (red)');
    }
    // Four separate starts: one per pulmonary vein.
    const starts = left.map((p) => p.points[0]);
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) assert.ok(starts[i].distanceTo(starts[j]) > 0.01);
    }
  });

  test('inside the ventricle, the blood loops down towards the apex and back up', () => {
    const p = found.paths[4];
    const lv = boxOf(heart, 'left_ventricle');
    const inflow = p.points.filter((_, i) => REGIONS[p.regions[i]] === 'inflow');
    const valveY = centreOf(heart, 'mitral_valve').y;
    const lowest = Math.min(...inflow.map((q) => q.y));
    assert.ok(valveY - lowest > 0.25 * (lv.max.y - lv.min.y), 'well below the valve');
  });

  test('every point of a path is inside the blood: valves, cavities and vessels', () => {
    const boxes = flowOf(heart).structures.map((id) => boxOf(heart, id).expandByScalar(0.004));
    for (const p of found.paths) {
      for (const q of p.points) assert.ok(boxes.some((b) => b.containsPoint(q)));
    }
  });

  test('lumen radius and local speed: narrow passages are faster', () => {
    for (const p of found.paths) {
      assert.ok(Math.min(...p.radius) >= 0.0008 && Math.max(...p.radius) < 0.03);
      const narrow = p.radius.indexOf(Math.min(...p.radius));
      const wide = p.radius.indexOf(Math.max(...p.radius));
      assert.ok(p.rates[narrow] > p.rates[wide]);
    }
  });

  test('each side carries the whole cardiac output, shared by vein and artery', () => {
    const total = (paths) => paths.reduce((s, p) => s + p.weight, 0);
    assert.ok(Math.abs(total(found.paths.slice(0, 4)) - 1) < 1e-9);
    assert.ok(Math.abs(total(found.paths.slice(4)) - 1) < 1e-9);
  });

  test('the particles inside the chambers follow the walls; in the vessels, they do not', () => {
    const p = found.paths[0];
    assert.deepEqual([p.beat[0], p.beat[1]], [0, 0], 'the start, in the vena cava');
    const end = SAMPLES_PER_PATH - 1;
    assert.deepEqual([p.beat[end * 2], p.beat[end * 2 + 1]], [0, 0], 'the end, in the artery');
    const apex = p.regions.indexOf(REGIONS.indexOf('outflow'));
    assert.ok(p.beat[apex * 2 + 1] > 0.5, 'the outflow starts in the ventricle');
  });
});

describe('lung flow (real lungs.glb)', () => {
  let lungs;
  let found;
  before(async () => {
    lungs = await loadOrgan('lungs');
    found = buildFlowPaths(lungs);
  });

  test('paths in every lobe: artery → capillary bed → vein, turning red in the bed', () => {
    assert.equal(found.organ, 'lungs');
    assert.equal(found.beats, false);
    assert.ok(found.paths.length >= 15, `${found.paths.length} paths`);
    for (const p of found.paths) {
      assert.deepEqual(order(p), ['artery', 'capillary', 'vein']);
      const last = SAMPLES_PER_PATH - 1;
      const bed = p.regions.indexOf(REGIONS.indexOf('capillary')) / last;
      const vein = p.regions.indexOf(REGIONS.indexOf('vein')) / last;
      assert.ok(p.ramp[0] >= bed - 0.02 && p.ramp[1] <= vein + 0.02, 'colour changes in the bed');
    }
  });

  test('each path starts and ends at its own lung’s hilum, and reaches out into a lobe', () => {
    const lobes = [
      'right_upper_lobe',
      'right_middle_lobe',
      'right_lower_lobe',
      'left_upper_lobe',
      'left_lower_lobe',
    ];
    for (const p of found.paths) {
      const start = p.points[0];
      assert.ok(start.distanceTo(p.points.at(-1)) < 0.05, 'artery in, vein out, side by side');
      const bed = p.points[p.regions.indexOf(REGIONS.indexOf('capillary'))];
      assert.ok(bed.distanceTo(start) > 0.02, 'the capillaries are out in the lung');
      assert.ok(lobes.some((id) => near(bed, boxOf(lungs, id), 0.003)));
    }
    const sides = found.paths.map((p) => Math.sign(p.points[0].x - 0.012));
    assert.ok(sides.includes(-1) && sides.includes(1), 'both lungs');
  });

  test('particles are shared out by the blood each path carries (bigger lobes, more)', () => {
    const data = particleData(found.paths, 10000, () => 0.5);
    const total = found.paths.reduce((s, q) => s + q.weight, 0);
    found.paths.forEach((p, k) => {
      const count = data.path.filter((x) => x === k).length;
      assert.ok(Math.abs(count - (p.weight / total) * 10000) <= 1);
    });
  });
});

describe('particle data', () => {
  test('inside the lumen, faster in the middle, a mean speed factor of 1', async () => {
    const { paths } = buildFlowPaths(await loadOrgan('heart'));
    const data = particleData(paths, 4000);
    assert.equal(data.path.length, 4000);
    assert.equal(data.points.length, paths.length * SAMPLES_PER_PATH * 3);
    assert.equal(data.normals.length, data.points.length);
    assert.equal(data.beat.length, paths.length * SAMPLES_PER_PATH * 2);
    const r = (i) => Math.hypot(data.disk[i * 2], data.disk[i * 2 + 1]);
    let sum = 0;
    for (let i = 0; i < 4000; i++) {
      assert.ok(r(i) <= 0.9 + 1e-6);
      assert.ok(data.phase[i] >= 0 && data.phase[i] < 1);
      sum += data.speed[i];
    }
    assert.ok(Math.abs(sum / 4000 - 1) < 0.05, `mean speed factor ${sum / 4000}`);
    const centre = data.speed.findIndex((_, i) => r(i) < 0.1);
    const edge = data.speed.findIndex((_, i) => r(i) > 0.85);
    assert.ok(data.speed[centre] > data.speed[edge] * 1.5);
  });
});

describe('beating heart', () => {
  test('the chambers shrink towards their centre when they contract, and come back exactly', async () => {
    const heart = await loadOrgan('heart');
    heart.updateMatrixWorld(true);
    const lv = heart.getObjectByName('left_ventricle');
    const la = heart.getObjectByName('left_atrium');
    const rest = { lv: lv.matrix.clone(), la: la.matrix.clone(), scale: lv.scale.x };
    const beat = createHeartbeat(heart);
    assert.deepEqual(beat.sizes(), { atria: 2, ventricles: 11 });
    beat.apply({ atria: 0, ventricles: 1 });
    assert.ok(Math.abs(lv.scale.x / rest.scale - 0.86) < 1e-6, 'ventricles 14 % smaller');
    assert.ok(la.matrix.equals(rest.la), 'the atria are relaxed meanwhile');
    beat.reset();
    assert.ok(lv.matrix.equals(rest.lv), 'back exactly');
    const both = boxOf(heart, 'left_ventricle').union(boxOf(heart, 'right_ventricle'));
    assert.ok(near(beat.centres().ventricles, both, 0), 'contracting towards the ventricles');
  });
});

describe('blood-flow object', () => {
  test('only for organs with a known flow; the paths are built when first shown', async () => {
    const other = new THREE.Group();
    other.add(Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name: 'liver' }));
    assert.equal(createFlow(other), null);
    const heart = await loadOrgan('heart');
    heart.position.set(0.1, 0.2, 0.3);
    const parent = new THREE.Group();
    parent.add(heart);
    const flow = createFlow(heart, { count: 512 });
    assert.equal(flow.organ, 'heart');
    flow.attach();
    assert.equal(parent.children.length, 1, 'nothing built yet');
    flow.setVisible(true);
    assert.equal(flow.object.count, 512);
    assert.equal(flow.object.parent, parent);
    assert.deepEqual(flow.object.position.toArray(), [0.1, 0.2, 0.3]);
    assert.ok(flow.computeNode, 'a compute shader');
    const hits = [];
    flow.object.raycast(new THREE.Raycaster(), hits);
    assert.equal(hits.length, 0, 'clicks go through the particles');
    flow.dispose();
    assert.equal(flow.object.parent, null);
  });

  test('works on the organ as the viewer prepares it, with the slicer’s cut surfaces inside', async () => {
    for (const [name, paths] of [
      ['heart', 8],
      ['lungs', 15],
    ]) {
      const organ = await loadOrgan(name);
      const stage = new THREE.Group();
      stage.add(organ);
      createSlicer({ scene: stage, model: organ });
      const flow = createFlow(organ, { count: 256 });
      flow.attach();
      flow.setVisible(true);
      assert.equal(flow.status(), 'ready', name);
      assert.ok(flow.pathCount() >= paths, `${name}: ${flow.pathCount()} paths`);
      if (name === 'heart') {
        assert.deepEqual(createHeartbeat(organ).sizes(), { atria: 2, ventricles: 11 });
      }
    }
  });

  test('stepping beats the heart; switching off puts it back at rest; rate 40-180', async () => {
    const heart = await loadOrgan('heart');
    const lv = heart.getObjectByName('left_ventricle');
    const restScale = lv.scale.x;
    const flow = createFlow(heart, { count: 256 });
    flow.setRate(300);
    assert.equal(flow.rate(), 180);
    flow.setRate(70);
    flow.setVisible(true);
    for (let i = 0; i < 9; i++) flow.step(0.05); // 0.45 s: end of ejection at 70 bpm
    assert.ok(lv.scale.x < restScale * 0.95, 'contracted');
    flow.setVisible(false);
    assert.ok(Math.abs(lv.scale.x - restScale) < 1e-9, 'at rest');
    flow.step(10); // a hidden tab: capped to 50 ms
    assert.ok(Math.abs(flow.cycle().phase - (((0.5 * 70) / 60) % 1)) < 1e-6);
  });
});
