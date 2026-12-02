// Track C: tests for the zoom buttons' maths (scripts/ui/zoomCamera.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZOOM_STEP, zoomCamera } from '../ui/zoomCamera.mjs';

const distance = ({ position, target }) => Math.hypot(...position.map((p, i) => p - target[i]));
const camera = { position: [0, 3, 4], target: [0, 0, 0] }; // 5 away

test('zooming in brings the camera closer by the factor', () => {
  const zoomed = zoomCamera(camera, ZOOM_STEP);
  assert.ok(Math.abs(distance(zoomed) - 5 / ZOOM_STEP) < 1e-9);
});

test('zooming out moves it away by the factor', () => {
  assert.ok(Math.abs(distance(zoomCamera(camera, 1 / ZOOM_STEP)) - 5 * ZOOM_STEP) < 1e-9);
});

test('the camera keeps looking at the same point, from the same direction', () => {
  const off = { position: [2, 5, 6], target: [2, 2, 2] };
  const zoomed = zoomCamera(off, 2);
  assert.deepEqual(zoomed.target, [2, 2, 2]);
  assert.deepEqual(zoomed.position, [2, 3.5, 4]);
});

test('in then out comes back to the start', () => {
  const back = zoomCamera(zoomCamera(camera, ZOOM_STEP), 1 / ZOOM_STEP);
  back.position.forEach((p, i) => assert.ok(Math.abs(p - camera.position[i]) < 1e-9));
});

test('a bad factor leaves the camera where it is, and the input is not changed', () => {
  for (const factor of [0, -1, NaN, Infinity]) {
    assert.deepEqual(zoomCamera(camera, factor), camera);
  }
  zoomCamera(camera, 2);
  assert.deepEqual(camera, { position: [0, 3, 4], target: [0, 0, 0] });
});
