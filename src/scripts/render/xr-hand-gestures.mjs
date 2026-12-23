// Track A: WebXR hand tracking gestures, beyond the one-hand pinch-and-move of xr-hands.mjs. They
// are read from the 25 joints of each XRHand (positions in the reference space, kept up to date by
// Three.js on renderer.xr.getHand(i).joints):
// - two-hand pinch: pinch near the organ with both hands, then pull apart to enlarge it, bring
//   together to shrink it, and turn the line between the hands to turn it (like the two-finger
//   gesture on the phone screen);
// - poke: touching a part of the organ with the index fingertip selects it and opens its card, as
//   a tap does on a phone;
// - hand menu: looking at the open palm of one hand shows four buttons above it (bigger, smaller,
//   pin, exit), pressed with the index of the other hand.
import * as THREE from 'three/webgpu';

const PINCH_CLOSED_M = 0.015; // thumb and index tips this close: full pinch
const PINCH_OPEN_M = 0.06; // this far apart: no pinch
const STRAIGHT = 0.9; // a finger straighter than this is extended
const CURLED = 0.75; // less straight than this: curled
const PALM_FACING = 0.65; // cosine: palm towards the eyes within about 50°
const POKE_REACH_M = 0.01; // the fingertip may be this far past the surface
const POKE_REPEAT_MS = 700;
const TWO_HAND_REACH_M = 0.2;
const FINGERS = ['index', 'middle', 'ring', 'pinky'];

// Hand menu: a row of buttons, sizes in metres.
const MENU_W = 0.2;
const MENU_H = 0.05;
const MENU_PIXELS_W = 800;
const MENU_PIXELS_H = 200;
const PRESS_DEPTH_M = 0.015; // fingertip within this distance of the menu plane presses
const RELEASE_DEPTH_M = 0.03; // and must go this far back before the next press

/** A joint's position, or null when it is not tracked this frame. */
export function joint(hand, name) {
  const j = hand?.joints?.[name];
  if (!j || j.visible === false) return null;
  return j.position;
}

/**
 * How closed the pinch is: 1 with thumb and index touching, 0 with them apart.
 * @returns {number} 0..1, or 0 when the tips are not tracked
 */
export function pinchStrength(hand) {
  const thumb = joint(hand, 'thumb-tip');
  const index = joint(hand, 'index-finger-tip');
  if (!thumb || !index) return 0;
  const d = thumb.distanceTo(index);
  return THREE.MathUtils.clamp((PINCH_OPEN_M - d) / (PINCH_OPEN_M - PINCH_CLOSED_M), 0, 1);
}

/**
 * How straight a finger is: the distance from its knuckle to its tip divided by the length of its
 * bones. 1 for a straight finger, about 0.5 for a fist.
 * @param {'index' | 'middle' | 'ring' | 'pinky'} finger
 * @returns {number | null}
 */
export function straightness(hand, finger) {
  const names = ['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'].map(
    (part) => `${finger}-finger-${part}`,
  );
  const points = names.map((n) => joint(hand, n));
  if (points.some((p) => !p)) return null;
  let bones = 0;
  for (let i = 1; i < points.length; i++) bones += points[i].distanceTo(points[i - 1]);
  return bones > 0 ? points[0].distanceTo(points[3]) / bones : null;
}

/** Index extended, middle and ring fingers curled. */
export function isPointing(hand) {
  const [index, middle, ring] = FINGERS.slice(0, 3).map((f) => straightness(hand, f));
  return index !== null && index > STRAIGHT && middle !== null && middle < CURLED && ring < CURLED;
}

/** Every finger extended: an open hand. */
export function isOpen(hand) {
  return FINGERS.every((f) => (straightness(hand, f) ?? 0) > STRAIGHT);
}

/**
 * The direction the palm faces (unit vector), from the wrist and the index and pinky knuckles.
 * Left and right hands are mirror images, so the cross product changes sides.
 * @param {'left' | 'right'} handedness
 * @returns {THREE.Vector3 | null}
 */
export function palmNormal(hand, handedness) {
  const wrist = joint(hand, 'wrist');
  const index = joint(hand, 'index-finger-metacarpal');
  const pinky = joint(hand, 'pinky-finger-metacarpal');
  if (!wrist || !index || !pinky) return null;
  const a = index.clone().sub(wrist);
  const b = pinky.clone().sub(wrist);
  const n = handedness === 'left' ? b.cross(a) : a.cross(b);
  return n.lengthSq() > 0 ? n.normalize() : null;
}

/** Whether the open palm faces the eyes at `viewer`. */
export function palmFacesViewer(hand, handedness, viewer) {
  const n = palmNormal(hand, handedness);
  const wrist = joint(hand, 'wrist');
  if (!n || !wrist || !isOpen(hand)) return false;
  return n.dot(viewer.clone().sub(wrist).normalize()) > PALM_FACING;
}

/**
 * The organ's scale, turn and position for a two-hand pinch, from where the two pinches started
 * and where they are now. Pulling the hands apart enlarges it; turning the line between them
 * about the vertical turns it; moving both moves it.
 * @param {{ a: THREE.Vector3, b: THREE.Vector3, scale: number, yaw: number,
 *   position: THREE.Vector3 }} start
 * @param {THREE.Vector3} a the first hand's pinch now
 * @param {THREE.Vector3} b the second hand's pinch now
 * @param {{ min: number, max: number }} limits the organ's scale limits
 */
export function twoHandTransform(start, a, b, { min, max }) {
  const startGap = start.a.distanceTo(start.b);
  const gap = a.distanceTo(b);
  const scale = THREE.MathUtils.clamp(
    start.scale * (startGap > 1e-4 ? gap / startGap : 1),
    min,
    max,
  );
  const angle = (p, q) => Math.atan2(q.x - p.x, q.z - p.z);
  const yaw = start.yaw + angle(a, b) - angle(start.a, start.b);
  const startMiddle = start.a.clone().add(start.b).multiplyScalar(0.5);
  const middle = a.clone().add(b).multiplyScalar(0.5);
  const position = start.position.clone().add(middle.sub(startMiddle));
  return { scale, yaw, position };
}

/**
 * The structure the fingertip touches: a short ray from the last finger joint through the tip
 * and just past it, so only a real touch counts, not a finger pointing from afar.
 * @param {THREE.Vector3} distal the index's last joint
 * @param {THREE.Vector3} tip the index tip
 * @param {THREE.Object3D[]} targets the placed organ (and the pinned ones)
 * @param {THREE.Raycaster} [raycaster]
 * @returns {string | null}
 */
export function pokedStructure(distal, tip, targets, raycaster = new THREE.Raycaster()) {
  const direction = tip.clone().sub(distal);
  const length = direction.length();
  if (length < 1e-4) return null;
  raycaster.set(distal, direction.divideScalar(length));
  raycaster.far = length + POKE_REACH_M;
  for (const target of targets) {
    target.updateMatrixWorld(true);
    const hit = raycaster
      .intersectObject(target, true)
      .find((h) => h.object.isMesh && h.object.name && isShown(h.object));
    if (hit) return hit.object.name;
  }
  return null;
}

function isShown(object) {
  for (let o = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** Draws the hand menu: one rounded button per action, its label in the middle. */
export function drawMenu(ctx, labels, pressed = -1) {
  const w = MENU_PIXELS_W / labels.length;
  ctx.clearRect(0, 0, MENU_PIXELS_W, MENU_PIXELS_H);
  labels.forEach((label, i) => {
    ctx.fillStyle = i === pressed ? 'rgba(255, 255, 255, 0.95)' : 'rgba(15, 21, 32, 0.85)';
    ctx.beginPath();
    ctx.roundRect(i * w + 8, 8, w - 16, MENU_PIXELS_H - 16, 36);
    ctx.fill();
    ctx.fillStyle = i === pressed ? '#000000' : '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 64px system-ui, sans-serif';
    ctx.fillText(label, i * w + w / 2, MENU_PIXELS_H / 2);
  });
}

/**
 * Which button a fingertip presses, in the menu's own space (x across, y up, z out of it).
 * @param {{ x: number, y: number, z: number }} local the fingertip in menu space
 * @param {number} count how many buttons
 * @returns {number} the button index, or -1
 */
export function menuButtonAt(local, count) {
  if (Math.abs(local.z) > PRESS_DEPTH_M) return -1;
  if (Math.abs(local.x) > MENU_W / 2 || Math.abs(local.y) > MENU_H / 2) return -1;
  return Math.min(count - 1, Math.floor(((local.x + MENU_W / 2) / MENU_W) * count));
}

function defaultMenuCanvas() {
  if (typeof OffscreenCanvas !== 'undefined')
    return new OffscreenCanvas(MENU_PIXELS_W, MENU_PIXELS_H);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = MENU_PIXELS_W;
  canvas.height = MENU_PIXELS_H;
  return canvas;
}

/**
 * @param {object} options
 * @param {{ xr: { getHand?: (i: number) => THREE.Group, getCamera: () => THREE.Camera } }}
 * options.renderer
 * @param {THREE.Scene} options.scene
 * @param {() => THREE.Object3D | null} options.getPlaced the organ placed now
 * @param {() => THREE.Object3D[]} [options.getTargets] everything a poke may select
 * @param {(id: string) => void} [options.onPick] a poke touched this structure
 * @param {(active: boolean) => void} [options.onTwoHands] the two-hand gesture starts or ends
 * @param {{ id: string, label: string }[]} [options.actions] the hand menu's buttons
 * @param {(id: string) => void} [options.onAction] a menu button was pressed
 * @param {{ min: number, max: number }} [options.limits] scale limits
 * @param {() => object | null} [options.makeCanvas] the menu canvas (replaced in tests)
 * @param {() => number} [options.now] milliseconds
 */
export function createHandGestures({
  renderer,
  scene,
  getPlaced,
  getTargets = () => [getPlaced()].filter(Boolean),
  onPick = () => {},
  onTwoHands = () => {},
  actions = [],
  onAction = () => {},
  limits = { min: 0.25, max: 4 },
  makeCanvas = defaultMenuCanvas,
  now = () => performance.now(),
}) {
  const available = typeof renderer.xr?.getHand === 'function';
  const hands = available ? [0, 1].map((i) => renderer.xr.getHand(i)) : [];
  const handedness = hands.map(() => null);
  const pinching = hands.map(() => false);
  const raycaster = new THREE.Raycaster();
  const viewer = new THREE.Vector3();
  let started = false;
  let two = null; // the two-hand gesture's start
  let lastPoke = { id: null, at: -Infinity };
  let pokes = 0;

  // The hand menu.
  let menu = null;
  let menuCtx = null;
  let menuTexture = null;
  let menuHand = -1; // the hand whose palm shows the menu
  let armed = true; // false after a press, until the fingertip moves back
  let presses = 0;

  function pinchAt(i) {
    const t = joint(hands[i], 'thumb-tip');
    const x = joint(hands[i], 'index-finger-tip');
    return t && x ? t.clone().add(x).multiplyScalar(0.5) : null;
  }

  const listeners = hands.map((hand, i) => ({
    connected: (e) => (handedness[i] = e.data?.handedness ?? null),
    disconnected: () => {
      handedness[i] = null;
      pinching[i] = false;
      endTwoHands();
    },
    pinchstart: () => {
      pinching[i] = true;
      maybeStartTwoHands();
    },
    pinchend: () => {
      pinching[i] = false;
      endTwoHands();
    },
  }));

  function maybeStartTwoHands() {
    const placed = getPlaced();
    if (two || !placed || !pinching[0] || !pinching[1]) return;
    const a = pinchAt(0);
    const b = pinchAt(1);
    if (!a || !b) return;
    const sphere = new THREE.Box3().setFromObject(placed).getBoundingSphere(new THREE.Sphere());
    const near = (p) => p.distanceTo(sphere.center) <= sphere.radius + TWO_HAND_REACH_M;
    if (!near(a) || !near(b)) return;
    two = {
      a,
      b,
      scale: placed.scale.x,
      yaw: placed.rotation.y,
      position: placed.position.clone(),
    };
    onTwoHands(true);
  }

  function endTwoHands() {
    if (!two) return;
    two = null;
    onTwoHands(false);
  }

  function buildMenu() {
    const canvas = makeCanvas();
    menuCtx = canvas?.getContext('2d') ?? null;
    if (!menuCtx || actions.length === 0) return;
    drawMenu(
      menuCtx,
      actions.map((a) => a.label),
    );
    menuTexture = new THREE.CanvasTexture(canvas);
    menuTexture.colorSpace = THREE.SRGBColorSpace;
    menu = new THREE.Mesh(
      new THREE.PlaneGeometry(MENU_W, MENU_H),
      new THREE.MeshBasicMaterial({ map: menuTexture, transparent: true, depthWrite: false }),
    );
    menu.name = 'ar-hand-menu';
    menu.renderOrder = 1001;
    menu.visible = false;
    scene.add(menu);
  }

  function updateMenu() {
    if (!menu) return;
    menuHand = -1;
    for (let i = 0; i < hands.length; i++) {
      if (!pinching[i] && palmFacesViewer(hands[i], handedness[i] ?? guessSide(i), viewer)) {
        menuHand = i;
        break;
      }
    }
    if (menuHand < 0 || two) {
      menu.visible = false;
      return;
    }
    const wrist = joint(hands[menuHand], 'wrist');
    const middle = joint(hands[menuHand], 'middle-finger-tip') ?? wrist;
    // Above the fingers, a little towards the eyes, facing them.
    menu.position.copy(middle).add(new THREE.Vector3(0, 0.06, 0));
    menu.position.lerp(viewer, 0.05);
    menu.lookAt(viewer);
    menu.visible = true;
    menu.updateMatrixWorld(true);

    const other = hands[1 - menuHand];
    const tip = other && joint(other, 'index-finger-tip');
    if (!tip) return;
    const local = menu.worldToLocal(tip.clone());
    if (!armed) {
      if (Math.abs(local.z) > RELEASE_DEPTH_M) armed = true;
      return;
    }
    const button = menuButtonAt(local, actions.length);
    if (button < 0) return;
    armed = false;
    presses += 1;
    drawMenu(
      menuCtx,
      actions.map((a) => a.label),
      button,
    );
    menuTexture.needsUpdate = true;
    setTimeout(() => {
      if (!menuCtx) return;
      drawMenu(
        menuCtx,
        actions.map((a) => a.label),
      );
      if (menuTexture) menuTexture.needsUpdate = true;
    }, 250);
    onAction(actions[button].id);
  }

  /** Without a handedness from the browser: the hand on the viewer's left is the left hand. */
  function guessSide(i) {
    const wrist = joint(hands[i], 'wrist');
    const camera = renderer.xr.getCamera?.();
    if (!wrist || !camera) return i === 0 ? 'left' : 'right';
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    return wrist.clone().sub(viewer).dot(right) < 0 ? 'left' : 'right';
  }

  function updatePoke() {
    if (two) return;
    const targets = getTargets();
    if (!targets.length) return;
    for (let i = 0; i < hands.length; i++) {
      if (pinching[i] || pinchStrength(hands[i]) > 0.5) continue; // a pinch is not a poke
      const distal = joint(hands[i], 'index-finger-phalanx-distal');
      const tip = joint(hands[i], 'index-finger-tip');
      if (!distal || !tip) continue;
      const id = pokedStructure(distal, tip, targets, raycaster);
      if (!id) continue;
      const t = now();
      if (id === lastPoke.id && t - lastPoke.at < POKE_REPEAT_MS) {
        lastPoke.at = t; // still touching the same part: no new selection
        continue;
      }
      lastPoke = { id, at: t };
      pokes += 1;
      onPick(id);
    }
  }

  return {
    available,
    start() {
      if (!available || started) return;
      started = true;
      hands.forEach((hand, i) => {
        for (const [type, fn] of Object.entries(listeners[i])) hand.addEventListener(type, fn);
      });
      buildMenu();
    },

    /** Call once per XR frame, after Three.js has updated the joints. */
    update() {
      if (!started) return;
      const camera = renderer.xr.getCamera?.();
      if (camera) viewer.setFromMatrixPosition(camera.matrixWorld);
      const placed = getPlaced();
      if (two && placed) {
        const a = pinchAt(0);
        const b = pinchAt(1);
        if (a && b) {
          const next = twoHandTransform(two, a, b, limits);
          placed.scale.setScalar(next.scale);
          placed.rotation.y = next.yaw;
          placed.position.copy(next.position);
        }
      } else if (two) {
        endTwoHands();
      } else {
        maybeStartTwoHands(); // the second pinch may have started before the organ was near
      }
      updatePoke();
      updateMenu();
    },

    isTwoHanded: () => two !== null,
    status: () => ({
      twoHanded: two !== null,
      menu: Boolean(menu?.visible),
      pokes,
      presses,
      pointing: hands.some((h) => isPointing(h)),
    }),

    stop() {
      if (!started) return;
      started = false;
      endTwoHands();
      hands.forEach((hand, i) => {
        for (const [type, fn] of Object.entries(listeners[i])) hand.removeEventListener(type, fn);
        pinching[i] = false;
      });
      if (menu) {
        scene.remove(menu);
        menu.geometry.dispose();
        menu.material.dispose();
        menuTexture.dispose();
      }
      menu = menuCtx = menuTexture = null;
      menuHand = -1;
      armed = true;
      lastPoke = { id: null, at: -Infinity };
    },
  };
}
