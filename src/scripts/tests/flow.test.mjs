// Track A: tests for the blood flow. The compute shader itself runs on the GPU; these tests check
// what is built for it on the CPU: the cardiac cycle, the paths from the organ's structures, the
// particle data, the beating heart, and how the flow is attached next to the organ.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
  buildFlowPaths,
  cardiacCycle,
  createFlow,
  createHeartbeat,
  CYCLE,
  FLOWS,
  particleData,
  REGIONS,
  SAMPLES_PER_PATH,
} from '../render/flow.mjs';

/** A fake organ with one small box per structure a flow uses, each at its own place. */
function fakeOrgan(organ = 'heart') {
  const root = new THREE.Group();
  root.name = organ;
  const spec = FLOWS.find((f) => f.organ === organ);
  const ids = [...new Set(spec.paths.flatMap((p) => p.waypoints.map(([id]) => id)))];
  ids.forEach((id, i) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02));
    mesh.name = id;
    mesh.position.set(i * 0.02, (i % 3) * 0.02, (i % 2) * 0.02);
    root.add(mesh);
  });
  return root;
}

/** Average of fn(c) over one beat. */
const average = (fn, n = 4000) => {
  let sum = 0;
  for (let i = 0; i < n; i++) sum += fn(i / n);
  return sum / n;
};
const at = (phase) => cardiacCycle(phase * (60 / 70)); // a moment of the beat, at 70 bpm
const speed = (phase, region) => at(phase).speeds[REGIONS.indexOf(region)];

describe('cardiac cycle', () => {
  test('every region carries the same blood per beat: its speed averages 1', () => {
    REGIONS.forEach((region) => {
      const mean = average((c) => speed(c, region));
      assert.ok(Math.abs(mean - 1) < 0.01, `${region}: ${mean}`);
    });
  });

  test('blood leaves the ventricles only during ejection (outlet valves open)', () => {
    assert.equal(speed(0.05, 'outflow'), 0, 'atrial systole');
    assert.equal(speed(0.15, 'outflow'), 0, 'isovolumic contraction: all valves closed');
    assert.ok(speed(0.3, 'outflow') > 2, 'ejection');
    assert.equal(speed(0.6, 'outflow'), 0, 'diastole');
  });

  test('blood enters the ventricles only while the inlet valves are open', () => {
    assert.ok(speed(0.06, 'inflow') > 0, 'atrial kick');
    assert.equal(speed(0.3, 'inflow'), 0, 'closed during ventricular systole');
    assert.ok(speed(0.62, 'inflow') > speed(0.06, 'inflow'), 'rapid filling is the main inflow');
    assert.ok(speed(0.85, 'inflow') > 0, 'slow filling');
  });

  test('the arteries keep moving in diastole; the lung capillaries are almost steady', () => {
    assert.ok(speed(0.6, 'artery') > 0);
    assert.ok(speed(0.3, 'artery') > speed(0.6, 'artery'));
    const capillary = [0.05, 0.3, 0.6, 0.9].map((c) => speed(c, 'capillary'));
    assert.ok(Math.min(...capillary) > 0.5 * Math.max(...capillary));
  });

  test('the atria contract first, then the ventricles', () => {
    assert.ok(at(0.06).atria > 0.9 && at(0.06).ventricles === 0);
    assert.ok(at(0.28).ventricles > 0.9 && at(0.28).atria === 0);
    assert.equal(at(0.7).atria + at(0.7).ventricles, 0, 'diastole: both relaxed');
  });

  test('the heart rate sets the length of a beat', () => {
    assert.equal(cardiacCycle(0.5, 60).phase, 0.5);
    assert.ok(Math.abs(cardiacCycle(0.5, 120).phase) < 1e-9, 'one full beat in 0.5 s at 120 bpm');
    assert.ok(CYCLE.ejection[0] > CYCLE.ventricularSystole[0], 'isovolumic contraction first');
  });
});

describe('blood-flow paths', () => {
  test('heart: four paths, each resampled, with a region at every point', () => {
    const found = buildFlowPaths(fakeOrgan('heart'));
    assert.equal(found.organ, 'heart');
    assert.equal(found.beats, true);
    assert.equal(found.paths.length, 4);
    for (const p of found.paths) {
      assert.equal(p.points.length, SAMPLES_PER_PATH);
      assert.equal(p.regions.length, SAMPLES_PER_PATH);
      assert.ok(p.length > 0);
    }
    // Right side: vein, then the tricuspid inflow, outflow through the pulmonary valve, artery.
    const order = [...new Set(found.paths[0].regions)].map((r) => REGIONS[r]);
    assert.deepEqual(order, ['vein', 'inflow', 'outflow', 'artery']);
  });

  test('heart colours: right side always blue, left side always red', () => {
    const [blue, , red] = buildFlowPaths(fakeOrgan('heart')).paths;
    assert.ok(blue.ramp[0] > 1, 'turns red only after the end: never');
    assert.ok(red.ramp[1] < 0, 'red from the start');
  });

  test('a path starts and ends where the circulation says', () => {
    const heart = fakeOrgan('heart');
    const [svcPath] = buildFlowPaths(heart).paths;
    const svc = new THREE.Box3().setFromObject(heart.getObjectByName('superior_vena_cava'));
    const rpa = new THREE.Box3().setFromObject(heart.getObjectByName('right_pulmonary_artery'));
    assert.ok(Math.abs(svcPath.points[0].y - svc.max.y) < 1e-6, 'top of the vena cava');
    assert.ok(Math.abs(svcPath.points.at(-1).x - rpa.min.x) < 1e-6, 'far side of the artery');
  });

  test('lungs: two paths per lobe, artery → capillary → vein, turning red in the capillaries', () => {
    const found = buildFlowPaths(fakeOrgan('lungs'));
    assert.equal(found.organ, 'lungs');
    assert.equal(found.beats, false);
    assert.equal(found.paths.length, 10);
    const [path] = found.paths;
    const order = [...new Set(path.regions)].map((r) => REGIONS[r]);
    assert.deepEqual(order, ['artery', 'capillary', 'vein']);
    const [start, end] = path.ramp;
    assert.ok(start > 0 && end < 1 && start < end, 'the colour changes inside the path');
    const capillary = REGIONS.indexOf('capillary');
    const first = path.regions.indexOf(capillary) / (SAMPLES_PER_PATH - 1);
    assert.ok(Math.abs(first - start) < 0.03, 'from where the capillaries begin');
  });

  test('the paths are in the model’s own coordinates, whatever its transform', () => {
    const plain = buildFlowPaths(fakeOrgan()).paths;
    const moved = fakeOrgan();
    moved.position.set(5, -2, 1);
    moved.scale.setScalar(3);
    const parent = new THREE.Group();
    parent.add(moved);
    parent.rotation.y = 1;
    const local = buildFlowPaths(moved).paths;
    assert.ok(local[2].points[10].distanceTo(plain[2].points[10]) < 1e-6);
  });

  test('an organ with no known flow has none', () => {
    const other = new THREE.Group();
    other.add(Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name: 'liver' }));
    assert.equal(buildFlowPaths(other), null);
    assert.equal(createFlow(other), null);
  });
});

describe('particle data', () => {
  test('sizes, even share between paths, offsets within 3 mm, colour ramps', () => {
    const { paths } = buildFlowPaths(fakeOrgan());
    const data = particleData(paths, 100);
    assert.equal(data.points.length, 4 * SAMPLES_PER_PATH * 3);
    assert.equal(data.regions.length, 4 * SAMPLES_PER_PATH);
    assert.equal(data.phase.length, 100);
    assert.equal(data.offset.length, 300);
    assert.equal(data.ramp.length, 200);
    const perPath = [0, 1, 2, 3].map((p) => data.path.filter((x) => x === p).length);
    assert.deepEqual(perPath, [25, 25, 25, 25]);
    for (let i = 0; i < 100; i++) {
      const r = Math.hypot(data.offset[i * 3], data.offset[i * 3 + 1], data.offset[i * 3 + 2]);
      assert.ok(r <= 0.003 + 1e-9);
      assert.ok(data.phase[i] >= 0 && data.phase[i] < 1);
      assert.ok(data.speed[i] > 0);
    }
    // The same speed in metres per second: a path twice as long is gone through half as often.
    const ids = [0, 1].map((p) => data.path.indexOf(p));
    const metresPerSecond = ids.map((i) => data.speed[i] * paths[data.path[i]].length);
    assert.ok(metresPerSecond.every((v) => v > 0.07 && v < 0.13));
  });
});

describe('beating heart', () => {
  test('the chambers shrink towards their centre when they contract, and come back exactly', () => {
    const heart = fakeOrgan('heart');
    const lv = heart.getObjectByName('left_ventricle');
    const la = heart.getObjectByName('left_atrium');
    heart.updateMatrixWorld(true);
    const rest = { lv: lv.matrix.clone(), la: la.matrix.clone() };
    const beat = createHeartbeat(heart);
    assert.deepEqual(beat.sizes(), { atria: 2, ventricles: 2 });

    beat.apply({ atria: 0, ventricles: 1 });
    assert.ok(Math.abs(lv.scale.x - 0.93) < 1e-9, 'ventricles 7 % smaller');
    assert.ok(la.matrix.equals(rest.la), 'the atria are relaxed meanwhile');
    beat.apply({ atria: 1, ventricles: 0 });
    assert.ok(Math.abs(la.scale.x - 0.95) < 1e-9, 'atria 5 % smaller');

    beat.reset();
    lv.updateMatrix();
    la.updateMatrix();
    for (const [mesh, matrix] of [
      [lv, rest.lv],
      [la, rest.la],
    ]) {
      mesh.matrix.elements.forEach((v, i) => assert.ok(Math.abs(v - matrix.elements[i]) < 1e-12));
    }
  });
});

describe('blood-flow object', () => {
  test('one sprite draws every particle, next to the organ, hidden until switched on', () => {
    const heart = fakeOrgan();
    heart.position.set(0.1, 0.2, 0.3);
    const parent = new THREE.Group();
    parent.add(heart);
    const flow = createFlow(heart, { count: 512 });
    assert.equal(flow.organ, 'heart');
    assert.ok(flow.computeNode, 'a compute shader');
    assert.equal(flow.object.count, 512);
    assert.equal(flow.object.material.depthTest, false, 'drawn over the walls');
    flow.attach();
    assert.equal(flow.object.parent, parent);
    assert.deepEqual(flow.object.position.toArray(), [0.1, 0.2, 0.3]);
    assert.equal(flow.isVisible(), false);
    flow.setVisible(true);
    assert.equal(flow.isVisible(), true);
    flow.dispose();
    assert.equal(flow.object.parent, null);
  });

  test('stepping beats the heart; switching off puts it back at rest', () => {
    const heart = fakeOrgan();
    const lv = heart.getObjectByName('left_ventricle');
    const flow = createFlow(heart);
    flow.setVisible(true);
    for (let i = 0; i < 6; i++) flow.step(0.05); // 0.3 s: middle of ventricular systole at 70 bpm
    assert.equal(flow.cycle().phase > CYCLE.ventricularSystole[0], true);
    assert.ok(lv.scale.x < 0.95, 'contracted');
    flow.setVisible(false);
    assert.ok(Math.abs(lv.scale.x - 1) < 1e-9, 'at rest');
  });

  test('the heart rate is kept between 40 and 180 bpm; long pauses do not jump', () => {
    const flow = createFlow(fakeOrgan());
    flow.setRate(300);
    assert.equal(flow.rate(), 180);
    flow.setRate(10);
    assert.equal(flow.rate(), 40);
    flow.setRate(70);
    flow.step(10); // a hidden tab: capped to 50 ms
    assert.ok(Math.abs(flow.cycle().phase - (0.05 * 70) / 60) < 1e-9);
  });

  test('the lungs have a flow but do not beat', () => {
    const lungs = fakeOrgan('lungs');
    const lobe = lungs.getObjectByName('right_upper_lobe');
    const flow = createFlow(lungs);
    assert.equal(flow.organ, 'lungs');
    flow.setVisible(true);
    flow.step(0.05);
    assert.equal(lobe.scale.x, 1);
  });

  test('clicks go through the particles', () => {
    const flow = createFlow(fakeOrgan());
    const hits = [];
    flow.object.raycast(new THREE.Raycaster(), hits);
    assert.equal(hits.length, 0);
  });
});
