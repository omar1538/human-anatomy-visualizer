# Real-device test plan

Automated tests (`npm test`) and the headless browser checks cannot show how the app behaves on
real hardware. This checklist covers what only a person with the device can check. Run it on the
**deployed site** (<https://omar1538.github.io/human-anatomy-visualizer/>) unless a step says
otherwise, and write the results in the tables. Add a row per device; keep failed runs.

Useful facts before starting:

- Add `?dev` to the address to show the developer panel: its first line says **`Renderer: WebGPU`**.
  The app is WebGPU only: there is no WebGL 2 fallback. Without WebGPU it shows a "WebGPU is
  required" message instead of the viewer.
- On a phone, the console is reached from a computer: Android with Chrome's `chrome://inspect`
  (USB debugging on), iPhone with Safari's Develop menu on a Mac.
- The app only draws when something changes, to save battery. Measure frame rates **while
  rotating the model continuously**, never while it is still.
- AR runs through WebGPU, so the "View in AR" button only appears where the browser has the
  WebXR/WebGPU binding. On most phones today it does not appear; write that down, it is expected.

## 1. Laptop: Chrome or Edge (WebGPU)

1. Open the site with `?dev`. The panel shows `Renderer: WebGPU`.
2. Open DevTools (F12) > Console. Reload. There are no red errors.
3. Rotate, zoom (wheel) and pan (right-click drag) for 30 seconds: no stutter, no flicker.
4. Measure the frame rate with the method in section 6 while rotating.
5. Select a structure: the Learn panel shows its sheet. Switch EN/FR. Open "Slice", try the three
   axes and the position slider. Open the About window (i).

| Date | Tester | Laptop and GPU | OS  | Browser and version | Backend shown | FPS while rotating | Console errors | Result | Notes |
| ---- | ------ | -------------- | --- | ------------------- | ------------- | ------------------ | -------------- | ------ | ----- |
|      |        |                |     |                     |               |                    |                |        |       |

## 2. Browser without WebGPU: Firefox, or WebGPU switched off

The app has no WebGL 2 fallback. This section checks that a browser without WebGPU gets a clear
message instead of a blank page. Use Firefox; if your Firefox version already has WebGPU, switch it
off: open `about:config`, set `dom.webgpu.enabled` to `false`, restart Firefox.

1. Open the site. Instead of the heart, a "WebGPU is required" message appears (in French if the
   browser is in French), with the reason under "Details".
2. The message is readable on a phone-sized window too (F12 > responsive mode, 390 × 844).
3. Console: only the `WebGPUUnavailableError` error, nothing else red.

| Date | Tester | Computer | Browser and version | WebGPU switched off how | Message shown | Language | Other console errors | Result | Notes |
| ---- | ------ | -------- | ------------------- | ----------------------- | ------------- | -------- | -------------------- | ------ | ----- |
|      |        |          |                     |                         |               |          |                      |        |       |

## 3. Mid-range Android phone (Chrome)

"Mid-range" means a phone a student would own, not a flagship. Write its model and price class.

1. **First visit:** open the site in Chrome, portrait. The whole heart is visible (not cut off
   left and right). Wait until it has fully loaded.
2. **Install:** Chrome menu > "Install app" (or "Add to Home screen"). The app icon appears.
3. **Offline:** turn on airplane mode. Open the app from its icon. The heart loads (five layers,
   not a grey placeholder body).
4. **Learn mode:** tap a structure: the bottom sheet shows its sheet. Switch EN/FR. Tap "Part of"
   and a structure in the group list.
5. **Layers:** open "Layers", hide and show each group.
6. **Slicing:** open "Slice", choose each axis, move the slider, tick "Keep the other half".
7. **Rotation:** turn the phone to landscape and back. The heart stays fully visible.
8. **Frame rate:** with section 6, while rotating with one finger.
9. **AR** (only if the "View in AR" button is shown): turn airplane mode off. Select a structure,
   tap "View in AR", allow the camera, point at a table, tap to place. Walk around it. Tap "Exit AR".
   If the button is not shown, write "no AR button" and whether the phone is on Google's ARCore
   list.

| Date | Tester | Phone model (price class) | Android version | Chrome version | Backend shown | Install | Offline reopen | Learn mode | Layers | Slicing | Rotation | FPS while rotating | AR  | Notes |
| ---- | ------ | ------------------------- | --------------- | -------------- | ------------- | ------- | -------------- | ---------- | ------ | ------- | -------- | ------------------ | --- | ----- |
|      |        |                           |                 |                |               |         |                |            |        |         |          |                    |     |       |

## 3b. AR features (Android phone with ARCore)

Each WebXR feature of the AR mode, one line each ([`RENDERING_API.md`](RENDERING_API.md#ar-features)).
Nothing here has been seen on a real phone yet.

**Before:** update Chrome, open `chrome://flags`, enable **WebXR Projection Layers**, **WebXR/WebGPU
Bindings** and **WebXR Incubations**, restart Chrome. Open `immersiveweb.dev`: note whether the
"WebXR/WebGPU Bindings" row says supported. Print the marker card (About window > "AR features and
marker card" > "Print the card") and measure it: it must be 15 cm wide. Open the site with `?dev` and connect the
phone to a laptop (`chrome://inspect`) to use the console.

1. **Start:** tap "View in AR", allow the camera. Tap "AR features" and copy which features
   are in use, ready or not available into the notes. A feature turns to "in use" while it works, so
   keep the list open for the next steps (or read `viewer.arStatus()` in the console).
2. **Hit test:** point at a table: the white ring sits on it. Tap: the organ stands on the table.
3. **Plane detection:** a light blue 10 cm grid appears on the table and the floor.
4. **Anchors:** walk 2 m away and come back: the organ is still on the same spot of the table.
   `viewer.arStatus().live.anchored` is `true`.
5. **Light estimation:** turn the room light off and on, or move to a window: the organ gets
   darker and brighter with the room. `live.lightEstimate` is `true`.
6. **Depth sensing:** pass a hand between the phone and the organ: the hand hides the organ.
   If it looks wrong, run `viewer.setARDebug({ depthView: true })`: the grey image must line up
   with the real objects (near = dark). Note whether it is upside down or shifted.
7. **Layers / label:** the selected structure's name floats above the organ, facing you.
   `live.label` says `'layer'` (WebXR quad layer) or `'in-scene'` (fallback panel).
8. **Image tracking:** put the printed card on the table and point at it: the organ jumps onto the
   card and follows it when the card is moved. `live.marker` is `'tracked'`. Tap elsewhere: the
   organ leaves the card.
9. **Gestures:** drag sideways to turn the organ, pinch to resize it.
10. **Exit:** tap "Exit AR": the normal 3D view comes back with its lights and colours.

Headset only (Quest 3, Android XR), if one is ever available: **mesh detection** (orange wireframe
of the room) and **hand tracking** (dots on the finger joints; pinch near the organ to grab and move
it).

| Date | Tester | Phone | Flags on | WebXR/WebGPU Bindings (immersiveweb.dev) | Granted features (arStatus) | Hit test | Planes | Anchor | Light | Depth | Label (layer/in-scene) | Marker | Gestures | Notes |
| ---- | ------ | ----- | -------- | ---------------------------------------- | --------------------------- | -------- | ------ | ------ | ----- | ----- | ---------------------- | ------ | -------- | ----- |
|      |        |       |          |                                          |                             |          |        |        |       |       |                        |        |          |       |

## 3c. Deeper WebXR features

The deeper use of each feature ([`WEBXR.md`](WEBXR.md)). During AR, open **AR tools**: its "In the
room" list says what each feature finds; copy it into the notes.

Phone (Android, ARCore):

1. **Tap at the finger:** point the ring at one end of a table, tap the other end with the finger:
   the organ goes under the finger. `live.hitTest.atFinger` is `true`.
2. **Surface kind:** point at a wall: the ring turns orange; tap: the organ floats in front of the
   wall, facing the room.
3. **Planes:** after scanning, the floor grid is blue and the table grid green. "In the room" says
   "table · 0.8 m² · 74 cm above the floor" (your numbers) while the ring is on the table.
4. **Place on the table:** tap **AR tools > Place on the table**: the organ goes onto the table.
5. **Pin:** tap **Pin here**, then tap elsewhere: a second organ appears, the first one stays.
6. **Light:** the organ has a soft shadow on the table; next to a window it moves away from the
   window. "Room light" says warm or cool and how bright; switch the light off: "dark room".
7. **Depth:** "Distance" changes as you move; hold the phone 15 cm from the table: "Too close".
8. **Turntable card:** print the second card from the "AR features" window, put the organ on the
   table, put the card next to it and turn the card: the organ turns with it. Print the card at the
   wrong size: "printed at … %".

Headset only (Quest 3), if one is available:

9. **Controllers:** squeeze the grip near the organ: a short vibration, the organ follows the hand.
   Thumbstick left-right turns it, forward-back resizes it; A pins it.
10. **Hands:** pinch near the organ with both hands and pull apart: it grows. Touch a part with the
    index tip: its card opens. Show the open palm: four buttons appear; press "+" with the other
    index.
11. **Room mesh:** walk so a real sofa or table is between you and the organ: it hides the organ.
12. **Persistent anchor:** **AR tools > Remember this spot**, exit AR, start AR again: the organ is
    back on the same spot before any tap.
13. **Session:** open the system menu during a grab, close it: the organ has not moved. "Device"
    says headset and 72 Hz.

| Date | Tester | Device | At finger | Wall | Plane kinds | Place on table | Pin | Shadow / light | Depth ruler | Turntable | Controllers | Hands | Room mesh | Persistent | Notes |
| ---- | ------ | ------ | --------- | ---- | ----------- | -------------- | --- | -------------- | ----------- | --------- | ----------- | ----- | --------- | ---------- | ----- |
|      |        |        |           |      |             |                |     |                |             |           |             |       |           |            |       |

## 4. iPhone (Safari)

1. Open the site in Safari, portrait. The whole heart is visible.
2. **Install:** Share > "Add to Home Screen". Open the app from its icon: it opens without the
   Safari address bar.
3. **Offline:** turn on airplane mode. Close the app completely, open it again from the icon. The
   heart and the Learn panel work.
4. Try Learn mode, EN/FR, layers and slicing as in section 3.
5. The "View in AR" button must **not** appear (WebXR AR is not available in Safari on iPhone).
6. With `?dev` in Safari (before installing), check the panel says `Renderer: WebGPU`. Safari
   before version 26 has no WebGPU and must show the "WebGPU is required" message: note the iOS
   version either way.

| Date | Tester | iPhone model | iOS version | Backend shown | Add to Home Screen | Offline reopen | Learn mode, layers, slicing | No AR button | Notes |
| ---- | ------ | ------------ | ----------- | ------------- | ------------------ | -------------- | --------------------------- | ------------ | ----- |
|      |        |              |             |               |                    |                |                             |              |       |

## 5. Pass criteria

- Every step works, with no red console error.
- The heart is never cut off at the screen edges in the default view or after "Reset view".
- Offline: the app opens with the real heart and the Learn panel after one visit online.
- "Smooth" (cahier des charges §3.2) is not defined by a number in the cahier des charges. **Team
  proposal, to agree on:** while rotating, at least 30 FPS on average on the mid-range phone and
  at least 55 FPS on the laptop, with fewer than 5 % of frames slower than 50 ms.

## 6. Measuring the frame rate

**Method A (preferred): Chrome's frame rendering stats.** Works on a laptop, and on an Android phone
through `chrome://inspect` from a computer.

1. DevTools > ⋮ > More tools > **Rendering** > tick **Frame rendering stats**. A small panel shows
   the frame rate.
2. Rotate the heart continuously for 10 seconds (drag with the mouse or one finger).
3. Write the typical value shown during the rotation, not the value at rest.

**Method B: a console snippet** (any browser with a console). Paste it, then rotate the heart
continuously until the result appears (10 seconds):

```js
(() => {
  const t0 = performance.now();
  let frames = 0,
    slow = 0,
    last = t0;
  function tick(now) {
    frames++;
    if (now - last > 50) slow++;
    last = now;
    if (now - t0 < 10000) requestAnimationFrame(tick);
    else
      console.log(
        `${(frames / ((now - t0) / 1000)).toFixed(1)} FPS on average, ${slow} of ${frames} frames slower than 50 ms`,
      );
  }
  requestAnimationFrame(tick);
})();
```

Limit of method B: it measures how often the browser can run a frame on the main thread. With
WebGPU, part of the drawing happens in the GPU process, so a GPU-bound slowdown can be
underestimated. Prefer method A when it is available, and write which method you used.
