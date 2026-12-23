# How the AR mode uses the WebXR Device API

This page lists, feature by feature, which parts of the WebXR Device API the AR mode calls, what
each one does for a student looking at an organ, and what happens on devices that lack it.
[`RENDERING_API.md`](RENDERING_API.md#ar-features) has the viewer methods;
[`TEST_PLAN.md`](TEST_PLAN.md#3c-deeper-webxr-features) has the real-device checks.

The session is `immersive-ar`. Its only required feature is `webgpu`, because the renderer is
WebGPU only (WebXR/WebGPU binding, `XRGPUBinding`). Every other feature is optional: the browser
grants what the device can do, each module switches itself on only if its feature was granted, and
a refusal turns off that feature alone, never the session
([`xr-features.mjs`](../src/scripts/render/xr-features.mjs)).

## Summary

| Feature            | Basic use (first version)            | Deeper use                                                                                                       | Module                                                                 |
| ------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `hit-test`         | Reticle from the screen centre       | Tap at the finger (transient input), rays from controllers and hands, kind of surface from the normal, smoothing | [`xr-hit-test.mjs`](../src/scripts/render/xr-hit-test.mjs)             |
| `anchors`          | One anchor for the placed organ      | Persistent anchors across sessions, several pinned organs, lost-tracking state                                   | [`xr-anchors.mjs`](../src/scripts/render/xr-anchors.mjs)               |
| `light-estimation` | Light probe and main light           | Smoothed estimate, room brightness, colour temperature, contact shadow cast away from the light                  | [`xr-light-analysis.mjs`](../src/scripts/render/xr-light-analysis.mjs) |
| `depth-sensing`    | Occlusion by real objects            | Distance ruler, "too close" warning, placement by depth without hit test, depth-image quality                    | [`xr-depth-tools.mjs`](../src/scripts/render/xr-depth-tools.mjs)       |
| `plane-detection`  | Planes drawn as a grid               | Floor, table, wall, ceiling (browser label or guess), auto-place on the table, room summary, colours per kind    | [`xr-planes.mjs`](../src/scripts/render/xr-planes.mjs)                 |
| `mesh-detection`   | Room drawn as a wireframe            | Occlusion by the room mesh on headsets, placement by aiming at the mesh, semantic labels                         | [`xr-room-mesh.mjs`](../src/scripts/render/xr-room-mesh.mjs)           |
| `hand-tracking`    | Joints shown, one-hand pinch to move | Two-hand pinch to scale and turn, poke a part to select it, palm-up hand menu                                    | [`xr-hand-gestures.mjs`](../src/scripts/render/xr-hand-gestures.mjs)   |
| `image-tracking`   | Organ stands on one card             | Second card as a turntable, printed size from `measuredWidthInMeters`, tracked vs emulated                       | [`xr-markers.mjs`](../src/scripts/render/xr-markers.mjs)               |
| Input sources      | Screen tap (`select`)                | Controllers: `squeeze` to grab, thumbstick (Gamepads Module), A/X button, haptics; inputs listed                 | [`xr-input.mjs`](../src/scripts/render/xr-input.mjs)                   |
| Session            | Start and end                        | `visibilitychange`, target frame rate, reference space `reset`, blend and interaction mode                       | [`xr-session-info.mjs`](../src/scripts/render/xr-session-info.mjs)     |

The AR overlay shows what each of these finds, live: **AR tools** > "In the room"
([`arTools.mjs`](../src/scripts/ui/arTools.mjs), [`arInsights.mjs`](../src/scripts/ui/arInsights.mjs)).

## Hit test

API: `XRSession.requestHitTestSource({ space, entityTypes })`,
`XRSession.requestHitTestSourceForTransientInput({ profile: 'generic-touchscreen' })`,
`XRFrame.getHitTestResults()`, `XRFrame.getHitTestResultsForTransientInput()`,
`XRHitTestResult.getPose()`, `XRHitTestResult.createAnchor()`, the `inputsourceschange` event.

- **Three sources.** The viewer space gives the reticle in the middle of the screen. A transient
  input source gives a ray through the point the finger touches, so a tap places the organ under the
  finger rather than under the reticle. On a headset, one source per tracked pointer (controller or
  hand, added and removed with `inputsourceschange`) moves the reticle to what the user points at;
  the right hand wins when both point at a surface.
- **Entity types.** Each source asks for `['plane', 'point', 'mesh']`. A browser that does not know
  one of them refuses the request, which is then made again without `entityTypes`.
- **Surface kind.** A hit pose's +Y axis is the surface normal. Normal up: a floor or a table, the
  organ stands on it. Horizontal normal: a wall, the organ floats in front of it, centred on the
  point and facing out of the wall. Normal down: a ceiling, the organ hangs under it. The reticle is
  white, orange, purple or yellow (slope) to say which.
- **Smoothing.** The reticle moves 35 % of the way to the new pose each frame; a jump of more than
  30 cm (another surface) is not smoothed.
- **Anchors on fresh results.** `createAnchor()` only works on a result of the active frame, so the
  select event reads its own frame's results again. A transient result from the frame before (the
  finger already lifted) still gives the position, but no anchor is made from it.

Fallbacks when there is no hit test: the depth at the screen centre, then the room mesh along the
input's ray, then 80 cm in front of the phone.

## Anchors

API: `XRFrame.createAnchor()`, `XRHitTestResult.createAnchor()`, `XRFrame.trackedAnchors`,
`XRAnchor.anchorSpace`, `XRAnchor.delete()`, and the persistent anchors of the WebXR Anchors module
(`XRAnchor.requestPersistentHandle()`, `XRSession.restorePersistentAnchor()`,
`XRSession.persistentAnchors`, `XRSession.deletePersistentAnchor()`).

- **Remember this spot.** The placed organ's anchor gets a persistent handle (a UUID). The handle is
  saved in `localStorage` with what stands on it: the structure id, the organ, its turn, scale and
  size. At the start of the next session the browser gives the anchor back and the organ appears
  where it was, before any tap. Spots the browser no longer knows (another room, data cleared) are
  forgotten. At most 8 are kept.
- **Pins.** "Pin here" (overlay, hand menu or the A/X button) leaves the placed organ in the room on
  its own anchor; the next tap places a new copy. Students can compare a whole heart and one valve
  side by side, or the heart and the lungs.
- **Lost tracking.** An anchor that is not in `frame.trackedAnchors` for 45 frames (about 0.75 s)
  hides its organ until it is tracked again, instead of letting it drift. The overlay counts the
  lost pins.

Devices: anchors on Android (ARCore) and headsets; persistent anchors on Quest Browser. Elsewhere
"Remember this spot" answers that the device cannot keep spots.

## Light estimation

API: `XRSession.requestLightProbe()`, `XRFrame.getLightEstimate()`,
`XRLightEstimate.sphericalHarmonicsCoefficients`, `.primaryLightDirection`, `.primaryLightIntensity`.

- **Smoothing.** Each estimate is blended into the previous ones (exponential filter, 0.25 s
  half-life), then applied to the light probe and the main light. The organ no longer flickers, and a
  lamp switched on still shows within a second.
- **Room brightness.** The ambient (order 0) harmonic gives the room's average luminance: dark,
  dim or well lit. A dark room is the first reason why tracking fails, so the overlay warns.
- **Colour temperature.** The main light's RGB intensity is turned into kelvins (sRGB to CIE XYZ,
  then McCamy's formula): warm lamp around 2700 K, daylight around 6500 K.
- **Contact shadow.** A soft shadow under the organ, moved and stretched away from the estimated
  light direction, darker when the main light is strong compared with the ambient light. Shown only
  while the organ stands on a surface (not while held or floating).

Not used: the reflection cube map (`XRWebGLBinding.getReflectionCubeMap`), which exists for WebGL
only.

## Depth sensing

API: `XRSessionInit.depthSensing` (`cpu-optimized`, `luminance-alpha` or `float32`),
`XRFrame.getDepthInformation(view)`, `XRCPUDepthInformation.getDepthInMeters(x, y)`,
`normDepthBufferFromNormView`, `rawValueToMeters`, `XRView.projectionMatrix`.

- **Occlusion** (first version): the depth image is written into the depth buffer, so a hand in front
  of the organ hides it ([`xr-depth.mjs`](../src/scripts/render/xr-depth.mjs)).
- **Ruler.** The depth at the centre of the view, in metres, shown in the overlay.
- **Too close.** A real object closer than 25 cm on the depth image gives a warning.
- **Placement by depth.** Where there is depth but no hit test, the centre depth is turned back into
  a 3D point (inverse projection, then the view's pose) and a tap places the organ there.
- **Quality.** Every 10 frames the image is sampled on a 16 x 12 grid: share of pixels with a depth,
  nearest and median distance.

## Plane detection

API: `XRFrame.detectedPlanes`, `XRPlane.planeSpace`, `.polygon`, `.orientation`,
`.lastChangedTime`, `.semanticLabel`.

- **What each plane is.** The browser's `semanticLabel` when it gives one (`floor`, `table`, `wall`,
  `ceiling`, `couch`...). Otherwise a guess: the lowest large horizontal plane is the floor; a
  horizontal plane 40 cm to 1.3 m above it is a table; one facing down or above 1.9 m is the ceiling;
  a vertical one is a wall.
- **Area and centre** from the polygon (shoelace formula and area centroid), recomputed only when
  `lastChangedTime` changes.
- **Place on the table.** "Place on the table" puts the organ at the centre of the nearest table big
  enough for it, else on the floor, facing the user, and anchors it on the next frame.
- **What the ring is on.** "Table, 0.8 m², 74 cm above the floor": the reticle point is tested
  against each plane's polygon in the plane's own space.
- **Room summary.** Floor area, ceiling height, number of tables and walls.
- **Colours.** Floors blue, tables green, walls orange, ceilings purple, seats yellow.

## Mesh detection

API: `XRFrame.detectedMeshes`, `XRMesh.meshSpace`, `.vertices`, `.indices`, `.lastChangedTime`,
`.semanticLabel`.

- **Occlusion on headsets.** The Quest gives a room mesh but no CPU depth image. The meshes are
  drawn into the depth buffer only (no colour, a small polygon offset so a table does not cut the
  organ's base), so a real sofa or wall hides the organ. Off where depth occlusion already runs.
- **Aiming.** A controller or hand ray is cast against the room mesh: where there is no hit test,
  that is where a tap places the organ (standing on an upward surface, in front of a vertical one).
  The controller rays are drawn as long as the distance to the mesh.
- **Labels.** Meshes are counted by `semanticLabel` for the overlay.

## Hand tracking

API: `XRHand` joints (read through Three.js `renderer.xr.getHand(i).joints`), the hand's
`XRInputSource.handedness`, pinch events.

- **Two-hand pinch.** Pinch near the organ with both hands: pulling apart enlarges it, bringing the
  hands together shrinks it (0.25x to 4x), turning the line between the hands turns it, moving both
  moves it. The one-hand grab pauses meanwhile and goes on from the new position.
- **Poke.** A short ray from the index's last joint through the tip, 1 cm past it: touching a part
  selects it and opens its card, like a tap on the phone. Once per touch.
- **Hand menu.** An open hand whose palm faces the eyes shows four buttons above it: bigger, smaller,
  pin, exit. They are pressed with the other hand's index; a button fires once, until the finger
  moves back. On a headset the DOM overlay is not in front of the eyes, so this is the way to the
  commands.
- **Shapes.** Pinch strength, how straight each finger is, open hand, pointing, palm direction
  (mirrored for the left hand).

## Image tracking

API: `XRSessionInit.trackedImages`, `XRSession.getTrackedImageScores()`,
`XRFrame.getImageTrackingResults()`, `XRImageTrackingResult.index`, `.imageSpace`,
`.trackingState`, `.measuredWidthInMeters`.

- **Two cards.** Card 0 ("stand"): the organ stands on it and follows it (first version). Card 1
  ("turntable"): turning it on the table turns the placed organ by the same angle, smoothly, with a
  1.5° dead band against jitter. Its turn is read from its X axis, which lies in the card whatever
  the browser's axis convention, so it works flat on a table and held upright.
- **Tracked vs emulated.** The turntable only turns the organ while its card is really seen
  (`tracked`); an `emulated` pose (the browser's guess while it is out of view) is ignored.
- **Print size.** `measuredWidthInMeters` divided by the expected 15 cm: "printed at 80 %" tells the
  user to print it again at the right size.
- Both cards are drawn by the app (no image file) and can be printed from the "AR features" window.

## Controllers and input sources

API: `XRInputSource` (`handedness`, `targetRayMode`, `targetRaySpace`, `gripSpace`, `profiles`,
`gamepad`), the `select`, `squeezestart` and `squeezeend` events, the WebXR Gamepads Module
(`xr-standard` mapping), `GamepadHapticActuator.pulse()`.

- **Squeeze to grab.** The grip button near the organ, or with the ray on it, holds the organ; it
  follows the grip's position and turn until the button is released, then is anchored there.
- **Thumbstick.** Left-right turns the organ, forward-back enlarges or shrinks it (dead zone 0.15,
  speeds per second, a long pause capped at 0.1 s).
- **A / X button** pins the organ.
- **Haptics.** A short pulse when a grab starts and when the size reaches a limit.
- **Inputs listed.** The overlay shows each input: touch screen, controller, hand, gaze, or "eyes and
  pinch" (`transient-pointer`, Vision Pro), with its side.

## Session state

API: `XRSession.visibilityState` and `visibilitychange`, `XRSession.supportedFrameRates`,
`XRSession.updateTargetFrameRate()`, `XRSession.frameRate`, the `reset` event of
`XRReferenceSpace`, `XRSession.environmentBlendMode`, `XRSession.interactionMode`,
`XRSession.domOverlayState`, `XRSession.depthUsage`, `XRSession.depthDataFormat`.

- **Visibility.** While a system menu covers the app (`visible-blurred`) or it is hidden, the hands
  and controllers are not read, so a menu opened during a grab does not throw the organ away.
- **Frame rate.** Where the headset offers several rates, the app asks for 72 Hz (else the lowest from
  60 Hz): an anatomy model barely moves, and a lower rate keeps the headset cooler and the battery
  longer.
- **Reset.** When the reference space's origin moves (recentring, tracking regained), the smoothed
  reticle is forgotten and the organ is anchored again.
- **Device kind.** `interactionMode` `screen-space` is a phone, `world-space` a headset;
  `environmentBlendMode` `additive` is see-through glasses. Shown in the overlay with the measured
  frame rate.

## Not used, and why

- `camera-access`: the camera image is given to WebGL only (`XRWebGLBinding.getCameraImage`).
- The reflection cube map of light estimation: WebGL only.
- `immersive-vr`: the app is about placing organs in the real room; a VR mode would need its own
  room and lighting.
