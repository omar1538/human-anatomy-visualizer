// Track A: tests for the blood flow. The compute shader itself runs on the GPU; these tests check
// what is built for it on the CPU: the paths from the heart's structures, the particle data, the
// heartbeat rhythm, and how the flow is attached next to the organ.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
  buildFlowPaths,
  CIRCULATION,
  createFlow,
  heartbeat,
  particleData,
  SAMPLES_PER_PATH,
} from '../render/flow.mjs';

/** A fake heart with one small box per structure the circulation uses, each at its own place. */
function fakeHeart() {
  const heart = new THREE.Group();
  heart.name = 'heart';
  const ids = [...new Set(CIRCULATION.flatMap((p) => p.waypoints.map(([id]) => id)))];
  ids.forEach((id, i) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01));
    mesh.name = id;
    mesh.position.set(i * 0.01, (i % 3) * 0.01, (i % 2) * 0.01);
    heart.add(mesh);
  });
  return heart;
}

describe('blood-flow paths', () => {
  test('four paths, two blue and two red, each resampled to the same number of points', () => {
    const paths = buildFlowPaths(fakeHeart());
    assert.equal(paths.length, 4);
    assert.deepEqual(
      paths.map((p) => p.oxygenated),
      [false, false, true, true],
    );
    paths.forEach((p) => assert.equal(p.points.length, SAMPLES_PER_PATH));
  });

  test('a path starts and ends where the circulation says (top of the vena cava, end of the artery)', () => {
    const heart = fakeHeart();
    const [svcPath] = buildFlowPaths(heart);
    const svc = new THREE.Box3().setFromObject(heart.getObjectByName('superior_vena_cava'));
    const rpa = new THREE.Box3().setFromObject(heart.getObjectByName('right_pulmonary_artery'));
    const start = svcPath.points[0];
    const end = svcPath.points.at(-1);
    assert.ok(Math.abs(start.y - svc.max.y) < 1e-6, 'starts at the top of the vena cava');
    assert.ok(Math.abs(end.x - rpa.min.x) < 1e-6, 'ends at the far (-X) side of the artery');
  });

  test('the paths are in the model’s own coordinates, whatever its transform', () => {
    const plain = buildFlowPaths(fakeHeart());
    const moved = fakeHeart();
    moved.position.set(5, -2, 1);
    moved.scale.setScalar(3);
    const parent = new THREE.Group();
    parent.add(moved);
    parent.rotation.y = 1;
    const local = buildFlowPaths(moved);
    assert.ok(local[2].points[10].distanceTo(plain[2].points[10]) < 1e-6);
  });

  test('an organ without the heart’s structures has no flow', () => {
    const lungs = new THREE.Group();
    lungs.add(Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name: 'upper_lobe' }));
    assert.equal(buildFlowPaths(lungs), null);
    assert.equal(createFlow(lungs), null);
  });
});

describe('heartbeat', () => {
  test('fast during systole, slow the rest of the beat, and 1 on average', () => {
    const beat = 60 / 70;
    assert.ok(heartbeat(beat / 6) > 3, 'peak in the middle of systole');
    assert.equal(heartbeat(beat * 0.7), 0.4);
    let sum = 0;
    const n = 6000;
    for (let i = 0; i < n; i++) sum += heartbeat((i / n) * beat);
    assert.ok(Math.abs(sum / n - 1) < 0.01, `average ${sum / n}`);
  });
});

describe('particle data', () => {
  test('sizes, even share between paths, offsets within 3 mm, red paths marked', () => {
    const paths = buildFlowPaths(fakeHeart());
    const data = particleData(paths, 100);
    assert.equal(data.points.length, 4 * SAMPLES_PER_PATH * 3);
    assert.equal(data.samples, SAMPLES_PER_PATH);
    assert.equal(data.phase.length, 100);
    assert.equal(data.offset.length, 300);
    const perPath = [0, 1, 2, 3].map((p) => data.path.filter((x) => x === p).length);
    assert.deepEqual(perPath, [25, 25, 25, 25]);
    for (let i = 0; i < 100; i++) {
      const r = Math.hypot(data.offset[i * 3], data.offset[i * 3 + 1], data.offset[i * 3 + 2]);
      assert.ok(r <= 0.003 + 1e-9);
      assert.ok(data.phase[i] >= 0 && data.phase[i] < 1);
      assert.ok(data.speed[i] > 0);
    }
    assert.deepEqual([...data.oxygenated], [2, 3]);
    // The first point of path 1 is stored right after the last point of path 0.
    const p1 = paths[1].points[0];
    const at = SAMPLES_PER_PATH * 3;
    assert.deepEqual(
      Array.from(data.points.slice(at, at + 3)),
      [p1.x, p1.y, p1.z].map(Math.fround),
    );
  });
});

describe('blood-flow object', () => {
  test('one sprite draws every particle, next to the organ, hidden until switched on', () => {
    const heart = fakeHeart();
    heart.position.set(0.1, 0.2, 0.3);
    const parent = new THREE.Group();
    parent.add(heart);
    const flow = createFlow(heart, { count: 512 });
    assert.ok(flow.computeNode, 'a compute shader');
    assert.equal(flow.object.count, 512);
    assert.equal(flow.object.material.name, 'blood-flow');
    assert.equal(flow.object.material.depthTest, false, 'drawn over the walls');
    flow.attach();
    assert.equal(flow.object.parent, parent);
    assert.deepEqual(flow.object.position.toArray(), [0.1, 0.2, 0.3]);
    assert.equal(flow.isVisible(), false);
    flow.setVisible(true);
    assert.equal(flow.isVisible(), true);
    flow.step(10); // a long pause (hidden tab) is capped, not a jump
    flow.dispose();
    assert.equal(flow.object.parent, null);
  });

  test('clicks go through the particles', () => {
    const flow = createFlow(fakeHeart());
    const hits = [];
    flow.object.raycast(new THREE.Raycaster(), hits);
    assert.equal(hits.length, 0);
  });
});
