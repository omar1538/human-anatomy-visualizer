// Track A: tests for the name labels' maths (scripts/render/labels.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { labelAnchor, labelTargets, projectToScreen } from '../render/labels.mjs';

function organ() {
  const material = new THREE.MeshBasicMaterial();
  const cube = (name, x) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), material);
    m.name = name;
    m.position.x = x;
    return m;
  };
  const root = new THREE.Group();
  root.name = 'heart';
  const valves = new THREE.Group();
  valves.name = 'valves';
  valves.add(cube('mitral_valve', 0.1), cube('aortic_valve', 0.3));
  root.add(valves);
  return { root, valves, mitral: root.getObjectByName('mitral_valve') };
}

describe('labelAnchor', () => {
  test('the centre of the visible meshes, in world space', () => {
    const { root, valves } = organ();
    root.position.set(1, 2, 3);
    const p = labelAnchor(valves);
    assert.ok(p.distanceTo(new THREE.Vector3(1.2, 2, 3)) < 1e-9, p.toArray().join());
  });

  test('a hidden mesh does not count', () => {
    const { valves } = organ();
    valves.getObjectByName('aortic_valve').visible = false;
    assert.ok(Math.abs(labelAnchor(valves).x - 0.1) < 1e-9);
  });

  test('nothing visible (layer off, or a hidden parent): no label', () => {
    const { valves, mitral } = organ();
    valves.children.forEach((m) => (m.visible = false));
    assert.equal(labelAnchor(valves), null);
    valves.children.forEach((m) => (m.visible = true));
    valves.visible = false;
    assert.equal(labelAnchor(mitral), null, 'hidden through its group');
  });

  test('slicing helpers are left out', () => {
    const { valves } = organ();
    const helper = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    helper.position.x = 50;
    helper.userData.sliceHelper = true;
    valves.add(helper);
    assert.ok(Math.abs(labelAnchor(valves).x - 0.2) < 1e-9);
  });
});

describe('projectToScreen', () => {
  const camera = new THREE.PerspectiveCamera(50, 2, 0.01, 10);
  camera.position.set(0, 0, 1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  test('the point the camera looks at is in the middle of the screen', () => {
    const s = projectToScreen(new THREE.Vector3(0, 0, 0), camera, 800, 400);
    assert.ok(Math.abs(s.x - 400) < 1e-6 && Math.abs(s.y - 200) < 1e-6);
    assert.equal(s.onScreen, true);
  });

  test('up in 3D is up on screen (smaller y), right is right', () => {
    const s = projectToScreen(new THREE.Vector3(0.1, 0.1, 0), camera, 800, 400);
    assert.ok(s.x > 400 && s.y < 200);
  });

  test('behind the camera, or outside the view: not on screen', () => {
    assert.equal(projectToScreen(new THREE.Vector3(0, 0, 2), camera, 800, 400).onScreen, false);
    assert.equal(projectToScreen(new THREE.Vector3(5, 0, 0), camera, 800, 400).onScreen, false);
  });
});

describe('labelTargets', () => {
  const systems = ['chambers', 'valves', 'cardiac_veins'];
  const visible = (s) => s !== 'cardiac_veins';

  test('every visible layer, nothing selected', () => {
    assert.deepEqual(labelTargets(systems, visible, null), [
      { id: 'chambers', selected: false },
      { id: 'valves', selected: false },
    ]);
  });

  test('a selected structure is added and marked', () => {
    assert.deepEqual(labelTargets(systems, visible, 'mitral_valve').at(-1), {
      id: 'mitral_valve',
      selected: true,
    });
  });

  test('a selected layer is marked, not added twice', () => {
    const targets = labelTargets(systems, visible, 'valves');
    assert.equal(targets.length, 2);
    assert.deepEqual(targets[1], { id: 'valves', selected: true });
  });
});
