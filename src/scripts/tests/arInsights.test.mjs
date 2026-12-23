// Track C: the "In the room" lines of the AR tools panel (ui/arInsights.mjs), from the live status
// that render/xr.mjs gives (viewer.arStatus()).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { formatNumber, insightLines, warmth } from '../ui/arInsights.mjs';

/** A live status as a headset in a furnished room would give it. */
const full = {
  active: true,
  live: {
    surfaceUnderReticle: true,
    surface: { kind: 'table', area: 0.84, height: 0.74, label: null },
    hitTest: { viewer: true, atFinger: false, pointers: 2, surface: 'floor', from: 'controller' },
    depth: { distance: 1.24, tooClose: false, coverage: 0.86, nearest: 0.6, median: 1.3 },
    light: {
      level: 'dim',
      ambient: 0.2,
      primary: 0.8,
      kelvin: 2900,
      direction: { x: 0, y: 1, z: 0 },
    },
    room: { floorArea: 12.4, ceilingHeight: 2.6, tables: 2, walls: 3, seats: 0, biggestTable: 1.2 },
    roomMesh: { occluding: true, meshes: 14, labels: { table: 2 } },
    anchors: { pins: 2, lost: 1, saved: 1, restored: 1, canPersist: true },
    cards: { stand: 'tracked', turntable: 'searching', printScale: 0.8, turned: 0 },
    handsTracked: 2,
    gestures: { twoHanded: true, menu: false, pokes: 0, presses: 0, pointing: false },
    inputs: [
      { handedness: 'right', mode: 'tracked-pointer', profile: 'x', kind: 'controller' },
      { handedness: 'left', mode: 'tracked-pointer', profile: null, kind: 'hand' },
    ],
    session: { visibility: 'visible', device: 'headset', targetRate: 72, fps: 71 },
  },
};

describe('AR insights', () => {
  test('nothing outside AR', () => {
    assert.deepEqual(insightLines(null, 'en'), []);
    assert.deepEqual(insightLines({ active: false, live: full.live }, 'en'), []);
  });

  test('one line per feature that has found something, in English', () => {
    const lines = insightLines(full, 'en');
    const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
    assert.deepEqual(
      lines.map((l) => l.id),
      [
        'surface',
        'depth',
        'light',
        'room',
        'scan',
        'anchors',
        'cards',
        'hands',
        'inputs',
        'session',
      ],
    );
    assert.equal(byId.surface.text, 'table · 0.8 m² · 74 cm above the floor');
    assert.equal(byId.depth.text, '1.2 m · depth on 86 % of the view');
    assert.equal(byId.light.text, 'warm (2,900 K) · dim room');
    assert.equal(byId.room.text, 'floor 12.4 m² · 2 tables · 3 walls · ceiling 2.6 m');
    assert.equal(byId.scan.text, '14 meshes · real objects hide the organ');
    assert.equal(byId.anchors.text, '2 pinned · 1 lost · 1 spot remembered · 1 brought back');
    assert.equal(byId.anchors.tone, 'warn', 'a lost pin needs attention');
    assert.equal(byId.cards.text, 'stand seen · turntable not seen · printed at 80 %');
    assert.equal(byId.cards.tone, 'warn', 'printed at the wrong size');
    assert.equal(byId.hands.text, '2 tracked · two-hand pinch');
    assert.equal(byId.inputs.text, 'right controller, left hand');
    assert.equal(byId.session.text, 'headset · target 72 Hz · 71 fps');
  });

  test('in French, with French numbers and word order', () => {
    const byId = Object.fromEntries(insightLines(full, 'fr').map((l) => [l.id, l]));
    assert.equal(byId.surface.label, "Sous l'anneau");
    assert.equal(byId.surface.text, 'table · 0,8 m² · à 74 cm du sol');
    assert.equal(byId.room.text, 'sol 12,4 m² · 2 tables · 3 murs · plafond 2,6 m');
    assert.equal(byId.inputs.text, 'manette droite, main gauche');
    assert.equal(byId.anchors.text, '2 épinglés · 1 perdu · 1 place mémorisée · 1 retrouvée');
  });

  test('warnings: too close, dark room, paused session', () => {
    const live = {
      ...full.live,
      depth: { distance: 0.1, tooClose: true },
      light: { level: 'dark', kelvin: null },
      session: { visibility: 'visible-blurred', device: 'phone' },
    };
    const byId = Object.fromEntries(
      insightLines({ active: true, live }, 'en').map((l) => [l.id, l]),
    );
    assert.equal(byId.depth.text, 'Too close: step back');
    assert.equal(byId.depth.tone, 'warn');
    assert.equal(byId.light.text, 'dark room: tracking may fail');
    assert.equal(byId.light.tone, 'warn');
    assert.equal(byId.session.text, 'phone · paused (system menu)');
  });

  test('before any surface is found, the line says what to do', () => {
    const lines = insightLines({ active: true, live: { surfaceUnderReticle: false } }, 'en');
    assert.deepEqual(lines, [
      {
        id: 'surface',
        label: 'Under the ring',
        text: 'Point at a table or the floor',
        tone: 'info',
      },
    ]);
  });

  test('numbers and warmth', () => {
    assert.equal(formatNumber(1.25, 'fr'), '1,3');
    assert.equal(formatNumber(1.25, 'en', 2), '1.25');
    assert.equal(warmth(2700), 'warm');
    assert.equal(warmth(5000), 'neutral');
    assert.equal(warmth(6500), 'cool');
    assert.equal(warmth(null), null);
  });
});
