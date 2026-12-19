# Human Anatomy Visualizer

An **interactive 3D anatomy viewer** that runs in the browser and renders **with WebGPU only**.
Rotate the heart or the lungs, show them layer by layer, cut through them, read what each structure
does, and test yourself with a quiz, in English or French. It installs as an app and works offline.
No account.

**[Open the app](https://omar1538.github.io/human-anatomy-visualizer/)** ·
**[How to run it on your computer](#how-to-run-the-project)** · **[Versions used](#versions-used)**

> Educational use only. Not a medical tool.

## WebGPU only

The app renders with **WebGPU and nothing else**: there is **no WebGL 2 fallback**. A browser or
device without WebGPU shows a "WebGPU is required" message (EN/FR) with the reason, instead of the
heart.

| Platform                 | Browser                                   | Works?                                     |
| ------------------------ | ----------------------------------------- | ------------------------------------------ |
| Windows, macOS, ChromeOS | Chrome or Edge, recent version            | Yes                                        |
| Android                  | Chrome, recent version, on a recent phone | Yes on most recent phones; older ones no   |
| iPhone, iPad, Mac        | Safari 26 or later                        | Yes; earlier versions show the message     |
| Any                      | Firefox                                   | Only where Firefox has WebGPU switched on  |
| Older GPUs or drivers    | Any                                       | The message, if the browser blocks the GPU |

Add `?dev` to the address to see the active renderer (`Renderer: WebGPU`).

## The experience

1. Open the link (or the installed app). The heart appears; switch to the lungs in the top bar.
2. Rotate by dragging, pan with the right button or two fingers, and zoom with the mouse wheel,
   the touchpad or a pinch (the zoom goes towards the pointer).
3. Tap a structure to read about it in the left panel, or find one by name with Search (`/` or
   Ctrl+K). The tools over the 3D view show or hide layers, cut through the organ (Slice), show one
   structure alone (Isolate), make it see-through (X-ray), show the blood moving (Blood flow) and put
   names on the model (Labels).
4. Press **Quiz** in the top bar to test yourself on the organ on screen.
5. Optional, where supported: "View in AR" places the organ in your room through the phone's camera.

The interface is dark, in the style of iOS: the system font on Apple devices (Inter elsewhere),
grey and white "Liquid Glass" buttons, and a blurred black-and-white grid behind the organ.

## Features

| Feature                                                                                                                                                         | Status                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **3D viewer on WebGPU** (no WebGL 2 fallback), mouse and touch controls                                                                                         | Done: runs on WebGPU in Edge on a laptop GPU; phones pending                                                                                                                                      |
| **Place an organ, a group or the whole heart in your room** with WebXR, on a detected surface or floating in the air                                            | Written; needs WebXR through WebGPU (`XRGPUBinding`), which most phone browsers do not have yet; not yet tested on a real phone                                                                   |
| **Move, rotate and scale** the placed organ with gestures                                                                                                       | Written: tap to move, drag or twist to turn, pinch to resize; tested with a simulated session, not on a phone                                                                                     |
| **Choose organs and see labels inside AR**                                                                                                                      | Written: `viewer.select` changes what is placed; the structure's name floats above it, on a WebXR quad layer or, without layers, on a panel in the scene                                          |
| **WebXR Device API features**: hit test, anchors, light estimation, depth sensing, plane and mesh detection, hand tracking, image tracking, layers, DOM overlay | Written, each one optional; tested without a device. The "AR features" list shows live which ones are in use; with the marker card to print, it is also in the About window (see "Where AR runs") |
| **Two organs: heart and lungs**, switched from the top bar, each loaded once when first asked for                                                               | Done: heart (29 structures in 5 groups) and lungs (5 lobes and the bronchi of each side)                                                                                                          |
| **Explore by layer** (heart: chambers, valves, coronary arteries, cardiac veins, great vessels; lungs: lobes, bronchi)                                          | Done: Layers menu, rebuilt when the organ changes                                                                                                                                                 |
| **Search** a structure by name (EN/FR, accents optional) and fly the camera to it                                                                               | Done: Search in the top bar, `/` or Ctrl+K                                                                                                                                                        |
| **Isolate, X-ray and Labels**: one structure alone, see-through materials, names on the model                                                                   | Done: buttons over the 3D view; Isolate also on the Learn card                                                                                                                                    |
| **Learn mode**: select a structure to get its function, location and key facts (EN/FR)                                                                          | Working: the Learn panel (`src/scripts/learn/`) shows the FR/EN record of the selected structure or group; texts are drafts until the Week 6 review                                               |
| **Quiz mode**: "find it" on the model, "name it", multiple choice, with progress saved on the device                                                            | Working: 10 questions per session, results per type, retry the missed ones, best score per organ (`src/scripts/quiz/`)                                                                            |
| **Slicing**: cut through an organ with an adjustable plane to see the inside                                                                                    | Done: "Slice" menu over the 3D view (three axes, position, keep the other half)                                                                                                                   |
| **Shareable lesson links**: a teacher sends one link, the class sees the same view                                                                              | Working: Share button in the top bar copies a `?view=` link with the organ, camera, layers, cut and selection                                                                                     |
| **Offline PWA**: revise anywhere, no connection needed                                                                                                          | Working: installable, and the heart, `organs.json` and the quiz bank work offline after the first visit                                                                                           |
| **Blood flow** through the heart and the lungs, in time with the heartbeat, with a WebGPU compute shader                                                        | Done: "Blood flow" button over the 3D view (12,288 particles, `docs/SHADERS.md`)                                                                                                                  |
| _Stretch:_ **real CT slices** linked to the model                                                                                                               | Stretch                                                                                                                                                                                           |

Scope is split into **core** (must ship) and **stretch** (only if the core is solid). See `docs/ROADMAP.md`.

## Where AR runs

AR is optional. Because the renderer is WebGPU only, an AR session must also run through WebGPU (the
WebXR/WebGPU binding, `XRGPUBinding`). The "View in AR" button only appears in browsers that provide
it together with immersive AR; today that is very few phones. Everywhere else the 3D viewer works
without AR. See "Testing AR" in `docs/RENDERING_API.md`.

The AR session asks for ten WebXR features, all optional, and uses the ones the device grants:

| WebXR feature      | What it does here                                                   |
| ------------------ | ------------------------------------------------------------------- |
| `hit-test`         | Finds the real surface under the ring, where a tap places the organ |
| `anchors`          | Keeps the placed organ on its real spot                             |
| `light-estimation` | Lights the organ like the real room                                 |
| `depth-sensing`    | Real objects in front of the organ hide it                          |
| `plane-detection`  | Draws the detected floors, tables and walls as a grid               |
| `mesh-detection`   | Draws the scanned shape of the room (headsets)                      |
| `hand-tracking`    | Pinch near the organ to grab and move it (headsets)                 |
| `image-tracking`   | Puts the organ on a printed marker card and follows it              |
| `layers`           | Draws the name label as a WebXR quad layer                          |
| `dom-overlay`      | Keeps the app's buttons over the camera image                       |

During AR, the **AR features** button lists them with their live state: in use, ready, not available.
On any device, **About (ⓘ in the top bar) > AR features and marker card** shows the same list, says why AR cannot start
there, and prints the marker card at its real size (15 cm).

## Team

Since December the team works by feature, and **each file has one owner**: only the owner edits it;
the others send a suggestion. Branches are named `person/feature` and every change reaches `main`
through a pull request reviewed by a teammate (`CONTRIBUTING.md`).

| Member        | Features                                                                                     | Files                                                                                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Omar          | WebGPU renderer, scene, layers, picking, slicing, labels, share links, performance, WebXR AR | `src/scripts/main.mjs`, `src/scripts/render/`, `docs/RENDERING_API.md`, `docs/SHADERS.md`                                                                                            |
| Adam          | Datasets, pipeline, models, organ records, quiz bank, licences                               | `src/assets/`, `data/pipeline/`, `docs/DATA_CONTRACT.md`, `docs/DATA_SOURCES.md`, `ATTRIBUTIONS.md`                                                                                  |
| Mohamed Amine | Interface, search, Learn and Quiz modes, PWA, CI/CD, docs                                    | `src/scripts/ui/`, `learn/`, `quiz/`, `src/styles/`, `src/sw.mjs`, `src/index.html`, `README.md`, `docs/STATUS.md`, `docs/SETUP.md`, `docs/TEST_PLAN.md`, `package.json`, `.github/` |

## Tech

WebGPU · Three.js r187 (`WebGPURenderer`, WebGPU backend only: no WebGL 2 fallback) · WebXR Device
API (optional AR) · glTF/GLB · HTML/CSS/JavaScript (ES modules, no framework) · Vite (build) · Inter
font (bundled, OFL) · Service Worker + Web App Manifest · Node's test runner · ESLint and Prettier ·
GitHub Actions.

## Folder architecture

The whole web app is in **`src/`**: the page, its scripts, its styles and the files it loads. The
other folders are the data pipeline that builds the model (`data/pipeline/`, `data/`) and the
documentation (`docs/`). Configuration stays out of the way: `package.json` (npm scripts,
dependencies and Prettier settings), and `.github/` (CI/CD, lint rules and the Vite build config).

```
human-anatomy-visualizer/
│
├── src/                         THE WEB APP (Vite root)
│   ├── index.html               Page shell: meta tags, manifest link, loads scripts/main.mjs in <head>
│   ├── sw.mjs                   Service worker: caches the app, model and data for offline use
│   ├── manifest.webmanifest     App name, icons, colours, standalone display
│   │
│   ├── scripts/                 All JavaScript (ES modules, .mjs)
│   │   ├── main.mjs             Entry point: loads the model and organs.json, starts the viewer,
│   │   │                        mounts the interface, or shows "WebGPU is required"
│   │   ├── render/              Track A: everything 3D. Other folders only import render/index.mjs
│   │   │   ├── index.mjs        Public API: createViewer() (see docs/RENDERING_API.md)
│   │   │   ├── renderer.mjs     WebGPU renderer and WebGPU check
│   │   │   ├── scene.mjs        Scene, camera, lights, framing the model on screen
│   │   │   ├── controls.mjs     Orbit, zoom and pan (mouse and touch)
│   │   │   ├── camera.mjs       Fly-to: framing a structure and the smooth camera move
│   │   │   ├── loader.mjs       Loads a GLB and organs.json
│   │   │   ├── catalogue.mjs    The organs the app can show; loads each one once, when asked
│   │   │   ├── layers.mjs       Layers (the 5 groups) and isolate mode
│   │   │   ├── picking.mjs      Click or tap to select a structure, highlight
│   │   │   ├── slicing.mjs      Cutting plane with a filled cross-section
│   │   │   ├── shaders.mjs      Shaders: x-ray (WGSL), cut surface, blood flow, AR (docs/SHADERS.md)
│   │   │   ├── xray.mjs         X-ray mode: swaps materials and back
│   │   │   ├── viewstate.mjs    The view as data, for shareable links
│   │   │   ├── perf.mjs         Frame-rate measurement
│   │   │   ├── labels.mjs       Name labels on the model
│   │   │   ├── xr.mjs           Optional WebXR AR: place the organ in the room
│   │   │   ├── gestures.mjs     AR touch gestures: turn and resize the placed organ
│   │   │   ├── xr-*.mjs         AR features: light, depth, planes, hands, marker, label
│   │   │   ├── flow*.mjs        Blood flow (with voxels.mjs): paths through the anatomy, heartbeat
│   │   │   └── placeholder.mjs  Stand-in body shown if the model cannot load
│   │   ├── ui/                  The interface
│   │   │   ├── toolbar.mjs      Mounts it all; tools over the 3D view (Layers, Slice, Isolate,
│   │   │   │                    X-ray, Labels, reset) and the AR overlay
│   │   │   ├── header.mjs       Top bar: modes (Explore, Quiz, AR), organ switch, search, share, EN/FR
│   │   │   ├── search.mjs       Search box and results; searchMatch.mjs ranks the matches
│   │   │   ├── isolate.mjs      Isolate, kept in step between the toolbar and the Learn card
│   │   │   ├── liquidGlass.mjs  Lens filter for the glass buttons
│   │   │   ├── about.mjs        About window and credits
│   │   │   ├── arPanel.mjs      "AR features" list and marker card; arFeatures.mjs has the logic
│   │   │   └── unsupported.mjs  "WebGPU is required" message
│   │   ├── share/link.mjs       Shareable lesson links: the view in the address (?view=)
│   │   ├── learn/               Learn mode panel, current language (EN/FR)
│   │   ├── quiz/                Quiz mode: quizMode.mjs (panel), quizEngine.mjs (questions,
│   │   │                        scoring), progress.mjs (best score saved on the device)
│   │   ├── pwa/register.mjs     Track C: registers the service worker (production build only)
│   │   ├── dev/devPanel.mjs     Developer panel, only with ?dev in the URL
│   │   └── tests/               Automated tests (Node's test runner): npm test
│   │
│   ├── styles/                  All the CSS
│   │   ├── base.css             Colours, font, layout, the 3D view and the grid behind it
│   │   ├── ui.css               Top bar, tools, panels, search, About window
│   │   ├── liquidGlass.css      Glass buttons (loaded last)
│   │   ├── learnMode.css        Learn mode panel
│   │   ├── arPanel.css          "AR features" list
│   │   └── quiz.css             Quiz mode panel
│   │
│   ├── assets/                  Files the app loads at run time
│   │   ├── models/heart.glb     The 3D heart: 29 structures in 5 groups (built by the pipeline)
│   │   ├── models/lungs.glb     The lungs: 5 lobes and the bronchi of each side (built by the pipeline)
│   │   └── data/
│   │       ├── organs.json      One EN/FR record per organ, group and structure (45)
│   │       └── quiz.json        Quiz bank (93 questions)
│   │
│   └── icons/                   App icons (192 and 512 px)
│
├── data/
│   ├── raw/                     Raw datasets: the HRA hearts are committed, the rest is downloaded (docs/DATA_SOURCES.md)
│   └── pipeline/                Track B: Python scripts that build heart.glb and lungs.glb and check the content
├── docs/                        Project documentation (list below)
├── .github/
│   ├── workflows/ci-cd.yml      CI/CD: lint, tests, data validation, build, deploy to GitHub Pages
│   ├── eslint.config.mjs        Lint rules (npm run lint)
│   └── vite.config.mjs          Build: src/ is the root, output dist/
├── package.json                 npm scripts, dependencies, Node version ("engines"), Prettier settings
├── ATTRIBUTIONS.md              Credits for every asset, library and AI use
├── CONTRIBUTING.md              Workflow rules (branches, pull requests)
├── LICENSE                      MIT for the code; assets keep their own licences
└── README.md
```

Not in Git: `node_modules/` (npm packages), `dist/` (the built site), `data/raw/bodyparts3d/` and
`data/raw/hra/3d-vh-m-lung.glb` (downloaded datasets: commands and checksums in `docs/DATA_SOURCES.md`,
"Downloading the raw data") and `data/out/` (pipeline output).

### How the parts fit together

```
data/raw/  ──(data/pipeline/build.py)──►  src/assets/models/heart.glb, lungs.glb
                                          src/assets/data/organs.json, quiz.json
                                                      │
src/  (index.html, scripts/, styles/, ...)            │
          ──────────────(npm run build: Vite)─────────┴──►  dist/  ──(CI/CD)──►  GitHub Pages
```

1. **Data:** Track B builds one GLB per organ (`heart.glb`, `lungs.glb`) from the raw datasets with
   `data/pipeline/`, and writes the texts in `organs.json` and `quiz.json`. `validate_content.py` checks
   that every structure of every model has its record (data contract v2: `docs/DATA_CONTRACT.md`).
2. **App:** `src/scripts/main.mjs` loads those files by URL (`assets/models/heart.glb`,
   `assets/data/organs.json`), passes the model to `render/` (the 3D viewer), then mounts `ui/`,
   `learn/` and `quiz/` on top of it. They use the viewer only through `render/index.mjs`; the
   quiz loads `quiz.json` the first time it opens.
3. **Build:** `npm run build` bundles `index.html`, `scripts/` and `styles/` into `dist/`, and copies
   `sw.mjs`, `manifest.webmanifest`, `assets/` and `icons/` there unchanged, at the same paths.
4. **Deploy:** on every merge into `main`, CI/CD runs the checks, builds, and publishes `dist/` to
   GitHub Pages.

### Where to put a new file

| You are adding...                     | Put it in                                |
| ------------------------------------- | ---------------------------------------- |
| 3D or rendering code                  | `src/scripts/render/`                    |
| A button, panel or window             | `src/scripts/ui/`                        |
| Learn mode code                       | `src/scripts/learn/`                     |
| Quiz mode code                        | `src/scripts/quiz/`                      |
| Styles                                | `src/styles/`                            |
| A model or data file the app loads    | `src/assets/`                            |
| A script that converts or checks data | `data/pipeline/`                         |
| A test                                | `src/scripts/tests/`, named `*.test.mjs` |
| Documentation                         | `docs/`                                  |

Why `sw.mjs` sits next to `index.html`: a service worker only controls pages in its own folder and
below. `index.html` keeps the manifest and icon links unchanged (`vite-ignore`), because the service
worker precaches them by name.

## Versions used

| Tool                         | Version                  | Needed for                                                                           |
| ---------------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| **Node.js** (comes with npm) | **22.13 or newer in 22** | Everything. The CI uses Node 22; Node 24 also works                                  |
| **Git**                      | Any recent version       | Getting the code                                                                     |
| **Chrome or Edge**           | Recent version           | Seeing the app: the browser must have WebGPU                                         |
| **Python**                   | **3.13** (as in the CI)  | Optional: `npm run validate` and rebuilding the 3D models. Not needed to run the app |

npm packages, pinned to exact versions in `package.json` and installed by `npm install`:

| Package                      | Version         | Role                                         |
| ---------------------------- | --------------- | -------------------------------------------- |
| `three`                      | 0.187.0         | 3D engine (WebGPU renderer, TSL shaders, AR) |
| `@fontsource-variable/inter` | 5.3.0           | Inter font, bundled with the app             |
| `vite`                       | 8.3.5           | Dev server and build                         |
| `eslint`, `@eslint/js`       | 10.14.0, 10.0.1 | Code checks                                  |
| `globals`                    | 17.14.0         | List of browser and Node names for ESLint    |
| `prettier`                   | 3.9.10          | Code formatting                              |

Python packages, only to rebuild the models (`data/pipeline/requirements.txt`): `trimesh` 5.2.0,
`numpy` 2.5.4, `scipy` 1.18.1, `networkx` 3.7, `fast-simplification` 0.2.0, `shapely` 2.2.0,
`mapbox-earcut` 2.1.0.

## How to run the project

To only use the app, open <https://omar1538.github.io/human-anatomy-visualizer/>: nothing to install.
To run the code on your computer (Windows, macOS or Linux):

**1. Install the tools.** Node.js 22 from <https://nodejs.org> and Git from <https://git-scm.com>.
Open a **new** terminal and check them:

```sh
node --version    # v22.13.0 or newer
npm --version
git --version
```

**2. Get the code.**

```sh
git clone https://github.com/omar1538/human-anatomy-visualizer.git
cd human-anatomy-visualizer
```

**3. Install the packages** (needs internet; creates `node_modules/`).

```sh
npm install
```

**4. Start the app.** Keep this terminal open; Ctrl+C stops it.

```sh
npm run dev
```

**5. Open the address it prints** in Chrome or Edge, normally <http://localhost:5173/>. The heart
appears. The page reloads by itself when you change the code. The 3D models are already in the
repository: there is nothing else to download.

### Check and build

```sh
npm run lint        # code rules
npm test            # automated tests
npm run validate    # texts and quiz against the 3D models (needs Python)
npm run build       # the final site, in dist/
npm run preview     # serves dist/, normally at http://localhost:4173/
```

Offline mode and installing the app only work in the built version (`build`, then `preview`) or on
the public site, not with `npm run dev`.

### Rebuild the 3D models (optional)

Only to change the models; the app does not need it. Download the raw datasets first
(`docs/DATA_SOURCES.md`), then follow `data/pipeline/README.md`.

### If something goes wrong

| Problem                                          | What to do                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `node` or `npm` is not recognised                | Install Node.js, then open a new terminal                                                                            |
| PowerShell says running scripts is disabled      | Use `npm.cmd` instead of `npm` (for example `npm.cmd run dev`), or the Command Prompt                                |
| `vite` is not recognised or a package is missing | Run `npm install` in the project folder (the one with `package.json`)                                                |
| "WebGPU is required" instead of the heart        | Use a recent Chrome or Edge, turn on graphics acceleration in the browser's settings, and update the graphics driver |
| The address is not `localhost:5173`              | Another program uses that port: open the address shown in the terminal                                               |
| `python` is not recognised in `npm run validate` | Install Python 3.13 and make sure the `python` command works. The app runs without it                                |
| No "View in AR" button                           | Normal on a computer. See "Where AR runs" above                                                                      |

### All the commands

| Command            | What it does                                                     |
| ------------------ | ---------------------------------------------------------------- |
| `npm run dev`      | Dev server with live reload                                      |
| `npm test`         | Automated tests (220, Node's test runner)                        |
| `npm run lint`     | ESLint on `src/`                                                 |
| `npm run format`   | Prettier on the code and the docs                                |
| `npm run validate` | Checks `organs.json` and `quiz.json` against the models (Python) |
| `npm run build`    | Builds the site into `dist/`                                     |
| `npm run preview`  | Serves `dist/` locally, as GitHub Pages will                     |

More in `docs/SETUP.md`: deployment, testing the offline mode, developer panel.

## Docs

- `docs/USER_MANUAL.md`: how to use the app, in English and French, with screenshots
- `docs/ROADMAP.md`: 7-week plan per track
- `docs/STATUS.md`: what is done, what is left, decisions needed
- `docs/SETUP.md`: how to install and run the project
- `docs/TEST_PLAN.md`: real-device checklist and how to measure the frame rate
- `docs/RENDERING_API.md`: the viewer and AR API, and how to test AR
- `docs/DATA_SOURCES.md`: datasets, licences, caveats
- `docs/DATA_CONTRACT.md`: how Track B's data plugs into Tracks A and C
- `ATTRIBUTIONS.md`: credits for every asset
- `CONTRIBUTING.md`: workflow rules
