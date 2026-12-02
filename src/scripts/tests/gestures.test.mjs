// Track A: tests for the AR touch gestures (scripts/render/gestures.mjs).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createGestureTracker, DRAG_THRESHOLD_PX, TURN_RAD_PER_PX } from '../render/gestures.mjs';

function tracker() {
  const turns = [];
  const scales = [];
  const t = createGestureTracker({
    onTurn: (r) => turns.push(r),
    onScale: (f) => scales.push(f),
  });
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const product = (list) => list.reduce((a, b) => a * b, 1);
  return { t, turns, scales, totalTurn: () => sum(turns), totalScale: () => product(scales) };
}
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

describe('AR gestures', () => {
  test('a tap (no movement) is not a gesture and changes nothing', () => {
    const { t, turns, scales } = tracker();
    t.down(1, 100, 100);
    t.up(1);
    assert.equal(t.isGesture(), false);
    assert.deepEqual(turns, []);
    assert.deepEqual(scales, []);
  });

  test('a finger that wobbles under the threshold is still a tap', () => {
    const { t, turns } = tracker();
    t.down(1, 100, 100);
    t.move(1, 100 + DRAG_THRESHOLD_PX - 2, 103);
    t.up(1);
    assert.equal(t.isGesture(), false);
    assert.deepEqual(turns, []);
  });

  test('one finger dragged to the right turns the organ, in proportion to the distance', () => {
    const { t, totalTurn } = tracker();
    t.down(1, 100, 100);
    t.move(1, 120, 100); // crosses the threshold: this step already turns
    t.move(1, 300, 100);
    t.up(1);
    assert.equal(t.isGesture(), true, 'its end must not place the organ');
    close(totalTurn(), 200 * TURN_RAD_PER_PX, 'turn');
    assert.ok(totalTurn() > 0, 'to the right is positive');
  });

  test('dragging back to the left turns the other way', () => {
    const { t, totalTurn } = tracker();
    t.down(1, 300, 100);
    t.move(1, 280, 100);
    t.move(1, 100, 100);
    assert.ok(totalTurn() < 0);
  });

  test('pinching the fingers apart to twice the distance doubles the size', () => {
    const { t, totalScale, totalTurn } = tracker();
    t.down(1, 100, 200);
    t.down(2, 200, 200);
    assert.equal(t.isGesture(), true, 'two fingers are never a tap');
    t.move(2, 250, 200);
    t.move(1, 50, 200);
    close(totalScale(), 2, 'scale');
    close(totalTurn(), 0, 'no twist, no turn');
  });

  test('pinching in makes it smaller', () => {
    const { t, totalScale } = tracker();
    t.down(1, 0, 0);
    t.down(2, 200, 0);
    t.move(2, 50, 0);
    close(totalScale(), 0.25, 'scale');
  });

  test('a clockwise twist of two fingers turns the organ clockwise seen from above', () => {
    const { t, totalTurn, totalScale } = tracker();
    t.down(1, 0, 0);
    t.down(2, 100, 0);
    // On screen (y down), finger 2 goes from the right of finger 1 to below it: clockwise, 90°.
    t.move(2, 0, 100);
    close(totalTurn(), -Math.PI / 2, 'turn');
    close(totalScale(), 1, 'same distance, same size');
  });

  test('a twist across ±180° does not jump by a whole turn', () => {
    const { t, turns } = tracker();
    t.down(1, 0, 0);
    t.down(2, -100, 1); // angle just under +180°
    t.move(2, -100, -1); // just over -180°: a tiny twist
    assert.ok(Math.abs(turns[0]) < 0.05, `tiny turn, got ${turns[0]}`);
  });

  test('after a pinch, the finger left on the screen carries on turning', () => {
    const { t, turns } = tracker();
    t.down(1, 100, 100);
    t.down(2, 200, 100);
    t.up(2);
    turns.length = 0;
    t.move(1, 130, 100);
    close(turns[0], 30 * TURN_RAD_PER_PX, 'turn');
  });

  test('a third finger is ignored', () => {
    const { t, scales } = tracker();
    t.down(1, 0, 0);
    t.down(2, 100, 0);
    t.down(3, 500, 500);
    t.move(3, 900, 900);
    assert.deepEqual(scales, []);
    assert.equal(t.count(), 2);
  });

  test('the next touch starts fresh: a tap after a drag is a tap', () => {
    const { t } = tracker();
    t.down(1, 0, 0);
    t.move(1, 100, 0);
    t.up(1);
    assert.equal(t.isGesture(), true);
    t.down(1, 50, 50);
    assert.equal(t.isGesture(), false);
  });

  test('moves of an unknown finger are ignored', () => {
    const { t, turns } = tracker();
    t.move(7, 10, 10);
    t.up(7);
    assert.deepEqual(turns, []);
  });
});
