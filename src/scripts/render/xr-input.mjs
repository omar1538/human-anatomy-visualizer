// Track A: WebXR input sources other than the phone screen: headset controllers (XRInputSource with
// targetRayMode 'tracked-pointer' and a gamepad) and what the session says about every input.
// - squeeze to grab: the grip button (squeezestart / squeezeend events) near the organ, or with
//   the controller's ray on it, holds the organ in the hand; it follows the controller's grip
//   space (position and turn) until the button is let go;
// - thumbstick (WebXR Gamepads Module, 'xr-standard' mapping: axes 2 and 3): left-right turns the
//   organ, forward-back enlarges or shrinks it;
// - the A / X button (buttons[4]) pins the organ (see xr-anchors.mjs);
// - haptics: a short pulse when a grab starts and when the size reaches a limit
//   (GamepadHapticActuator.pulse, or vibrationActuator.playEffect on newer browsers);
// - a ray drawn from each controller, as long as the distance to what it points at;
// - the list of inputs (handedness, target ray mode, profile such as 'meta-quest-touch-plus') for
//   the overlay.
import * as THREE from 'three/webgpu';

export const DEADZONE = 0.15;
const TURN_SPEED = 2; // radians per second at full stick
const SCALE_SPEED = 1.2; // e-folds per second at full stick
const GRAB_REACH_M = 0.12;
const RAY_LENGTH_M = 1.5;
const MAX_DT_S = 0.1; // a long pause (menu, lost tracking) must not turn the organ in one go

/** A stick value with the dead zone removed and the rest rescaled to 0..1. */
export function applyDeadzone(value, deadzone = DEADZONE) {
  if (!Number.isFinite(value) || Math.abs(value) <= deadzone) return 0;
  return (Math.sign(value) * (Math.abs(value) - deadzone)) / (1 - deadzone);
}

/**
 * The turn and scale factor for one frame of thumbstick input.
 * @param {ArrayLike<number>} axes gamepad.axes ('xr-standard': 2 = stick x, 3 = stick y)
 * @param {number} dt seconds
 * @returns {{ turn: number, scale: number }} radians to add; factor to multiply by
 */
export function stickStep(axes, dt) {
  const t = Math.min(Math.max(dt, 0), MAX_DT_S);
  const x = applyDeadzone(axes?.[2] ?? 0);
  const y = applyDeadzone(axes?.[3] ?? 0);
  // Stick forward gives a negative y: forward enlarges.
  return { turn: -x * TURN_SPEED * t, scale: Math.exp(-y * SCALE_SPEED * t) };
}

/**
 * One line per input source, for the overlay.
 * @param {Iterable<XRInputSource>} sources session.inputSources
 * @returns {{ handedness: string, mode: string, profile: string | null, kind: string }[]}
 */
export function describeInputs(sources) {
  return Array.from(sources ?? [], (s) => ({
    handedness: s.handedness ?? 'none',
    mode: s.targetRayMode,
    profile: s.profiles?.[0] ?? null,
    kind: s.hand
      ? 'hand'
      : s.targetRayMode === 'screen'
        ? 'touch'
        : s.targetRayMode === 'gaze'
          ? 'gaze'
          : s.targetRayMode === 'transient-pointer'
            ? 'eyes-and-pinch'
            : s.gamepad
              ? 'controller'
              : 'pointer',
  }));
}

/**
 * A short vibration of a controller, through whichever haptics API the browser has.
 * @returns {boolean} whether a pulse was sent
 */
export function pulse(inputSource, intensity = 0.5, ms = 40) {
  const gamepad = inputSource?.gamepad;
  if (!gamepad) return false;
  const actuator = gamepad.hapticActuators?.[0];
  try {
    if (typeof actuator?.pulse === 'function') {
      actuator.pulse(intensity, ms);
      return true;
    }
    if (typeof gamepad.vibrationActuator?.playEffect === 'function') {
      gamepad.vibrationActuator.playEffect('dual-rumble', {
        duration: ms,
        strongMagnitude: intensity,
        weakMagnitude: intensity,
      });
      return true;
    }
  } catch {
    // Haptics are a bonus: a refusal changes nothing else.
  }
  return false;
}

/** A headset controller: not a hand, not a screen touch or gaze. */
export const isController = (source) =>
  Boolean(source) && !source.hand && source.targetRayMode === 'tracked-pointer';

function makeRay() {
  const geometry = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -1),
  ]);
  const line = new THREE.Line(
    geometry,
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }),
  );
  line.name = 'ar-controller-ray';
  line.scale.z = RAY_LENGTH_M;
  line.visible = false;
  return line;
}

/**
 * @param {object} options
 * @param {{ xr: { getController?: (i: number) => THREE.Group,
 *   getControllerGrip?: (i: number) => THREE.Group } }} options.renderer
 * @param {THREE.Scene} options.scene
 * @param {() => THREE.Object3D | null} options.getPlaced
 * @param {{ min: number, max: number }} [options.limits] scale limits
 * @param {(grabbing: boolean) => void} [options.onGrab]
 * @param {(id: string) => void} [options.onAction] 'pin' for the A / X button
 * @param {() => number} [options.now] milliseconds
 */
export function createControllers({
  renderer,
  scene,
  getPlaced,
  limits = { min: 0.25, max: 4 },
  onGrab = () => {},
  onAction = () => {},
  now = () => performance.now(),
}) {
  const available =
    typeof renderer.xr?.getController === 'function' &&
    typeof renderer.xr?.getControllerGrip === 'function';
  const slots = available
    ? [0, 1].map((i) => ({
        ray: renderer.xr.getController(i),
        grip: renderer.xr.getControllerGrip(i),
        line: makeRay(),
        source: null,
        pressed: false, // buttons[4] in the previous frame
      }))
    : [];
  let grab = null; // { slot, offset: Vector3 (in grip space), yaw: number }
  let started = false;
  let last = null;
  let session = null;
  const box = new THREE.Box3();
  const sphere = new THREE.Sphere();
  const quaternion = new THREE.Quaternion();
  const forward = new THREE.Vector3();

  const yawOf = (object) => {
    object.getWorldQuaternion(quaternion);
    forward.set(0, 0, -1).applyQuaternion(quaternion);
    return Math.atan2(-forward.x, -forward.z);
  };

  /** Whether the grip is close to the organ, or the controller's ray points at it. */
  function reaches(slot, organ) {
    box.setFromObject(organ).getBoundingSphere(sphere);
    const grip = slot.grip.getWorldPosition(new THREE.Vector3());
    if (grip.distanceTo(sphere.center) <= sphere.radius + GRAB_REACH_M) return true;
    slot.ray.updateMatrixWorld(true);
    const origin = slot.ray.getWorldPosition(new THREE.Vector3());
    const direction = new THREE.Vector3(0, 0, -1).transformDirection(slot.ray.matrixWorld);
    return new THREE.Ray(origin, direction).intersectsSphere(sphere);
  }

  const listeners = slots.map((slot) => ({
    connected: (e) => {
      slot.source = e.data ?? null;
      slot.line.visible = isController(slot.source);
    },
    disconnected: () => {
      if (grab?.slot === slot) release();
      slot.source = null;
      slot.line.visible = false;
    },
    squeezestart: () => {
      const organ = getPlaced();
      if (grab || !organ || !isController(slot.source)) return;
      if (!reaches(slot, organ)) return;
      slot.grip.updateMatrixWorld(true);
      grab = {
        slot,
        offset: slot.grip.worldToLocal(organ.position.clone()),
        yaw: organ.rotation.y - yawOf(slot.grip),
      };
      pulse(slot.source, 0.6, 50);
      onGrab(true);
    },
    squeezeend: () => {
      if (grab?.slot === slot) release();
    },
  }));

  function release() {
    if (!grab) return;
    grab = null;
    onGrab(false);
  }

  return {
    available,
    start(xrSession) {
      if (!available || started) return;
      started = true;
      session = xrSession;
      last = null;
      slots.forEach((slot, i) => {
        slot.ray.add(slot.line);
        scene.add(slot.ray, slot.grip);
        for (const [type, fn] of Object.entries(listeners[i])) slot.ray.addEventListener(type, fn);
      });
    },

    /**
     * Call once per XR frame, after Three.js has updated the controllers.
     * @param {(slot: { ray: THREE.Object3D }) => number | null} [rayLength] metres to what each
     * ray hits, to draw it that long
     */
    update(rayLength = () => null) {
      if (!started) return;
      const t = now();
      const dt = last === null ? 0 : (t - last) / 1000;
      last = t;
      const organ = getPlaced();
      for (const slot of slots) {
        const source = slot.source;
        if (!isController(source)) continue;
        const length = rayLength(slot);
        slot.line.scale.z = length && length > 0 ? length : RAY_LENGTH_M;

        const gamepad = source.gamepad;
        if (!gamepad) continue;
        const button = Boolean(gamepad.buttons?.[4]?.pressed);
        if (button && !slot.pressed) onAction('pin');
        slot.pressed = button;

        if (!organ) continue;
        const { turn, scale } = stickStep(gamepad.axes, dt);
        if (turn) organ.rotation.y += turn;
        if (scale !== 1) {
          const wanted = organ.scale.x * scale;
          const clamped = THREE.MathUtils.clamp(wanted, limits.min, limits.max);
          if (clamped !== wanted && organ.scale.x !== clamped) pulse(source, 0.3, 30);
          organ.scale.setScalar(clamped);
        }
      }
      if (grab && organ) {
        grab.slot.grip.updateMatrixWorld(true);
        organ.position.copy(grab.slot.grip.localToWorld(grab.offset.clone()));
        organ.rotation.y = yawOf(grab.slot.grip) + grab.yaw;
      }
    },

    isGrabbing: () => grab !== null,
    /** The input sources of the session, described for the overlay. */
    inputs: () => describeInputs(session?.inputSources),
    controllers: () => slots.filter((s) => isController(s.source)).length,

    stop() {
      if (!started) return;
      started = false;
      release();
      slots.forEach((slot, i) => {
        for (const [type, fn] of Object.entries(listeners[i]))
          slot.ray.removeEventListener(type, fn);
        slot.ray.remove(slot.line);
        scene.remove(slot.ray, slot.grip);
        slot.source = null;
        slot.pressed = false;
        slot.line.visible = false;
      });
      session = null;
    },

    dispose() {
      this.stop();
      for (const slot of slots) {
        slot.line.geometry.dispose();
        slot.line.material.dispose();
      }
    },
  };
}
