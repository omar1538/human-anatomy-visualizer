// Track A: AR occlusion from WebXR depth sensing. Each frame the phone's depth image (metres from
// the camera to the real world) is uploaded to a small texture; the occlusion shader (shaders.mjs)
// writes it into the depth buffer before the organ is drawn, so real objects in front hide it.
import * as THREE from 'three/webgpu';
import { createDepthOcclusionMaterial, createDepthUniforms } from './shaders.mjs';

/**
 * Converts one CPU depth image to metres.
 * @param {{ data: ArrayBuffer, width: number, height: number, rawValueToMeters: number }} info
 * @param {string} format the session's depthDataFormat: 'float32', or a 16-bit format
 * ('luminance-alpha', 'unsigned-short')
 * @param {Float32Array} [out] reused when it has the right length
 * @returns {Float32Array} width x height values, row by row from the top-left corner
 */
export function depthToMetres(info, format, out) {
  const count = info.width * info.height;
  const target = out?.length === count ? out : new Float32Array(count);
  const raw =
    format === 'float32'
      ? new Float32Array(info.data, 0, count)
      : new Uint16Array(info.data, 0, count);
  for (let i = 0; i < count; i++) target[i] = raw[i] * info.rawValueToMeters;
  return target;
}

function makeTexture(width, height, data) {
  const texture = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

export function createDepthOcclusion() {
  const uniforms = createDepthUniforms(makeTexture(1, 1, new Float32Array(1)));
  const material = createDepthOcclusionMaterial(uniforms);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.name = 'ar-depth-occlusion';
  mesh.frustumCulled = false; // it is placed in clip space by its shader, not by the camera
  mesh.renderOrder = -1000; // before everything else, so the organ is tested against it
  mesh.visible = false;
  let texture = uniforms.depthTexture;
  let session = null;
  let frames = 0; // depth images received, for the status

  return {
    mesh,
    start(xrSession) {
      session = xrSession;
      frames = 0;
    },
    /** Call once per XR frame (before rendering). */
    update(frame, referenceSpace) {
      if (!session || !frame?.getDepthInformation) return;
      let info;
      try {
        const view = frame.getViewerPose(referenceSpace)?.views?.[0];
        info = view ? frame.getDepthInformation(view) : null;
      } catch {
        info = null; // depth sensing not granted, or no depth this frame
      }
      if (!info?.data) {
        mesh.visible = false;
        return;
      }
      if (texture.image.width !== info.width || texture.image.height !== info.height) {
        texture.dispose();
        texture = makeTexture(info.width, info.height, new Float32Array(info.width * info.height));
        material.userData.depthMap.value = texture;
        uniforms.depthSize.value.set(info.width, info.height);
      }
      depthToMetres(info, session.depthDataFormat, texture.image.data);
      texture.needsUpdate = true;
      uniforms.uvTransform.value.fromArray(info.normDepthBufferFromNormView.matrix);
      mesh.visible = true;
      frames += 1;
    },
    /** Shows the depth image as grey levels over the camera view (to check it lines up). */
    setDebug(on) {
      uniforms.debug.value = on ? 1 : 0;
      material.colorWrite = Boolean(on);
    },
    isActive: () => mesh.visible,
    frames: () => frames,
    stop() {
      session = null;
      mesh.visible = false;
    },
    dispose() {
      texture.dispose();
      material.dispose();
      mesh.geometry.dispose();
    },
  };
}
