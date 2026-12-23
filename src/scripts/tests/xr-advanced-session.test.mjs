// Track A: the deeper WebXR features working together inside the AR mode (createAR in xr.mjs),
// with a fake session and frame shaped like the WebXR Device API (see xr-advanced.test.mjs for
// each module alone). It checks the flows a user goes through: tap at the finger, place on a wall,
// pin, place on the table by itself, remember the spot and find it again in the next session,
// turn with the turntable card, place by depth without hit testing, and the live status.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { createAR, HAND_MENU } from '../render/xr.mjs';
import { createPicker } from '../render/picking.mjs';
import { AR_FEATURES } from '../render/xr-features.mjs';
import { STORAGE_KEY } from '../render/xr-anchors.mjs';

const ALL_IDS = AR_FEATURES.map((f) => f.id);
const tick = () => new Promise((r) => setTimeout(r, 0));
const silentContext = new Proxy(
  {},
  { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true },
);

/** A pose matrix at `position` whose +Y axis is `normal`. */
function poseWithNormal(position, normal = [0, 1, 0]) {
  const q = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(...normal).normalize(),
  );
  return new THREE.Matrix4().compose(new THREE.Vector3(...position), q, new THREE.Vector3(1, 1, 1))
    .elements;
}

const memoryStorage = () => {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), data };
};

/**
 * Starts an AR session where the browser grants every feature, with control over what each
 * frame contains.
 */
async function start({
  hitTest = true,
  persistent = null, // { known: string[], handles: string[] } for persistent anchors
  storage = memoryStorage(),
} = {}) {
  const anchors = [];
  const tracked = new Set();
  class Anchor {
    deleted = false;
    constructor(position) {
      this.anchorSpace = { anchor: this, position };
    }
    delete() {
      this.deleted = true;
      tracked.delete(this);
    }
    async requestPersistentHandle() {
      if (!persistent) throw new Error('not persistent');
      return persistent.handles.shift();
    }
  }
  const makeAnchor = (position) => {
    const a = new Anchor(position);
    anchors.push(a);
    tracked.add(a);
    return a;
  };

  // What the frame reports: the test changes these.
  const world = {
    viewerHit: null, // [x, y, z, normal?]
    fingerHit: null,
    planes: new Set(),
    images: [],
    depthCentre: 0,
  };
  const touch = { targetRayMode: 'screen', targetRaySpace: { ray: true } };

  class Session extends EventTarget {
    enabledFeatures = ['webgpu', ...ALL_IDS];
    depthDataFormat = 'luminance-alpha';
    renderState = { layers: [] };
    inputSources = [];
    interactionMode = 'screen-space';
    environmentBlendMode = 'alpha-blend';
    visibilityState = 'visible';
    async requestReferenceSpace() {
      return { viewer: true };
    }
    async requestHitTestSource(options) {
      if (!hitTest) throw new Error('no hit test');
      return { id: options.space.viewer ? 'viewer' : 'pointer', cancel() {} };
    }
    async requestHitTestSourceForTransientInput() {
      if (!hitTest) throw new Error('no hit test');
      return { id: 'transient', cancel() {} };
    }
    async requestLightProbe() {
      return {};
    }
    async end() {
      this.dispatchEvent(new Event('end'));
    }
  }
  if (persistent) {
    Session.prototype.persistentAnchors = persistent.known;
    Session.prototype.restorePersistentAnchor = async (uuid) =>
      persistent.known.includes(uuid) ? makeAnchor({ x: -0.5, y: 0.72, z: -1.5 }) : null;
    Session.prototype.deletePersistentAnchor = async () => {};
  }

  const hitResult = (spec) => {
    if (!spec) return [];
    const [x, y, z, normal] = spec;
    const matrix = poseWithNormal([x, y, z], normal);
    return [
      {
        getPose: () => ({ transform: { matrix } }),
        createAnchor: async () => makeAnchor({ x, y, z }),
      },
    ];
  };
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  const frame = {
    trackedAnchors: tracked,
    detectedPlanes: world.planes,
    detectedMeshes: new Set(),
    createAnchor: async (pose) => makeAnchor(pose.position),
    getHitTestResults: (source) => (source.id === 'viewer' ? hitResult(world.viewerHit) : []),
    getHitTestResultsForTransientInput: () =>
      world.fingerHit ? [{ inputSource: touch, results: hitResult(world.fingerHit) }] : [],
    getPose(space) {
      if (space.anchor) return { transform: { position: space.position, matrix: [] } };
      if (space.plane) {
        return {
          transform: { matrix: new THREE.Matrix4().makeTranslation(...space.plane).elements },
        };
      }
      if (space.image) {
        return { transform: { matrix: new THREE.Matrix4().makeRotationY(space.yaw()).elements } };
      }
      return { transform: { matrix: new THREE.Matrix4().makeTranslation(0, 1.5, 0).elements } };
    },
    getLightEstimate: () => ({
      sphericalHarmonicsCoefficients: new Float32Array([2, 2, 2, ...new Array(24).fill(0)]),
      primaryLightIntensity: { x: 1, y: 0.9, z: 0.8 },
      primaryLightDirection: { x: 0.3, y: 0.9, z: 0.1 },
    }),
    getViewerPose: () => ({
      views: [
        {
          projectionMatrix: camera.projectionMatrix.elements,
          transform: { matrix: new THREE.Matrix4().makeTranslation(0, 1.5, 0).elements },
        },
      ],
    }),
    getDepthInformation: () =>
      world.depthCentre
        ? {
            data: new Uint16Array(4).buffer,
            width: 2,
            height: 2,
            rawValueToMeters: 0.001,
            normDepthBufferFromNormView: { matrix: new THREE.Matrix4().elements },
            getDepthInMeters: () => world.depthCentre,
          }
        : null,
    getImageTrackingResults: () => world.images,
  };

  let session;
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: { xr: { requestSession: async () => (session = new Session()) } },
    configurable: true,
    writable: true,
  });
  globalThis.XRRigidTransform = class {
    constructor(position, orientation) {
      Object.assign(this, { position, orientation });
    }
  };
  const warn = console.warn;
  console.warn = () => {};

  const heart = new THREE.Group();
  heart.name = 'heart';
  const lv = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.08, 0.05),
    new THREE.MeshStandardMaterial(),
  );
  lv.name = 'left_ventricle';
  heart.add(lv);
  const scene = new THREE.Scene();
  scene.add(heart);
  const xrCamera = new THREE.PerspectiveCamera();
  xrCamera.matrixWorld.makeTranslation(0, 1.5, 0);
  const renderer = {
    xr: {
      setReferenceSpaceType() {},
      async setSession() {},
      getCamera: () => xrCamera,
      getReferenceSpace: () => ({}),
    },
  };
  const picker = createPicker({
    camera: new THREE.PerspectiveCamera(),
    domElement: { addEventListener() {}, removeEventListener() {} },
    root: heart,
    onChange: () => ar.selectionChanged(),
  });
  const ar = createAR({
    renderer,
    scene,
    camera: new THREE.PerspectiveCamera(),
    model: heart,
    picker,
    onChange() {},
    markerImages: async () => [
      { image: {}, widthInMeters: 0.15 },
      { image: {}, widthInMeters: 0.15 },
    ],
    labelText: () => 'Heart',
    makeLabelCanvas: () => ({ width: 1024, height: 192, getContext: () => silentContext }),
    makeMenuCanvas: () => null,
    storage,
  });
  await ar.enter({});
  await tick();

  return {
    ar,
    session,
    frame,
    scene,
    world,
    anchors,
    storage,
    heart,
    /** A tap: from the finger on a phone screen when `finger`, else without an input source. */
    async tap({ finger = false } = {}) {
      session.dispatchEvent(
        Object.assign(new Event('select'), finger ? { frame, inputSource: touch } : { frame }),
      );
      await tick();
    },
    async restore() {
      await session?.end();
      console.warn = warn;
      delete globalThis.XRRigidTransform;
      if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
      else delete globalThis.navigator;
    },
  };
}

describe('AR with the deeper WebXR features', () => {
  test('a tap puts the organ under the finger, anchored on that hit result', async () => {
    const s = await start();
    try {
      s.world.viewerHit = [0, 0.7, -1]; // the reticle in the middle
      s.world.fingerHit = [0.4, 0.7, -1.2]; // the finger elsewhere on the table
      s.ar.update(s.frame);
      await s.tap({ finger: true });
      const organ = s.ar.placedObject();
      assert.deepEqual(
        organ.position.toArray().map((v) => +v.toFixed(6)),
        [0.4, 0.7, -1.2],
        'at the finger, not at the reticle',
      );
      assert.equal(s.anchors.length, 1);
      assert.deepEqual(s.anchors[0].anchorSpace.position, { x: 0.4, y: 0.7, z: -1.2 });
      s.ar.update(s.frame);
      const live = s.ar.status().live;
      assert.equal(live.hitTest.atFinger, true);
      assert.equal(live.hitTest.surface, 'floor');
      assert.equal(live.shadow, true, 'standing on the table: it has a shadow');
    } finally {
      await s.restore();
    }
  });

  test('aimed at a wall, the organ floats in front of it, facing out of the wall', async () => {
    const s = await start();
    try {
      s.world.viewerHit = [0, 1.4, -2, [0, 0, 1]];
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.hitTest.surface, 'wall');
      await s.tap();
      const organ = s.ar.placedObject();
      assert.ok(organ.position.z > -2, 'in front of the wall');
      assert.ok(Math.abs(organ.rotation.y) < 1e-9, 'facing +Z, out of the wall');
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.shadow, false, 'no shadow in the air');
    } finally {
      await s.restore();
    }
  });

  test('pinning leaves the organ on its anchor and the next tap places another', async () => {
    const s = await start();
    try {
      s.world.viewerHit = [0, 0.7, -1];
      s.ar.update(s.frame);
      await s.tap();
      const first = s.ar.placedObject();
      assert.equal(s.ar.pin(), true);
      assert.equal(s.ar.placedObject(), null);
      assert.equal(first.parent, s.scene, 'still in the room');
      s.world.viewerHit = [1, 0.7, -1];
      s.ar.update(s.frame);
      await s.tap();
      assert.notEqual(s.ar.placedObject(), first);
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.anchors.pins, 1);
      assert.equal(s.anchors[0].deleted, false, 'the pin keeps its anchor');
      s.ar.clearPins();
      assert.equal(first.parent, null);
      assert.equal(s.anchors[0].deleted, true);
      assert.equal(s.ar.pin(), true);
      assert.equal(s.ar.pin(), false, 'nothing placed any more');
    } finally {
      await s.restore();
    }
  });

  test('"Place on the table" finds the table among the detected planes', async () => {
    const s = await start();
    try {
      const square = (h) => [
        { x: -h, z: -h },
        { x: h, z: -h },
        { x: h, z: h },
        { x: -h, z: h },
      ];
      assert.equal(s.ar.autoPlace(), false, 'no plane yet');
      s.world.planes.add({
        planeSpace: { plane: [0, 0, -1] },
        polygon: square(2),
        lastChangedTime: 1,
      });
      s.world.planes.add({
        planeSpace: { plane: [0.5, 0.74, -1.2] },
        polygon: square(0.4),
        lastChangedTime: 1,
      });
      s.ar.update(s.frame);
      assert.equal(s.ar.autoPlace(), true);
      const organ = s.ar.placedObject();
      assert.ok(
        organ.position.distanceTo(new THREE.Vector3(0.5, 0.74, -1.2)) < 1e-9,
        'on the table',
      );
      s.ar.update(s.frame); // the next frame anchors it
      await tick();
      assert.equal(s.anchors.length, 1);
      const live = s.ar.status().live;
      assert.equal(live.room.tables, 1);
      assert.ok(live.room.floorArea > 15);
    } finally {
      await s.restore();
    }
  });

  test('a remembered spot comes back in the next session, on its persistent anchor', async () => {
    const storage = memoryStorage();
    const persistent = { known: [], handles: ['spot-1'] };
    const s = await start({ storage, persistent });
    try {
      assert.equal(await s.ar.rememberSpot(), 'nothing-placed');
      s.world.viewerHit = [0, 0.7, -1];
      s.ar.update(s.frame);
      await s.tap();
      s.ar.placedObject().rotation.y = 0.9;
      assert.equal(await s.ar.rememberSpot(), 'saved');
      assert.match(storage.getItem(STORAGE_KEY), /spot-1/);
    } finally {
      await s.restore();
    }

    // Next session in the same room: the browser knows spot-1.
    persistent.known.push('spot-1');
    const again = await start({ storage, persistent });
    try {
      await tick();
      const organ = again.ar.placedObject();
      assert.ok(organ, 'the organ is back before any tap');
      assert.ok(Math.abs(organ.rotation.y - 0.9) < 1e-9, 'turned as it was');
      again.ar.update(again.frame);
      assert.deepEqual(organ.position.toArray(), [-0.5, 0.72, -1.5], 'on the restored anchor');
      assert.equal(again.ar.status().live.anchors.restored, 1);
      await again.ar.forgetSpots();
      assert.equal(again.ar.status().live.anchors.saved, 0);
    } finally {
      await again.restore();
    }
  });

  test('without anchors that persist, the spot is not remembered and the user is told why', async () => {
    const s = await start();
    try {
      s.world.viewerHit = [0, 0.7, -1];
      s.ar.update(s.frame);
      await s.tap();
      assert.equal(await s.ar.rememberSpot(), 'unsupported');
    } finally {
      await s.restore();
    }
  });

  test('turning the turntable card turns the placed organ', async () => {
    const s = await start();
    try {
      s.world.viewerHit = [0, 0.7, -1];
      s.ar.update(s.frame);
      await s.tap();
      const organ = s.ar.placedObject();
      const before = organ.rotation.y;
      let yaw = 0;
      s.world.images.push({
        index: 1,
        trackingState: 'tracked',
        imageSpace: { image: true, yaw: () => yaw },
      });
      s.ar.update(s.frame);
      yaw = 0.8;
      for (let i = 0; i < 20; i++) s.ar.update(s.frame);
      assert.ok(Math.abs(organ.rotation.y - before - 0.8) < 0.05, 'turned with the card');
      assert.equal(s.ar.status().live.cards.turntable, 'tracked');
    } finally {
      await s.restore();
    }
  });

  test('without hit testing, a tap places the organ where the depth image says', async () => {
    const s = await start({ hitTest: false });
    try {
      s.world.depthCentre = 1.2;
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.depth.distance, 1.2);
      await s.tap();
      const organ = s.ar.placedObject();
      assert.ok(organ.position.distanceTo(new THREE.Vector3(0, 1.5, -1.2)) < 1e-6);
    } finally {
      await s.restore();
    }
  });

  test('the live status reports every deeper feature, and the session cleans up', async () => {
    const s = await start();
    let live;
    try {
      s.ar.update(s.frame);
      live = s.ar.status().live;
      assert.equal(live.light.level, 'bright');
      assert.ok(live.light.kelvin > 4000);
      assert.equal(live.session.device, 'phone');
      assert.equal(live.session.visibility, 'visible');
      assert.deepEqual(live.cards, {
        stand: 'searching',
        turntable: 'searching',
        printScale: null,
        turned: 0,
      });
      assert.equal(live.controllers, 0, 'no controllers on a phone');
      assert.equal(typeof live.gestures.twoHanded, 'boolean');
      assert.equal(live.roomMesh.occluding, false);
      assert.equal(HAND_MENU.length, 4);
    } finally {
      await s.restore();
    }
    assert.equal(s.scene.getObjectByName('ar-contact-shadow'), undefined, 'removed after AR');
    assert.equal(s.scene.getObjectByName('ar-room-occluders'), undefined);
  });
});
