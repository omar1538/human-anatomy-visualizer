// Track A: understanding the planes WebXR plane detection gives (XRFrame.detectedPlanes), not only
// drawing them (xr-environment.mjs draws the grid). For each XRPlane: its area (from its polygon),
// its centre and normal in the room (from planeSpace), and what it is:
// - the browser's own semantic label when it gives one (XRPlane.semanticLabel: 'floor', 'table',
//   'wall', 'ceiling'..., on Quest and Android XR);
// - otherwise a guess from its orientation and height: the lowest large horizontal plane is the
//   floor, a horizontal plane 40 cm to 1.3 m above it is a table or a desk, one above 1.9 m facing
//   down is the ceiling, a vertical one is a wall.
// With that the AR mode can:
// - put the organ on the nearest table by itself ("Place on the table", autoPlace in xr.mjs);
// - say what the reticle is on ("Table, 0.8 m², 74 cm above the floor");
// - draw floors, tables and walls in their own colour;
// - describe the room (floor area, ceiling height, how many tables and walls).
import * as THREE from 'three/webgpu';

const CLASSIFY_EVERY = 15; // frames between two classifications (planes change slowly)
const FLOOR_MIN_AREA_M2 = 0.5;
const TABLE_MIN_HEIGHT_M = 0.4;
const TABLE_MAX_HEIGHT_M = 1.3;
const CEILING_MIN_HEIGHT_M = 1.9;
const ON_PLANE_M = 0.04; // a point this close to a plane (along its normal) is on it

/** Grid colours (linear RGB) for each kind of surface. */
export const PLANE_COLOURS = Object.freeze({
  floor: [0.3, 0.6, 1],
  table: [0.35, 1, 0.55],
  seat: [1, 0.85, 0.3],
  wall: [1, 0.6, 0.25],
  ceiling: [0.75, 0.55, 1],
  other: [0.45, 0.85, 1],
});

/** The browser's labels, grouped the way the app uses them. Unknown labels give null. */
const LABELS = {
  floor: 'floor',
  table: 'table',
  desk: 'table',
  wall: 'wall',
  ceiling: 'ceiling',
  couch: 'seat',
  sofa: 'seat',
  bed: 'seat',
  chair: 'seat',
  seat: 'seat',
  door: 'wall',
  'door frame': 'wall',
  window: 'wall',
  'window frame': 'wall',
  screen: 'wall',
  storage: 'table',
  shelf: 'table',
  other: 'other',
};

/**
 * @param {string | undefined | null} label XRPlane.semanticLabel
 * @returns {'floor' | 'table' | 'seat' | 'wall' | 'ceiling' | 'other' | null}
 */
export function normaliseLabel(label) {
  if (typeof label !== 'string') return null;
  return LABELS[label.trim().toLowerCase().replace(/_/g, ' ')] ?? null;
}

/**
 * Area of a plane's outline (shoelace formula on x, z), in square metres.
 * @param {{ x: number, z: number }[]} polygon
 */
export function polygonArea(polygon) {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return Math.abs(sum) / 2;
}

/** The centroid of the outline's area, in the plane's own space (y = 0). */
export function polygonCentroid(polygon) {
  let area = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const cross = a.x * b.z - b.x * a.z;
    area += cross;
    cx += (a.x + b.x) * cross;
    cz += (a.z + b.z) * cross;
  }
  if (Math.abs(area) < 1e-9) {
    // A degenerate outline: the average of its points.
    const n = polygon.length || 1;
    return {
      x: polygon.reduce((s, p) => s + p.x, 0) / n,
      z: polygon.reduce((s, p) => s + p.z, 0) / n,
    };
  }
  return { x: cx / (3 * area), z: cz / (3 * area) };
}

/** Whether (x, z) is inside the outline (ray casting; points on the edge may go either way). */
export function pointInPolygon(x, z, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Gives each plane a kind. `label` (from the browser) wins; otherwise orientation and height.
 * @param {{ orientation?: string, label: string | null, area: number, centre: THREE.Vector3,
 *   normal: THREE.Vector3 }[]} planes
 * @returns {{ kind: string, height: number | null }[]} in the same order; `height` above the floor
 */
export function classifyPlanes(planes) {
  const isUp = (p) => p.normal.y > 0.8;
  const isDown = (p) => p.normal.y < -0.8;
  const labelledFloor = planes.filter((p) => p.label === 'floor');
  const candidates = labelledFloor.length
    ? labelledFloor
    : planes.filter((p) => isUp(p) && p.area >= FLOOR_MIN_AREA_M2);
  const pool = candidates.length ? candidates : planes.filter(isUp);
  const floorY = pool.length ? Math.min(...pool.map((p) => p.centre.y)) : null;

  return planes.map((p) => {
    const height = floorY === null ? null : p.centre.y - floorY;
    if (p.label) return { kind: p.label, height };
    const vertical = p.orientation === 'vertical' || Math.abs(p.normal.y) < 0.3;
    if (vertical) return { kind: 'wall', height };
    if (height === null) return { kind: isDown(p) ? 'ceiling' : 'other', height };
    if (isDown(p) || height >= CEILING_MIN_HEIGHT_M) return { kind: 'ceiling', height };
    if (Math.abs(height) < 0.1) return { kind: 'floor', height };
    if (height >= TABLE_MIN_HEIGHT_M && height <= TABLE_MAX_HEIGHT_M)
      return { kind: 'table', height };
    return { kind: 'other', height };
  });
}

/**
 * The best surface for the organ: the nearest table big enough for it, else the nearest floor.
 * @param {{ kind: string, area: number, centre: THREE.Vector3 }[]} surfaces classified planes
 * @param {THREE.Vector3} viewer
 * @param {number} footprint the organ's width, metres
 */
export function bestSurface(surfaces, viewer, footprint) {
  const big = (s) => s.area >= footprint * footprint;
  const byDistance = (a, b) => a.centre.distanceTo(viewer) - b.centre.distanceTo(viewer);
  for (const kind of ['table', 'floor']) {
    const found = surfaces.filter((s) => s.kind === kind && big(s)).sort(byDistance)[0];
    if (found) return found;
  }
  return null;
}

/**
 * A summary of the room for the overlay.
 * @param {{ kind: string, area: number, height: number | null, centre: THREE.Vector3 }[]} surfaces
 */
export function roomSummary(surfaces) {
  const of = (kind) => surfaces.filter((s) => s.kind === kind);
  const floors = of('floor');
  const ceilings = of('ceiling');
  const tables = of('table');
  return {
    floorArea: floors.reduce((sum, s) => sum + s.area, 0),
    ceilingHeight: ceilings.length ? Math.max(...ceilings.map((s) => s.height ?? 0)) || null : null,
    tables: tables.length,
    walls: of('wall').length,
    seats: of('seat').length,
    biggestTable: tables.length ? Math.max(...tables.map((s) => s.area)) : 0,
  };
}

/** Follows the detected planes and what each one is. */
export function createPlaneUnderstanding() {
  /** @type {Map<object, { changed: number, area: number, polygon: object[], local: object,
   *   matrix: THREE.Matrix4, inverse: THREE.Matrix4, centre: THREE.Vector3,
   *   normal: THREE.Vector3, label: string | null, orientation: string, kind: string,
   *   height: number | null, tracked: boolean }>} */
  const planes = new Map();
  let frames = 0;
  let dirty = true;

  function classify() {
    const list = [...planes.values()].filter((p) => p.tracked);
    classifyPlanes(list).forEach((c, i) => Object.assign(list[i], c));
    dirty = false;
  }

  return {
    /** Call once per XR frame. */
    update(frame, referenceSpace) {
      if (!frame || !referenceSpace) return;
      const current = frame.detectedPlanes;
      if (!current) return;
      for (const plane of planes.keys()) {
        if (!current.has(plane)) {
          planes.delete(plane);
          dirty = true;
        }
      }
      for (const plane of current) {
        let entry = planes.get(plane);
        if (!entry) {
          entry = {
            changed: -1,
            matrix: new THREE.Matrix4(),
            inverse: new THREE.Matrix4(),
            centre: new THREE.Vector3(),
            normal: new THREE.Vector3(0, 1, 0),
            kind: 'other',
            height: null,
            tracked: false,
          };
          planes.set(plane, entry);
          dirty = true;
        }
        if (entry.changed !== plane.lastChangedTime) {
          const polygon = Array.from(plane.polygon ?? [], (p) => ({ x: p.x, z: p.z }));
          entry.polygon = polygon;
          entry.area = polygonArea(polygon);
          entry.local = polygonCentroid(polygon);
          entry.label = normaliseLabel(plane.semanticLabel);
          entry.orientation = plane.orientation ?? null;
          entry.changed = plane.lastChangedTime;
          dirty = true;
        }
        let pose;
        try {
          pose = frame.getPose(plane.planeSpace, referenceSpace);
        } catch {
          pose = null;
        }
        entry.tracked = Boolean(pose);
        if (!pose) continue;
        entry.matrix.fromArray(pose.transform.matrix);
        entry.inverse.copy(entry.matrix).invert();
        entry.centre.set(entry.local.x, 0, entry.local.z).applyMatrix4(entry.matrix);
        entry.normal.setFromMatrixColumn(entry.matrix, 1).normalize();
      }
      if (dirty || frames++ % CLASSIFY_EVERY === 0) classify();
    },

    /** The kind of a detected plane, for its grid colour. */
    kindOf: (plane) => planes.get(plane)?.kind ?? 'other',

    /** The classified surfaces (copies), tracked this frame. */
    surfaces: () =>
      [...planes.values()]
        .filter((p) => p.tracked)
        .map((p) => ({
          kind: p.kind,
          area: p.area,
          height: p.height,
          centre: p.centre.clone(),
          normal: p.normal.clone(),
          label: p.label,
        })),

    /**
     * The surface a point lies on, or null.
     * @param {THREE.Vector3 | null} point in the reference space
     */
    surfaceAt(point) {
      if (!point) return null;
      const local = new THREE.Vector3();
      for (const p of planes.values()) {
        if (!p.tracked || !p.polygon?.length) continue;
        local.copy(point).applyMatrix4(p.inverse);
        if (Math.abs(local.y) > ON_PLANE_M) continue;
        if (pointInPolygon(local.x, local.z, p.polygon)) {
          return { kind: p.kind, area: p.area, height: p.height, label: p.label };
        }
      }
      return null;
    },

    /**
     * Where the organ should go by itself: the centre of the best surface.
     * @param {THREE.Vector3} viewer
     * @param {number} footprint
     */
    bestSpot(viewer, footprint) {
      if (dirty) classify();
      const surfaces = this.surfaces();
      const best = bestSurface(surfaces, viewer, footprint);
      return best ? { position: best.centre.clone(), kind: best.kind, area: best.area } : null;
    },

    summary() {
      return roomSummary(this.surfaces());
    },

    stop() {
      planes.clear();
      dirty = true;
      frames = 0;
    },
  };
}
