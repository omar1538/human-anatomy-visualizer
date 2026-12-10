// Track A: the blood flow's paths and timing, in plain JavaScript (no Three.js, no DOM), so they
// can be built in a Web Worker (flow.worker.mjs) without freezing the page. flow.mjs turns the
// result into the particles and the beating heart.
//
// Paths. The heart's cavities, valves and great vessels (and the lung lobes and bronchi) are closed
// meshes; they are turned into voxels (voxels.mjs), and each path is the route through the middle
// of the blood volume, from a vein's far end, through the atrium, the inlet valve, a loop down
// towards the apex of the ventricle, the outlet valve, to an artery's far end. In the lungs, the
// pulmonary artery follows the bronchial tree to its last branches, the blood crosses the
// capillary bed of the lobe, and comes back to the hilum through the lobe, away from the bronchi
// (where the pulmonary veins run).
//
// Motion. Each point of a path knows its lumen radius: particles fill the whole cross-section,
// move faster in the middle than near the wall (a blunted Poiseuille profile), and faster where the
// passage is narrow (continuity: same blood flow through a smaller area). Each part of a path
// moves at its own moment of the beat: blood crosses an inlet valve only in diastole, an outlet
// valve only in ejection, the veins have their S and D waves. The particles inside the chambers
// move with the chambers' walls as they contract.
import {
  createGrid,
  fillSurface,
  findPath,
  grow,
  shortestPaths,
  snap,
  wallDistance,
} from './voxels.mjs';

export const SAMPLES_PER_PATH = 192;
export const DEFAULT_PARTICLES = 12288;
export const DEFAULT_BPM = 70;
const LAG = 12; // path points (about 2 cm on a heart path), see particleData
const CELLS_ACROSS = 120; // voxel grid: this many cells along the organ's longest side

// ---- The cardiac cycle ----

/**
 * Parts of a path, by what moves the blood there. Their order is the region number the compute
 * shader reads, so it must not change.
 * - vein: venous return, through the veins into the atrium (S and D waves, a small reversal when
 *   the atrium contracts)
 * - inflow: atrium → ventricle, through the tricuspid or mitral valve, down to the apex (only
 *   while the valve is open: E wave, diastasis, A wave)
 * - outflow: from the apex up the outflow tract, through the pulmonary or aortic valve (ejection)
 * - artery: the great arteries and their branches (pushed by ejection, a little run-off after)
 * - capillary: across a lung lobe's capillary bed (almost steady)
 */
export const REGIONS = Object.freeze(['vein', 'inflow', 'outflow', 'artery', 'capillary']);

/**
 * Phases of one beat, as fractions of the cycle (at 70 per minute one beat lasts 0.86 s). The beat
 * starts with the P wave: atrial systole 0-0.12, isovolumic contraction 0.12-0.18 (all valves
 * closed), ejection 0.18-0.45 (outlet valves open), isovolumic relaxation 0.45-0.52, rapid filling
 * 0.52-0.72 (inlet valves open), diastasis 0.72-1.
 */
export const CYCLE = Object.freeze({
  atrialSystole: [0, 0.12],
  ventricularSystole: [0.12, 0.45], // contraction: isovolumic + ejection
  ejection: [0.18, 0.45],
  rapidFilling: [0.52, 0.72],
});

/** 0 outside [start, end], a smooth hump inside, peaking at 1; `skew` < 1 moves the peak earlier. */
function hump(c, [start, end], skew = 1) {
  if (c <= start || c >= end) return 0;
  const u = (c - start) / (end - start);
  return Math.sin(Math.PI * u ** skew);
}

const smooth = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** Raw speed of each region at cycle position c (0..1), before normalisation. */
function rawSpeeds(c) {
  // Ejection rises fast and decays slowly (peak at about a third of it), like an aortic Doppler.
  const ejection = hump(c, CYCLE.ejection, 0.7);
  const eWave = hump(c, CYCLE.rapidFilling, 0.8);
  const aWave = hump(c, CYCLE.atrialSystole);
  const diastasis = c >= 0.72 ? 0.08 : 0;
  const runOff = c >= CYCLE.ejection[1] ? 0.15 * Math.exp(-(c - CYCLE.ejection[1]) * 6) : 0;
  return [
    // Venous return: S wave (ventricular systole pulls the valve ring down), D wave (valve opens),
    // a small backflow while the atrium contracts.
    0.15 + 0.9 * hump(c, [0.14, 0.48]) + 0.7 * hump(c, [0.5, 0.74]) - 0.35 * aWave,
    eWave + diastasis + 0.65 * aWave, // inflow: E/A ratio about 1.5, as in a healthy adult
    ejection, // outflow
    ejection + runOff, // artery
    0.7 + 0.3 * hump(c, [0.22, 0.6]), // capillary: pulsatile but damped, a little later
  ];
}

// Each region is scaled so that its speed averages 1 over a beat: every part of a path carries the
// same amount of blood per beat, it only moves at different moments.
const NORMALISE = (() => {
  const n = 2000;
  const sums = REGIONS.map(() => 0);
  for (let i = 0; i < n; i++) rawSpeeds(i / n).forEach((s, r) => (sums[r] += s / n));
  return sums.map((s) => 1 / s);
})();

/**
 * How contracted the ventricles are (0 relaxed, 1 fully), following their volume: they empty
 * during ejection, stay small in isovolumic relaxation, refill fast, then slowly, and the atrial
 * kick fills them the last bit at the start of the next beat.
 */
function ventricleContraction(c) {
  if (c < 0.12) return 0.2 * (1 - smooth(0, 0.12, c));
  if (c < 0.18) return 0;
  if (c < 0.45) return smooth(0.18, 0.45, c);
  if (c < 0.52) return 1;
  if (c < 0.72) return 1 - 0.7 * smooth(0.52, 0.72, c);
  return 0.3 - 0.1 * smooth(0.72, 1, c);
}

/**
 * Where the heart is in its beat, and what that means for the flow and the walls.
 * @param {number} seconds time since the flow started
 * @param {number} [bpm] heart rate, beats per minute
 * @returns {{ phase: number, speeds: number[], atria: number, ventricles: number }} `phase`: 0..1
 * through the beat; `speeds`: one factor per region (REGIONS order), each averaging 1 over a beat;
 * `atria` and `ventricles`: how much each is contracted, 0 (relaxed) to 1 (fully contracted)
 */
export function cardiacCycle(seconds, bpm = DEFAULT_BPM) {
  const phase = ((((seconds * bpm) / 60) % 1) + 1) % 1;
  return {
    phase,
    speeds: rawSpeeds(phase).map((s, r) => s * NORMALISE[r]),
    atria: hump(phase, [0, 0.14]),
    ventricles: ventricleContraction(phase),
  };
}

// ---- The organs ----

/** The circulation through the heart, one side at a time. */
const HEART = {
  organ: 'heart',
  beats: true,
  speed: 0.12, // mean blood speed along a path, metres per second, before the beat and the area
  sides: [
    {
      oxygen: 'low', // right heart: from the body, to the lungs
      veins: [
        ['superior_vena_cava', 0.35], // about a third of the venous return comes from above
        ['inferior_vena_cava', 0.65],
      ],
      atrium: 'right_atrium',
      inlet: 'tricuspid_valve',
      ventricle: 'right_ventricle',
      outlet: 'pulmonary_valve',
      arteries: [
        [['pulmonary_trunk', 'right_pulmonary_artery'], 0.55], // the right lung is the larger
        [['pulmonary_trunk', 'left_pulmonary_artery'], 0.45],
      ],
    },
    {
      oxygen: 'high', // left heart: from the lungs, to the body
      veins: [
        ['right_pulmonary_veins', 0.5],
        ['left_pulmonary_veins', 0.5],
      ],
      atrium: 'left_atrium',
      inlet: 'mitral_valve',
      ventricle: 'left_ventricle',
      outlet: 'aortic_valve',
      arteries: [[['ascending_aorta', 'aortic_arch', 'descending_aorta'], 1]],
    },
  ],
};

/** The pulmonary circulation, lobe by lobe. `medial`: the side facing the heart (+1 = +x). */
const LUNGS = {
  organ: 'lungs',
  beats: false,
  speed: 0.1,
  sides: [
    {
      bronchi: 'right_bronchi',
      medial: 1,
      lobes: ['right_upper_lobe', 'right_middle_lobe', 'right_lower_lobe'],
    },
    { bronchi: 'left_bronchi', medial: -1, lobes: ['left_upper_lobe', 'left_lower_lobe'] },
  ],
};

const structuresOf = (spec) =>
  spec === HEART
    ? HEART.sides.flatMap((s) => [
        ...s.veins.map(([v]) => v),
        s.atrium,
        s.inlet,
        s.ventricle,
        s.outlet,
        ...s.arteries.flatMap(([chain]) => chain),
      ])
    : LUNGS.sides.flatMap((s) => [s.bronchi, ...s.lobes]);

/** The flows the app knows, tried in this order on each organ. */
export const FLOWS = Object.freeze([
  { organ: 'heart', beats: true, structures: [...new Set(structuresOf(HEART))], spec: HEART },
  { organ: 'lungs', beats: false, structures: structuresOf(LUNGS), spec: LUNGS },
]);

/**
 * Which known flow the model has the structures for, or null. Cheap: names only.
 * @param {{ getObjectByName: (name: string) => object | undefined }} model
 */
export function flowOf(model) {
  return FLOWS.find((f) => f.structures.every((id) => model.getObjectByName(id))) ?? null;
}

// ---- From meshes to voxels ----

/**
 * Voxels of the given structures: `labels[c]` is 1 + the index in `ids` of the structure that
 * holds cell c (the later ones win where they overlap), 0 outside them all.
 */
function voxelise(triangles, ids, cellsAcross = CELLS_ACROSS) {
  const tris = ids.map((id) => triangles[id]);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const t of tris) {
    for (let i = 0; i < t.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3], t[i]);
      hi[i % 3] = Math.max(hi[i % 3], t[i]);
    }
  }
  const box = { min: { x: lo[0], y: lo[1], z: lo[2] }, max: { x: hi[0], y: hi[1], z: hi[2] } };
  const grid = createGrid(box, Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / cellsAcross);
  const labels = new Uint8Array(grid.size);
  tris.forEach((t, i) => fillSurface(grid, t, labels, i + 1));
  return { grid, labels, label: (id) => ids.indexOf(id) + 1 };
}

const maskOf = (labels, wanted) => {
  const table = new Uint8Array(256);
  wanted.forEach((l) => (table[l] = 1));
  const out = new Uint8Array(labels.length);
  for (let c = 0; c < labels.length; c++) out[c] = table[labels[c]];
  return out;
};

/** 1 + k / (wall distance)²: cheap in the middle of a lumen, dear next to its wall. */
const centreCost = (depth, k = 12) => Float32Array.from(depth, (d) => 1 + k / (d + 0.3) ** 2);

function centroid(grid, mask) {
  const sum = [0, 0, 0];
  let n = 0;
  for (let c = 0; c < grid.size; c++) {
    if (!mask[c]) continue;
    const q = grid.centre(c);
    sum[0] += q[0];
    sum[1] += q[1];
    sum[2] += q[2];
    n++;
  }
  return n ? sum.map((s) => s / n) : null;
}

/** Connected parts of a mask (face neighbours), largest first, each as a mask. */
function components(grid, mask) {
  const [nx, ny] = grid.n;
  const strides = [1, -1, nx, -nx, nx * ny, -nx * ny];
  const seen = new Uint8Array(grid.size);
  const parts = [];
  for (let s = 0; s < grid.size; s++) {
    if (!mask[s] || seen[s]) continue;
    const part = new Uint8Array(grid.size);
    const stack = [s];
    seen[s] = 1;
    let size = 0;
    while (stack.length) {
      const c = stack.pop();
      part[c] = 1;
      size++;
      for (const d of strides) {
        const m = c + d;
        if (m >= 0 && m < grid.size && mask[m] && !seen[m]) {
          seen[m] = 1;
          stack.push(m);
        }
      }
    }
    parts.push({ part, size });
  }
  return parts.sort((a, b) => b.size - a.size);
}

/**
 * The open end of a vessel, away from `from`: a cell a few cells inside its far end, in the
 * middle of the lumen.
 */
function farEnd(grid, mask, depth, from) {
  const mid = centroid(grid, mask);
  const dir = mid.map((v, i) => v - from[i]);
  const len = Math.hypot(...dir) || 1;
  let best = -Infinity;
  const proj = new Float32Array(grid.size);
  for (let c = 0; c < grid.size; c++) {
    if (!mask[c]) continue;
    const q = grid.centre(c);
    proj[c] = ((q[0] - from[0]) * dir[0] + (q[1] - from[1]) * dir[1] + (q[2] - from[2]) * dir[2]) / len; // prettier-ignore
    if (proj[c] > best) best = proj[c];
  }
  let end = -1;
  for (let c = 0; c < grid.size; c++) {
    if (mask[c] && proj[c] >= best - 5 * grid.cell && (end < 0 || depth[c] > depth[end])) end = c;
  }
  return end;
}

/** Fills the empty cells within `radius` of a polyline (a channel) with `value`. */
function fillChannel(grid, labels, line, radius, value) {
  for (let c = 0; c < grid.size; c++) {
    if (labels[c]) continue;
    const p = grid.centre(c);
    for (let i = 1; i < line.length; i++) {
      const ab = sub(line[i], line[i - 1]);
      const t = Math.min(Math.max(dot(sub(p, line[i - 1]), ab) / (dot(ab, ab) || 1), 0), 1);
      if (Math.hypot(...sub(p, add(line[i - 1], ab, t))) <= radius) {
        labels[c] = value;
        break;
      }
    }
  }
}

// ---- From voxel routes to smooth paths ----

const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; // prettier-ignore
const unit = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Moving average of a list of values (numbers or [x,y,z]); the two ends stay where they are. */
function smoothList(list, half, rounds) {
  let cur = list;
  for (let r = 0; r < rounds; r++) {
    cur = cur.map((v, i) => {
      if (i === 0 || i === cur.length - 1) return v;
      const h = Math.min(half, i, cur.length - 1 - i);
      let acc = typeof v === 'number' ? 0 : [0, 0, 0];
      for (let j = i - h; j <= i + h; j++) {
        acc = typeof v === 'number' ? acc + cur[j] : add(acc, cur[j]);
      }
      const n = 2 * h + 1;
      return typeof v === 'number' ? acc / n : [acc[0] / n, acc[1] / n, acc[2] / n];
    });
  }
  return cur;
}

/**
 * A path from a list of "legs" (each a list of points with values attached), smoothed and resampled
 * to `samples` evenly spaced points. Returns the points and, for each, the attached values
 * interpolated, plus where each leg starts (as a fraction of the length).
 * @param {{ points: number[][], radius: number[], region: string, beat?: number[][] }[]} legs
 */
function buildPath(legs, samples) {
  const pts = [];
  const radius = [];
  const beat = [];
  const regionAt = [];
  const legStart = [];
  for (const [l, leg] of legs.entries()) {
    legStart.push(pts.length);
    leg.points.forEach((p, i) => {
      if (l > 0 && i === 0) return; // shared with the end of the previous leg
      pts.push(p);
      radius.push(leg.radius[i]);
      beat.push(leg.beat?.[i] ?? [0, 0]);
      regionAt.push(REGIONS.indexOf(leg.region));
    });
  }
  const smoothPts = smoothList(pts, 2, 2); // about ±5 mm: no corner is cut across a valve
  const smoothR = smoothList(radius, 4, 3);
  const smoothB = smoothList(
    beat.map((b) => [b[0], b[1], 0]),
    3,
    2,
  );
  // Arc length along the smoothed points.
  const acc = [0];
  for (let i = 1; i < smoothPts.length; i++) {
    acc.push(acc[i - 1] + Math.hypot(...sub(smoothPts[i], smoothPts[i - 1])));
  }
  const length = acc.at(-1);
  const at = (s) => {
    let i = 1;
    while (i < acc.length - 1 && acc[i] < s) i++;
    const t = (s - acc[i - 1]) / (acc[i] - acc[i - 1] || 1);
    return { i, t };
  };
  const out = {
    points: [],
    radius: new Float32Array(samples),
    beat: new Float32Array(samples * 2),
  };
  out.regions = new Float32Array(samples);
  for (let s = 0; s < samples; s++) {
    const { i, t } = at((s / (samples - 1)) * length);
    const lerp = (a, b) => a + (b - a) * t;
    const p = smoothPts[i - 1].map((v, k) => lerp(v, smoothPts[i][k]));
    out.points.push(p);
    out.radius[s] = lerp(smoothR[i - 1], smoothR[i]);
    out.beat[s * 2] = lerp(smoothB[i - 1][0], smoothB[i][0]);
    out.beat[s * 2 + 1] = lerp(smoothB[i - 1][1], smoothB[i][1]);
    out.regions[s] = regionAt[t < 0.5 ? i - 1 : i];
  }
  out.legStarts = legStart.map((k) => acc[k] / length);
  out.length = length;
  return out;
}

/** Tangent frames along a path (parallel transport): each point gets two unit vectors across it. */
function frames(points) {
  const n = points.length;
  const normals = [];
  const binormals = [];
  let normal = null;
  for (let i = 0; i < n; i++) {
    const t = unit(sub(points[Math.min(i + 1, n - 1)], points[Math.max(i - 1, 0)]));
    if (!normal) {
      const helper = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      normal = unit(cross(t, helper));
    }
    normal = unit(add(normal, t, -dot(normal, t)));
    normals.push(normal);
    binormals.push(cross(t, normal));
  }
  return { normals, binormals };
}

/**
 * Speed at each point (paths per second, before the beat): `speed` m/s on average, faster where the
 * lumen is narrow (the same blood through a smaller area), within limits.
 */
function ratesOf(radius, length, speed) {
  const sorted = Float32Array.from(radius).sort();
  const median = sorted[sorted.length >> 1] || 1;
  return Float32Array.from(radius, (r) => {
    const v = speed * Math.min(Math.max((median / Math.max(r, 1e-4)) ** 2, 0.35), 2.5);
    return v / length;
  });
}

/**
 * Speed at each point for a lung path (paths per second, before the beat). A lung path stands for a
 * whole branching tree, whose total cross-section is about the same in its arteries and veins, so
 * continuity does not apply point by point: the same speed in both, and half of it in the
 * capillary bed, where the blood slows down for the gas exchange.
 */
function lungRatesOf(regions, length, speed) {
  const bed = REGIONS.indexOf('capillary');
  const factors = Float32Array.from(regions, (r) => (r === bed ? 0.5 : 1));
  const mean = factors.reduce((s, x) => s + 1 / x, 0) / factors.length; // time per point
  return Float32Array.from(factors, (x) => (speed * x * mean) / length);
}

function finishPath(raw, { speed, ramp, weight, lung = false }) {
  const { normals, binormals } = frames(raw.points);
  return {
    points: raw.points,
    normals,
    binormals,
    radius: raw.radius,
    rates: lung
      ? lungRatesOf(raw.regions, raw.length, speed)
      : ratesOf(raw.radius, raw.length, speed),
    regions: raw.regions,
    beat: raw.beat,
    length: raw.length,
    ramp,
    weight,
  };
}

// ---- The heart ----

function heartPaths(triangles, samples) {
  const ids = [...new Set(structuresOf(HEART))];
  // Vessels first, then the chambers, then the valves: where they overlap, the later one counts.
  const order = [
    ...ids.filter((id) => !/atrium|ventricle|valve/.test(id)),
    ...ids.filter((id) => /atrium|ventricle/.test(id)),
    ...ids.filter((id) => /valve/.test(id)),
  ];
  const { grid, labels, label } = voxelise(triangles, order);
  const cell = grid.cell;
  // The valve meshes are the leaflets only, and the cavities stop short of the valve ring (by up to
  // 2 cm in this model): the opening the blood goes through belongs to no structure. Fill it with
  // a channel, a cylinder from the chamber before the valve, through the middle of the leaflets,
  // to the chamber or vessel after it, as wide as a real valve opening (about 0.3 of the leaflets'
  // size: 11-13 mm radius for the inlet valves, 7 mm for the outlet valves).
  for (const side of HEART.sides) {
    const valves = [
      [side.inlet, side.atrium, side.ventricle],
      [side.outlet, side.ventricle, side.arteries[0][0][0]],
    ];
    for (const [valve, before, after] of valves) {
      const leaflets = maskOf(labels, [label(valve)]);
      const centre = centroid(grid, leaflets);
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let c = 0; c < grid.size; c++) {
        if (!leaflets[c]) continue;
        grid.centre(c).forEach((v, k) => {
          lo[k] = Math.min(lo[k], v);
          hi[k] = Math.max(hi[k], v);
        });
      }
      const radius = 0.3 * ((hi[0] - lo[0] + hi[1] - lo[1] + hi[2] - lo[2]) / 3);
      // Each end: the nearest cell of the chamber on that side, a little way in.
      const end = (id) => {
        const mask = maskOf(labels, [label(id)]);
        const near = grid.centre(snap(grid, mask, centre));
        const dir = unit(sub(near, centre));
        return add(near, dir, 2 * cell);
      };
      const a = end(before);
      const b = end(after);
      fillChannel(grid, labels, [a, centre, b], radius, label(valve));
    }
  }
  const blood = Uint8Array.from(labels, (l) => (l ? 1 : 0));
  const depth = wallDistance(grid, blood);
  const cost = centreCost(depth);
  const centreOf = (id) => centroid(grid, maskOf(labels, [label(id)]));
  const atriaLabels = new Set(HEART.sides.map((s) => label(s.atrium)));
  const ventricleLabels = new Set(HEART.sides.map((s) => label(s.ventricle)));
  // Grown by two cells: the valve leaflets do not always touch the cavities on either side.
  const masks = new Map();
  const allowedFor = (idList, cells = 2) => {
    const key = `${idList.join()}/${cells}`;
    if (!masks.has(key)) masks.set(key, grow(grid, maskOf(labels, idList.map(label)), cells));
    return masks.get(key);
  };
  // The structures do not always touch (a vein may stop a few millimetres short of its atrium):
  // if no route is found, bridge wider gaps, up to about a centimetre.
  const route = (idList, from, to) => {
    for (const cells of [2, 4, 6]) {
      const found = findPath(grid, allowedFor(idList, cells), cost, from, to);
      if (found) return found;
    }
    return null;
  };
  const leg = (cells, region) => ({
    region,
    points: cells.map((c) => grid.centre(c)),
    radius: cells.map((c) => Math.max(0.8 * depth[c] * cell, 0.8e-3)),
    beat: cells.map((c) => [atriaLabels.has(labels[c]) ? 1 : 0, ventricleLabels.has(labels[c]) ? 1 : 0]), // prettier-ignore
  });

  const paths = [];
  for (const side of HEART.sides) {
    const inletAt = snap(grid, allowedFor([side.atrium, side.inlet, side.ventricle]), centreOf(side.inlet), depth, 3 * cell); // prettier-ignore
    const outletAt = snap(grid, allowedFor([side.ventricle, side.outlet, side.arteries[0][0][0]]), centreOf(side.outlet), depth, 3 * cell); // prettier-ignore
    // Down towards the apex: 60 % of the way from the inlet valve to the farthest point of the
    // ventricle, in the middle of the cavity. Inflow and outflow make a loop through it.
    const ventricle = maskOf(labels, [label(side.ventricle)]);
    const inletP = grid.centre(inletAt);
    let apex = -1;
    let far = -1;
    for (let c = 0; c < grid.size; c++) {
      if (!ventricle[c]) continue;
      const d = Math.hypot(...sub(grid.centre(c), inletP));
      if (d > far) [far, apex] = [d, c];
    }
    const apical = snap(grid, ventricle, add(inletP, sub(grid.centre(apex), inletP), 0.6), depth, 4 * cell); // prettier-ignore
    if ([inletAt, outletAt, apex, apical].some((c) => c < 0)) return null;

    // Starts: each vein's far end (each pulmonary vein separately), with its share of the flow.
    const atriumCentre = centreOf(side.atrium);
    const starts = [];
    for (const [vein, share] of side.veins) {
      const parts = components(grid, maskOf(labels, [label(vein)])).filter(
        (p, i, all) => i < 2 && p.size >= 0.15 * all[0].size,
      );
      const total = parts.reduce((s, p) => s + p.size, 0);
      for (const p of parts) {
        starts.push({ vein, cell: farEnd(grid, p.part, depth, atriumCentre), share: (share * p.size) / total }); // prettier-ignore
      }
    }
    // Ends: each artery's far end.
    const ends = side.arteries.map(([chain, share]) => {
      const last = maskOf(labels, [label(chain.at(-1))]);
      const before = chain.length > 1 ? centreOf(chain.at(-2)) : grid.centre(outletAt);
      return { chain, cell: farEnd(grid, last, depth, before), share };
    });

    const toInlet = new Map();
    const inflow = route([side.inlet, side.ventricle], inletAt, apical);
    const outflow = route([side.ventricle, side.outlet, side.arteries[0][0][0]], apical, outletAt); // prettier-ignore
    if (!inflow || !outflow) return null;
    for (const start of starts) {
      const cells = route([start.vein, side.atrium, side.inlet], start.cell, inletAt); // prettier-ignore
      if (!cells) return null;
      toInlet.set(start, cells);
    }
    for (const end of ends) {
      const out = route([side.outlet, ...end.chain], outletAt, end.cell);
      if (!out) return null;
      for (const start of starts) {
        const atrial = toInlet.get(start);
        // The last stretch of the atrium, towards the valve, fills the ventricle (inflow); before
        // that, the blood is venous return into the atrium.
        const split = Math.round(atrial.length * 0.7);
        const raw = buildPath(
          [
            leg(atrial.slice(0, split + 1), 'vein'),
            leg(atrial.slice(split), 'inflow'),
            leg(inflow, 'inflow'),
            leg(outflow, 'outflow'),
            leg(out, 'artery'),
          ],
          samples,
        );
        paths.push(
          finishPath(raw, {
            speed: HEART.speed,
            ramp: side.oxygen === 'low' ? [2, 3] : [-2, -1], // always blue / always red
            weight: start.share * end.share,
          }),
        );
      }
    }
  }
  return paths;
}

// ---- The lungs ----

const TIPS_PER_LOBE = 4;

function lungPaths(triangles, samples) {
  const {
    grid,
    labels: lobeLabels,
    label,
  } = voxelise(
    triangles,
    LUNGS.sides.flatMap((s) => s.lobes),
    CELLS_ACROSS,
  );
  // The bronchi overlap the lobes: voxelised on their own, in the same grid.
  const bronchiLabels = new Uint8Array(grid.size);
  LUNGS.sides.forEach((s, i) => fillSurface(grid, triangles[s.bronchi], bronchiLabels, i + 1));
  const cell = grid.cell;
  const paths = [];

  for (const [sideIndex, side] of LUNGS.sides.entries()) {
    const bronchi = Uint8Array.from(bronchiLabels, (l) => (l === sideIndex + 1 ? 1 : 0));
    const lobes = maskOf(lobeLabels, side.lobes.map(label));
    const bronchiDepth = wallDistance(grid, bronchi);
    const outsideBronchi = wallDistance(
      grid,
      Uint8Array.from(bronchi, (v) => 1 - v),
    );
    const lobeDepth = wallDistance(grid, lobes);
    const tree = grow(grid, bronchi, 1);
    // The hilum: where the main bronchus enters the lung. The most medial bronchus cell that
    // touches a lobe (higher up, towards the trachea, the bronchus is outside the lung).
    const nearLobes = grow(grid, lobes, 2);
    let root = -1;
    let best = -Infinity;
    for (let c = 0; c < grid.size; c++) {
      if (!bronchi[c] || !nearLobes[c]) continue;
      const score = side.medial * grid.centre(c)[0];
      if (score > best) [best, root] = [score, c];
    }
    if (root < 0) return null;
    const rootP = grid.centre(root);
    const { dist, prev } = shortestPaths(grid, tree, centreCost(bronchiDepth, 4), root);
    const chain = (c) => {
      const cells = [];
      for (let x = c; x !== -1; x = prev[x]) cells.push(x);
      return cells.reverse();
    };
    // Branch tips: cells of the tree farther from the hilum than all their neighbours.
    let maxDist = 0;
    for (let c = 0; c < grid.size; c++) if (tree[c] && dist[c] < Infinity) maxDist = Math.max(maxDist, dist[c]); // prettier-ignore
    const [nx, ny] = grid.n;
    const around = [];
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy || dz) around.push(dx + nx * (dy + ny * dz)); // prettier-ignore
    const tipsByLobe = new Map(side.lobes.map((l) => [l, []]));
    for (let c = 0; c < grid.size; c++) {
      if (!tree[c] || !(dist[c] < Infinity) || dist[c] < 0.25 * maxDist) continue;
      if (around.some((d) => tree[c + d] && dist[c + d] > dist[c])) continue;
      const id = side.lobes.find((l) => label(l) === lobeLabels[c]); // tips outside a lobe: skipped
      if (id) tipsByLobe.get(id).push(c);
    }
    // Veins leave the hilum below and in front of the bronchus.
    const exitAllowed = grow(grid, lobes, 2);
    for (let c = 0; c < grid.size; c++) if (bronchi[c]) exitAllowed[c] = 1;
    const veinExit = snap(grid, exitAllowed, add(rootP, [0, -0.025, 0.012]));
    const bedCost = centreCost(lobeDepth, 3);
    const veinCost = Float32Array.from(
      lobeDepth,
      (d, c) => 1 + 6 / (d + 0.3) ** 2 + 8 * Math.exp(-outsideBronchi[c] / 2),
    );

    for (const lobeId of side.lobes) {
      const lobeMask = maskOf(lobeLabels, [label(lobeId)]);
      let tips = tipsByLobe.get(lobeId);
      if (!tips.length) {
        // No branch tip inside this lobe: the bronchus cell nearest its middle.
        tips = [snap(grid, bronchi, centroid(grid, lobeMask))];
      }
      // Spread the chosen tips over the lobe: farthest-point sampling, from the deepest branch.
      tips.sort((a, b) => dist[b] - dist[a]);
      const chosen = [tips[0]];
      while (chosen.length < Math.min(TIPS_PER_LOBE, tips.length)) {
        let pick = -1;
        let pickD = -1;
        for (const t of tips) {
          const d = Math.min(...chosen.map((c) => Math.hypot(...sub(grid.centre(t), grid.centre(c))))); // prettier-ignore
          if (d > pickD) [pickD, pick] = [d, t];
        }
        chosen.push(pick);
      }
      const volume = lobeMask.reduce((s, v) => s + v, 0);
      const bed = grow(grid, lobeMask, 1);
      for (const c of bed.keys()) if (bronchi[c]) bed[c] = 1;
      for (const tip of chosen) {
        const artery = chain(tip);
        // The capillary bed: on, past the last branch, towards the lobe's surface.
        const back = grid.centre(artery[Math.max(0, artery.length - 12)]);
        const tipP = grid.centre(tip);
        const target = snap(grid, lobeMask, add(tipP, unit(sub(tipP, back)), 0.025));
        const capillary = findPath(grid, bed, bedCost, tip, target);
        const vein = findPath(grid, exitAllowed, veinCost, target, veinExit);
        if (!capillary || !vein) continue;
        // The artery runs alongside its bronchus, on its upper side.
        const arteryPoints = artery.map((c) => {
          const r = bronchiDepth[c] * cell;
          return add(grid.centre(c), [0, 1, 0], r + 0.0015);
        });
        const raw = buildPath(
          [
            { region: 'artery', points: arteryPoints, radius: artery.map((c) => Math.min(Math.max(0.8 * bronchiDepth[c] * cell, 1.5e-3), 6e-3)) }, // prettier-ignore
            { region: 'capillary', points: capillary.map((c) => grid.centre(c)), radius: capillary.map(() => 5e-3) }, // prettier-ignore
            { region: 'vein', points: vein.map((c) => grid.centre(c)), radius: vein.map((c) => Math.min(Math.max(0.5 * lobeDepth[c] * cell, 1e-3), 5e-3)) }, // prettier-ignore
          ],
          samples,
        );
        const [, bedStart, veinStart] = raw.legStarts;
        paths.push(
          finishPath(raw, {
            speed: LUNGS.speed,
            lung: true,
            ramp: [bedStart, bedStart + 0.8 * (veinStart - bedStart)], // oxygen taken up in the bed
            weight: volume / chosen.length,
          }),
        );
      }
    }
  }
  return paths.length ? paths : null;
}

/**
 * The flow paths of an organ, from its structures' triangles (in the model's own coordinates, so
 * the flow can be the model's sibling with the same transform).
 * @param {string} organ 'heart' or 'lungs' (see FLOWS)
 * @param {Record<string, Float32Array>} triangles 9 numbers per triangle, for each structure of
 *   the organ's flow (FLOWS[i].structures)
 * @param {number} [samples]
 * @returns {{ organ: string, beats: boolean, paths: object[] } | null} null if the structures do
 *   not connect. Each path: `points`, `normals` and `binormals` ([x, y, z] per point), and per
 *   point `radius` (lumen, metres), `rates` (paths per second before the beat), `regions`, `beat`
 *   (how much it follows the atria and the ventricles); then `length` (metres), `ramp` (where
 *   along it the colour goes from blue to red) and `weight` (its share of the blood)
 */
export function pathsFromTriangles(organ, triangles, samples = SAMPLES_PER_PATH) {
  const flow = FLOWS.find((f) => f.organ === organ);
  if (!flow || flow.structures.some((id) => !triangles[id]?.length)) return null;
  const paths =
    flow.spec === HEART ? heartPaths(triangles, samples) : lungPaths(triangles, samples);
  return paths?.length ? { organ: flow.organ, beats: flow.beats, paths } : null;
}

/**
 * The particle data for the compute shader.
 * @param {object[]} paths from buildFlowPaths
 * @param {number} count
 * @param {() => number} [random] replaced in tests
 */
export function particleData(paths, count, random = Math.random) {
  const samples = paths[0].points.length;
  const perSample = (fill) => {
    const out = new Float32Array(paths.length * samples * 3);
    paths.forEach((p, k) =>
      fill(p).forEach((v, i) => {
        const at = (k * samples + i) * 3;
        if (v.toArray) v.toArray(out, at);
        else out.set(v, at);
      }),
    );
    return out;
  };
  const perSample1 = (key, width = 1) => {
    const out = new Float32Array(paths.length * samples * width);
    paths.forEach((p, k) => out.set(p[key], k * samples * width));
    return out;
  };
  // Particles per path in proportion to the blood it carries (largest remainders).
  const total = paths.reduce((s, p) => s + p.weight, 0);
  const exact = paths.map((p) => (p.weight / total) * count);
  const share = exact.map(Math.floor);
  const order = exact.map((e, i) => [e - share[i], i]).sort((a, b) => b[0] - a[0]);
  for (let r = count - share.reduce((s, n) => s + n, 0), k = 0; r > 0; r--, k++) share[order[k][1]]++; // prettier-ignore

  const path = new Float32Array(count);
  const phase = new Float32Array(count);
  const speed = new Float32Array(count);
  const disk = new Float32Array(count * 2);
  const ramp = new Float32Array(count * 2);
  const lag = new Float32Array(count);
  let i = 0;
  share.forEach((n, p) => {
    for (let k = 0; k < n; k++, i++) {
      path[i] = p;
      phase[i] = random();
      // A point of the lumen's cross-section, uniform over the disk (radius 0.9 of the lumen).
      const r = 0.9 * Math.sqrt(random());
      const a = 2 * Math.PI * random();
      disk[i * 2] = r * Math.cos(a);
      disk[i * 2 + 1] = r * Math.sin(a);
      // Blunted Poiseuille profile, averaging 1 over the disk: faster in the middle.
      const profile = (1 - 0.8 * (r / 0.9) ** 2) / 0.6;
      speed[i] = profile * (0.92 + 0.16 * random());
      // Where this particle feels the boundaries between regions, shifted by up to ±LAG points: a
      // filling ventricle fills all through, instead of every particle stopping at one place.
      lag[i] = (2 * random() - 1) * LAG;
      ramp[i * 2] = paths[p].ramp[0];
      ramp[i * 2 + 1] = paths[p].ramp[1];
    }
  });
  return {
    samples,
    points: perSample((p) => p.points),
    normals: perSample((p) => p.normals),
    binormals: perSample((p) => p.binormals),
    radius: perSample1('radius'),
    rates: perSample1('rates'),
    regions: perSample1('regions'),
    beat: perSample1('beat', 2),
    path,
    phase,
    speed,
    disk,
    ramp,
    lag,
  };
}
