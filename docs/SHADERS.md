# Shaders (Track A)

The app has six custom GPU shaders, all in [`src/scripts/render/shaders.mjs`](../src/scripts/render/shaders.mjs):

| Shader              | What it does                                                      | Used by                                  |
| ------------------- | ----------------------------------------------------------------- | ---------------------------------------- |
| **Blood flow**      | A **compute shader**: particles flowing through the heart         | `viewer.setBloodFlow(true)` (`flow.mjs`) |
| **X-ray**           | See-through structures with a bright outline                      | `viewer.setXRay(true)` (`xray.mjs`)      |
| **Cut surface**     | The structure's colour with fine diagonal hatching on the cut     | slicing (`slicing.mjs`)                  |
| **Depth occlusion** | AR: writes the real world's depth, so real objects hide the organ | depth sensing (`xr-depth.mjs`)           |
| **Plane grid**      | AR: a 10 cm grid, of constant line width, on detected surfaces    | plane detection (`xr-environment.mjs`)   |
| **Scan wireframe**  | AR: the room's scanned mesh as see-through orange lines           | mesh detection (`xr-environment.mjs`)    |

Everything else in the scene uses the standard Three.js materials of the organ GLB files.

## Why node materials (TSL)

The renderer is WebGPU only. On WebGPU, Three.js shaders are written in **TSL** (Three.js Shading
Language): instead of writing WGSL text, the shader is built as a graph of nodes in JavaScript
(`mix(a, b, t)`, `dot(u, v)`, ...). Three.js then compiles that graph to WGSL for the GPU.

A **node material** is a normal Three.js material whose colour (`colorNode`) and opacity
(`opacityNode`) come from such a graph. This keeps everything else Three.js does for free: the
camera and object transforms, clipping by the slicing plane, transparency sorting, and picking.
Both shaders use `MeshBasicNodeMaterial`, the unlit node material: the effect itself replaces the
lighting.

All the names used (`MeshBasicNodeMaterial`, `normalView`, `positionViewDirection`,
`screenCoordinate`, `reference`, `uniform`, `mix`, `pow`, `fract`, `smoothstep`, ...) were checked in
the installed `three@0.187.0` (`three/tsl` and `three/webgpu`).

## X-ray shader

**Inputs**

- `normalView`: the surface normal at this pixel, in camera space (a unit vector).
- `positionViewDirection`: the direction from the surface to the camera (a unit vector).
- `tint`: the structure's own colour (a uniform, set once when the material is made).
- `emissive` and `emissiveIntensity`: read from the material every frame with `reference()`. The
  picker sets them to orange when the structure is selected, exactly as it does on a normal material.

**The fresnel term.** Where a surface faces the camera, its normal points at the camera: the two
unit vectors are aligned and their dot product is 1. Where the surface is seen edge-on (its outline),
they are perpendicular and the dot product is 0. So:

```
facing = |normalView · positionViewDirection|      1 in the middle, 0 at the outline
rim    = (1 − facing) ^ 2.5                        0 in the middle, 1 at the outline
```

`abs()` handles the inner (back) faces, whose normal points away from the camera. Raising to the
power 2.5 keeps `rim` close to 0 except near the outline, so the bright edge stays thin.

**Output**

```
colour  = mix(tint, white, rim × 0.45) + emissive × emissiveIntensity
opacity = mix(0.12, 1, rim)
```

The middle of a structure is almost transparent (12 %) in its own colour; the outline is opaque and
lighter. The material is transparent, does not write depth (so structures behind stay visible), and
is double-sided (the far side of each structure adds to the effect).

**Around the shader** (`xray.mjs`, no GPU code, covered by `src/scripts/tests/shaders.test.mjs`): each mesh gets
its own x-ray material, made once and reused, so toggling never creates new materials. Switching off
puts back the exact materials the meshes had. The AR copy is made with the normal materials, and
slicing helpers keep their own material.

## Cut-surface shader

The cut surface is the inside (back faces) of each closed structure, which only shows where the
slicing plane opens it (see [`RENDERING_API.md`](RENDERING_API.md#slicing)). This shader draws it
like the cut face of a technical drawing.

**Inputs**

- `screenCoordinate`: the pixel this fragment is drawn on (x, y in pixels).
- `fill`: the structure's colour, darkened by 30 % (a uniform).

**The stripe pattern.** Along a 45° diagonal, `x + y` stays the same. So `(x + y) / 7` grows by 1
every 7 pixels across the diagonals, and its fractional part repeats from 0 to 1 across each band:

```
stripe   = fract((x + y) / 7)          0 → 1 across each 7-pixel band
distance = |stripe − 0.5|              0 at the centre of a line, 0.5 halfway between lines
line     = 1 − smoothstep(0.12, 0.20, distance)
                                       1 on a line, 0 between lines, soft edge in between
colour   = mix(fill, fill × 0.55, line)
```

`smoothstep` gives each line a soft edge instead of a hard one, so the lines do not look jagged.
The pattern is in screen space, so the lines keep the same width at any zoom and on any shape.

## Depth-occlusion shader (AR)

Without occlusion, the organ is always drawn over the camera image, even when the user's hand
passes in front of it: it looks pasted on. WebXR depth sensing gives, each frame, a small image
(for example 160 × 90) of the distance from the phone to the real world. `xr-depth.mjs` converts it
to metres and uploads it to a one-channel float texture.

**How it hides the organ.** A 2 × 2 plane is drawn straight in clip space (`vertexNode =
vec4(position.xy, 0, 1)`), so it covers the whole view whatever the camera does. It is drawn first
(`renderOrder = -1000`), writes no colour, and writes its own depth (`depthNode`): the real world's
depth at each pixel. The organ is drawn after it with the normal depth test, so wherever the real
world is closer, the organ's pixels fail the test and the camera image stays visible.

**Inputs**

- `screenUV`: this pixel's position in the view, 0 to 1, top left = (0, 0).
- `uvTransform`: WebXR's `normDepthBufferFromNormView` matrix (a uniform, updated every frame). It
  turns a view position into a position in the depth image, which may be rotated or cropped
  compared with the screen.
- `depthSize`: the depth image's size in texels.
- `cameraProjectionMatrix`: the same projection the organ's vertices use, for this view.

**The computation**

```
depthUV = (uvTransform × (u, v, 0, 1)).xy        where to read in the depth image
metres  = textureLoad(depth, int(depthUV × size)) one texel, no filtering between two depths
clip    = projection × (0, 0, −metres, 1)        a point that far in front of the camera
depth   = clip.z / clip.w   (or 1, the far plane, where metres = 0: nothing measured)
```

Using the camera's own projection matrix guarantees the value is on the same scale as the organ's
depth, whatever depth convention the renderer uses. `textureLoad` reads a texel by integer row and
column, so no texture filtering or flipping comes in between: row 0 is the first row WebXR gives.
Whether that row is the top of the view on every phone is what the debug view below is for.

**Debug view.** `viewer.setARDebug({ depthView: true })` turns colour writing on and shows the depth
as grey (black = 0 m, white = 4 m) at 60 % opacity, to check on a phone that it lines up with the
camera image. **Not checked yet on a real phone.**

## Plane-grid shader (AR)

Detected planes (`xr-environment.mjs`) are flat polygons in metres, in their local XZ plane.

```
cell   = position.xz / 0.1                         position counted in 10 cm squares
toLine = |fract(cell − 0.5) − 0.5| / fwidth(cell)  distance to the nearest line, in pixels
line   = 1 − min(min(toLine.x, toLine.y) / 1.2, 1) 1 on a line, 0 more than 1.2 px away
opacity = mix(0.06, 0.55, line)                    faint fill, brighter lines
```

`fwidth()` is how much `cell` changes from one pixel to the next. Dividing by it turns a distance in
grid squares into a distance in screen pixels, so the lines keep the same thickness near and far,
without the far lines becoming a grey blur. The material is transparent, double-sided and does not
write depth, so it never hides the organ.

## Scan-wireframe shader (AR)

The room mesh from mesh detection, drawn with `wireframe: true` in orange at 30 % opacity, without
writing depth. The simplest of the five: it shows what the headset has scanned.

## Blood-flow compute shader

The other five shaders run for each pixel (fragment shaders). This one is a **compute shader**:
a GPU program that is not drawing anything, just updating data, one GPU thread per particle. It is
the part of the app that only WebGPU can do: WebGL 2 has no compute shaders.

**What it shows.** About 4,000 particles follow the circulation through the heart. Blue on the
right side (deoxygenated): venae cavae → right atrium → tricuspid valve → right ventricle →
pulmonary valve → pulmonary arteries. Red on the left side (oxygenated): pulmonary veins → left
atrium → mitral valve → left ventricle → aortic valve → aorta. They speed up at each heartbeat.

**The paths (CPU, once per organ, `flow.mjs`).** Each path is a list of the heart's own structures
(for example the centre of the right ventricle, the top of the superior vena cava), measured from
their boxes along the model's axes. A smooth curve (centripetal Catmull–Rom) goes through them and
is cut into 64 evenly spaced points. So the paths follow the real model, and an organ without
these structures (the lungs) simply has no flow. The four paths, measured on the real
`heart.glb`, are 28 to 40 cm long.

**The data, in GPU storage buffers** (created once):

- `points`: the 4 × 64 path points (vec3), path after path.
- for each particle: `path` (which path), `phase` (how far along it, 0 to 1), `speed` (in paths per
  second, 0.8 to 1.2 × one path every 3 s), `offset` (a fixed random shift of up to 3 mm, so the
  particles form a stream instead of a single line), `position` (written by the shader).

**The compute shader, for each particle `i`, every frame:**

```
phase[i]    = fract(phase[i] + speed[i] × step × beat)   advance; past the end, start again
f           = phase[i] × 63                              position along the 64 points
a, b        = points[path × 64 + floor(f)], the next point
position[i] = mix(a, b, fract(f)) + offset[i]            between the two points, then shifted
```

The CPU sends only two numbers per frame: `step`, the seconds since the last frame (capped at
50 ms so a hidden tab does not make the particles jump), and `beat`, the heartbeat factor:

```
t = time × 70/60, fractional part              position in the current beat (70 per minute)
beat = 0.4 + 0.9π × sin(3π t)   while t < 1/3   systole: the ventricles contract, blood rushes
beat = 0.4                       otherwise       diastole: slow filling
```

Its average over a beat is exactly 1 (0.4 + ⅓ × 0.9π × 2/π), so a particle still takes about 3 s
per path on average.

**Drawing.** One `Sprite` with `count = 4096` draws every particle in a single draw call. Its vertex
position comes straight from the `position` buffer (`positionNode = position.toAttribute()`), so the
particle positions never go back to the CPU. Each sprite is a soft round dot
(`1 − smoothstep(0.15, 0.5, distance from the centre)`), with additive blending so dense streams
glow. It is drawn over the walls (no depth test), so the flow is visible without x-ray.

**Checked:** the paths on the real `heart.glb` (all 4 found, the lungs get none) and everything on
the CPU side (`src/scripts/tests/flow.test.mjs`). **Not seen on screen yet:** the compute shader
itself needs a real GPU.
