// Track A: WebXR hand tracking (headsets: Quest, Android XR, Vision Pro; phones have none).
// Three.js reads the 25 joints of each hand every frame (renderer.xr.getHand) and reports pinches.
// Here: a small sphere on each joint, and a pinch near the placed organ grabs it and moves it.
import * as THREE from 'three/webgpu';

const JOINT_RADIUS_M = 0.008;
const JOINTS_PER_HAND = 25;
const GRAB_REACH_M = 0.15; // a pinch this close to the organ (beyond its size) grabs it

/**
 * The point between the thumb tip and the index tip, where a pinch happens.
 * @param {{ joints: Record<string, THREE.Object3D> }} hand
 * @returns {THREE.Vector3 | null}
 */
export function pinchPoint(hand) {
  const index = hand.joints?.['index-finger-tip'];
  const thumb = hand.joints?.['thumb-tip'];
  if (!index || !thumb) return null;
  return index.position.clone().add(thumb.position).multiplyScalar(0.5);
}

/**
 * Whether a pinch at `point` grabs `object`: within the object's bounding sphere plus a margin.
 * @param {THREE.Vector3} point
 * @param {THREE.Object3D} object
 */
export function canGrab(point, object) {
  const sphere = new THREE.Box3().setFromObject(object).getBoundingSphere(new THREE.Sphere());
  return point.distanceTo(sphere.center) <= sphere.radius + GRAB_REACH_M;
}

/**
 * @param {object} options
 * @param {{ xr: { getHand?: (i: number) => THREE.Group } }} options.renderer
 * @param {THREE.Scene} options.scene
 * @param {() => THREE.Object3D | null} options.getPlaced the placed organ
 * @param {(grabbing: boolean) => void} [options.onGrab] when a grab starts or ends
 * @param {() => boolean} [options.paused] true while another gesture moves the organ (the
 * two-hand pinch of xr-hand-gestures.mjs): the grab then holds still
 */
export function createHands({
  renderer,
  scene,
  getPlaced,
  onGrab = () => {},
  paused = () => false,
}) {
  const available = typeof renderer.xr?.getHand === 'function';
  const hands = available ? [0, 1].map((i) => renderer.xr.getHand(i)) : [];
  const material = new THREE.MeshBasicMaterial({ color: 0x9fd8ff });
  const geometry = new THREE.SphereGeometry(JOINT_RADIUS_M, 8, 6);
  const dots = hands.map(() => {
    const mesh = new THREE.InstancedMesh(geometry, material, JOINTS_PER_HAND);
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  });
  let grab = null; // { hand, offset }
  let started = false;
  const matrix = new THREE.Matrix4();

  const listeners = hands.map((hand) => ({
    pinchstart: () => {
      const placed = getPlaced();
      const point = pinchPoint(hand);
      if (!placed || !point || grab || !canGrab(point, placed)) return;
      grab = { hand, offset: placed.position.clone().sub(point) };
      onGrab(true);
    },
    pinchend: () => {
      if (grab?.hand !== hand) return;
      grab = null;
      onGrab(false);
    },
  }));

  return {
    available,
    start() {
      if (!available || started) return;
      started = true;
      hands.forEach((hand, i) => {
        scene.add(hand, dots[i]);
        for (const [type, fn] of Object.entries(listeners[i])) hand.addEventListener(type, fn);
      });
    },
    /** Call once per XR frame, after Three.js has updated the joints. */
    update() {
      if (!started) return;
      hands.forEach((hand, i) => {
        const joints = Object.values(hand.joints ?? {}).filter((j) => j.visible !== false);
        dots[i].count = Math.min(joints.length, JOINTS_PER_HAND);
        for (let j = 0; j < dots[i].count; j++) {
          dots[i].setMatrixAt(j, matrix.makeTranslation(joints[j].position));
        }
        dots[i].instanceMatrix.needsUpdate = true;
      });
      const placed = getPlaced();
      const point = grab && pinchPoint(grab.hand);
      if (placed && point && !paused()) placed.position.copy(point).add(grab.offset);
    },
    /**
     * After another gesture moved the organ during a grab: the grabbing hand holds it from where
     * it is now, so it does not jump back.
     */
    rebase() {
      const placed = getPlaced();
      const point = grab && pinchPoint(grab.hand);
      if (placed && point) grab.offset = placed.position.clone().sub(point);
    },
    isGrabbing: () => grab !== null,
    /** How many hands are tracked right now. */
    tracked: () => (started ? dots.filter((d) => d.count > 0).length : 0),
    stop() {
      if (!started) return;
      started = false;
      if (grab) onGrab(false);
      grab = null;
      hands.forEach((hand, i) => {
        scene.remove(hand, dots[i]);
        for (const [type, fn] of Object.entries(listeners[i])) hand.removeEventListener(type, fn);
        dots[i].count = 0;
      });
    },
    dispose() {
      this.stop();
      geometry.dispose();
      material.dispose();
    },
  };
}
