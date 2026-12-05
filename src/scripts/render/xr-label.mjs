// Track A: the name of the placed structure, shown above it in AR as a WebXR composition layer
// (WebXR Layers, quad layer). The browser's compositor draws a quad layer directly from its own
// texture, so the text stays sharp instead of being resampled into the 3D image.
// Three.js r187 only makes quad layers for WebGL; with WebGPU this module makes one through the
// WebXR/WebGPU binding (XRGPUBinding.createQuadLayer) and copies a 2D canvas into it every frame.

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

/** @param {{ renderer: { xr: object, backend: { device?: GPUDevice } } }} options */
export function createLabelLayer({ renderer }) {
  let session = null;
  let binding = null;
  let quad = null;
  let canvas = null;
  let ctx = null;
  let text = null;
  let shown = false;

  function setShown(next) {
    if (next === shown) return;
    const layers = session.renderState.layers ?? [];
    session.updateRenderState({
      layers: next ? [...layers, quad] : layers.filter((l) => l !== quad),
    });
    shown = next;
  }

  return {
    /** @returns {boolean} whether the layer could be made */
    start(xrSession, referenceSpace) {
      session = xrSession;
      if (!xrSession.enabledFeatures?.includes('layers')) return false;
      binding = renderer.xr.getWebGPUBinding?.();
      const device = renderer.backend?.device;
      if (!binding?.createQuadLayer || !device || typeof OffscreenCanvas === 'undefined') {
        return false;
      }
      try {
        canvas = new OffscreenCanvas(PIXELS_W, PIXELS_H);
        ctx = canvas.getContext('2d');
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
        console.warn('AR label layer is unavailable:', error);
        quad = null;
        return false;
      }
    },
    /**
     * Call once per XR frame.
     * @param {XRFrame} frame
     * @param {{ text: string | null, top: { x: number, y: number, z: number } | null,
     *   viewer: { x: number, y: number, z: number } }} label `top`: the top of the placed organ
     */
    update(frame, { text: nextText, top, viewer }) {
      if (!quad || !frame) return;
      if (!nextText || !top) {
        setShown(false);
        return;
      }
      if (nextText !== text) {
        text = nextText;
        drawLabel(ctx, text);
      }
      const position = { x: top.x, y: top.y + GAP_M + HEIGHT_M / 2, z: top.z };
      quad.transform = new XRRigidTransform(position, facingQuaternion(position, viewer));
      setShown(true);
      // A non-static layer's texture must be filled again on every frame it is shown.
      const sub = binding.getSubImage(quad, frame);
      renderer.backend.device.queue.copyExternalImageToTexture(
        { source: canvas },
        { texture: sub.colorTexture, premultipliedAlpha: true },
        [PIXELS_W, PIXELS_H],
      );
    },
    isActive: () => shown,
    stop() {
      quad?.destroy?.();
      quad = null;
      binding = null;
      session = null;
      text = null;
      shown = false;
    },
  };
}
