// Track A: the app's custom GPU shaders, written in TSL (Three.js Shading Language): x-ray and
// cut surface for the 3D view, depth occlusion, plane grid and scan wireframe for AR.
// TSL describes a shader as a graph of nodes in JavaScript; Three.js compiles that graph to WGSL
// for WebGPU. Each function returns a node material: a normal Three.js material whose colour and
// opacity come from our node graph instead of the built-in lighting. See docs/SHADERS.md.
import * as THREE from 'three/webgpu';
import {
  abs,
  attributeArray,
  cameraProjectionMatrix,
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  instancedArray,
  instanceIndex,
  int,
  ivec2,
  length,
  min,
  mix,
  normalView,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  pow,
  reference,
  screenCoordinate,
  screenUV,
  select,
  smoothstep,
  textureLoad,
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl';

// ---- X-ray ----
const RIM_POWER = 2.5; // higher = thinner bright edge
const CENTRE_OPACITY = 0.12; // how much of a structure still shows where it faces the camera
const RIM_WHITENESS = 0.45; // how far the edge colour goes towards white

/**
 * X-ray material: transparent in the middle of a structure, bright and opaque at its outline
 * (a fresnel, or "rim", effect), tinted with the structure's own colour.
 *
 * The material also has `emissive` and `emissiveIntensity` properties, like a standard material.
 * The shader reads them every frame, so the picker's selection highlight works unchanged on it.
 * @param {THREE.Color} baseColor the structure's normal colour
 */
export function createXRayMaterial(baseColor) {
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true, // blend with what is behind
    depthWrite: false, // let the structures behind show through instead of hiding them
    side: THREE.DoubleSide, // the far side of each structure is part of the x-ray look
  });
  material.name = 'x-ray';
  material.emissive = new THREE.Color(0x000000); // set by the selection highlight
  material.emissiveIntensity = 1;
  material.userData.xray = true;
  material.userData.perMesh = true; // one per mesh already: the picker must not clone it

  // facing = 1 where the surface looks straight at the camera, 0 where it is seen edge-on.
  // normalView: surface normal in camera space. positionViewDirection: direction from the surface
  // to the camera. Both are unit vectors, so their dot product is the cosine of the angle between
  // them. abs() makes it work for the inner (back) faces too, whose normal points away.
  const facing = abs(dot(normalView, positionViewDirection));
  // rim = 0 in the middle, 1 at the outline; pow() keeps it near 0 except close to the edge.
  const rim = pow(float(1).sub(facing), RIM_POWER);

  const tint = uniform(baseColor.clone()); // the structure's colour, sent to the GPU once
  // Selection glow: emissive colour x intensity, read from the material each frame.
  const glow = reference('emissive', 'color', material).mul(
    reference('emissiveIntensity', 'float', material),
  );

  // Colour: the tint, lightened towards white on the rim, plus the selection glow.
  material.colorNode = mix(tint, vec3(1), rim.mul(RIM_WHITENESS)).add(glow);
  // Opacity: almost transparent in the middle, fully opaque on the rim.
  material.opacityNode = mix(float(CENTRE_OPACITY), float(1), rim);
  return material;
}

// ---- Cut surface ----
const STRIPE_SPACING_PX = 7; // distance between two hatching lines, in screen pixels
const STRIPE_HALF_WIDTH = 0.12; // half the line width, as a fraction of the spacing
const STRIPE_SOFTNESS = 0.08; // blur on each line's edge, as a fraction of the spacing
const STRIPE_DARKNESS = 0.55; // line colour = fill colour x this

/**
 * Cut-surface material: the structure's colour with fine diagonal hatching, like the cut faces of
 * a technical drawing. It is drawn on the inside (back faces) of a closed mesh, which only shows
 * where the slicing plane has opened the mesh (see slicing.mjs).
 * @param {THREE.Color} fillColor the colour of the cut surface (already darkened by the caller)
 */
export function createCutMaterial(fillColor) {
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide });
  material.name = 'cut-surface';
  material.userData.cut = true;

  const fill = uniform(fillColor.clone());
  // screenCoordinate: the pixel this fragment is drawn on. x + y is constant along a 45° line,
  // so dividing by the spacing and keeping the fractional part gives a value that repeats from 0
  // to 1 across each stripe.
  const stripe = fract(screenCoordinate.x.add(screenCoordinate.y).div(STRIPE_SPACING_PX));
  // Distance from the centre of the nearest line, 0 on the line, up to 0.5 between two lines.
  const distance = abs(stripe.sub(0.5));
  // line = 1 on a line, 0 between lines, with a soft edge so the lines are not jagged.
  const line = float(1).sub(
    smoothstep(STRIPE_HALF_WIDTH, STRIPE_HALF_WIDTH + STRIPE_SOFTNESS, distance),
  );

  // Between lines: the fill colour. On a line: the same colour, darker.
  material.colorNode = mix(fill, fill.mul(STRIPE_DARKNESS), line);
  return material;
}

// ---- AR: depth occlusion ----
const DEPTH_VIEW_RANGE_M = 4; // in the depth debug view, black = 0 m, white = this distance

/**
 * AR occlusion: a full-screen pass, drawn before the organ, that writes the real world's depth
 * (from WebXR depth sensing) into the depth buffer and no colour. Where a real object (a hand, a
 * table edge) is closer to the phone than the organ, the organ then fails the depth test and the
 * camera image stays visible: the real object hides the organ.
 *
 * `depthTexture` holds metres, one texel per depth sample (filled each frame by xr-depth.mjs).
 * `uvTransform` is WebXR's normDepthBufferFromNormView matrix: it turns a position on the screen
 * (0..1, top left = 0,0) into a position in the depth image. `depthSize` is that image's size in
 * texels. `debug` (0 or 1) draws the depth as grey levels instead, to check the alignment.
 * @param {{ depthTexture: THREE.Texture, uvTransform: object, depthSize: object, debug: object }} inputs
 * uniforms from xr-depth.mjs
 */
export function createDepthOcclusionMaterial({ depthTexture, uvTransform, depthSize, debug }) {
  const material = new THREE.MeshBasicNodeMaterial({ depthTest: true, depthWrite: true });
  material.name = 'ar-depth-occlusion';
  material.userData.arDepth = true;

  // A 2 x 2 plane drawn straight in clip space: it always covers the whole view.
  material.vertexNode = vec4(positionGeometry.x, positionGeometry.y, 0, 1);

  // screenUV: this pixel's position in the view, 0..1. The matrix moves it into the depth image;
  // textureLoad reads one texel by its integer column and row (no filtering between depths).
  const depthUV = uvTransform.mul(vec4(screenUV.x, screenUV.y, 0, 1)).xy;
  const texel = ivec2(clamp(depthUV, 0, 0.9999).mul(depthSize));
  const depthMap = textureLoad(depthTexture, texel);
  material.userData.depthMap = depthMap; // xr-depth.mjs swaps its texture if the depth size changes
  const metres = depthMap.r;

  // The same projection as the organ's vertices: a point `metres` in front of the camera
  // (view space looks along -Z) gives the depth-buffer value to compare with the organ's.
  const clip = cameraProjectionMatrix.mul(vec4(0, 0, metres.negate(), 1));
  // 0 m means "no depth measured here": write the far plane, so nothing is hidden by mistake.
  material.depthNode = select(metres.greaterThan(0), clip.z.div(clip.w), float(1));

  const grey = clamp(metres.div(DEPTH_VIEW_RANGE_M), 0, 1);
  material.colorNode = vec3(grey);
  material.opacityNode = debug.mul(0.6);
  material.transparent = true; // colour only shows (60 %) in the debug view
  return material;
}

// ---- AR: detected planes ----
const GRID_CELL_M = 0.1; // one grid square = 10 cm on the real surface
const GRID_LINE_PX = 1.2; // grid line width in screen pixels, at any distance

/**
 * Grid drawn on a surface detected by WebXR plane detection (a floor, a table, a wall), so the user
 * sees what the phone has understood of the room. The plane's geometry lies in its local XZ
 * plane, in metres.
 */
export function createPlaneGridMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.name = 'ar-plane-grid';

  // Position on the surface counted in grid squares. fwidth() is how much that changes from one
  // pixel to the next, so dividing by it measures the distance to a line in pixels: the lines keep
  // the same width near and far.
  const cell = positionLocal.xz.div(GRID_CELL_M);
  const toLine = abs(fract(cell.sub(0.5)).sub(0.5)).div(fwidth(cell));
  const line = float(1).sub(min(min(toLine.x, toLine.y).div(GRID_LINE_PX), 1));

  material.colorNode = vec3(0.45, 0.85, 1);
  material.opacityNode = mix(float(0.06), float(0.55), line); // faint fill, brighter lines
  return material;
}

/** Wireframe for the room shape scanned by WebXR mesh detection. */
export function createScanMeshMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({
    wireframe: true,
    transparent: true,
    depthWrite: false,
  });
  material.name = 'ar-scan-mesh';
  material.colorNode = vec3(1, 0.75, 0.35);
  material.opacityNode = float(0.3);
  return material;
}

// ---- Blood flow: a compute shader ----
const PARTICLE_SIZE = 0.0022; // sprite size, in model units (metres: the heart is about 14 cm)
const DEOXYGENATED = new THREE.Color(0x4a7dff); // blue: body -> lungs
const OXYGENATED = new THREE.Color(0xff3b3b); // red: lungs -> body
const REGION_COUNT = 5; // vein, inflow, outflow, artery, capillary (flow.mjs REGIONS)

/**
 * Blood-flow particles, moved by a WebGPU compute shader: every frame, one GPU thread per particle
 * advances it along its path. This is the one shader here that WebGL could not run (WebGL has no
 * compute shaders). The CPU only sends six numbers per frame: the time step, and the speed of each
 * region of the circulation at this moment of the heartbeat (flow.mjs, cardiacCycle).
 *
 * Data, in GPU storage buffers:
 * - `points`: every path resampled to `samples` evenly spaced points, path after path (vec3).
 * - `regions`: for each of those points, which region it is in (0 vein, 1 inflow valve,
 *   2 outflow valve, 3 artery, 4 capillary).
 * - per particle: `path`, `phase` (how far along it, 0..1), `speed` (paths per second, on
 *   average), `offset` (a small fixed shift, so particles form a stream instead of a line),
 *   `ramp` (where along the path its colour goes from blue to red).
 * - written by the compute shader: `position`, and `surge` (how fast it moves right now, which the
 *   sprites use to glow brighter in the jets).
 *
 * @param {object} data from flow.mjs particleData()
 * @returns {{ compute: object, material: THREE.SpriteNodeMaterial, count: number,
 *   step: object, speeds: object[] }} uniforms: `step` (seconds) and `speeds` (one per region)
 */
export function createBloodFlow(data) {
  const count = data.phase.length;
  const samples = data.samples;
  const points = attributeArray(data.points, 'vec3');
  const regionOf = attributeArray(data.regions, 'float');
  const pathOf = instancedArray(data.path, 'float');
  const phase = instancedArray(data.phase, 'float');
  const speed = instancedArray(data.speed, 'float');
  const offset = instancedArray(data.offset, 'vec3');
  const ramp = instancedArray(data.ramp, 'vec2');
  const position = instancedArray(count, 'vec3');
  const surge = instancedArray(count, 'float');
  const step = uniform(0); // seconds since the last frame
  const speeds = Array.from({ length: REGION_COUNT }, () => uniform(1));

  const compute = Fn(() => {
    const t = phase.element(instanceIndex);
    const first = int(pathOf.element(instanceIndex)).mul(samples);
    // Which region the particle is in now, and how fast that region moves at this moment.
    const here = int(regionOf.element(first.add(int(floor(t.mul(samples - 1))))));
    const factor = select(
      here.equal(0),
      speeds[0],
      select(
        here.equal(1),
        speeds[1],
        select(here.equal(2), speeds[2], select(here.equal(3), speeds[3], speeds[4])),
      ),
    );
    surge.element(instanceIndex).assign(factor);
    // Advance and wrap round: a particle that reaches the end starts again at the beginning.
    t.assign(fract(t.add(speed.element(instanceIndex).mul(step).mul(factor))));
    // Position on the path: between sample k and k + 1.
    const f = t.mul(samples - 1);
    const k = int(floor(f));
    const a = points.element(first.add(k));
    const b = points.element(first.add(min(k.add(1), samples - 1)));
    position.element(instanceIndex).assign(mix(a, b, fract(f)).add(offset.element(instanceIndex)));
  })().compute(count);

  const material = new THREE.SpriteNodeMaterial({
    transparent: true,
    depthTest: false, // seen through the organ's walls: the flow is drawn over the model
    depthWrite: false,
    blending: THREE.AdditiveBlending, // dense streams glow brighter
  });
  material.name = 'blood-flow';
  material.positionNode = position.toAttribute();
  material.scaleNode = float(PARTICLE_SIZE);
  // Colour: blue before the ramp, red after it (always blue, always red, or turning red in the
  // lung capillaries). Brightness: 60 % at rest, up to 100 % in a jet (ejection, rapid filling).
  const along = phase.toAttribute();
  const bounds = ramp.toAttribute();
  const oxygen = smoothstep(bounds.x, bounds.y, along);
  const glow = float(0.6).add(clamp(surge.toAttribute().div(3), 0, 1).mul(0.4));
  material.colorNode = mix(uniform(DEOXYGENATED), uniform(OXYGENATED), oxygen).mul(glow);
  // A soft round dot: opaque in the middle, fading to nothing at the sprite's edge.
  const fromCentre = length(uv().sub(0.5)); // 0 in the middle, 0.5 at the edge
  material.opacityNode = float(1)
    .sub(smoothstep(0.15, 0.5, fromCentre))
    .mul(0.9);
  return { compute, material, count, step, speeds };
}

/** The uniforms createDepthOcclusionMaterial reads (kept here so tests can build the material). */
export function createDepthUniforms(placeholder) {
  return {
    depthTexture: placeholder,
    uvTransform: uniform(new THREE.Matrix4()),
    depthSize: uniform(new THREE.Vector2(1, 1)),
    debug: uniform(0),
  };
}
