# Shaders (Track A)

The app has six custom GPU shaders, all in [`src/scripts/render/shaders.mjs`](../src/scripts/render/shaders.mjs):

| Shader              | What it does                                                          | Used by                                  |
| ------------------- | --------------------------------------------------------------------- | ---------------------------------------- |
| **Blood flow**      | A **compute shader**: blood through the real anatomy, heart and lungs | `viewer.setBloodFlow(true)` (`flow.mjs`) |
| **X-ray**           | See-through structures with a bright outline                          | `viewer.setXRay(true)` (`xray.mjs`)      |
| **Cut surface**     | The structure's colour with fine diagonal hatching on the cut         | slicing (`slicing.mjs`)                  |
| **Depth occlusion** | AR: writes the real world's depth, so real objects hide the organ     | depth sensing (`xr-depth.mjs`)           |
| **Plane grid**      | AR: a 10 cm grid, of constant line width, on detected surfaces        | plane detection (`xr-environment.mjs`)   |
| **Scan wireframe**  | AR: the room's scanned mesh as see-through orange lines               | mesh detection (`xr-environment.mjs`)    |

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

**One shader is written in WGSL directly: the x-ray.** `wgslFn` takes a WGSL function as text and
makes it callable from the node graph. The graph gives it its inputs (normal, direction to the
camera, colours) and uses what it returns as the material's colour and opacity.

All the names used (`MeshBasicNodeMaterial`, `normalView`, `positionViewDirection`,
`screenCoordinate`, `reference`, `uniform`, `mix`, `pow`, `fract`, `smoothstep`, ...) were checked in
the installed `three@0.187.0` (`three/tsl` and `three/webgpu`).

## X-ray shader

Written by hand in **WGSL** (`fn xray` in `shaders.mjs`). It returns a `vec4<f32>`: colour in `rgb`,
opacity in `a`.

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

The other five shaders run for each pixel (fragment shaders). This one is a **compute shader**: a GPU
program that draws nothing and only updates data, one GPU thread per particle. It is the part of
the app that only WebGPU can do: WebGL 2 has no compute shaders.

**What it shows.** About 12,000 particles, each a small shaded blood cell, follow the blood through
the organ's real anatomy, in time with a real heartbeat.

- **Heart.** Blue (deoxygenated): superior and inferior venae cavae → right atrium → tricuspid
  valve → down into the right ventricle towards the apex → up the outflow tract → pulmonary valve →
  pulmonary trunk → right and left pulmonary arteries. Red (oxygenated): each of the four pulmonary
  veins → left atrium → mitral valve → down into the left ventricle → up to the aortic valve →
  ascending aorta → arch → descending aorta. The chambers beat with the particles.
- **Lungs.** Blue blood enters at each lung's hilum and follows the bronchial tree out to its last
  branches (the pulmonary arteries run beside the bronchi). It crosses the capillary bed of the
  lobe, turns **red** there (the gas exchange), and goes back to the hilum through the lobe, away
  from the bronchi (where the pulmonary veins run). Four routes per lobe, 20 in all. The lungs model
  has no blood vessels, so these routes follow the bronchi and the lobes; they show where the blood
  goes, not modelled vessels.

### 1. Paths through the real anatomy (CPU, once, in a Web Worker)

The chambers of `heart.glb` are the **blood volumes** (the cavities), and the great vessels and lung
lobes are closed meshes. `flow-paths.mjs` and `voxels.mjs` use them directly:

1. **Voxels.** Each structure is turned into a grid of small cubes (120 along the organ's longest
   side: 1.4 mm for the heart, 2.2 mm for the lungs). A cube is inside when rays through it cross
   the surface an odd number of times (each axis votes, two votes out of three).
2. **Valve openings.** The valve meshes are only the leaflets, and in this model the cavities stop
   up to 2 cm short of the valve ring. So the opening the blood goes through is filled in as a
   channel: from the chamber before the valve, through the middle of the leaflets, to the chamber
   or vessel after it, about as wide as a real valve opening.
3. **Wall distance.** For each cube, how far it is from the nearest wall.
4. **Routes through the middle.** Shortest-path searches (A\*) where a cube near a wall costs much
   more than one in the middle of the lumen, so the routes keep to the centre of each vessel and
   chamber. Each route is forced through: the vein's open end, the inlet valve's opening, a point
   down towards the ventricle's apex (so inflow and outflow make the loop real blood makes), the
   outlet valve's opening, and the artery's open end.
5. **Smoothing** (about ±5 mm, so no corner is cut across a valve) and resampling to 192 evenly
   spaced points per path. Each point keeps the **lumen radius** there (from the wall distance),
   its **region** (below) and whether it is inside an atrium or a ventricle.

It takes about 1 s for the heart and 2–4 s for the lungs, the first time the flow is switched on,
in a Web Worker (`flow.worker.mjs`) so the page does not freeze. The particles appear when it is
done.

### 2. Timing: a real cardiac cycle (CPU, every frame)

One beat (0.86 s at 70 bpm; the rate can be set from 40 to 180) starts with the P wave:

| Part of the beat | What happens                                                                          |
| ---------------- | ------------------------------------------------------------------------------------- |
| 0 – 12 %         | Atrial systole: the atria contract, the last filling of the ventricles (A wave)       |
| 12 – 18 %        | Isovolumic contraction: the ventricles squeeze, every valve is still closed           |
| 18 – 45 %        | Ejection: the outlet valves open; the flow rises fast and falls slowly                |
| 45 – 52 %        | Isovolumic relaxation: every valve closed again                                       |
| 52 – 72 %        | Rapid filling: the inlet valves open (E wave, 1.5 × the A wave, as in healthy adults) |
| 72 – 100 %       | Diastasis: slow filling                                                               |

Every point of a path belongs to a **region**, which moves at its own moments:

| Region      | Where                                                    | Moves                                                                                  |
| ----------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `vein`      | venae cavae, pulmonary veins, most of the atria          | S wave (systole) and D wave (early diastole), a small backflow when the atria contract |
| `inflow`    | the end of the atrium, the inlet valve, down to the apex | only while the tricuspid / mitral valve is open                                        |
| `outflow`   | from the apex, through the outlet valve                  | only during ejection, in a jet                                                         |
| `artery`    | pulmonary arteries, aorta, their branches                | pushed by ejection, a little run-off after                                             |
| `capillary` | a lung lobe's capillary bed                              | almost steady (pulsing by about a third)                                               |

Each region's speed is scaled to **average 1 over a beat**, so every part of a path carries the same
blood per beat and particles do not pile up. While the inlet valve is closed, the blood coming in
collects in the atrium (atrial filling); while the outlet valve is closed, the blood that came in
fills the ventricle; at ejection it all leaves. Each particle feels these boundaries at a slightly
different place (± 2 cm), so a filling ventricle fills all through instead of at one point.

**The walls.** The ventricles (with the septum, papillary muscles and coronary vessels on them)
follow their volume: full at the start of contraction, emptying during ejection, smallest at its
end, refilling fast, then slowly, topped up by the atria. Fully contracted they are 14 % smaller
across (about 36 % less volume, a little under a normal ejection fraction); the atria contract by
8 % at the start of the beat. The particles inside a chamber are moved by exactly the same scale
about the same centre, on the GPU, so they stay inside the walls.

### 3. The compute shader (GPU, every frame, one thread per particle)

The CPU sends only: the time step (capped at 50 ms, so a hidden tab does not jump), the five region
speeds, and how contracted the atria and ventricles are. For each particle:

```
here     = path point at (phase × 191 + lag)        which region, how fast here (lag: ± 12 points)
advance  = speed[i] × rate[here] × regionSpeed[here] × step
phase    = fract(phase + advance)                   along the path; at the end, start again
centre   = between points k and k + 1               the middle of the lumen
position = centre + (normal × disk.x + binormal × disk.y) × lumenRadius
position += (position − atriaCentre) × (atriaScale − 1) × inAtrium
          + (position − ventriclesCentre) × (ventriclesScale − 1) × inVentricle
```

- `rate`: faster where the lumen is narrow (the same blood through a smaller area: continuity),
  0.35 to 2.5 × the typical speed of the path. So the blood speeds up through the valves and slows
  in the chambers. In the lungs, where one path stands for a whole tree of branches, arteries and
  veins have the same speed and the capillary bed half of it.
- `speed[i]`: where the particle is in the lumen. Faster in the middle, slower near the wall (a
  blunted Poiseuille profile, `(1 − 0.8 r²) / 0.6`, averaging 1), plus ± 8 % of variety.
- `disk`: a fixed place in the cross-section, uniform over 90 % of the lumen, so the particles fill
  each vessel instead of forming a line.

**Drawing.** One `Sprite` with `count = 12288` draws every particle in one draw call; its position
comes straight from the `position` buffer, so the positions never go back to the CPU. Each sprite is
shaded like a small sphere lit from the top left (darker towards its rim, a soft highlight), a
little brighter while it surges, and drawn over the walls (no depth test) so the flow is visible
without x-ray. Colour: `mix(blue, red, smoothstep(ramp.x, ramp.y, phase))`: always blue on the
right heart, always red on the left, turning red in the lung capillaries.

**Checked:** on the real `heart.glb` and `lungs.glb` (`src/scripts/tests/flow.test.mjs`): every
heart path starts at a vein's end, goes through both valve openings of its side, loops down
into the ventricle and ends at an artery's end; every point is inside the blood volumes; the lung
paths start and end at the hilum and reach into each lobe; the cycle's timing (valves, E/A ratio,
S/D waves, ventricle volume). The same arithmetic as the shader was run on the CPU and drawn to
check the result frame by frame. Then the app itself, in Chrome on an Intel integrated GPU: heart and
lungs, x-ray, switching organ, flow on and off, no GPU error, 60 frames per second.
**Not checked yet on a phone.**

**Buffer limit:** by default WebGPU allows 8 storage buffers per shader. The arrays are therefore
packed four numbers at a time (`pack` in `shaders.mjs`): the compute shader uses 7 buffers.
