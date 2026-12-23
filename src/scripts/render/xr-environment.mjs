// Track A: what the phone has understood of the room, shown in AR. WebXR plane detection gives flat
// surfaces (floor, table, wall) as polygons; mesh detection gives the scanned shape of the room as
// triangles. Both are redrawn only when the browser says they changed.
import * as THREE from 'three/webgpu';
import { createPlaneGridMaterial, createScanMeshMaterial } from './shaders.mjs';
import { PLANE_COLOURS } from './xr-planes.mjs';

/**
 * Geometry of a detected plane. WebXR gives its outline in the plane's own space, on the XZ
 * plane (Y is the surface normal), in metres.
 * @param {{ x: number, z: number }[]} polygon
 */
export function planeGeometry(polygon) {
  // ShapeGeometry is built in XY; rotating it by -90° about X sends (x, y) to (x, 0, -y),
  // so y = -z puts each point back at (x, 0, z).
  const shape = new THREE.Shape(polygon.map((p) => new THREE.Vector2(p.x, -p.z)));
  return new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2);
}

/**
 * Geometry of a detected mesh.
 * @param {Float32Array} vertices x, y, z for each vertex, in the mesh's space
 * @param {Uint32Array} indices three per triangle
 */
export function scanGeometry(vertices, indices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices), 3));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
  return geometry;
}

/**
 * Keeps one Three.js mesh per tracked item (plane or mesh) in step with the browser's set.
 * @param {Set<object> | undefined} items this frame's detected planes or meshes
 * @param {Map<object, { mesh: THREE.Mesh, changed: number }>} shown
 * @param {object} options `material`: one material, or a function giving each item its own
 * (planes are tinted by kind); also used for the room occluders (xr-room-mesh.mjs)
 */
export function sync(items, shown, { group, material, build, space, frame, referenceSpace }) {
  const pick = typeof material === 'function' ? material : () => material;
  const current = items ?? new Set();
  for (const [item, entry] of shown) {
    if (current.has(item)) continue;
    group.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    shown.delete(item);
  }
  for (const item of current) {
    let entry = shown.get(item);
    if (!entry) {
      entry = { mesh: new THREE.Mesh(new THREE.BufferGeometry(), pick(item)), changed: -1 };
      entry.mesh.matrixAutoUpdate = false; // set from the item's pose
      entry.mesh.renderOrder = -500;
      shown.set(item, entry);
      group.add(entry.mesh);
    }
    if (entry.changed !== item.lastChangedTime) {
      entry.mesh.geometry.dispose();
      entry.mesh.geometry = build(item);
      entry.changed = item.lastChangedTime;
    }
    entry.mesh.material = pick(item); // a plane's kind can change as the room is understood
    const pose = frame.getPose(space(item), referenceSpace);
    entry.mesh.visible = Boolean(pose);
    if (pose) entry.mesh.matrix.fromArray(pose.transform.matrix);
  }
}

/**
 * @param {{ kindOf?: (plane: object) => string }} [options] `kindOf` (xr-planes.mjs) gives each
 * plane its kind, drawn in that kind's colour (PLANE_COLOURS)
 */
export function createEnvironmentView({ kindOf = null } = {}) {
  const group = new THREE.Group();
  group.name = 'ar-environment';
  const planeMaterial = createPlaneGridMaterial();
  const kindMaterials = new Map(
    Object.entries(PLANE_COLOURS).map(([kind, colour]) => [
      kind,
      createPlaneGridMaterial({ colour }),
    ]),
  );
  const planeMaterialFor = kindOf
    ? (plane) => kindMaterials.get(kindOf(plane)) ?? planeMaterial
    : planeMaterial;
  const scanMaterial = createScanMeshMaterial();
  const planes = new Map();
  const meshes = new Map();

  function clear(shown) {
    for (const { mesh } of shown.values()) {
      group.remove(mesh);
      mesh.geometry.dispose();
    }
    shown.clear();
  }

  return {
    group,
    /** Call once per XR frame. */
    update(frame, referenceSpace) {
      if (!frame) return;
      try {
        sync(frame.detectedPlanes, planes, {
          group,
          material: planeMaterialFor,
          build: (p) => planeGeometry(p.polygon),
          space: (p) => p.planeSpace,
          frame,
          referenceSpace,
        });
        sync(frame.detectedMeshes, meshes, {
          group,
          material: scanMaterial,
          build: (m) => scanGeometry(m.vertices, m.indices),
          space: (m) => m.meshSpace,
          frame,
          referenceSpace,
        });
      } catch (error) {
        console.warn('AR plane or mesh detection failed:', error);
      }
    },
    /** Shows or hides the grid and the wireframe (detection itself goes on). */
    setVisible(visible) {
      group.visible = visible;
    },
    counts: () => ({ planes: planes.size, meshes: meshes.size }),
    stop() {
      clear(planes);
      clear(meshes);
    },
    dispose() {
      this.stop();
      planeMaterial.dispose();
      kindMaterials.forEach((m) => m.dispose());
      scanMaterial.dispose();
    },
  };
}
