# Rendering API (Track A)

Tracks B and C only use `src/scripts/render/index.mjs`. Internal files can change without notice.

```js
import { createViewer } from './render/index.mjs';

const viewer = await createViewer({ container, model, meta });
```

| Option      | Meaning                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------- |
| `container` | HTML element that will hold the canvas                                                      |
| `model`     | Root `Object3D` (a loaded GLB scene, see `loadGLB`)                                         |
| `meta`      | Optional `organs.json` indexed by id (see `loadOrganIndex`), used for layers and Learn mode |
| `modelId`   | Optional id of the organ in `model` (for example `'heart'`), returned by `getModelId()`     |

## Viewer methods

| Member                                     | Description                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `viewer.backend`                           | Always `'WebGPU'`: the app has no WebGL 2 fallback (without WebGPU `createViewer` throws `WebGPUUnavailableError`) |
| `viewer.systems()`                         | Array of system ids found in the model                                                                             |
| `viewer.setSystemVisible(system, visible)` | Show or hide a whole system                                                                                        |
| `viewer.isSystemVisible(system)`           | Current visibility                                                                                                 |
| `viewer.select(id)`                        | Select an organ or a group (e.g. `'valves'`) by id (`null` clears). For search and quiz                            |
| `viewer.onSelect((id, object) => ...)`     | Called when the selection changes. `object` is a mesh, or a group. Returns an unsubscribe function                 |
| `viewer.organ(id)`                         | The `organs.json` record for an organ or group id, or `null`. For Learn mode                                       |
| `viewer.resetView()`                       | Fits the whole model to the current screen shape (portrait or landscape) and forgets the user's view               |
| `viewer.stats()`                           | `{ triangles, drawCalls }` of what is visible                                                                      |
| `viewer.dispose()`                         | Release GPU resources                                                                                              |

## Slicing

Cuts the model with a plane to show the inside, for example the chambers of the heart.

| Member                                      | Description                                           |
| ------------------------------------------- | ----------------------------------------------------- |
| `viewer.setSlice({ axis, position, flip })` | Cut the model. Calling it again moves the cut         |
| `viewer.clearSlice()`                       | Remove the cut                                        |
| `viewer.getSlice()`                         | The current cut `{ axis, position, flip }`, or `null` |

- `axis`: `'z'` front-back (default), `'x'` left-right, `'y'` top-bottom.
- `position`: from `0` to `1` across the model along that axis (default `0.5`, the middle).
- By default the part towards +axis is removed (for `'z'`, the front half). `flip: true` removes the
  other part instead.
- The cut surface of each closed structure is drawn with the hatched cut-surface shader
  ([`SHADERS.md`](SHADERS.md)). Three structures of `heart.glb` have holes (`right_atrium`,
  `papillary_muscles`, `aortic_valve`), so they show their inner walls instead.
- Clicks go through the removed part: you can select a structure inside the cut.
- The toolbar's **Slice** menu (`src/scripts/ui/toolbar.mjs`) uses these three methods.

## X-ray

Makes every structure see-through with a bright outline, to show how the structures sit inside
each other. The shader is explained in [`SHADERS.md`](SHADERS.md).

| Member                    | Description                 |
| ------------------------- | --------------------------- |
| `viewer.setXRay(enabled)` | Switch x-ray mode on or off |
| `viewer.isXRay()`         | Whether x-ray mode is on    |

- Selection, the selection highlight, layer toggles and slicing keep working in x-ray mode.
- Organs placed in AR always use their normal materials, even if x-ray mode is on.
- The **X-ray** button in the tools over the 3D view (`src/scripts/ui/toolbar.mjs`) switches it on
  and off.

## Blood flow

Particles following the blood through the organ's real anatomy (routes computed through the
middle of the actual cavities, valve openings and vessels), moved by a WebGPU compute shader in
time with a real heartbeat. Heart: blue on the right side (to the lungs), red on the left (to the
body); blood crosses each valve only while it is open, speeds up where the passage narrows, and the
walls beat with it (atria, then ventricles). Lungs: blue blood follows the bronchial tree out from
the hilum, turns red in the lobes' capillary bed and comes back. Explained in
[`SHADERS.md`](SHADERS.md#blood-flow-compute-shader).

| Member                                 | Description                                                                                                                                                                            |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `viewer.setBloodFlow(enabled, {bpm}?)` | Switch it on or off; `bpm` sets the heart rate (40–180, default 70). Returns `false` if the organ has none                                                                             |
| `viewer.isBloodFlow()`                 | Whether it is on and the organ on screen has one                                                                                                                                       |
| `viewer.hasBloodFlow()`                | Whether the organ on screen has a flow: heart and lungs (to show or hide a button)                                                                                                     |
| `viewer.heartbeat()`                   | `{ bpm, phase, stage }`: `phase` 0–1 through the beat, `stage` `'atrial systole'`, `'ventricular systole'` or `'diastole'`; `null` without a flow. For a live label next to the button |

- Off by default. The **Blood flow** button in the tools over the 3D view
  (`src/scripts/ui/toolbar.mjs`) switches it on and off; it is hidden for organs without a flow.
- The first time it is switched on for an organ, the routes are computed in a Web Worker (about
  1 s for the heart, 2–4 s for the lungs); the page keeps responding and the particles appear
  when they are ready.
- The choice and the heart rate stay across organ switches.
- Switched off, the heart's walls go back exactly to their rest shape.
- While it is on, every frame is drawn (the particles move), so it uses more battery.
- It is drawn over the heart walls, so it is visible without x-ray; slicing cuts it too.
- It is not shown in AR.

## Isolate

| Member                 | Description                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| `viewer.isolate(id)`   | Show only one organ or group; `null` shows everything again. Returns `false` for an unknown id |
| `viewer.getIsolated()` | The isolated id, or `null`                                                                     |

- A structure is shown when its layer is on **and** it is part of the isolated structure, so toggling
  a layer never undoes the isolation. `isSystemVisible` reports the layer switch only.
- There is no button yet: Track C adds it to the toolbar.

## Organs (one at a time)

The viewer shows one organ at a time and can switch to another one. The organs follow the
[data contract v2.0 draft](DATA_CONTRACT.md): one GLB per organ, `assets/models/<id>.glb`, and one
`organs.json` record per organ, recognised by `"organ"` equal to its own `"id"`.

| Member                                       | Description                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `viewer.organs()`                            | The organs the app can show: `[{ id, name: { en, fr } }]`. With `organs.json` v1.0: the heart only |
| `await viewer.showOrgan(id, { onProgress })` | Show an organ of that list. Downloaded the first time, then kept: showing it again is instant      |
| `viewer.getModelId()`                        | Id of the organ on screen, or `null` (placeholder, or a model opened with `?model=`)               |
| `viewer.onModelChange((id) => ...)`          | Called after every switch. Returns an unsubscribe function                                         |
| `viewer.setModel(object, meta, { id })`      | Show a model that is already loaded (for example the placeholder). Returns `false` during AR       |

- `showOrgan` returns a promise: `true` once the organ is on screen (or already was), `false` for
  an invalid id, a failed download (logged), during AR, or when another organ was asked for meanwhile
  (the latest request wins). `onProgress` gets the download progress from 0 to 1.
- A switch clears the selection, isolation and cut, keeps x-ray mode, and frames the new organ.
- **The layers change with the organ.** A layers panel must rebuild itself in `onModelChange`
  (the developer panel does; the toolbar's Layers menu does not yet: Track C).
- Opened organs work offline afterwards: the service worker keeps every model it has served.
- `?organ=<id>` in the address opens that organ first (default `heart`). The developer panel
  (`?dev`) has an organ menu, with the placeholder body to test a switch while only the heart exists.

## Labels

`viewer.setLabels(enabled, { text })` shows names on the model: one label per visible layer, at the
centre of what is visible of it, plus a highlighted label for the selected structure.
`viewer.areLabelsOn()` tells whether they are on.

- `text(id)` gives a label's text; default: the English `name` from `organs.json`, else the id. The
  **Labels** button in the tools over the 3D view (`src/scripts/ui/toolbar.mjs`) passes the name in the interface language and calls
  `setLabels` again when the language changes.
- HTML labels over the canvas: sharp in any language, no GPU cost, ignored by screen readers (the
  names are already in the Layers list and the Learn panel).
- They follow the camera, layers, isolation and selection, and are rebuilt after an organ switch.
- Hidden during AR: HTML cannot follow the placed organ.

## Frame rate

`await viewer.measureFps({ seconds: 10 })` draws every frame for that time and returns
`{ fps, avgFrameMs, worstFrameMs, frames, slowFrames }` (`slowFrames`: over 50 ms, the limit in
[`TEST_PLAN.md`](TEST_PLAN.md)). Rotate the model meanwhile and keep the tab visible. With `?dev` or
not, it can be called from the browser console.

## Fly-to (for search)

| Member                           | Description                                                              |
| -------------------------------- | ------------------------------------------------------------------------ |
| `viewer.flyTo(id, { duration })` | Move the camera smoothly to frame an organ or a group. Returns a promise |

- Keeps the current viewing angle and frames only the visible part of the structure.
- `duration` in milliseconds (default `700`; `0` jumps). Users who ask their system for reduced
  motion always get a jump.
- The promise gives `true` once the camera arrives, and `false` for an unknown id, a structure with
  nothing visible, during AR, or when the flight is interrupted (the user grabs the view, another
  `flyTo`, `resetView` or `setViewState`).
- It does not select. For search, call both: `viewer.select(id); viewer.flyTo(id);`

## View state (for shareable links)

| Member                       | Description                                                          |
| ---------------------------- | -------------------------------------------------------------------- |
| `viewer.getViewState()`      | The current view as a small plain object                             |
| `viewer.setViewState(state)` | Restore a view: the object, or its JSON text. Returns `true`/`false` |

The object looks like this (version 1):

```json
{
  "v": 1,
  "organ": "heart",
  "camera": { "position": [0.012, 0.03, 0.31], "target": [0.0, 0.01, 0.0] },
  "selection": "left_ventricle",
  "hidden": ["cardiac_veins"],
  "slice": { "axis": "z", "position": 0.5, "flip": false },
  "xray": false,
  "isolated": null
}
```

- Coordinates are rounded to 0.1 mm, so the JSON stays short enough for a link.
- **The links:** `src/scripts/share/link.mjs` puts the state in the address as
  `?view=<JSON>` (`viewLink(state, location.href)`) and reads it back (`readViewParam(location.search)`,
  checked, at most 2000 characters). `main.mjs` opens a link's organ first, then applies its view.
  The **Share** button in the top bar (`src/scripts/ui/header.mjs`) copies the link.
- `setViewState` checks everything, because a link can contain anything: invalid parts are
  ignored, and missing parts leave that part of the view as it is.
- `organ` is the organ on screen. `setViewState` refuses (`false`) a state for another organ: open
  the link with `if (state.organ) await viewer.showOrgan(state.organ);` then `viewer.setViewState(state)`.
  A state without `organ` (or `null`) applies to the organ on screen.
- `selection: null` clears the selection, `slice: null` removes the cut, `isolated: null` shows
  everything again. A state from a future version (`v` other than 1) is refused (`false`).

## Augmented reality (WebXR)

AR is the core of the product. Select an organ on the phone, enter AR, then tap to place it in the room.

| Member                               | Description                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `viewer.arSupported`                 | `true` if this device can start an AR session. Hide the AR button otherwise |
| `viewer.enterAR({ overlay, size })`  | Start AR. Must be called from a click or tap. Returns a promise             |
| `viewer.exitAR()`                    | End the session                                                             |
| `viewer.isInAR()`                    | Whether a session is running                                                |
| `viewer.onARChange((active) => ...)` | Called when AR starts or ends. Returns an unsubscribe function              |

- `overlay` is an optional HTML element that stays visible over the camera image. On any button
  inside it, call `preventDefault()` on the `beforexrselect` event, or tapping it also places the organ.
- `size` is the placed object's largest dimension in metres (default `0.4`).
- A tap places the selection (an organ, or a whole group such as all valves), or the whole model if
  nothing is selected. It keeps its real colours, without the selection highlight. Another tap moves it.
  With no surface detected, it floats 0.8 m in front of the phone.
- **Gestures** (only with an `overlay`, which receives the touches): drag one finger sideways to
  turn the placed organ, pinch two fingers to resize it (from 0.25× to 4× the placed size: 10 cm to
  1.6 m by default), twist two fingers to turn it too. The end of a drag or pinch does not move the
  organ; a tap still does, and keeps the angle the user chose. The overlay gets
  `touch-action: none` during the session.
- **Choosing what is placed, inside AR:** call `viewer.select(id)` (for example from a menu in the
  overlay, with `preventDefault()` on its `beforexrselect`). The placed copy is replaced by the new
  selection at the same place, angle and size; `select(null)` places the whole organ. The developer
  panel's AR overlay has such a menu (whole organ, its groups, the structure selected before).
  Switching to another organ (`showOrgan`) is not possible during AR.
- AR runs through WebGPU, so it is only offered where the browser provides the WebXR/WebGPU binding (`XRGPUBinding`) and the session gets the `webgpu` feature. Most phones do not have it yet; there `viewer.arSupported` is `false`.

### AR features

The AR session asks for every WebXR Device API feature it uses ([`xr-features.mjs`](../src/scripts/render/xr-features.mjs)).
Only `webgpu` is required; all the others are optional. The browser grants what the device can do,
and each part of the AR mode switches itself on only if its feature was granted. If the browser
refuses the whole request, it is tried again with fewer features (first without depth sensing,
image tracking, plane and mesh detection, then with only hit test and DOM overlay).

| Feature            | What it does in the app                                                                                                                                                           | Module                                                              | Devices                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------- |
| `hit-test`         | The reticle sits on the real surface the phone points at; a tap places the organ there                                                                                            | `xr.mjs`                                                            | Android (ARCore), headsets                          |
| `dom-overlay`      | The app interface (buttons, Learn panel) stays over the camera view and receives the gestures                                                                                     | `xr.mjs`                                                            | Android                                             |
| `anchors`          | Each placement creates an anchor (from the hit test result on a surface); every frame the organ is put back on it, so it stays on the same real spot                              | `xr.mjs`                                                            | Android, headsets                                   |
| `light-estimation` | The room's light is measured: a light probe (light from all around) and a main directional light (direction, colour, strength) replace the app's lights                           | [`xr-lighting.mjs`](../src/scripts/render/xr-lighting.mjs)          | Android                                             |
| `depth-sensing`    | Real objects closer than the organ hide it: the depth image is written into the depth buffer by the occlusion shader                                                              | [`xr-depth.mjs`](../src/scripts/render/xr-depth.mjs), `shaders.mjs` | Android phones with depth (ARCore Depth API)        |
| `plane-detection`  | Detected floors, tables and walls are drawn with a grid shader                                                                                                                    | [`xr-environment.mjs`](../src/scripts/render/xr-environment.mjs)    | Android (Chrome flag "WebXR Incubations"), headsets |
| `mesh-detection`   | The scanned shape of the room is drawn as a wireframe                                                                                                                             | `xr-environment.mjs`                                                | Headsets (Quest 3, Android XR)                      |
| `hand-tracking`    | A dot on each of the 25 joints of each hand; a pinch near the placed organ grabs it and moves it, and it is anchored again where it is let go                                     | [`xr-hands.mjs`](../src/scripts/render/xr-hands.mjs)                | Headsets only (no phone tracks hands)               |
| `image-tracking`   | While the phone sees the printed marker card, the organ stands on the card and follows it. A tap takes it off the card until the card is seen again                               | [`xr-marker.mjs`](../src/scripts/render/xr-marker.mjs)              | Android (Chrome flag "WebXR Incubations")           |
| `layers`           | The placed structure's name is shown above it as a WebXR quad layer, drawn by the compositor so the text stays sharp. Without `layers`, the same label is a panel in the 3D scene | [`xr-label.mjs`](../src/scripts/render/xr-label.mjs)                | Where the WebXR/WebGPU binding supports quad layers |

Not used, and why: `camera-access` gives the camera image only to WebGL (`XRWebGLBinding`), and the
reflection cube map of light estimation is WebGL-only too.

Each feature is also used further than the table says: hit tests at the finger and along
controllers, persistent anchors and pins, smoothed light with a contact shadow, a depth ruler,
floors / tables / walls, room-mesh occlusion, a turntable card, two-hand pinch, poke and hand menu,
controllers with squeeze, thumbstick and haptics, and the session's visibility and frame rate.
[`WEBXR.md`](WEBXR.md) describes them one by one, with the API calls each one makes.

| Member                                          | Description                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `viewer.arStatus()`                             | `{ active, features, live }`. `features`: for each feature, `{ id, use, requested, enabled }` (`enabled` is `null` when the browser does not say). `live`: `surfaceUnderReticle`, `anchored`, `lightEstimate`, `depthOcclusion`, `planes`, `meshes`, `handsTracked`, `marker` (`'off'`, `'untrackable'`, `'searching'`, `'tracked'`, `'emulated'`), `label` (`'layer'`: WebXR quad layer, `'in-scene'`: fallback panel, `'off'`) |
| `viewer.setARDebug({ depthView, environment })` | `depthView: true` draws the depth image as grey levels (black near, white 4 m), to check that occlusion lines up. `environment: false` hides the plane grid and room wireframe                                                                                                                                                                                                                                                   |
| `viewer.arMarker()`                             | The marker card as a canvas: show it, print it **15 cm wide**, or download it with `toDataURL()`                                                                                                                                                                                                                                                                                                                                 |
| `viewer.arCard(id)`                             | One AR card as a canvas: `'stand'` (same as `arMarker()`) or `'turntable'` (turning it turns the placed organ). Both print 15 cm wide                                                                                                                                                                                                                                                                                            |
| `viewer.arPin()`                                | Leaves the placed organ in the room on its own anchor; the next tap places a new copy. `false` when nothing is placed                                                                                                                                                                                                                                                                                                            |
| `viewer.arClearPins()`                          | Removes the pinned organs                                                                                                                                                                                                                                                                                                                                                                                                        |
| `viewer.arAutoPlace()`                          | Places the organ on the nearest detected table (else the floor). `false` while no table or floor is known                                                                                                                                                                                                                                                                                                                        |
| `viewer.arRememberSpot()`                       | Promise of `'saved'`, `'nothing-placed'`, `'no-anchor'`, `'unsupported'` or `'failed'`: makes the organ's anchor persistent, so the next session in this room shows it there again                                                                                                                                                                                                                                               |
| `viewer.arForgetSpots()`                        | Forgets the remembered spots, in `localStorage` and in the browser                                                                                                                                                                                                                                                                                                                                                               |

`arStatus().live` also has, for the deeper features: `hitTest` (`viewer`, `atFinger`, `pointers`,
`surface`: `'floor'`, `'wall'`, `'ceiling'`, `'slope'` or `null`, `from`), `anchors` (`pins`,
`lost`, `saved`, `restored`, `canPersist`), `light` (`level`: `'dark'`, `'dim'`, `'bright'`;
`kelvin`, `primary`, `ambient`, `direction`; `null` before the first estimate), `shadow`, `depth`
(`distance`, `tooClose`, `coverage`, `nearest`, `median`), `room` (`floorArea`, `ceilingHeight`,
`tables`, `walls`, `seats`, `biggestTable`), `surface` (what the reticle is on: `kind`, `area`,
`height`, or `null`), `roomMesh` (`occluding`, `meshes`, `labels`), `cards` (`stand`, `turntable`,
`printScale`, `turned`), `gestures` (`twoHanded`, `menu`, `pokes`, `presses`, `pointing`),
`controllers`, `inputs` (`handedness`, `mode`, `profile`, `kind`) and `session` (`visibility`,
`device`, `blendMode`, `interactionMode`, `overlay`, `frameRate`, `targetRate`, `fps`, `resets`).
The **AR tools** panel of the overlay turns them into sentences (`ui/arInsights.mjs`).

For an "AR features" panel in the overlay, call `viewer.arStatus()` about once a second during AR
and show a ✓ or ✗ per feature. The label language follows `viewer.setLabels(…, { text })`.

### Testing AR in a desktop browser

Without a phone, use the **Immersive Web Emulator** by Meta, which adds an emulated WebXR device to the browser.

1. Download the latest 2.x release from
   [its GitHub page](https://github.com/meta-quest/immersive-web-emulator/). The Chrome Web Store
   version may be older, so prefer this one.
2. Unzip it, open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
   Chromium browsers such as Brave use the same steps at their own extensions page.
3. Run `npm run dev` and open the printed `localhost` address.
4. Open DevTools (F12) and find the emulator's tab. It only appears on pages that use WebXR.
5. The panel should now show **Enter AR**. Select an organ, enter AR, and press the emulated
   controller's trigger to place it. Load a room in the emulator to test surface detection.

An emulator does not test the real camera image, real surface detection or phone performance,
so AR must still be tested on a real phone before release. **Since the app became WebGPU only, the
emulator probably cannot start our AR at all:** it emulates WebXR in JavaScript for WebGL, without
`XRGPUBinding`, so `viewer.arSupported` stays `false` (not tried yet).

### Testing AR on a phone

You need an Android phone with Chrome and Google Play Services for AR. WebGPU in WebXR is still
experimental: open `chrome://flags`, enable **WebXR Projection Layers** and **WebXR/WebGPU
Bindings** (and **WebXR Incubations** for plane detection and image tracking), then restart Chrome.
`immersiveweb.dev` on the phone shows whether "WebXR/WebGPU Bindings" is supported.

WebXR only runs on HTTPS or `localhost`. Either open the live site, or connect the phone by USB,
enable USB debugging, then run:

```
npm run dev
adb reverse tcp:5173 tcp:5173
```

Open `http://localhost:5173` in Chrome on the phone. A desktop browser shows `AR: not available here`.

## Contract with Track B (models and metadata)

The app follows `docs/DATA_CONTRACT.md`:

- It opens `assets/models/heart.glb` and `assets/data/organs.json` by default.
  `?model=<url>` loads another GLB, and `?model=placeholder` shows the stand-in body.
  If the model fails to load, the placeholder is shown and the error is logged.
- Every selectable structure is a node whose **name equals its id** in `organs.json`.
  Group nodes (`chambers`, `valves`, ...) are selectable too.
- A mesh's layer is read from `userData.system`, else `meta[id].system`, else its parent group name.
- `loadGLB(url, onProgress)` and `loadOrganIndex(url)` are in `src/scripts/render/loader.mjs`.
  `loadOrganIndex` turns the `organs.json` array into an index by id. A missing or invalid file
  gives an empty index, so the viewer works before the metadata exists.
- Fields such as `name` and `function` are `{ "en": "...", "fr": "..." }`. Learn mode shows the
  language the user picks and falls back to English.

## Coming in later weeks

Labels in AR (week 5).
