// Track A: the room mesh from WebXR mesh detection (XRFrame.detectedMeshes) used for more than the
// wireframe (xr-environment.mjs draws that):
// - occlusion on headsets: the Quest scans the room as meshes but gives no CPU depth image, so the
//   depth occlusion of xr-depth.mjs cannot run there. The same meshes drawn into the depth buffer
//   only (createOccluderMaterial) hide the organ behind a real table, sofa or wall;
// - a surface to aim at: a controller or hand ray hits the room mesh, which gives a place for the
//   organ where hit testing is not offered;
// - what the scan contains: XRMesh.semanticLabel ('table', 'wall', 'global mesh'...) counted for the
//   overlay.
import * as THREE from 'three/webgpu';
import { createOccluderMaterial } from './shaders.mjs';
import { scanGeometry, sync } from './xr-environment.mjs';

/**
 * Counts the meshes by semantic label ('unlabelled' when the browser gives none).
 * @param {Iterable<{ semanticLabel?: string }>} meshes
 * @returns {Record<string, number>}
 */
export function countLabels(meshes) {
  const counts = {};
  for (const m of meshes) {
    const label = (typeof m.semanticLabel === 'string' && m.semanticLabel.trim()) || 'unlabelled';
    counts[label] = (counts[label] ?? 0) + 1;
  }
  return counts;
}

/**
 * The first point a ray hits on the room meshes, with that triangle's normal (in the room).
 * @param {THREE.Ray} ray
 * @param {THREE.Object3D[]} meshes occluder meshes, their matrices set from the mesh poses
 * @param {THREE.Raycaster} [raycaster]
 * @returns {{ point: THREE.Vector3, normal: THREE.Vector3, distance: number } | null}
 */
export function raycastRoom(ray, meshes, raycaster = new THREE.Raycaster()) {
  raycaster.ray.copy(ray);
  raycaster.far = 20;
  const hit = raycaster.intersectObjects(meshes, false)[0];
  if (!hit) return null;
  const normal = hit.face
    ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld)
    : new THREE.Vector3(0, 1, 0);
  // Triangles may be wound either way: the normal faces the ray's origin.
  if (normal.dot(ray.direction) > 0) normal.negate();
  return { point: hit.point.clone(), normal, distance: hit.distance };
}

/** The room meshes as invisible occluders and ray targets. */
export function createRoomMesh() {
  const group = new THREE.Group();
  group.name = 'ar-room-occluders';
  const material = createOccluderMaterial();
  const shown = new Map();
  const raycaster = new THREE.Raycaster();
  let occluding = false;
  let labels = {};

  function clear() {
    for (const { mesh } of shown.values()) {
      group.remove(mesh);
      mesh.geometry.dispose();
    }
    shown.clear();
  }

  return {
    group,
    /**
     * Call once per XR frame.
     * @param {XRFrame} frame
     * @param {XRReferenceSpace} referenceSpace
     * @param {{ occlude: boolean }} options `occlude`: false where the depth image already hides
     * the organ (two occlusions would fight)
     */
    update(frame, referenceSpace, { occlude }) {
      if (!frame || !referenceSpace) return;
      try {
        sync(frame.detectedMeshes, shown, {
          group,
          material,
          build: (m) => {
            const geometry = scanGeometry(m.vertices, m.indices);
            geometry.computeBoundingSphere(); // needed by the raycaster
            return geometry;
          },
          space: (m) => m.meshSpace,
          frame,
          referenceSpace,
        });
      } catch (error) {
        console.warn('AR room mesh failed:', error);
        return;
      }
      for (const { mesh } of shown.values()) {
        mesh.renderOrder = -900; // after the depth occlusion pass, before everything visible
        mesh.matrixWorld.copy(mesh.matrix); // the group stays at the origin
      }
      occluding = occlude && shown.size > 0;
      group.visible = occluding;
      labels = countLabels(frame.detectedMeshes ?? []);
    },

    /**
     * Where a ray meets the room, or null.
     * @param {{ transform: { matrix: ArrayLike<number> } } | null} rayPose an input's target ray
     */
    hit(rayPose) {
      if (!rayPose || shown.size === 0) return null;
      const m = new THREE.Matrix4().fromArray(rayPose.transform.matrix);
      const ray = new THREE.Ray(
        new THREE.Vector3().setFromMatrixPosition(m),
        new THREE.Vector3(0, 0, -1).transformDirection(m),
      );
      return raycastRoom(
        ray,
        [...shown.values()].map((e) => e.mesh),
        raycaster,
      );
    },

    isOccluding: () => occluding,
    labels: () => ({ ...labels }),
    count: () => shown.size,
    stop() {
      clear();
      occluding = false;
      labels = {};
      group.visible = false;
    },
    dispose() {
      clear();
      material.dispose();
    },
  };
}
