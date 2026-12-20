// Track A: tests for the WebXR features of the AR mode. No browser here has WebXR, so the session,
// the frames and the browser objects (planes, anchors, light estimates, depth images, tracked
// images) are fakes shaped like the WebXR Device API. These tests check our side: what is asked
// for, the fallbacks, and what each module does with what the browser gives. They do not prove
// that a real phone gives these objects the same way: that needs the real-device test.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
  AR_FEATURES,
  buildSessionInits,
  featureReport,
  mayUse,
  requestARSession,
} from '../render/xr-features.mjs';
import { depthToMetres } from '../render/xr-depth.mjs';
import { applyLightEstimate } from '../render/xr-lighting.mjs';
import { planeGeometry, scanGeometry } from '../render/xr-environment.mjs';
import { canGrab, pinchPoint } from '../render/xr-hands.mjs';
import { drawMarker, MARKER_PIXELS } from '../render/xr-marker.mjs';
import { facingQuaternion } from '../render/xr-label.mjs';
import {
  createDepthOcclusionMaterial,
  createDepthUniforms,
  createPlaneGridMaterial,
  createScanMeshMaterial,
} from '../render/shaders.mjs';
import { createAR, structureOnRay } from '../render/xr.mjs';
import { createPicker } from '../render/picking.mjs';

const ALL_IDS = AR_FEATURES.map((f) => f.id);

/** A 2D context that records the text drawn and does nothing else. */
const drawnText = [];
const fakeContext = new Proxy(
  {},
  {
    get: (_, key) => {
      if (key === 'measureText') return () => ({ width: 100 });
      if (key === 'fillText') return (text) => drawnText.push(text);
      return () => {};
    },
    set: () => true,
  },
);

describe('AR session request', () => {
  test('asks for every feature, with WebGPU as the only required one', () => {
    const overlay = {};
    const images = [{ image: {}, widthInMeters: 0.15 }];
    const [full] = buildSessionInits({ overlay, trackedImages: images });
    assert.deepEqual(full.requiredFeatures, ['webgpu']);
    assert.deepEqual(full.optionalFeatures, ALL_IDS);
    assert.equal(full.domOverlay.root, overlay);
    assert.deepEqual(full.depthSensing.usagePreference, ['cpu-optimized']);
    assert.equal(full.trackedImages, images);
  });

  test('without an overlay or a marker image, those two features are not asked for', () => {
    const [full] = buildSessionInits({});
    assert.ok(!full.optionalFeatures.includes('dom-overlay'));
    assert.ok(!full.optionalFeatures.includes('image-tracking'));
    assert.equal(full.domOverlay, undefined);
    assert.equal(full.trackedImages, undefined);
  });

  test('the fallbacks ask for less each time, and the last one for the basics only', () => {
    const inits = buildSessionInits({ overlay: {}, trackedImages: [{}] });
    assert.equal(inits.length, 3);
    assert.ok(!inits[1].optionalFeatures.includes('depth-sensing'));
    assert.equal(inits[1].depthSensing, undefined);
    assert.ok(inits[1].optionalFeatures.includes('anchors'));
    assert.deepEqual(inits[2].optionalFeatures, ['hit-test', 'dom-overlay']);
  });

  test('a refused request is retried with fewer features; a missing user gesture is not', async () => {
    const asked = [];
    const xr = {
      async requestSession(mode, init) {
        asked.push(init.optionalFeatures.length);
        if (asked.length === 1) throw Object.assign(new Error('no'), { name: 'NotSupportedError' });
        return { mode };
      },
    };
    const inits = buildSessionInits({ overlay: {} });
    const { session, init } = await requestARSession(xr, inits);
    assert.equal(session.mode, 'immersive-ar');
    assert.equal(init, inits[1]);
    assert.equal(asked.length, 2);

    let calls = 0;
    const strict = {
      async requestSession() {
        calls++;
        throw Object.assign(new Error('no gesture'), { name: 'SecurityError' });
      },
    };
    await assert.rejects(requestARSession(strict, inits), { name: 'SecurityError' });
    assert.equal(calls, 1);
  });

  test('the report says what was asked for and what was granted', () => {
    const report = featureReport({ enabledFeatures: ['webgpu', 'hit-test', 'anchors'] }, [
      'hit-test',
      'anchors',
      'depth-sensing',
    ]);
    const byId = Object.fromEntries(report.map((f) => [f.id, f]));
    assert.equal(report.length, AR_FEATURES.length);
    assert.deepEqual([byId.anchors.requested, byId.anchors.enabled], [true, true]);
    assert.deepEqual(
      [byId['depth-sensing'].requested, byId['depth-sensing'].enabled],
      [true, false],
    );
    assert.equal(byId['mesh-detection'].requested, false);
    assert.equal(mayUse(report, 'anchors'), true);
    assert.equal(mayUse(report, 'depth-sensing'), false, 'asked for but refused');
    assert.equal(mayUse(report, 'mesh-detection'), false, 'not asked for');

    // A browser without enabledFeatures: unknown, so the modules may try.
    const unknown = featureReport({}, ['anchors']);
    assert.equal(unknown.find((f) => f.id === 'anchors').enabled, null);
    assert.equal(mayUse(unknown, 'anchors'), true);
  });
});

describe('AR feature helpers', () => {
  test('depth images become metres, from 16-bit and from float data', () => {
    const u16 = new Uint16Array([0, 1000, 2500, 65535]);
    const metres = depthToMetres(
      { data: u16.buffer, width: 2, height: 2, rawValueToMeters: 0.001 },
      'luminance-alpha',
    );
    assert.deepEqual(
      Array.from(metres, (m) => +m.toFixed(3)),
      [0, 1, 2.5, 65.535],
    );
    const f32 = new Float32Array([0.5, 1.5]);
    const out = new Float32Array(2);
    const same = depthToMetres(
      { data: f32.buffer, width: 2, height: 1, rawValueToMeters: 2 },
      'float32',
      out,
    );
    assert.equal(same, out, 'the output array is reused');
    assert.deepEqual(Array.from(out), [1, 3]);
  });

  test('a light estimate sets the probe and the main light (colour, strength, direction)', () => {
    const probe = new THREE.LightProbe();
    const sun = new THREE.DirectionalLight();
    const sh = Array.from({ length: 27 }, (_, i) => i / 100);
    applyLightEstimate(
      {
        sphericalHarmonicsCoefficients: new Float32Array(sh),
        primaryLightIntensity: { x: 2, y: 1, z: 0.5 },
        primaryLightDirection: { x: 0, y: 1, z: 0 },
      },
      probe,
      sun,
    );
    assert.ok(Math.abs(probe.sh.coefficients[8].z - 0.26) < 1e-6);
    assert.equal(sun.intensity, 2);
    assert.deepEqual([sun.color.r, sun.color.g, sun.color.b], [1, 0.5, 0.25]);
    assert.deepEqual(sun.position.toArray(), [0, 1, 0]);
  });

  test('a detected plane outline becomes a flat surface in the same place (XZ, metres)', () => {
    const geometry = planeGeometry([
      { x: -0.5, z: -0.25 },
      { x: 0.5, z: -0.25 },
      { x: 0.5, z: 0.25 },
      { x: -0.5, z: 0.25 },
    ]);
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    assert.deepEqual([min.x, max.x], [-0.5, 0.5]);
    assert.ok(Math.abs(min.y) < 1e-9 && Math.abs(max.y) < 1e-9, 'flat');
    assert.ok(Math.abs(min.z + 0.25) < 1e-9 && Math.abs(max.z - 0.25) < 1e-9);
  });

  test('a detected mesh keeps its vertices and triangles', () => {
    const geometry = scanGeometry(
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      new Uint32Array([0, 1, 2]),
    );
    assert.equal(geometry.attributes.position.count, 3);
    assert.deepEqual(Array.from(geometry.index.array), [0, 1, 2]);
  });

  test('a pinch is between thumb and index, and grabs only near the organ', () => {
    const joint = (x, y, z) =>
      Object.assign(new THREE.Object3D(), {}).translateX(x).translateY(y).translateZ(z);
    const hand = { joints: { 'index-finger-tip': joint(0.02, 1, 0), 'thumb-tip': joint(0, 1, 0) } };
    assert.deepEqual(pinchPoint(hand).toArray(), [0.01, 1, 0]);
    assert.equal(pinchPoint({ joints: {} }), null);
    const organ = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2));
    organ.position.set(0, 1, 0);
    organ.updateMatrixWorld();
    assert.equal(canGrab(new THREE.Vector3(0.1, 1, 0), organ), true);
    assert.equal(canGrab(new THREE.Vector3(2, 1, 0), organ), false);
  });

  test('the label turns to face the viewer', () => {
    const q = facingQuaternion({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    assert.deepEqual([q.y, q.w], [0, 1], 'viewer in front (+Z): no turn');
    const side = facingQuaternion({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    const turned = new THREE.Vector3(0, 0, 1).applyQuaternion(
      new THREE.Quaternion(side.x, side.y, side.z, side.w),
    );
    assert.ok(
      turned.distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-9,
      'the quad front points at the viewer',
    );
  });

  test('the marker is the same image every time', () => {
    const calls = [];
    const ctx = new Proxy(
      {},
      {
        get: (_, key) =>
          key in ctx_state ? ctx_state[key] : (...args) => calls.push([key, ...args]),
        set: (_, key, value) => ((ctx_state[key] = value), calls.push(['set', key, value]), true),
      },
    );
    const ctx_state = {};
    drawMarker(ctx, MARKER_PIXELS);
    const first = JSON.stringify(calls);
    calls.length = 0;
    drawMarker(ctx, MARKER_PIXELS);
    assert.equal(JSON.stringify(calls), first);
    assert.ok(calls.length > 50, 'plenty of shapes for the tracker');
  });
});

describe('AR shaders', () => {
  test('the occlusion pass writes depth only (colour in the debug view) and covers the view', () => {
    const uniforms = createDepthUniforms(new THREE.DataTexture(new Float32Array(1), 1, 1));
    const material = createDepthOcclusionMaterial(uniforms);
    assert.ok(material.depthNode, 'it writes its own depth');
    assert.ok(material.vertexNode, 'it is drawn straight in clip space');
    assert.ok(material.userData.depthMap, 'its depth texture can be swapped');
    assert.equal(material.depthWrite, true);
  });

  test('plane grid and scan wireframe are see-through and do not hide the organ', () => {
    const grid = createPlaneGridMaterial();
    assert.equal(grid.transparent, true);
    assert.equal(grid.depthWrite, false);
    const scan = createScanMeshMaterial();
    assert.equal(scan.wireframe, true);
    assert.equal(scan.depthWrite, false);
  });
});

describe('AR tap ray', () => {
  test('finds the nearest shown structure on the ray, never a hidden one', () => {
    const box = (name, z) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial());
      m.name = name;
      m.position.z = z;
      return m;
    };
    const organ = new THREE.Group();
    const front = box('front', -1);
    organ.add(front, box('back', -2));
    const ray = (x) => ({
      transform: { matrix: new THREE.Matrix4().makeTranslation(x, 0, 0).toArray() },
    });
    assert.equal(structureOnRay(ray(0), organ), 'front', 'the nearest along -Z');
    front.visible = false; // its layer is switched off
    assert.equal(structureOnRay(ray(0), organ), 'back');
    assert.equal(structureOnRay(ray(5), organ), null, 'a ray that misses');
    assert.equal(structureOnRay(null, organ), null, 'no pose this frame');
  });
});

describe('AR session with every feature', () => {
  /** A fake WebXR session and frame that grant everything. */
  async function start({ enabled = ['webgpu', ...ALL_IDS] } = {}) {
    const anchors = [];
    const anchorPose = { x: 0.3, y: 0.7, z: -1 };
    class Anchor {
      anchorSpace = { anchor: true };
      deleted = false;
      delete() {
        this.deleted = true;
      }
    }
    class Session extends EventTarget {
      enabledFeatures = enabled;
      depthDataFormat = 'luminance-alpha';
      renderState = { layers: [] };
      async requestReferenceSpace() {
        return {};
      }
      async requestHitTestSource() {
        throw new Error('no hit test');
      }
      async requestLightProbe() {
        return { probe: true };
      }
      async end() {
        this.dispatchEvent(new Event('end'));
      }
    }
    const tracked = new Set();
    const planes = new Set();
    let imageResults = [];
    const frame = {
      trackedAnchors: tracked,
      detectedPlanes: planes,
      detectedMeshes: new Set(),
      createAnchor: async () => {
        const a = new Anchor();
        anchors.push(a);
        tracked.add(a);
        return a;
      },
      getPose(space) {
        if (space.anchor)
          return { transform: { position: anchorPose, matrix: new THREE.Matrix4().toArray() } };
        if (space.image) return { transform: { position: { x: 1, y: 0.8, z: -0.5 } } };
        // A tap's input ray: from `space.from`, straight ahead (-Z).
        if (space.from) {
          const [x, y, z] = space.from;
          return { transform: { matrix: new THREE.Matrix4().makeTranslation(x, y, z).toArray() } };
        }
        return {
          transform: { matrix: new THREE.Matrix4().makeTranslation(0, 0.75, -1).toArray() },
        };
      },
      getLightEstimate: () => ({
        sphericalHarmonicsCoefficients: new Float32Array(27),
        primaryLightIntensity: { x: 1, y: 1, z: 1 },
        primaryLightDirection: { x: 0, y: 1, z: 0 },
      }),
      getViewerPose: () => ({ views: [{}] }),
      getDepthInformation: () => ({
        data: new Uint16Array([1000, 2000, 3000, 4000]).buffer,
        width: 2,
        height: 2,
        rawValueToMeters: 0.001,
        normDepthBufferFromNormView: { matrix: new THREE.Matrix4().toArray() },
      }),
      getImageTrackingResults: () => imageResults,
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
    const appLight = new THREE.DirectionalLight(0xffffff, 2);
    scene.add(heart, appLight);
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
      onChange: () => ar.selectionChanged(), // as the viewer does (index.mjs)
    });
    const ar = createAR({
      renderer,
      scene,
      camera: new THREE.PerspectiveCamera(),
      model: heart,
      picker,
      onChange() {},
      markerImages: async () => [{ image: {}, widthInMeters: 0.15 }],
      labelText: () => 'Left ventricle',
      makeLabelCanvas: () => ({ width: 1024, height: 192, getContext: () => fakeContext }),
    });
    await ar.enter({});
    const restore = async () => {
      await session?.end();
      console.warn = warn;
      delete globalThis.XRRigidTransform;
      if (navigatorBefore) Object.defineProperty(globalThis, 'navigator', navigatorBefore);
      else delete globalThis.navigator;
    };
    return {
      ar,
      session,
      frame,
      scene,
      appLight,
      anchors,
      anchorPose,
      planes,
      setImages: (r) => (imageResults = r),
      picker,
      select: () => session.dispatchEvent(Object.assign(new Event('select'), { frame })),
      // A screen tap whose ray starts at `from` and goes straight ahead.
      tap: (from) =>
        session.dispatchEvent(
          Object.assign(new Event('select'), {
            frame,
            inputSource: { targetRayMode: 'screen', targetRaySpace: { from } },
          }),
        ),
      restore,
    };
  }

  const tick = () => new Promise((r) => setTimeout(r, 0));

  test('a tap anchors the organ, and the organ follows its anchor', async () => {
    const s = await start();
    try {
      s.select();
      await tick();
      assert.equal(s.anchors.length, 1);
      s.ar.update(s.frame);
      assert.deepEqual(s.ar.placedObject().position.toArray(), [0.3, 0.7, -1]);
      assert.equal(s.ar.status().live.anchored, true);
      s.select(); // moving it replaces the anchor
      await tick();
      assert.equal(s.anchors[0].deleted, true);
      assert.equal(s.anchors.length, 2);
    } finally {
      await s.restore();
    }
    assert.equal(s.anchors[1].deleted, true, 'the anchor is released when the session ends');
  });

  test('a tap on the placed organ selects the part under the finger and leaves the organ in place', async () => {
    const s = await start();
    try {
      s.select(); // place the whole heart
      await tick();
      s.ar.update(s.frame); // on its anchor: 0.3, 0.7, -1, about 0.4 m high
      const organ = s.ar.placedObject();
      const where = organ.position.toArray();
      const copyOf = (name) => organ.getObjectByName(name);

      s.tap([0.3, 0.9, 0]); // a ray straight at the middle of the organ
      await tick();
      assert.equal(s.picker.selected()?.name, 'left_ventricle', 'the tapped part is selected');
      assert.equal(s.ar.placedObject(), organ, 'the same copy stays in the room');
      assert.deepEqual(organ.position.toArray(), where, 'and does not move');
      assert.equal(s.anchors.length, 1, 'no new anchor');
      const material = copyOf('left_ventricle').material;
      assert.equal(material.emissive.getHex(), 0xffb703, 'the part lights up on the copy');

      s.picker.selectById(null); // the card's Close button
      assert.equal(material.emissive.getHex(), 0x000000, 'the light goes off');
      assert.equal(s.ar.placedObject(), organ);

      s.tap([3, 0.9, 0]); // a ray that misses the organ: the tap moves it, as before
      await tick();
      assert.equal(s.picker.selected(), null);
      assert.equal(s.anchors.length, 2, 'moved and anchored again');
    } finally {
      await s.restore();
    }
  });

  test('the room light replaces the app lights during AR, and they come back after', async () => {
    const s = await start();
    try {
      s.ar.update(s.frame);
      assert.equal(s.appLight.intensity, 0);
      assert.ok(s.scene.getObjectByName('ar-light-probe'));
      assert.equal(s.ar.status().live.lightEstimate, true);
    } finally {
      await s.restore();
    }
    assert.equal(s.appLight.intensity, 2);
    assert.equal(s.scene.getObjectByName('ar-light-probe'), undefined);
  });

  test('depth images switch the occlusion pass on', async () => {
    const s = await start();
    try {
      assert.equal(s.ar.status().live.depthOcclusion, false);
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.depthOcclusion, true);
      assert.ok(s.scene.getObjectByName('ar-depth-occlusion').visible);
    } finally {
      await s.restore();
    }
  });

  test('detected planes appear, follow the browser set, and are removed after', async () => {
    const s = await start();
    try {
      const plane = {
        planeSpace: {},
        lastChangedTime: 1,
        polygon: [
          { x: 0, z: 0 },
          { x: 1, z: 0 },
          { x: 1, z: 1 },
        ],
      };
      s.planes.add(plane);
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.planes, 1);
      s.planes.delete(plane);
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.planes, 0);
    } finally {
      await s.restore();
    }
  });

  test('the organ stands on the marker card while it is seen; a tap takes it off', async () => {
    const s = await start();
    try {
      s.setImages([{ index: 0, trackingState: 'tracked', imageSpace: { image: true } }]);
      s.ar.update(s.frame);
      assert.deepEqual(s.ar.placedObject().position.toArray(), [1, 0.8, -0.5]);
      assert.equal(s.ar.status().live.marker, 'tracked');
      s.setImages([]); // the card leaves the view: the organ is anchored where it was
      s.ar.update(s.frame);
      await tick();
      assert.equal(s.anchors.length, 1);
      s.setImages([{ index: 0, trackingState: 'tracked', imageSpace: { image: true } }]);
      s.ar.update(s.frame); // seen again: back on the card, the anchor is dropped
      assert.deepEqual(s.ar.placedObject().position.toArray(), [1, 0.8, -0.5]);
      assert.equal(s.anchors[0].deleted, true);
      s.select(); // placed somewhere else by the user
      await tick();
      s.ar.update(s.frame);
      assert.deepEqual(
        s.ar.placedObject().position.toArray(),
        [0.3, 0.7, -1],
        'on its anchor, not the card',
      );
    } finally {
      await s.restore();
    }
  });

  test('without a WebGPU quad layer, the name is shown on a panel above the organ', async () => {
    const s = await start(); // 'layers' granted, but this renderer has no XRGPUBinding
    try {
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.label, 'off', 'nothing placed yet: no label');
      s.select();
      await tick();
      s.ar.update(s.frame);
      assert.equal(s.ar.status().live.label, 'in-scene');
      const panel = s.scene.getObjectByName('ar-label');
      const organTop = new THREE.Box3().setFromObject(s.ar.placedObject()).max.y;
      assert.equal(panel.visible, true);
      assert.ok(panel.position.y > organTop, 'above the organ');
      assert.equal(drawnText.at(-1), 'Left ventricle');
    } finally {
      await s.restore();
    }
    assert.equal(s.scene.getObjectByName('ar-label'), undefined, 'removed when AR ends');
  });

  test('refused features stay off and the session still works', async () => {
    const s = await start({ enabled: ['webgpu', 'hit-test'] });
    try {
      s.select();
      await tick();
      s.ar.update(s.frame);
      const { live, features } = s.ar.status();
      assert.equal(s.anchors.length, 0, 'no anchor without the anchors feature');
      assert.equal(live.depthOcclusion, false);
      assert.equal(features.find((f) => f.id === 'anchors').enabled, false);
      assert.ok(s.ar.placedObject(), 'the organ is still placed');
    } finally {
      await s.restore();
    }
  });
});
