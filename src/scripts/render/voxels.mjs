// Track A: voxel tools for the blood flow (flow.mjs). They turn the organ's closed meshes (the
// cavities of the heart, the lumens of the great vessels, the lung lobes) into a grid of small
// cubes, measure how far each cube is from the wall, and find the path through the middle of a
// vessel or chamber. Pure CPU code, run once when the flow is first shown; no GPU, no DOM.

/** Steps to the 26 neighbours of a cell, with their lengths (in cells). */
const NEIGHBOURS = [];
for (let dz = -1; dz <= 1; dz++) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx || dy || dz) NEIGHBOURS.push([dx, dy, dz, Math.hypot(dx, dy, dz)]);
    }
  }
}

/**
 * A regular grid over a box.
 * @param {{ min: {x,y,z}, max: {x,y,z} }} box in model units (metres)
 * @param {number} cell edge of one cell, metres
 */
export function createGrid(box, cell) {
  const min = [box.min.x - cell, box.min.y - cell, box.min.z - cell];
  const n = [
    Math.ceil((box.max.x - box.min.x) / cell) + 3,
    Math.ceil((box.max.y - box.min.y) / cell) + 3,
    Math.ceil((box.max.z - box.min.z) / cell) + 3,
  ];
  const size = n[0] * n[1] * n[2];
  const strideY = n[0];
  const strideZ = n[0] * n[1];
  return {
    min,
    n,
    cell,
    size,
    index: (i, j, k) => i + j * strideY + k * strideZ,
    /** [i, j, k] of a cell index. */
    ijk(c) {
      const k = Math.floor(c / strideZ);
      const r = c - k * strideZ;
      const j = Math.floor(r / strideY);
      return [r - j * strideY, j, k];
    },
    /** Centre of cell c, in model units. */
    centre(c) {
      const [i, j, k] = this.ijk(c);
      return [min[0] + (i + 0.5) * cell, min[1] + (j + 0.5) * cell, min[2] + (k + 0.5) * cell];
    },
    /** The cell holding point p ([x, y, z]), or -1 outside the grid. */
    cellAt(p) {
      const i = Math.floor((p[0] - min[0]) / cell);
      const j = Math.floor((p[1] - min[1]) / cell);
      const k = Math.floor((p[2] - min[2]) / cell);
      if (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]) return -1;
      return i + j * strideY + k * strideZ;
    },
  };
}

/**
 * Marks the cells inside a closed surface. For each axis, rays along it through the cell centres
 * cross the surface; a cell is inside where the number of crossings before it is odd. Each axis
 * votes and a cell needs two votes out of three, so a small hole in a mesh does not leave a streak.
 * @param {ReturnType<typeof createGrid>} grid
 * @param {Float32Array | number[]} triangles 9 numbers per triangle, in model units
 * @param {Uint8Array} out set to `value` where inside (left alone elsewhere)
 * @param {number} value
 */
export function fillSurface(grid, triangles, out, value) {
  const votes = new Uint8Array(grid.size);
  for (let axis = 0; axis < 3; axis++) castAxis(grid, triangles, axis, votes);
  for (let c = 0; c < grid.size; c++) if (votes[c] >= 2) out[c] = value;
}

function castAxis(grid, tris, axis, votes) {
  const { min, n, cell } = grid;
  const a = axis;
  const b = (axis + 1) % 3;
  const c = (axis + 2) % 3;
  const nb = n[b];
  const columns = new Array(nb * n[c]);
  // A tiny shift of the rays, so none goes exactly through a vertex or along an edge.
  const eb = cell * 1.3e-4;
  const ec = cell * 0.7e-4;
  for (let t = 0; t < tris.length; t += 9) {
    const pb0 = tris[t + b], pb1 = tris[t + 3 + b], pb2 = tris[t + 6 + b]; // prettier-ignore
    const pc0 = tris[t + c], pc1 = tris[t + 3 + c], pc2 = tris[t + 6 + c]; // prettier-ignore
    const area = (pb1 - pb0) * (pc2 - pc0) - (pb2 - pb0) * (pc1 - pc0);
    if (Math.abs(area) < 1e-18) continue; // seen edge-on: no ray crosses it
    const jb0 = Math.max(0, Math.ceil((Math.min(pb0, pb1, pb2) - min[b] - eb) / cell - 0.5));
    const jb1 = Math.min(nb - 1, Math.floor((Math.max(pb0, pb1, pb2) - min[b] - eb) / cell - 0.5));
    const jc0 = Math.max(0, Math.ceil((Math.min(pc0, pc1, pc2) - min[c] - ec) / cell - 0.5));
    const jc1 = Math.min(
      n[c] - 1,
      Math.floor((Math.max(pc0, pc1, pc2) - min[c] - ec) / cell - 0.5),
    );
    for (let jc = jc0; jc <= jc1; jc++) {
      const yc = min[c] + (jc + 0.5) * cell + ec;
      for (let jb = jb0; jb <= jb1; jb++) {
        const yb = min[b] + (jb + 0.5) * cell + eb;
        // Barycentric coordinates of the ray in the triangle's shadow.
        const w0 = ((pb1 - yb) * (pc2 - yc) - (pb2 - yb) * (pc1 - yc)) / area;
        const w1 = ((pb2 - yb) * (pc0 - yc) - (pb0 - yb) * (pc2 - yc)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const hit = w0 * tris[t + a] + w1 * tris[t + 3 + a] + w2 * tris[t + 6 + a];
        const key = jb + jc * nb;
        (columns[key] ??= []).push(hit);
      }
    }
  }
  const stride = [1, n[0], n[0] * n[1]];
  for (let key = 0; key < columns.length; key++) {
    const hits = columns[key];
    if (!hits || hits.length < 2) continue;
    hits.sort((x, y) => x - y);
    const jb = key % nb;
    const jc = (key - jb) / nb;
    const base = jb * stride[b] + jc * stride[c];
    for (let h = 0; h + 1 < hits.length; h += 2) {
      const i0 = Math.max(0, Math.ceil((hits[h] - min[a]) / cell - 0.5));
      const i1 = Math.min(n[a] - 1, Math.floor((hits[h + 1] - min[a]) / cell - 0.5));
      for (let i = i0; i <= i1; i++) votes[base + i * stride[a]]++;
    }
  }
}

/**
 * Distance of every cell of `mask` to the nearest cell outside it, in cells (a chamfer transform:
 * two passes over the grid, close to the true distance within a few per cent). 0 outside the mask;
 * the grid's border counts as outside.
 * @param {ReturnType<typeof createGrid>} grid
 * @param {Uint8Array} mask non-zero = inside
 */
export function wallDistance(grid, mask) {
  const [nx, ny, nz] = grid.n;
  const plane = nx * ny;
  const d = new Float32Array(grid.size);
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1, c = 1 + nx * j + plane * k; i < nx - 1; i++, c++) d[c] = mask[c] ? 1e9 : 0;
    }
  }
  const half = NEIGHBOURS.slice(0, 13); // the neighbours before a cell in scan order
  const offsets = Int32Array.from(half, ([dx, dy, dz]) => dx + nx * dy + plane * dz);
  const lengths = Float32Array.from(half, (n) => n[3]);
  for (let c = 0; c < grid.size; c++) {
    if (d[c] === 0) continue;
    let best = d[c];
    for (let n = 0; n < 13; n++) {
      const v2 = d[c + offsets[n]] + lengths[n];
      if (v2 < best) best = v2;
    }
    d[c] = best;
  }
  for (let c = grid.size - 1; c >= 0; c--) {
    if (d[c] === 0) continue;
    let best = d[c];
    for (let n = 0; n < 13; n++) {
      const v2 = d[c - offsets[n]] + lengths[n];
      if (v2 < best) best = v2;
    }
    d[c] = best;
  }
  return d;
}

/** A binary min-heap of (key, value) pairs in typed arrays, for Dijkstra. */
function createHeap(capacity) {
  let keys = new Float64Array(capacity);
  let vals = new Int32Array(capacity);
  let size = 0;
  const grow = () => {
    const k = new Float64Array(keys.length * 2);
    const v = new Int32Array(vals.length * 2);
    k.set(keys);
    v.set(vals);
    keys = k;
    vals = v;
  };
  return {
    get size() {
      return size;
    },
    push(key, val) {
      if (size === keys.length) grow();
      let i = size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (keys[p] <= key) break;
        keys[i] = keys[p];
        vals[i] = vals[p];
        i = p;
      }
      keys[i] = key;
      vals[i] = val;
    },
    /** Removes the smallest pair; returns its value (its key is in `last`). */
    pop() {
      const top = vals[0];
      this.last = keys[0];
      const key = keys[--size];
      const val = vals[size];
      let i = 0;
      for (;;) {
        let m = 2 * i + 1;
        if (m >= size) break;
        if (m + 1 < size && keys[m + 1] < keys[m]) m++;
        if (keys[m] >= key) break;
        keys[i] = keys[m];
        vals[i] = vals[m];
        i = m;
      }
      keys[i] = key;
      vals[i] = val;
      return top;
    },
    last: 0,
  };
}

/**
 * Shortest paths from `from` through the allowed cells, where entering a cell costs its `cost`
 * times the step length. With a cost that is high near the walls, the paths keep to the middle of
 * the vessels and chambers. With a target, the search is an A* (straight-line distance as the
 * estimate; every cost is at least 1, so the path found is still the cheapest).
 * @param {ReturnType<typeof createGrid>} grid
 * @param {Uint8Array} allowed non-zero = may be crossed (cells on the grid's border never are)
 * @param {Float32Array} cost per cell, >= 1
 * @param {number} from start cell
 * @param {number} [to] stop as soon as this cell is reached (-1: explore everything)
 * @returns {{ dist: Float32Array, prev: Int32Array }} `prev`: the cell before, -1 at the start
 */
export function shortestPaths(grid, allowed, cost, from, to = -1) {
  const ws = {
    dist: new Float32Array(grid.size).fill(Infinity),
    prev: new Int32Array(grid.size).fill(-1),
    done: new Uint8Array(grid.size),
    touched: null,
  };
  search(grid, allowed, cost, from, to, ws);
  return { dist: ws.dist, prev: ws.prev };
}

/** Dijkstra / A* into the workspace's arrays; records the cells it changes in `touched`. */
function search(grid, allowed, cost, from, to, ws) {
  const [nx, ny, nz] = grid.n;
  const plane = nx * ny;
  const offsets = new Int32Array(NEIGHBOURS.map(([dx, dy, dz]) => dx + nx * dy + plane * dz));
  const lengths = Float64Array.from(NEIGHBOURS, (n) => n[3]);
  const { dist, prev, done, touched } = ws;
  const heap = createHeap(4096);
  const ti = to >= 0 ? to % nx : 0;
  const tj = to >= 0 ? Math.floor(to / nx) % ny : 0;
  const tk = to >= 0 ? Math.floor(to / plane) : 0;
  const estimate = (c) => {
    if (to < 0) return 0;
    const i = c % nx;
    const j = Math.floor(c / nx) % ny;
    const k = Math.floor(c / plane);
    return Math.hypot(i - ti, j - tj, k - tk);
  };
  const inside = (c) => {
    const i = c % nx;
    const j = Math.floor(c / nx) % ny;
    const k = Math.floor(c / plane);
    return i > 0 && j > 0 && k > 0 && i < nx - 1 && j < ny - 1 && k < nz - 1;
  };
  dist[from] = 0;
  touched?.push(from);
  heap.push(estimate(from), from);
  while (heap.size) {
    const c = heap.pop();
    if (done[c]) continue;
    done[c] = 1;
    if (c === to) break;
    if (!inside(c)) continue; // the border: its neighbours would wrap round
    const dc = dist[c];
    const cc = cost[c];
    for (let n = 0; n < 26; n++) {
      const m = c + offsets[n];
      if (!allowed[m] || done[m]) continue;
      const d = dc + lengths[n] * 0.5 * (cc + cost[m]);
      if (d < dist[m]) {
        if (touched && dist[m] === Infinity) touched.push(m);
        dist[m] = d;
        prev[m] = c;
        heap.push(d + estimate(m), m);
      }
    }
  }
}

// Reused between searches on the same grid, so a run of searches does not allocate (and
// garbage-collect) millions of cells each time.
const workspaces = new WeakMap();

/**
 * The cells from `from` to `to` along the cheapest route (see shortestPaths), or null if `to`
 * cannot be reached.
 * @returns {number[] | null}
 */
export function findPath(grid, allowed, cost, from, to) {
  if (from === to) return [from];
  if (from < 0 || to < 0) return null;
  let ws = workspaces.get(grid);
  if (!ws) {
    ws = {
      dist: new Float32Array(grid.size).fill(Infinity),
      prev: new Int32Array(grid.size).fill(-1),
      done: new Uint8Array(grid.size),
      touched: [],
    };
    workspaces.set(grid, ws);
  }
  search(grid, allowed, cost, from, to, ws);
  let cells = null;
  if (ws.prev[to] !== -1) {
    cells = [];
    for (let c = to; c !== -1; c = ws.prev[c]) cells.push(c);
    cells.reverse();
  }
  for (const c of ws.touched) {
    ws.dist[c] = Infinity;
    ws.prev[c] = -1;
    ws.done[c] = 0;
  }
  ws.touched.length = 0;
  return cells;
}

/** Cells reachable in `steps` face-steps from the mask (a dilation), as a new mask. */
export function grow(grid, mask, steps) {
  const [nx, ny] = grid.n;
  const plane = nx * ny;
  const size = grid.size;
  let current = new Uint8Array(size);
  for (let c = 0; c < size; c++) current[c] = mask[c] ? 1 : 0;
  for (let s = 0; s < steps; s++) {
    const next = current.slice();
    for (let c = 0; c < size; c++) {
      if (!current[c]) continue;
      if (c >= 1) next[c - 1] = 1;
      if (c + 1 < size) next[c + 1] = 1;
      if (c >= nx) next[c - nx] = 1;
      if (c + nx < size) next[c + nx] = 1;
      if (c >= plane) next[c - plane] = 1;
      if (c + plane < size) next[c + plane] = 1;
    }
    current = next;
  }
  return current;
}

/**
 * The cell of `mask` closest to point p, preferring cells far from the wall: among the mask cells
 * within `reach` metres of p (or the nearest one if none is that close), the one with the
 * largest wall distance.
 * @param {Float32Array} [depth] wall distance; without it, simply the nearest cell
 * @returns {number} -1 if the mask is empty
 */
export function snap(grid, mask, p, depth = null, reach = 0) {
  const [nx, ny, nz] = grid.n;
  const { min, cell } = grid;
  let nearest = -1;
  let nearestD = Infinity;
  let deepest = -1;
  for (let k = 0, c = 0; k < nz; k++) {
    const dz = min[2] + (k + 0.5) * cell - p[2];
    for (let j = 0; j < ny; j++) {
      const dy = min[1] + (j + 0.5) * cell - p[1];
      for (let i = 0; i < nx; i++, c++) {
        if (!mask[c]) continue;
        const dx = min[0] + (i + 0.5) * cell - p[0];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < nearestD) {
          nearestD = d;
          nearest = c;
        }
        if (depth && d <= reach && (deepest < 0 || depth[c] > depth[deepest])) deepest = c;
      }
    }
  }
  return deepest >= 0 ? deepest : nearest;
}
