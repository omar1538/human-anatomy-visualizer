// Track A: the app's custom GPU shaders: x-ray and cut surface for the 3D view, depth occlusion,
// plane grid, scan wireframe, contact shadow and room occluder for AR, and the blood flow. The x-ray is written by hand in WGSL,
// the GPU language of WebGPU; the others in TSL (Three.js Shading Language).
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
  wgslFn,
} from 'three/tsl';

// ---- X-ray ----
/**
 * The x-ray shader, in WGSL. It runs on the GPU for every pixel of a structure and returns its
 * colour (rgb) and opacity (a). `normal` (the surface's) and `toCamera` are unit vectors in camera
 * space; `tint` is the structure's colour, `glow` the selection highlight.
 */
const xrayShader = wgslFn(`
  fn xray( normal: vec3<f32>, toCamera: vec3<f32>, tint: vec3<f32>, glow: vec3<f32> ) -> vec4<f32> {
    const RIM_POWER: f32 = 2.5;       // higher = thinner bright edge
    const CENTRE_OPACITY: f32 = 0.12; // how much still shows where the surface faces the camera
    const RIM_WHITENESS: f32 = 0.45;  // how far the edge colour goes towards white

    // 1 where the surface looks straight at the camera, 0 where it is seen edge-on: the dot product
    // of two unit vectors is the cosine of their angle. abs(): the inner faces point away.
    let facing = abs( dot( normal, toCamera ) );
    // 0 in the middle, 1 at the outline; pow() keeps it near 0 except close to the edge.
    // saturate() keeps rounding from giving pow() a negative number, which WGSL leaves undefined.
    let rim = pow( saturate( 1.0 - facing ), RIM_POWER );

    let colour = mix( tint, vec3<f32>( 1.0 ), rim * RIM_WHITENESS ) + glow;
    let opacity = mix( CENTRE_OPACITY, 1.0, rim );
    return vec4<f32>( colour, opacity );
  }
`);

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

  const tint = uniform(baseColor.clone()); // the structure's colour, sent to the GPU once
  // Selection glow: emissive colour x intensity, read from the material each frame.
  const glow = reference('emissive', 'color', material).mul(
    reference('emissiveIntensity', 'float', material),
  );

  // normalView: surface normal in camera space. positionViewDirection: from the surface to the camera.
  const shaded = xrayShader({
    normal: normalView,
    toCamera: positionViewDirection,
    tint,
    glow,
  });
  material.colorNode = shaded.xyz;
  material.opacityNode = shaded.w;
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
 * @param {{ colour?: [number, number, number] }} [options] the grid's colour (linear RGB): the
 * plane understanding (xr-planes.mjs) gives floors, tables and walls their own colour
 */
export function createPlaneGridMaterial({ colour = [0.45, 0.85, 1] } = {}) {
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

  material.colorNode = vec3(...colour);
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
const DEOXYGENATED = new THREE.Color(0x3d5cff); // venous blood (teaching blue, like the veins)
const OXYGENATED = new THREE.Color(0xe8232f); // arterial blood (scarlet)
const REGION_COUNT = 5; // vein, inflow, outflow, artery, capillary (flow.mjs REGIONS)

/**
 * Blood-flow particles, moved by a WebGPU compute shader: every frame, one GPU thread per particle
 * advances it along its path. This is the one shader here that WebGL could not run (WebGL has no
 * compute shaders). The CPU sends only a few numbers per frame: the time step, the speed of each
 * region of the circulation at this moment of the heartbeat (flow.mjs, cardiacCycle), and how
 * contracted the atria and the ventricles are.
 *
 * Data, in GPU storage buffers (packed into vec4s, see below):
 * - per path point (paths one after the other, `samples` points each): `points` (the centre of the
 *   lumen), `normals` and `binormals` (two directions across it), `radius` (the lumen's radius),
 *   `rates` (paths per second there, faster where the lumen is narrow), `regions` (0 vein,
 *   1 inflow valve, 2 outflow valve, 3 artery, 4 capillary), `beat` (how much the point follows the
 *   atria and the ventricles: 1 inside them, 0 in the vessels).
 * - per particle: `path`, `phase` (how far along it, 0..1), `lag` (a shift, in path points, of
 *   where it feels the boundaries between regions), `speed` (its own factor: faster in the
 *   middle of the lumen), `disk` (where it sits in the cross-section, within the unit disk),
 *   `ramp` (where along the path its colour goes from blue to red).
 * - written by the compute shader: `position`, and `surge` (how fast it moves right now).
 *
 * @param {object} data from flow.mjs particleData()
 * @param {{ size?: number }} [options] particle size, in model units (metres)
 * @returns {{ compute: object, material: THREE.SpriteNodeMaterial, count: number, step: object,
 *   speeds: object[], scales: object, centres: { atria: object, ventricles: object } }} uniforms
 */
export function createBloodFlow(data, { size = 0.0016 } = {}) {
  const count = data.phase.length;
  const samples = data.samples;
  // WebGPU allows only 8 storage buffers per shader by default (and phones often no more), so the
  // arrays are packed four numbers at a time: the compute shader reads 7 buffers, the drawing 3.
  const pointCount = data.radius.length;
  // Per path point: centre + lumen radius, normal + rate, binormal + region.
  const centreRadius = attributeArray(pack(pointCount, [data.points, 3], [data.radius, 1]), 'vec4');
  const normalRate = attributeArray(pack(pointCount, [data.normals, 3], [data.rates, 1]), 'vec4');
  const binormalRegion = attributeArray(
    pack(pointCount, [data.binormals, 3], [data.regions, 1]),
    'vec4',
  );
  const beat = attributeArray(data.beat, 'vec2');
  // Per particle: phase, path, speed, lag (the phase is rewritten every frame), its place in the
  // cross-section and its colour ramp, and what the compute shader writes: position + surge.
  const state = instancedArray(
    pack(count, [data.phase, 1], [data.path, 1], [data.speed, 1], [data.lag, 1]),
    'vec4',
  );
  const look = instancedArray(pack(count, [data.disk, 2], [data.ramp, 2]), 'vec4');
  const out = instancedArray(count, 'vec4');
  const step = uniform(0); // seconds since the last frame
  const speeds = Array.from({ length: REGION_COUNT }, () => uniform(1));
  const scales = uniform(new THREE.Vector2(1, 1)); // atria, ventricles: 1 at rest
  const centres = {
    atria: uniform(new THREE.Vector3()),
    ventricles: uniform(new THREE.Vector3()),
  };

  const compute = Fn(() => {
    const particle = state.element(instanceIndex);
    const first = int(particle.y).mul(samples);
    // The point whose region and speed apply: shifted by the particle's own lag, so the blood does
    // not all stop or start at exactly the same place.
    const shifted = int(floor(particle.x.mul(samples - 1).add(particle.w)));
    const here = first.add(clamp(shifted, int(0), int(samples - 1)));
    // How fast the blood moves here now: this region at this moment of the beat, times the local
    // speed (narrow = faster), times the particle's place in the lumen.
    const region = int(binormalRegion.element(here).w);
    const factor = select(
      region.equal(0),
      speeds[0],
      select(
        region.equal(1),
        speeds[1],
        select(region.equal(2), speeds[2], select(region.equal(3), speeds[3], speeds[4])),
      ),
    );
    const advance = particle.z.mul(normalRate.element(here).w).mul(factor).mul(step);
    // Wrap round: a particle that leaves the far end comes back in at the start.
    const t = fract(particle.x.add(advance)).toVar();
    particle.assign(vec4(t, particle.y, particle.z, particle.w));
    // Between path points k and k + 1: the lumen's centre, its two directions across, its radius.
    const f = t.mul(samples - 1);
    const k = first.add(int(floor(f)));
    const k1 = first.add(min(int(floor(f)).add(1), samples - 1));
    const w = fract(f);
    const a = centreRadius.element(k);
    const b = centreRadius.element(k1);
    const centre = mix(a.xyz, b.xyz, w);
    const lumen = mix(a.w, b.w, w);
    const across = look.element(instanceIndex).xy;
    const spot = centre.add(
      mix(normalRate.element(k).xyz, normalRate.element(k1).xyz, w)
        .mul(across.x)
        .add(mix(binormalRegion.element(k).xyz, binormalRegion.element(k1).xyz, w).mul(across.y))
        .mul(lumen),
    );
    // Inside a chamber, move with its wall: scale towards the chamber's centre like the mesh.
    const follow = mix(beat.element(k), beat.element(k1), w);
    const squeezed = spot
      .add(spot.sub(centres.atria).mul(scales.x.sub(1)).mul(follow.x))
      .add(spot.sub(centres.ventricles).mul(scales.y.sub(1)).mul(follow.y));
    out.element(instanceIndex).assign(vec4(squeezed, factor));
  })().compute(count);

  const material = new THREE.SpriteNodeMaterial({
    transparent: true,
    depthTest: false, // seen through the organ's walls: the flow is drawn over the model
    depthWrite: false,
  });
  material.name = 'blood-flow';
  const drawn = out.toAttribute();
  material.positionNode = drawn.xyz;
  material.scaleNode = float(size);
  // Colour: blue before the ramp, red after it (always blue, always red, or turning red in the
  // lung capillaries).
  const ramp = look.toAttribute();
  const oxygen = smoothstep(ramp.z, ramp.w, state.toAttribute().x);
  const tint = mix(uniform(DEOXYGENATED), uniform(OXYGENATED), oxygen);
  // Each particle is shaded like a small sphere lit from the top left, so the stream has depth:
  // darker towards its rim, a soft highlight, a little brighter while it surges.
  const p = uv().sub(0.5).mul(2); // -1..1 across the sprite
  const r2 = dot(p, p);
  const bulge = float(1).sub(r2).max(0).sqrt(); // height of the sphere, 1 in the middle
  const light = vec3(-0.45, 0.55, 0.7).normalize();
  const lit = dot(vec3(p.x, p.y, bulge), light).max(0);
  const highlight = pow(lit, 24).mul(0.35);
  const surgeGlow = clamp(drawn.w.div(3), 0, 1).mul(0.25);
  material.colorNode = tint.mul(float(0.45).add(lit.mul(0.6)).add(surgeGlow)).add(highlight);
  material.opacityNode = float(1)
    .sub(smoothstep(0.7, 1, r2.sqrt()))
    .mul(0.92);
  return { compute, material, count, step, speeds, scales, centres };
}

/**
 * Interleaves arrays into one array of vec4s: `pack(n, [a, 3], [b, 1])` gives a0 a1 a2 b0, a3 a4 a5
 * b1, ... (n vec4s). The widths must add up to 4.
 * @param {number} n
 * @param {...[ArrayLike<number>, number]} parts each array with how many numbers it gives per vec4
 */
export function pack(n, ...parts) {
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    let at = i * 4;
    for (const [values, width] of parts) {
      for (let c = 0; c < width; c++) out[at++] = values[i * width + c];
    }
  }
  return out;
}

// ---- AR: contact shadow (xr-light-analysis.mjs) ----
/**
 * A soft dark disc under the placed organ: opaque in the middle, fading to nothing at the edge of
 * its square. The square is stretched and turned away from the estimated main light by its mesh;
 * the shader only draws the falloff. `opacity` is a uniform the light analysis changes.
 * @returns {{ material: THREE.MeshBasicNodeMaterial, opacity: object }}
 */
export function createContactShadowMaterial() {
  const opacity = uniform(0.35);
  const material = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false, // the organ standing on it must never be hidden by its own shadow
  });
  material.name = 'ar-contact-shadow';
  // Distance from the middle of the square, 0 at the centre and 0.5 at the middle of an edge.
  const distance = uv().sub(0.5).length();
  // A smooth falloff, squared so most of the darkness stays close under the organ.
  const fade = float(1).sub(smoothstep(0.08, 0.5, distance));
  material.colorNode = vec3(0, 0, 0);
  material.opacityNode = opacity.mul(fade).mul(fade);
  return { material, opacity };
}

// ---- AR: room mesh occluder (xr-room-mesh.mjs) ----
/**
 * Draws a detected room mesh into the depth buffer only: the room stays invisible (the camera
 * image shows through), but a real wall or table between the user and the organ hides the organ.
 * Used where the device gives a room mesh but no depth image (headsets such as the Quest).
 */
export function createOccluderMaterial() {
  const material = new THREE.MeshBasicNodeMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  material.name = 'ar-room-occluder';
  // Pushed back a few millimetres in depth: an organ standing on a scanned table must not have
  // its base cut off by the table's own (noisy) surface.
  material.polygonOffset = true;
  material.polygonOffsetFactor = 2;
  material.polygonOffsetUnits = 2;
  return material;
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
