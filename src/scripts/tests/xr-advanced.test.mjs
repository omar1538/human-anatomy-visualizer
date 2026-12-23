// Track A: tests for the deeper use of the WebXR Device API (docs/WEBXR.md): hit tests at the finger
// and along controllers, persistent anchors and pins, light analysis and contact shadow, depth
// tools, plane understanding, room mesh, the turntable card, hand gestures, controllers and the
// session's own state. No browser here has WebXR: the sessions, frames, planes, anchors, hands and
// controllers are fakes shaped like the WebXR Device API. They check our side of each feature;
// the real-device checks are in docs/TEST_PLAN.md.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
  ENTITY_TYPES,
  createHitTester,
  placementOnSurface,
  smoothPose,
  surfaceKind,
} from '../render/xr-hit-test.mjs';
import {
  MAX_SPOTS,
  STORAGE_KEY,
  canPersist,
  createPins,
  createSpotStore,
  loadSpots,
  saveSpots,
  yawOf,
} from '../render/xr-anchors.mjs';
import {
  ambientLevel,
  colourTemperature,
  createContactShadow,
  createLightAnalysis,
  createLightSmoother,
  shadowParams,
  smoothingWeight,
} from '../render/xr-light-analysis.mjs';
import {
  createDepthProbe,
  depthAt,
  depthQuality,
  transformUV,
  unprojectView,
} from '../render/xr-depth-tools.mjs';
import {
  bestSurface,
  classifyPlanes,
  createPlaneUnderstanding,
  normaliseLabel,
  pointInPolygon,
  polygonArea,
  polygonCentroid,
  roomSummary,
} from '../render/xr-planes.mjs';
import { countLabels, createRoomMesh, raycastRoom } from '../render/xr-room-mesh.mjs';
import {
  MARKERS,
  angleDelta,
  cardYaw,
  createMarkerSet,
  printScale,
} from '../render/xr-markers.mjs';
import {
  createHandGestures,
  isOpen,
  isPointing,
  menuButtonAt,
  palmFacesViewer,
  palmNormal,
  pinchStrength,
  pokedStructure,
  straightness,
  twoHandTransform,
} from '../render/xr-hand-gestures.mjs';
import {
  applyDeadzone,
  createControllers,
  describeInputs,
  isController,
  pulse,
  stickStep,
} from '../render/xr-input.mjs';
import {
  createFrameMeter,
  createSessionInfo,
  deviceKind,
  pickFrameRate,
} from '../render/xr-session-info.mjs';
import { createContactShadowMaterial, createOccluderMaterial } from '../render/shaders.mjs';

const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A pose matrix whose +Y axis is `normal`, at `position` (column-major array). */
function poseWithNormal(position, normal) {
  const q = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(...normal).normalize(),
  );
  return new THREE.Matrix4().compose(new THREE.Vector3(...position), q, new THREE.Vector3(1, 1, 1))
    .elements;
}

/** A fake XRHitTestResult at a pose. */
const hitAt = (matrix, extra = {}) => ({
  getPose: () => ({ transform: { matrix } }),
  ...extra,
});

/** A minimal 2D context that ignores every drawing call. */
const silentContext = new Proxy({}, { get: () => () => {}, set: () => true });

// ---------------------------------------------------------------------------------------------
describe('hit test', () => {
  test('a hit pose says which kind of surface it is on, from its normal', () => {
    assert.equal(surfaceKind(poseWithNormal([0, 0, 0], [0, 1, 0])), 'floor');
    assert.equal(surfaceKind(poseWithNormal([0, 0, 0], [0.1, 1, 0])), 'floor', 'a bit tilted');
    assert.equal(surfaceKind(poseWithNormal([0, 0, 0], [1, 0, 0])), 'wall');
    assert.equal(surfaceKind(poseWithNormal([0, 0, 0], [0, -1, 0])), 'ceiling');
    assert.equal(surfaceKind(poseWithNormal([0, 0, 0], [1, 1, 0])), 'slope');
  });

  test('the organ stands on a table, floats in front of a wall, hangs under a ceiling', () => {
    const organ = { height: 0.4, depth: 0.2 };
    const table = placementOnSurface(poseWithNormal([1, 0.75, -1], [0, 1, 0]), organ);
    assert.equal(table.kind, 'floor');
    assert.deepEqual(
      table.position.toArray().map((v) => +v.toFixed(6)),
      [1, 0.75, -1],
    );

    const wall = placementOnSurface(poseWithNormal([0, 1.5, -2], [0, 0, 1]), organ);
    assert.equal(wall.kind, 'wall');
    assert.ok(close(wall.position.z, -2 + 0.1 + 0.05), 'half its depth and a gap out of the wall');
    assert.ok(close(wall.position.y, 1.5 - 0.2), 'centred on the point aimed at');

    const ceiling = placementOnSurface(poseWithNormal([0, 2.5, 0], [0, -1, 0]), organ);
    assert.equal(ceiling.kind, 'ceiling');
    assert.ok(close(ceiling.position.y, 2.5 - 0.4 - 0.05), 'its top just under the ceiling');
  });

  test('the reticle is smoothed, except when it jumps to another surface', () => {
    const a = new THREE.Matrix4().makeTranslation(0, 0, 0);
    const b = new THREE.Matrix4().makeTranslation(0.1, 0, 0);
    const first = smoothPose(null, b);
    assert.ok(close(first.elements[12], 0.1), 'no current pose: straight to the target');
    const half = smoothPose(a.clone(), b, 0.5);
    assert.ok(close(half.elements[12], 0.05), 'half way');
    const far = new THREE.Matrix4().makeTranslation(2, 0, 0);
    assert.ok(close(smoothPose(a.clone(), far).elements[12], 2), 'a jump is not smoothed');
  });

  /** A session with a viewer source, a transient (touch) source and tracked pointers. */
  function hitSession({ typesRefused = false } = {}) {
    const asked = [];
    const session = new EventTarget();
    session.inputSources = [];
    session.requestReferenceSpace = async () => ({ viewer: true });
    session.requestHitTestSource = async (options) => {
      asked.push({ kind: options.space.viewer ? 'viewer' : 'pointer', ...options });
      if (typesRefused && options.entityTypes) throw new Error('unknown entity type');
      return { id: options.space.viewer ? 'viewer' : options.space.id, cancel() {} };
    };
    session.requestHitTestSourceForTransientInput = async (options) => {
      asked.push({ kind: 'transient', ...options });
      return { id: 'transient', cancel() {} };
    };
    return { session, asked };
  }

  test('asks for every hit test source, with entity types, and without them if refused', async () => {
    const { session, asked } = hitSession({ typesRefused: true });
    const tester = createHitTester({ getReferenceSpace: () => ({}) });
    const status = await tester.start(session);
    assert.equal(status.viewer, true);
    assert.equal(status.atFinger, true);
    const viewerAsks = asked.filter((a) => a.kind === 'viewer');
    assert.deepEqual(viewerAsks[0].entityTypes, [...ENTITY_TYPES], 'first with the types');
    assert.equal(viewerAsks[1].entityTypes, undefined, 'then without them');
    assert.equal(asked.find((a) => a.kind === 'transient').profile, 'generic-touchscreen');
    tester.stop();
  });

  test('a tap places at the finger: the transient result of that touch, fresh from its frame', async () => {
    const { session } = hitSession();
    const tester = createHitTester({ getReferenceSpace: () => ({}) });
    await tester.start(session);
    const touch = { targetRayMode: 'screen' };
    const matrix = poseWithNormal([0.4, 0, -1], [0, 1, 0]);
    const result = hitAt(matrix, { createAnchor: async () => ({}) });
    const frame = {
      getHitTestResults: () => [],
      getHitTestResultsForTransientInput: () => [{ inputSource: touch, results: [result] }],
    };
    tester.update(frame);
    const hit = tester.hitFor(frame, touch);
    assert.equal(hit.result, result, 'from this frame: it can make an anchor');
    assert.equal(hit.kind, 'floor');
    assert.ok(close(hit.matrix.elements[12], 0.4));

    // The finger is already up in the select event's frame: the last result still says where.
    const later = { getHitTestResults: () => [], getHitTestResultsForTransientInput: () => [] };
    const stale = tester.hitFor(later, touch);
    assert.ok(stale, 'still a position');
    assert.equal(stale.result, null, 'but no result to anchor on (its frame is over)');
    tester.stop();
  });

  test('on a headset the reticle follows the right controller, not the gaze', async () => {
    const { session } = hitSession();
    const tester = createHitTester({ getReferenceSpace: () => ({}) });
    await tester.start(session);
    const left = {
      targetRayMode: 'tracked-pointer',
      handedness: 'left',
      targetRaySpace: { id: 'L' },
    };
    const right = {
      targetRayMode: 'tracked-pointer',
      handedness: 'right',
      targetRaySpace: { id: 'R' },
    };
    session.dispatchEvent(Object.assign(new Event('inputsourceschange'), { added: [left, right] }));
    await tick();
    await tick();
    assert.equal(tester.status().pointers, 2);
    const at = { viewer: [0, 0, -3], L: [-1, 0, -1], R: [1, 0, -1] };
    const frame = {
      getHitTestResults: (source) => [hitAt(poseWithNormal(at[source.id], [0, 1, 0]))],
    };
    const state = tester.update(frame);
    assert.equal(state.from, 'controller');
    assert.ok(close(state.matrix.elements[12], 1), 'the right hand wins');

    session.dispatchEvent(
      Object.assign(new Event('inputsourceschange'), { removed: [left, right], added: [] }),
    );
    assert.equal(tester.status().pointers, 0);
    tester.resetSmoothing();
    assert.equal(tester.update(frame).from, 'viewer', 'without pointers: the gaze');
    tester.stop();
    assert.equal(tester.status().viewer, false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('anchors', () => {
  /** A Storage-like object in memory. */
  const memoryStorage = () => {
    const data = new Map();
    return {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
      data,
    };
  };

  test('remembered spots survive malformed storage and are capped', () => {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, '{not json');
    assert.deepEqual(loadSpots(storage), []);
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify([{ uuid: 'a', yaw: 0, scale: 1, size: 0.4 }, { uuid: '', yaw: 0 }, null]),
    );
    assert.deepEqual(
      loadSpots(storage).map((s) => s.uuid),
      ['a'],
      'only the well-formed one',
    );
    const many = Array.from({ length: MAX_SPOTS + 3 }, (_, i) => ({
      uuid: `u${i}`,
      yaw: 0,
      scale: 1,
      size: 0.4,
    }));
    assert.equal(saveSpots(storage, many).length, MAX_SPOTS);
    assert.equal(loadSpots(storage).at(-1).uuid, `u${MAX_SPOTS + 2}`, 'the newest are kept');
    assert.deepEqual(loadSpots(null), []);
  });

  test('a spot is made persistent, restored in the next session, and forgotten', async () => {
    const storage = memoryStorage();
    const store = createSpotStore({ storage });
    const anchor = { requestPersistentHandle: async () => 'uuid-1' };
    const uuid = await store.remember(anchor, {
      id: 'left_ventricle',
      organ: 'heart',
      yaw: 0.5,
      scale: 1.2,
      size: 0.4,
    });
    assert.equal(uuid, 'uuid-1');
    assert.equal(loadSpots(storage)[0].id, 'left_ventricle', 'kept in localStorage');
    assert.equal(await store.remember({}, {}), null, 'no persistent handle: nothing kept');

    // The next session: the browser knows the handle and gives the anchor back.
    const restoredAnchor = { anchorSpace: {} };
    const deleted = [];
    const session = {
      persistentAnchors: ['uuid-1'],
      restorePersistentAnchor: async (id) => (id === 'uuid-1' ? restoredAnchor : null),
      deletePersistentAnchor: async (id) => deleted.push(id),
    };
    assert.equal(canPersist(session), true);
    const again = createSpotStore({ storage });
    const restored = await again.restore(session);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].anchor, restoredAnchor);
    assert.equal(restored[0].spot.yaw, 0.5);

    // A spot the browser no longer knows is forgotten.
    await again.remember(
      { requestPersistentHandle: async () => 'uuid-2' },
      {
        id: null,
        organ: 'heart',
        yaw: 0,
        scale: 1,
        size: 0.4,
      },
    );
    await again.restore(session);
    assert.deepEqual(
      again.list().map((s) => s.uuid),
      ['uuid-1'],
    );

    await again.forgetAll(session);
    assert.deepEqual(again.list(), []);
    assert.deepEqual(deleted, ['uuid-1'], 'deleted in the browser too');
    assert.equal(canPersist({}), false);
  });

  test('pins follow their anchors and hide while the browser has lost them', () => {
    const scene = new THREE.Scene();
    const pins = createPins({ scene });
    const anchor = { anchorSpace: { a: 1 }, delete() {} };
    const object = new THREE.Group();
    let disposed = false;
    pins.add({ object, dispose: () => (disposed = true) }, anchor, { id: 'heart' });
    assert.equal(object.parent, scene);
    const tracked = new Set([anchor]);
    const frame = {
      trackedAnchors: tracked,
      getPose: () => ({ transform: { position: { x: 1, y: 0.8, z: -2 } } }),
    };
    pins.update(frame, {});
    assert.deepEqual(object.position.toArray(), [1, 0.8, -2]);
    tracked.clear();
    for (let i = 0; i < 44; i++) pins.update(frame, {});
    assert.equal(object.visible, true, 'a short loss changes nothing');
    pins.update(frame, {});
    assert.equal(object.visible, false, 'a long one hides it');
    assert.equal(pins.lost(), 1);
    tracked.add(anchor);
    pins.update(frame, {});
    assert.equal(object.visible, true, 'found again');
    assert.equal(pins.removeLast(), true);
    assert.equal(disposed, true);
    assert.equal(pins.count(), 0);
  });

  test('the turn of a quaternion about the vertical', () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7);
    assert.ok(close(yawOf(q), 0.7));
  });
});

// ---------------------------------------------------------------------------------------------
describe('light analysis', () => {
  test('the filter weight follows its half-life', () => {
    assert.equal(smoothingWeight(0), 1, 'the first estimate is taken as it is');
    assert.ok(close(smoothingWeight(0.25, 0.25), 0.5));
    assert.ok(smoothingWeight(1 / 60) < 0.1, 'one frame moves it a little');
  });

  test('the smoother takes the first estimate, then moves towards the new ones', () => {
    const smoother = createLightSmoother({ halfLife: 0.25 });
    const estimate = (level, dir) => ({
      sphericalHarmonicsCoefficients: new Float32Array(27).fill(level),
      primaryLightIntensity: { x: level, y: level, z: level },
      primaryLightDirection: dir,
    });
    const first = smoother.next(estimate(1, { x: 0, y: 1, z: 0 }), 0);
    assert.equal(first.sphericalHarmonicsCoefficients[0], 1);
    const next = smoother.next(estimate(0, { x: 1, y: 0, z: 0 }), 0.25);
    assert.ok(
      close(next.sphericalHarmonicsCoefficients[0], 0.5, 1e-5),
      'half way after a half-life',
    );
    assert.ok(close(next.primaryLightIntensity.x, 0.5));
    const d = next.primaryLightDirection;
    assert.ok(close(Math.hypot(d.x, d.y, d.z), 1), 'the direction stays a unit vector');
  });

  test('the room brightness comes from the ambient harmonic', () => {
    const sh = (l) => [l, l, l, ...new Array(24).fill(0)];
    assert.equal(ambientLevel(sh(0.1)).level, 'dark');
    assert.equal(ambientLevel(sh(0.5)).level, 'dim');
    assert.equal(ambientLevel(sh(3)).level, 'bright');
    assert.ok(ambientLevel(sh(1)).luminance > 0.28 && ambientLevel(sh(1)).luminance < 0.29);
  });

  test('colour temperature: white is daylight, orange is a warm lamp', () => {
    const white = colourTemperature(1, 1, 1);
    assert.ok(white >= 6300 && white <= 6700, `D65 white is about 6500 K, got ${white}`);
    assert.ok(colourTemperature(1, 0.45, 0.15) < 3500, 'warm');
    assert.ok(colourTemperature(0.6, 0.8, 1) > 7000, 'cool');
    assert.equal(colourTemperature(0, 0, 0), null);
  });

  test('the shadow falls away from the light, darker under a hard light', () => {
    const overhead = shadowParams({ x: 0, y: 1, z: 0 }, 1, 0.2, 0.4);
    assert.ok(close(overhead.offsetX, 0) && close(overhead.offsetZ, 0), 'right under the organ');
    const low = shadowParams({ x: 1, y: 0.5, z: 0 }, 1, 0.2, 0.4);
    assert.ok(low.offsetX < 0, 'light from +X: shadow towards -X');
    assert.ok(low.stretch > 1);
    const soft = shadowParams({ x: 0, y: 1, z: 0 }, 0.1, 2, 0.4);
    assert.ok(soft.opacity < overhead.opacity, 'a diffuse room gives a lighter shadow');
    const grazing = shadowParams({ x: 1, y: 0, z: 0 }, 1, 0, 0.4);
    assert.ok(Math.abs(grazing.offsetX) <= 0.4, 'never longer than the organ is high');
  });

  test('the analysis summarises the smoothed estimate for the overlay', () => {
    let t = 0;
    const analysis = createLightAnalysis({ now: () => t });
    assert.equal(analysis.summary(), null);
    analysis.next({
      sphericalHarmonicsCoefficients: new Float32Array([2, 2, 2, ...new Array(24).fill(0)]),
      primaryLightIntensity: { x: 1, y: 0.45, z: 0.15 },
      primaryLightDirection: { x: 0, y: 1, z: 0 },
    });
    t = 16;
    const s = analysis.summary();
    assert.equal(s.level, 'bright');
    assert.equal(s.primary, 1);
    assert.ok(s.kelvin < 3500);
    analysis.reset();
    assert.equal(analysis.summary(), null);
  });

  test('the contact shadow lies under a standing organ only', () => {
    const shadow = createContactShadow();
    const organ = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.4, 0.2));
    organ.position.set(1, 0.75, -1);
    organ.updateMatrixWorld();
    shadow.update(organ, null, true);
    assert.equal(shadow.isActive(), true);
    assert.ok(close(shadow.mesh.position.y, 0.752, 1e-9), 'just above the surface');
    shadow.update(organ, null, false);
    assert.equal(shadow.isActive(), false, 'floating: no shadow');
    shadow.dispose();
  });

  test('the shadow and occluder materials', () => {
    const { material, opacity } = createContactShadowMaterial();
    assert.equal(material.transparent, true);
    assert.equal(material.depthWrite, false);
    assert.equal(opacity.value, 0.35);
    const occluder = createOccluderMaterial();
    assert.equal(occluder.colorWrite, false, 'invisible');
    assert.equal(occluder.depthWrite, true, 'but it hides what is behind it');
  });
});

// ---------------------------------------------------------------------------------------------
describe('depth tools', () => {
  test('view coordinates go into the depth image through the WebXR matrix', () => {
    const identity = new THREE.Matrix4().elements;
    assert.deepEqual(transformUV(identity, 0.25, 0.75), [0.25, 0.75]);
    // A flip of both axes, as some phones' depth images are rotated half a turn.
    const flip = new THREE.Matrix4().makeScale(-1, -1, 1).setPosition(1, 1, 0).elements;
    assert.deepEqual(transformUV(flip, 0.25, 0.75), [0.75, 0.25]);
  });

  test('depth is read with getDepthInMeters, or from the raw buffer', () => {
    const cpu = { getDepthInMeters: (u, v) => u + v };
    assert.equal(depthAt(cpu, 'luminance-alpha', 0.5, 0.25), 0.75);
    assert.equal(depthAt(cpu, 'luminance-alpha', 1.5, 0.25), 0, 'outside the view');
    const raw = {
      data: new Uint16Array([1000, 2000, 3000, 4000]).buffer,
      width: 2,
      height: 2,
      rawValueToMeters: 0.001,
      normDepthBufferFromNormView: { matrix: new THREE.Matrix4().elements },
    };
    assert.equal(depthAt(raw, 'luminance-alpha', 0.1, 0.1), 1);
    assert.equal(depthAt(raw, 'luminance-alpha', 0.9, 0.9), 4);
    const f32 = { ...raw, data: new Float32Array([0.5, 0.5, 0.5, 2]).buffer, rawValueToMeters: 1 };
    assert.equal(depthAt(f32, 'float32', 0.9, 0.9), 2);
    assert.equal(depthAt(null, 'float32', 0.5, 0.5), 0);
  });

  test('a depth at the screen centre becomes a point straight ahead', () => {
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const view = {
      projectionMatrix: camera.projectionMatrix.elements,
      transform: { matrix: new THREE.Matrix4().makeTranslation(0, 1.5, 0).elements },
    };
    const point = unprojectView(view, 0.5, 0.5, 2);
    assert.ok(point.distanceTo(new THREE.Vector3(0, 1.5, -2)) < 1e-6);
    const side = unprojectView(view, 1, 0.5, 2);
    assert.ok(close(side.z, -2, 1e-6), 'depth is along the optical axis, not the ray');
    assert.ok(side.x > 1, 'to the right at the edge of the view');
  });

  test('depth quality: coverage, nearest and median', () => {
    const q = depthQuality([0, 1, 2, 3, 0, 20]);
    assert.ok(close(q.coverage, 3 / 6), 'no depth and beyond 8 m do not count');
    assert.equal(q.nearest, 1);
    assert.equal(q.median, 2);
    assert.deepEqual(depthQuality([0, 0]), { coverage: 0, nearest: null, median: null });
  });

  test('the probe measures the distance and finds the point to place on', () => {
    const probe = createDepthProbe();
    probe.start({ depthDataFormat: 'float32' });
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const view = {
      projectionMatrix: camera.projectionMatrix.elements,
      transform: { matrix: new THREE.Matrix4().elements },
    };
    let near = 1.2;
    const frame = {
      getViewerPose: () => ({ views: [view] }),
      getDepthInformation: () => ({ getDepthInMeters: () => near }),
    };
    probe.update(frame, {});
    assert.equal(probe.distance(), 1.2);
    assert.ok(probe.centrePoint().distanceTo(new THREE.Vector3(0, 0, -1.2)) < 1e-6);
    assert.equal(probe.tooClose(), false);
    assert.equal(probe.quality().coverage, 1);
    near = 0.1;
    for (let i = 0; i < 10; i++) probe.update(frame, {});
    assert.equal(probe.tooClose(), true);
    probe.stop();
    assert.equal(probe.distance(), null);
  });
});

// ---------------------------------------------------------------------------------------------
describe('plane understanding', () => {
  const square = (half) => [
    { x: -half, z: -half },
    { x: half, z: -half },
    { x: half, z: half },
    { x: -half, z: half },
  ];

  test('outline area, centre and inside test', () => {
    assert.ok(close(polygonArea(square(0.5)), 1));
    const tri = [
      { x: 0, z: 0 },
      { x: 3, z: 0 },
      { x: 0, z: 3 },
    ];
    assert.ok(close(polygonArea(tri), 4.5));
    const c = polygonCentroid(tri);
    assert.ok(close(c.x, 1) && close(c.z, 1));
    assert.equal(pointInPolygon(0.2, 0.2, square(0.5)), true);
    assert.equal(pointInPolygon(0.7, 0.2, square(0.5)), false);
  });

  test("the browser's labels are grouped; unknown ones give nothing", () => {
    assert.equal(normaliseLabel('Table'), 'table');
    assert.equal(normaliseLabel('desk'), 'table');
    assert.equal(normaliseLabel('couch'), 'seat');
    assert.equal(normaliseLabel('window_frame'), 'wall');
    assert.equal(normaliseLabel('spaceship'), null);
    assert.equal(normaliseLabel(undefined), null);
  });

  const plane = (y, area, normal = [0, 1, 0], extra = {}) => ({
    centre: new THREE.Vector3(0, y, -1),
    normal: new THREE.Vector3(...normal),
    area,
    label: null,
    ...extra,
  });

  test('without labels, height and orientation tell floor, table, wall and ceiling', () => {
    const kinds = classifyPlanes([
      plane(-1.4, 6),
      plane(-0.65, 0.8),
      plane(0, 4, [1, 0, 0], { orientation: 'vertical' }),
      plane(1.2, 6, [0, -1, 0]),
      plane(-1.2, 0.3),
    ]).map((c) => c.kind);
    assert.deepEqual(kinds, ['floor', 'table', 'wall', 'ceiling', 'other']);
  });

  test("the browser's label wins over the guess", () => {
    const [c] = classifyPlanes([plane(0.5, 1, [0, 1, 0], { label: 'seat' })]);
    assert.equal(c.kind, 'seat');
  });

  test('the organ goes on the nearest table big enough, else on the floor', () => {
    const viewer = new THREE.Vector3(0, 0, 0);
    const surfaces = [
      { kind: 'floor', area: 10, centre: new THREE.Vector3(0, -1.4, -1) },
      { kind: 'table', area: 0.01, centre: new THREE.Vector3(0, -0.6, -0.5) },
      { kind: 'table', area: 1, centre: new THREE.Vector3(2, -0.6, -2) },
    ];
    assert.equal(bestSurface(surfaces, viewer, 0.3).area, 1, 'the small one is too small');
    assert.equal(bestSurface(surfaces.slice(0, 2), viewer, 0.3).kind, 'floor');
    assert.equal(bestSurface([], viewer, 0.3), null);
  });

  test('the room summary', () => {
    const s = roomSummary([
      { kind: 'floor', area: 12, height: 0 },
      { kind: 'table', area: 0.8, height: 0.75 },
      { kind: 'table', area: 1.5, height: 0.72 },
      { kind: 'wall', area: 6, height: 1 },
      { kind: 'ceiling', area: 12, height: 2.6 },
    ]);
    assert.deepEqual(s, {
      floorArea: 12,
      ceilingHeight: 2.6,
      tables: 2,
      walls: 1,
      seats: 0,
      biggestTable: 1.5,
    });
  });

  test('follows the browser planes and tells what the reticle is on', () => {
    const understanding = createPlaneUnderstanding();
    const at = (y) => ({
      transform: { matrix: new THREE.Matrix4().makeTranslation(0, y, -1).elements },
    });
    const floor = {
      planeSpace: { y: -1.4 },
      polygon: square(2),
      lastChangedTime: 1,
      orientation: 'horizontal',
    };
    const table = {
      planeSpace: { y: -0.65 },
      polygon: square(0.4),
      lastChangedTime: 1,
      orientation: 'horizontal',
    };
    const detected = new Set([floor, table]);
    const frame = { detectedPlanes: detected, getPose: (space) => at(space.y) };
    understanding.update(frame, {});
    assert.equal(understanding.kindOf(floor), 'floor');
    assert.equal(understanding.kindOf(table), 'table');
    const on = understanding.surfaceAt(new THREE.Vector3(0.1, -0.64, -1.1));
    assert.equal(on.kind, 'table');
    assert.ok(close(on.height, 0.75, 1e-9));
    assert.equal(understanding.surfaceAt(new THREE.Vector3(0.1, -0.3, -1.1)), null, 'above it');
    const spot = understanding.bestSpot(new THREE.Vector3(0, 0, 0), 0.3);
    assert.equal(spot.kind, 'table');
    assert.ok(spot.position.distanceTo(new THREE.Vector3(0, -0.65, -1)) < 1e-9);
    assert.equal(understanding.summary().tables, 1);
    detected.delete(table);
    understanding.update(frame, {});
    assert.equal(understanding.summary().tables, 0, 'a plane the browser dropped is gone');
  });
});

// ---------------------------------------------------------------------------------------------
describe('room mesh', () => {
  test('meshes are counted by semantic label', () => {
    assert.deepEqual(countLabels([{ semanticLabel: 'table' }, { semanticLabel: 'table' }, {}]), {
      table: 2,
      unlabelled: 1,
    });
  });

  test('a ray meets the room, with the normal facing back along the ray', () => {
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(4, 4),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), // as the occluder material
    );
    wall.position.z = -2;
    wall.rotation.y = Math.PI; // its front faces away: the normal must still face the user
    wall.updateMatrixWorld();
    const hit = raycastRoom(
      new THREE.Ray(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)),
      [wall],
    );
    assert.ok(close(hit.point.z, -2, 1e-6));
    assert.ok(hit.normal.z > 0.99);
    assert.equal(
      raycastRoom(new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, 0, 1)), [wall]),
      null,
    );
  });

  test('occludes only where depth does not, and can be aimed at', () => {
    const room = createRoomMesh();
    const mesh = {
      meshSpace: {},
      lastChangedTime: 1,
      semanticLabel: 'table',
      // A 2 m square on the floor plane y = 0 (two triangles, facing up).
      vertices: new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]),
      indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
    };
    const frame = {
      detectedMeshes: new Set([mesh]),
      getPose: () => ({
        transform: { matrix: new THREE.Matrix4().makeTranslation(0, -1, -2).elements },
      }),
    };
    room.update(frame, {}, { occlude: true });
    assert.equal(room.isOccluding(), true);
    assert.deepEqual(room.labels(), { table: 1 });
    room.update(frame, {}, { occlude: false });
    assert.equal(room.isOccluding(), false, 'depth already hides the organ');
    // A controller ray pointing down at the scanned floor.
    const down = new THREE.Matrix4()
      .makeTranslation(0, 0, -2)
      .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
    const hit = room.hit({ transform: { matrix: down.elements } });
    assert.ok(hit && close(hit.point.y, -1, 1e-6));
    assert.ok(hit.normal.y > 0.99);
    room.stop();
    assert.equal(room.count(), 0);
    room.dispose();
  });
});

// ---------------------------------------------------------------------------------------------
describe('turntable card', () => {
  test('two different cards, the stand one first', () => {
    assert.deepEqual(
      MARKERS.map((m) => m.id),
      ['stand', 'turntable'],
    );
    assert.notEqual(MARKERS[0].seed, MARKERS[1].seed);
  });

  test('the card turn, from its X axis, lying flat or upright', () => {
    const flat = new THREE.Matrix4().makeRotationY(0.6);
    assert.ok(close(cardYaw(flat.elements), 0.6));
    const upright = new THREE.Matrix4()
      .makeRotationY(0.6)
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    assert.ok(close(cardYaw(upright.elements), 0.6));
    const edgeOn = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
    assert.equal(cardYaw(edgeOn.elements), null, 'X straight up: no turn to read');
  });

  test('angles wrap, and the print size is measured', () => {
    assert.ok(close(angleDelta(3, -3), 2 * Math.PI - 6));
    assert.ok(close(angleDelta(0.1, 0.3), 0.2));
    assert.ok(close(printScale(0.12), 0.8));
    assert.equal(printScale(undefined), null);
  });

  test('turning the card turns the organ; small jitter and an unseen card do not', () => {
    const set = createMarkerSet();
    set.start();
    const organ = new THREE.Group();
    let yaw = 0;
    let state = 'tracked';
    const frame = {
      getImageTrackingResults: () => [
        { index: 1, trackingState: state, imageSpace: {}, measuredWidthInMeters: 0.15 },
      ],
      getPose: () => ({ transform: { matrix: new THREE.Matrix4().makeRotationY(yaw).elements } }),
    };
    set.update(frame, {}, organ); // first sighting: the reference
    assert.equal(organ.rotation.y, 0);
    yaw = 0.01;
    set.update(frame, {}, organ);
    assert.equal(organ.rotation.y, 0, 'within the dead band');
    yaw = 0.5;
    for (let i = 0; i < 20; i++) set.update(frame, {}, organ);
    assert.ok(Math.abs(organ.rotation.y - 0.5) < 0.03, `follows the card, got ${organ.rotation.y}`);
    state = 'emulated';
    yaw = 2;
    set.update(frame, {}, organ);
    assert.ok(organ.rotation.y < 0.6, 'a guessed pose does not turn it');
    const status = set.status();
    assert.equal(status.turntable, 'emulated');
    assert.equal(status.stand, 'searching');
    assert.equal(status.printScale, 1);
    set.stop();
    assert.equal(set.status().turntable, 'off');
  });
});

// ---------------------------------------------------------------------------------------------
describe('hand gestures', () => {
  /** A fake XRHand as Three.js keeps it: one Object3D per joint, at the given positions. */
  function makeHand(points) {
    const joints = {};
    for (const [name, p] of Object.entries(points)) {
      joints[name] = new THREE.Object3D();
      joints[name].position.set(...p);
    }
    const hand = new THREE.Group();
    hand.joints = joints;
    return hand;
  }

  /**
   * An open right hand, fingers up, palm facing +Z (towards a viewer in front), index on +X.
   * `pinch` closes thumb and index; `point` curls the middle and ring fingers.
   */
  function rightHand({ at = [0, 0, 0], pinch = false, point = false, curled = false } = {}) {
    const [ox, oy, oz] = at;
    const p = {};
    p.wrist = [ox, oy, oz];
    const fingers = { index: 0.02, middle: 0.005, ring: -0.01, pinky: -0.025 };
    for (const [finger, x] of Object.entries(fingers)) {
      p[`${finger}-finger-metacarpal`] = [ox + x, oy + 0.03, oz];
      const bend = curled || (point && (finger === 'middle' || finger === 'ring'));
      p[`${finger}-finger-phalanx-proximal`] = [ox + x, oy + 0.08, oz];
      p[`${finger}-finger-phalanx-intermediate`] = [ox + x, oy + 0.12, oz];
      p[`${finger}-finger-phalanx-distal`] = bend
        ? [ox + x, oy + 0.12, oz + 0.025]
        : [ox + x, oy + 0.145, oz];
      p[`${finger}-finger-tip`] = bend ? [ox + x, oy + 0.1, oz + 0.03] : [ox + x, oy + 0.165, oz];
    }
    p['thumb-tip'] = pinch ? [ox + 0.02, oy + 0.17, oz] : [ox + 0.08, oy + 0.08, oz];
    return makeHand(p);
  }

  test('pinch strength from the thumb-index gap', () => {
    assert.equal(pinchStrength(rightHand({ pinch: true })), 1);
    assert.equal(pinchStrength(rightHand()), 0);
    assert.equal(pinchStrength(makeHand({})), 0, 'tips not tracked');
  });

  test('open hand, pointing, fist', () => {
    assert.ok(straightness(rightHand(), 'index') > 0.99);
    assert.ok(straightness(rightHand({ curled: true }), 'index') < 0.75);
    assert.equal(isOpen(rightHand()), true);
    assert.equal(isOpen(rightHand({ point: true })), false);
    assert.equal(isPointing(rightHand({ point: true })), true);
    assert.equal(isPointing(rightHand()), false);
  });

  test('the palm normal, mirrored for the left hand', () => {
    const n = palmNormal(rightHand(), 'right');
    assert.ok(n.z > 0.99, 'a right palm facing the viewer');
    assert.ok(palmNormal(rightHand(), 'left').z < -0.99, 'the same joints read as a left hand');
    assert.equal(palmFacesViewer(rightHand(), 'right', new THREE.Vector3(0, 0.1, 0.5)), true);
    assert.equal(palmFacesViewer(rightHand(), 'right', new THREE.Vector3(0, 0.1, -0.5)), false);
    assert.equal(
      palmFacesViewer(rightHand({ curled: true }), 'right', new THREE.Vector3(0, 0.1, 0.5)),
      false,
      'only an open hand',
    );
  });

  test('two-hand pinch: apart enlarges, turning turns, moving moves', () => {
    const start = {
      a: new THREE.Vector3(-0.1, 1, -0.5),
      b: new THREE.Vector3(0.1, 1, -0.5),
      scale: 1,
      yaw: 0,
      position: new THREE.Vector3(0, 0.8, -0.5),
    };
    const limits = { min: 0.25, max: 4 };
    const wider = twoHandTransform(
      start,
      new THREE.Vector3(-0.2, 1, -0.5),
      new THREE.Vector3(0.2, 1, -0.5),
      limits,
    );
    assert.ok(close(wider.scale, 2));
    assert.ok(close(wider.yaw, 0));
    const turned = twoHandTransform(
      start,
      new THREE.Vector3(0, 1, -0.4),
      new THREE.Vector3(0, 1, -0.6),
      limits,
    );
    assert.ok(close(Math.abs(turned.yaw), Math.PI / 2), 'a quarter turn');
    const moved = twoHandTransform(
      start,
      new THREE.Vector3(0, 1.1, -0.5),
      new THREE.Vector3(0.2, 1.1, -0.5),
      limits,
    );
    assert.ok(moved.position.distanceTo(new THREE.Vector3(0.1, 0.9, -0.5)) < 1e-9);
    const huge = twoHandTransform(
      start,
      new THREE.Vector3(-5, 1, -0.5),
      new THREE.Vector3(5, 1, -0.5),
      limits,
    );
    assert.equal(huge.scale, 4, 'within the limits');
  });

  test('a poke selects the part the fingertip touches, not one far away', () => {
    const organ = new THREE.Group();
    const part = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.1, 0.1),
      new THREE.MeshBasicMaterial(),
    );
    part.name = 'aortic_valve';
    organ.add(part);
    const touching = pokedStructure(new THREE.Vector3(0, 0.07, 0), new THREE.Vector3(0, 0.055, 0), [
      organ,
    ]);
    assert.equal(touching, 'aortic_valve');
    const far = pokedStructure(new THREE.Vector3(0, 0.3, 0), new THREE.Vector3(0, 0.28, 0), [
      organ,
    ]);
    assert.equal(far, null);
    part.visible = false;
    assert.equal(
      pokedStructure(new THREE.Vector3(0, 0.07, 0), new THREE.Vector3(0, 0.055, 0), [organ]),
      null,
      'a hidden layer is not touched',
    );
  });

  test('the menu button under the fingertip', () => {
    assert.equal(menuButtonAt({ x: -0.09, y: 0, z: 0 }, 4), 0);
    assert.equal(menuButtonAt({ x: 0.09, y: 0, z: 0.01 }, 4), 3);
    assert.equal(menuButtonAt({ x: 0, y: 0, z: 0.05 }, 4), -1, 'not touching the menu');
    assert.equal(menuButtonAt({ x: 0.5, y: 0, z: 0 }, 4), -1, 'beside it');
  });

  /** Fake renderer hands: two groups whose joints the test moves. */
  function handsRig() {
    const hands = [rightHand({ at: [-0.15, 1, -0.5] }), rightHand({ at: [0.15, 1, -0.5] })];
    const camera = new THREE.PerspectiveCamera();
    camera.matrixWorld.makeTranslation(0, 1.6, 0);
    const renderer = { xr: { getHand: (i) => hands[i], getCamera: () => camera } };
    const setHand = (i, options) => {
      const next = rightHand(options);
      for (const [name, j] of Object.entries(next.joints))
        hands[i].joints[name].position.copy(j.position);
    };
    return { hands, renderer, setHand };
  }

  test('two pinches near the organ scale it, and end when a hand lets go', () => {
    const { hands, renderer, setHand } = handsRig();
    const scene = new THREE.Scene();
    const organ = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2));
    organ.position.set(0, 1.1, -0.5);
    scene.add(organ);
    organ.updateMatrixWorld();
    const changes = [];
    const gestures = createHandGestures({
      renderer,
      scene,
      getPlaced: () => organ,
      onTwoHands: (on) => changes.push(on),
      makeCanvas: () => null,
    });
    gestures.start();
    setHand(0, { at: [-0.1, 1, -0.5], pinch: true });
    setHand(1, { at: [0.1, 1, -0.5], pinch: true });
    hands[0].dispatchEvent({ type: 'pinchstart' });
    hands[1].dispatchEvent({ type: 'pinchstart' });
    assert.equal(gestures.isTwoHanded(), true);
    setHand(0, { at: [-0.2, 1, -0.5], pinch: true });
    setHand(1, { at: [0.2, 1, -0.5], pinch: true });
    gestures.update();
    assert.ok(close(organ.scale.x, 2, 1e-6), `twice as wide, got ${organ.scale.x}`);
    hands[1].dispatchEvent({ type: 'pinchend' });
    assert.equal(gestures.isTwoHanded(), false);
    assert.deepEqual(changes, [true, false]);
    gestures.stop();
  });

  test('a poke picks once per touch, and the palm menu runs its buttons', () => {
    const { hands, renderer, setHand } = handsRig();
    const scene = new THREE.Scene();
    const organ = new THREE.Group();
    const part = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.1, 0.1),
      new THREE.MeshBasicMaterial(),
    );
    part.name = 'left_atrium';
    organ.add(part);
    organ.position.set(0.5, 1, -0.5);
    scene.add(organ);
    let t = 0;
    const picks = [];
    const actions = [];
    const gestures = createHandGestures({
      renderer,
      scene,
      getPlaced: () => organ,
      onPick: (id) => picks.push(id),
      actions: [
        { id: 'bigger', label: '+' },
        { id: 'smaller', label: '−' },
        { id: 'pin', label: 'P' },
        { id: 'exit', label: 'X' },
      ],
      onAction: (id) => actions.push(id),
      makeCanvas: () => ({ width: 800, height: 200, getContext: () => silentContext }),
      now: () => t,
    });
    gestures.start();
    // The browser says which hand is which (both fakes are built as right hands).
    hands.forEach((h) => h.dispatchEvent({ type: 'connected', data: { handedness: 'right' } }));

    // Hand 1 pokes the part with its index tip (a pointing hand, the tip just inside the box).
    const poke = (dy) => {
      const tip = hands[1].joints['index-finger-tip'].position;
      const distal = hands[1].joints['index-finger-phalanx-distal'].position;
      distal.set(0.5, 1.07 + dy, -0.5);
      tip.set(0.5, 1.045 + dy, -0.5);
    };
    setHand(0, { at: [-0.3, 0.5, -0.5], curled: true }); // out of the way, not showing its palm
    poke(0);
    gestures.update();
    t = 100;
    gestures.update();
    assert.deepEqual(picks, ['left_atrium'], 'one pick while the finger stays on it');
    t = 1000;
    poke(0.3);
    gestures.update();
    t = 1100;
    poke(0);
    gestures.update();
    assert.deepEqual(picks, ['left_atrium', 'left_atrium'], 'a new touch picks again');

    // Hand 0 shows its open palm to the eyes: the menu appears above it.
    setHand(0, { at: [-0.05, 1.45, -0.4] });
    setHand(1, { at: [0.4, 0.5, -0.5], curled: true });
    gestures.update();
    assert.equal(gestures.status().menu, true);
    const menu = scene.getObjectByName('ar-hand-menu');
    // Hand 1's index presses the left-most button.
    const pressAt = menu.localToWorld(new THREE.Vector3(-0.08, 0, 0.005));
    hands[1].joints['index-finger-tip'].position.copy(pressAt);
    gestures.update();
    assert.deepEqual(actions, ['bigger']);
    gestures.update();
    assert.deepEqual(actions, ['bigger'], 'no repeat until the finger moves back');
    gestures.stop();
    assert.equal(scene.getObjectByName('ar-hand-menu'), undefined, 'removed when AR ends');
  });
});

// ---------------------------------------------------------------------------------------------
describe('controllers', () => {
  test('dead zone and thumbstick steps', () => {
    assert.equal(applyDeadzone(0.1), 0);
    assert.equal(applyDeadzone(1), 1);
    assert.ok(close(applyDeadzone(-0.575), -0.5));
    const forward = stickStep([0, 0, 0, -1], 0.5);
    assert.ok(forward.scale > 1, 'stick forward enlarges');
    const right = stickStep([0, 0, 1, 0], 0.5);
    assert.ok(right.turn < 0, 'stick right turns clockwise seen from above');
    assert.ok(
      close(stickStep([0, 0, 1, 0], 5).turn, stickStep([0, 0, 1, 0], 0.1).turn),
      'a long pause is capped',
    );
  });

  test('inputs described for the overlay', () => {
    const list = describeInputs([
      {
        handedness: 'right',
        targetRayMode: 'tracked-pointer',
        profiles: ['meta-quest-touch-plus'],
        gamepad: {},
      },
      { handedness: 'left', targetRayMode: 'tracked-pointer', profiles: [], hand: {} },
      { handedness: 'none', targetRayMode: 'screen', profiles: ['generic-touchscreen'] },
      { handedness: 'none', targetRayMode: 'transient-pointer', profiles: [] },
    ]);
    assert.deepEqual(
      list.map((i) => i.kind),
      ['controller', 'hand', 'touch', 'eyes-and-pinch'],
    );
    assert.equal(list[0].profile, 'meta-quest-touch-plus');
    assert.equal(isController({ targetRayMode: 'screen' }), false);
    assert.equal(isController({ targetRayMode: 'tracked-pointer', hand: {} }), false);
  });

  test('haptics through either API, and nothing without a gamepad', () => {
    const calls = [];
    assert.equal(
      pulse(
        { gamepad: { hapticActuators: [{ pulse: (i, ms) => calls.push(['pulse', i, ms]) }] } },
        0.5,
        40,
      ),
      true,
    );
    assert.equal(
      pulse({ gamepad: { vibrationActuator: { playEffect: (type) => calls.push([type]) } } }),
      true,
    );
    assert.equal(pulse({}), false);
    assert.deepEqual(calls, [['pulse', 0.5, 40], ['dual-rumble']]);
  });

  /** Two controller groups as Three.js gives them, and a session with their input sources. */
  function rig() {
    const rays = [new THREE.Group(), new THREE.Group()];
    const grips = [new THREE.Group(), new THREE.Group()];
    const renderer = { xr: { getController: (i) => rays[i], getControllerGrip: (i) => grips[i] } };
    const scene = new THREE.Scene();
    const organ = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2));
    organ.position.set(0, 1, -0.5);
    scene.add(organ);
    const vibrations = [];
    const gamepad = {
      axes: [0, 0, 0, 0],
      buttons: [{}, {}, {}, {}, { pressed: false }],
      hapticActuators: [{ pulse: (i) => vibrations.push(i) }],
    };
    const source = {
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      profiles: ['x'],
      gamepad,
    };
    return { rays, grips, renderer, scene, organ, gamepad, source, vibrations };
  }

  test('squeeze near the organ grabs it; it follows the grip until let go', () => {
    const r = rig();
    let t = 0;
    const held = [];
    const controllers = createControllers({
      renderer: r.renderer,
      scene: r.scene,
      getPlaced: () => r.organ,
      onGrab: (on) => held.push(on),
      now: () => t,
    });
    controllers.start({ inputSources: [r.source] });
    r.rays[0].dispatchEvent({ type: 'connected', data: r.source });
    assert.equal(controllers.controllers(), 1);
    r.grips[0].position.set(0, 1, -0.4); // 10 cm from the organ
    r.grips[0].updateMatrixWorld();
    r.rays[0].dispatchEvent({ type: 'squeezestart', data: r.source });
    assert.equal(controllers.isGrabbing(), true);
    assert.equal(r.vibrations.length, 1, 'a pulse tells the grab started');
    r.grips[0].position.set(0.5, 1.2, -0.4);
    controllers.update();
    assert.ok(
      r.organ.position.distanceTo(new THREE.Vector3(0.5, 1.2, -0.5)) < 1e-9,
      'it moves with the hand',
    );
    r.rays[0].dispatchEvent({ type: 'squeezeend', data: r.source });
    assert.equal(controllers.isGrabbing(), false);
    assert.deepEqual(held, [true, false]);

    // Far from the organ and pointing away: no grab.
    r.grips[0].position.set(3, 1, 3);
    r.rays[0].position.set(3, 1, 3);
    r.rays[0].rotation.y = Math.PI; // pointing towards +Z, away from the organ
    r.grips[0].updateMatrixWorld();
    r.rays[0].dispatchEvent({ type: 'squeezestart', data: r.source });
    assert.equal(controllers.isGrabbing(), false);
    controllers.stop();
  });

  test('the thumbstick turns and sizes the organ; the A button pins it', () => {
    const r = rig();
    let t = 0;
    const actions = [];
    const controllers = createControllers({
      renderer: r.renderer,
      scene: r.scene,
      getPlaced: () => r.organ,
      onAction: (id) => actions.push(id),
      now: () => t,
    });
    controllers.start({ inputSources: [r.source] });
    r.rays[0].dispatchEvent({ type: 'connected', data: r.source });
    controllers.update(); // the first frame only starts the clock
    r.gamepad.axes = [0, 0, 1, -1];
    t = 50;
    controllers.update();
    assert.ok(r.organ.rotation.y < 0, 'turned');
    assert.ok(r.organ.scale.x > 1, 'enlarged');
    r.gamepad.buttons[4].pressed = true;
    t = 66;
    controllers.update();
    t = 82;
    controllers.update();
    assert.deepEqual(actions, ['pin'], 'once per press');
    r.gamepad.axes = [0, 0, 0, -1];
    for (let i = 0; i < 200; i++) {
      t += 100;
      controllers.update();
    }
    assert.equal(r.organ.scale.x, 4, 'stops at the largest size');
    assert.ok(r.vibrations.length >= 1, 'with a pulse at the limit');
    controllers.dispose();
  });
});

// ---------------------------------------------------------------------------------------------
describe('session state', () => {
  test('frame rate choice: 72 Hz when offered, else the lowest from 60 Hz', () => {
    assert.equal(pickFrameRate(new Float32Array([72, 90, 120])), 72);
    assert.equal(pickFrameRate([90, 120]), 90);
    assert.equal(pickFrameRate([30, 60, 90]), 60);
    assert.equal(pickFrameRate([30]), null);
    assert.equal(pickFrameRate(undefined), null);
  });

  test('the device kind from the session attributes', () => {
    assert.equal(deviceKind({ interactionMode: 'screen-space' }), 'phone');
    assert.equal(deviceKind({ interactionMode: 'world-space' }), 'headset');
    assert.equal(
      deviceKind({ environmentBlendMode: 'additive', interactionMode: 'world-space' }),
      'glasses',
    );
    assert.equal(deviceKind(null), 'unknown');
  });

  test('the frame meter averages the last frames', () => {
    const meter = createFrameMeter(3);
    assert.equal(meter.fps(), null);
    [0, 16, 32, 48, 64].forEach((t) => meter.add(t));
    assert.equal(meter.fps(), 63);
  });

  test('visibility, frame rate and reference space resets', async () => {
    const session = new EventTarget();
    session.visibilityState = 'visible';
    session.supportedFrameRates = new Float32Array([72, 90]);
    session.interactionMode = 'world-space';
    session.environmentBlendMode = 'alpha-blend';
    session.frameRate = 90;
    const asked = [];
    session.updateTargetFrameRate = async (rate) => {
      asked.push(rate);
      session.frameRate = rate;
    };
    const space = new EventTarget();
    const visibility = [];
    let resets = 0;
    const info = createSessionInfo({
      onVisibility: (v) => visibility.push(v),
      onReset: () => resets++,
    });
    await info.start(session, space);
    assert.deepEqual(asked, [72]);
    session.visibilityState = 'visible-blurred';
    session.dispatchEvent(new Event('visibilitychange'));
    space.dispatchEvent(new Event('reset'));
    const status = info.status();
    assert.equal(status.visibility, 'visible-blurred');
    assert.equal(status.device, 'headset');
    assert.equal(status.targetRate, 72);
    assert.equal(status.frameRate, 72);
    assert.equal(status.resets, 1);
    assert.deepEqual(visibility, [false]);
    assert.equal(resets, 1);
    info.stop();
    space.dispatchEvent(new Event('reset'));
    assert.equal(resets, 1, 'no listener after stop');
  });
});
