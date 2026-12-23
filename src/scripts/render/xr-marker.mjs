// Track A: WebXR image tracking. The app draws its own marker card (no image file to download);
// printed at MARKER_WIDTH_M wide, the phone recognises it and the organ stands on the card and
// follows it, which suits a classroom: one printed card per table.

export const MARKER_WIDTH_M = 0.15; // print the marker 15 cm wide
export const MARKER_PIXELS = 1024;

/** Same numbers on every run, so every printed card is the same marker. */
function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * Draws the marker: image trackers need many sharp, irregular corners and strong contrast, so it
 * is a thick frame around a random mosaic of dark and coloured blocks and circles.
 * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
 * @param {number} [size] in pixels
 * @param {number} [seed] another seed draws another marker (xr-markers.mjs: the turntable card)
 */
export function drawMarker(ctx, size = MARKER_PIXELS, seed = 20261205) {
  const random = seededRandom(seed);
  const colours = ['#111111', '#c0392b', '#1f5fa8', '#111111', '#2e8b57'];
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  const border = size * 0.06;
  ctx.fillStyle = '#111111';
  ctx.fillRect(0, 0, size, border);
  ctx.fillRect(0, size - border, size, border);
  ctx.fillRect(0, 0, border, size);
  ctx.fillRect(size - border, 0, border, size);

  const inner = size - 4 * border;
  const cells = 12;
  const cell = inner / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const r = random();
      if (r < 0.35) continue; // leave white
      ctx.fillStyle = colours[Math.floor(random() * colours.length)];
      const px = 2 * border + x * cell;
      const py = 2 * border + y * cell;
      if (r < 0.8) {
        const w = cell * (0.5 + random() * 0.5);
        const h = cell * (0.5 + random() * 0.5);
        ctx.fillRect(px, py, w, h);
      } else {
        ctx.beginPath();
        ctx.arc(px + cell / 2, py + cell / 2, cell * (0.25 + random() * 0.2), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}

/**
 * The marker as a canvas, for the interface to show, print or download (canvas.toDataURL()).
 * @param {Document} [doc]
 * @returns {HTMLCanvasElement}
 */
export function createMarkerCanvas(doc = globalThis.document) {
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = MARKER_PIXELS;
  drawMarker(canvas.getContext('2d'));
  return canvas;
}

/**
 * The tracked-image entries for the session request, or [] where images cannot be made.
 * @returns {Promise<{ image: ImageBitmap, widthInMeters: number }[]>}
 */
export async function markerTrackedImages() {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function') return [];
  try {
    const canvas = new OffscreenCanvas(MARKER_PIXELS, MARKER_PIXELS);
    drawMarker(canvas.getContext('2d'));
    return [{ image: await createImageBitmap(canvas), widthInMeters: MARKER_WIDTH_M }];
  } catch {
    return [];
  }
}

/** Follows the marker card in each frame's image tracking results. */
export function createMarkerTracker() {
  let session = null;
  let state = 'off'; // 'off' | 'untrackable' | 'searching' | 'tracked' | 'emulated'

  return {
    async start(xrSession) {
      session = xrSession;
      state = 'searching';
      if (typeof xrSession.getTrackedImageScores !== 'function') return;
      try {
        const [score] = await xrSession.getTrackedImageScores();
        if (score === 'untrackable') state = 'untrackable';
      } catch {
        state = 'off'; // image tracking not granted
      }
    },
    /**
     * Call once per XR frame.
     * @returns {{ x: number, y: number, z: number } | null} the card's centre while it is seen
     */
    update(frame, referenceSpace) {
      if (!session || state === 'off' || state === 'untrackable') return null;
      if (!frame?.getImageTrackingResults) return null;
      const result = frame.getImageTrackingResults().find((r) => r.index === 0);
      state = result?.trackingState === 'tracked' ? 'tracked' : result ? 'emulated' : 'searching';
      if (state !== 'tracked') return null;
      const pose = frame.getPose(result.imageSpace, referenceSpace);
      return pose ? pose.transform.position : null;
    },
    state: () => state,
    stop() {
      session = null;
      state = 'off';
    },
  };
}
