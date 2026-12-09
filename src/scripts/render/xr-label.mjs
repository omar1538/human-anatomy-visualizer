// Track A: the name of the placed structure, shown above it in AR.
// First choice: a WebXR composition layer (WebXR Layers, quad layer). The browser's compositor draws
// a quad layer directly from its own texture, so the text stays sharp instead of being resampled
// into the 3D image. Three.js r187 only makes quad layers for WebGL; with WebGPU this module makes
// one through the WebXR/WebGPU binding (XRGPUBinding.createQuadLayer) and copies a 2D canvas into
// it every frame.
// Fallback, when the session has no 'layers' feature: the same canvas on a small panel in the 3D
// scene. Slightly less sharp, but AR always has its label.
import * as THREE from 'three/webgpu';

const PIXELS_W = 1024;
const PIXELS_H = 192;
const WIDTH_M = 0.32; // the label's size in the room
const HEIGHT_M = (WIDTH_M * PIXELS_H) / PIXELS_W;
const GAP_M = 0.04; // between the top of the organ and the label

/** Draws the label text: white on a dark rounded box. */
export function drawLabel(ctx, text) {
  ctx.clearRect(0, 0, PIXELS_W, PIXELS_H);
  ctx.fillStyle = 'rgba(15, 21, 32, 0.82)';
  ctx.beginPath();
  ctx.roundRect(8, 8, PIXELS_W - 16, PIXELS_H - 16, 48);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 96;
  do {
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    size -= 6;
  } while (size > 40 && ctx.measureText(text).width > PIXELS_W - 96);
  ctx.fillText(text, PIXELS_W / 2, PIXELS_H / 2);
}

/**
 * Rotation about the vertical axis that turns a quad (which faces +Z) towards the viewer.
 * @returns {{ x: number, y: number, z: number, w: number }} unit quaternion
 */
export function facingQuaternion(from, to) {
  const yaw = Math.atan2(to.x - from.x, to.z - from.z);
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

/** A canvas for the label: an OffscreenCanvas, or a page canvas where there is none. */
function defaultCanvas() {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(PIXELS_W, PIXELS_H);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = PIXELS_W;
  canvas.height = PIXELS_H;
  return canvas;
}

/**
 * @param {object} options
 * @param {{ xr: object, backend?: { device?: GPUDevice } }} options.renderer
 * @param {THREE.Scene} options.scene where the fallback panel goes
 * @param {() => object | null} [options.makeCanvas] a 1024 x 192 canvas (replaced in tests)
 */
export function createLabelLayer({ renderer, scene, makeCanvas = defaultCanvas }) {
  let session = null;
  let mode = 'off'; // 'layer' (WebXR quad layer), 'in-scene' (fallback panel) or 'off'
  let binding = null;
  let quad = null;
  let panel = null; // the fallback mesh
  let canvas = null;
  let ctx = null;
  let text = null;
  let shown = false;

  function setShown(next) {
    if (next === shown) return;
    if (mode === 'layer') {
      const layers = session.renderState.layers ?? [];
      session.updateRenderState({
        layers: next ? [...layers, quad] : layers.filter((l) => l !== quad),
      });
    } else {
      panel.visible = next;
    }
    shown = next;
  }

  function startLayer(referenceSpace) {
    if (!session.enabledFeatures?.includes('layers')) return false;
    binding = renderer.xr.getWebGPUBinding?.();
    if (!binding?.createQuadLayer || !renderer.backend?.device) return false;
    try {
      quad = binding.createQuadLayer({
        space: referenceSpace,
        colorFormat: binding.getPreferredColorFormat(),
        viewPixelWidth: PIXELS_W,
        viewPixelHeight: PIXELS_H,
        width: WIDTH_M, // the quad's full size in the room, in metres
        height: HEIGHT_M,
        // The canvas is copied in, so the texture must accept copies as well as drawing.
        textureUsage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
      });
      return true;
    } catch (error) {
      console.warn('AR label layer is unavailable, using a panel in the scene:', error);
      quad = null;
      return false;
    }
  }

  function startPanel() {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
    });
    panel = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH_M, HEIGHT_M), material);
    panel.name = 'ar-label';
    panel.renderOrder = 1000; // after the organ, so its transparent edges blend over it
    panel.visible = false;
    scene.add(panel);
  }

  return {
    /**
     * Prepares the label for a session: a quad layer if possible, otherwise the panel.
     * @returns {'layer' | 'in-scene' | 'off'} how the label will be shown
     */
    start(xrSession, referenceSpace) {
      session = xrSession;
      canvas = makeCanvas();
      ctx = canvas?.getContext('2d') ?? null;
      if (!ctx) return (mode = 'off');
      if (startLayer(referenceSpace)) return (mode = 'layer');
      startPanel();
      return (mode = 'in-scene');
    },
    /**
     * Call once per XR frame.
     * @param {XRFrame} frame
     * @param {{ text: string | null, top: { x: number, y: number, z: number } | null,
     *   viewer: { x: number, y: number, z: number } }} label `top`: the top of the placed organ
     */
    update(frame, { text: nextText, top, viewer }) {
      if (mode === 'off' || !frame) return;
      if (!nextText || !top) {
        setShown(false);
        return;
      }
      if (nextText !== text) {
        text = nextText;
        drawLabel(ctx, text);
        if (panel) panel.material.map.needsUpdate = true;
      }
      const position = { x: top.x, y: top.y + GAP_M + HEIGHT_M / 2, z: top.z };
      const q = facingQuaternion(position, viewer);
      if (mode === 'in-scene') {
        panel.position.set(position.x, position.y, position.z);
        panel.quaternion.set(q.x, q.y, q.z, q.w);
        setShown(true);
        return;
      }
      quad.transform = new XRRigidTransform(position, q);
      setShown(true);
      // A non-static layer's texture must be filled again on every frame it is shown.
      const sub = binding.getSubImage(quad, frame);
      renderer.backend.device.queue.copyExternalImageToTexture(
        { source: canvas },
        { texture: sub.colorTexture, premultipliedAlpha: true },
        [PIXELS_W, PIXELS_H],
      );
    },
    /** @returns {'layer' | 'in-scene' | 'off'} how the label is shown right now */
    mode: () => (shown ? mode : 'off'),
    stop() {
      quad?.destroy?.();
      if (panel) {
        scene.remove(panel);
        panel.material.map.dispose();
        panel.material.dispose();
        panel.geometry.dispose();
      }
      quad = null;
      panel = null;
      binding = null;
      session = null;
      canvas = ctx = null;
      text = null;
      shown = false;
      mode = 'off';
    },
  };
}
