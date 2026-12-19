# Project status

**Last updated: 19 December 2026.** Update this file whenever something below changes.

The plan is in [`ROADMAP.md`](ROADMAP.md); this file says where we actually are. The reference for
what must ship is the project's _cahier des charges_.

## Summary

The app is feature-complete and in `main`: the heart and the lungs in 3D on WebGPU, layers, search,
slicing, isolate, x-ray, labels, animated blood flow, Learn and Quiz modes (FR/EN), shareable links,
the offline PWA, and an AR mode that uses ten WebXR features. It is deployed on GitHub Pages.

What is missing is **proof on real devices and the written deliverables**: nothing has been recorded
in the test plan yet, **the AR mode has never been seen on a real phone**, and the user manual, the
design notebook and the demo video are not in the repository.

## Cahier des charges check

| Requirement                                                     | State                                                                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| §3.1 Show one or two organs in 3D in the browser                | Done: heart and lungs                                                                                               |
| §3.1 Rotate, zoom, move with a mouse or touch                   | Done; one known issue with the mouse wheel (below)                                                                  |
| §3.1 Identify the organ and its parts (name, short explanation) | Done: Learn mode, FR/EN, texts still drafts                                                                         |
| §3.1 Simple interface on a laptop and a phone                   | Done (`src/scripts/ui/`)                                                                                            |
| §3.1 Installable and usable offline                             | Done in a desktop browser, both organs. **Not tested on a phone**                                                   |
| §3.2 Smooth on a standard laptop and a mid-range phone          | **Not measured** (method: `TEST_PLAN.md`, section 6)                                                                |
| §3.2 WebGPU, with the WebGL 2 fallback                          | WebGPU only: the fallback was removed on 18 November, **against this requirement** (decision 1)                     |
| §3.2 Usable without a manual                                    | How-to in the About window; to confirm in the usability test                                                        |
| §3.2 No personal data collected                                 | Done: no account, no analytics. The language and the quiz scores stay on the device                                 |
| §3.2 Authors and licences credited in the application           | Done: About window, heart and lungs                                                                                 |
| §3.2 Educational use only, not a medical tool                   | Done: first screen and About window                                                                                 |
| §5 App deployed with HTTPS                                      | Done: GitHub Pages, deployed by CI/CD after every merge into `main`                                                 |
| §5 Source code on GitHub with the PWA files and 3D assets       | Done                                                                                                                |
| §5 Attribution file                                             | Done for assets, libraries and Tracks A and B. **Track C's part still has "À compléter" lines** (`ATTRIBUTIONS.md`) |
| §5 Design notebook                                              | **Not in `main`**                                                                                                   |
| §5 Technical documentation (installation and deployment)        | Done: [`SETUP.md`](SETUP.md)                                                                                        |
| §5 Short user manual                                            | **Not in `main`**                                                                                                   |
| §5 Demo video (max. 5 minutes, voice-over)                      | **Not started**                                                                                                     |

## Supervisor feedback (December)

The supervisor compared how the teams use WebXR and WebGPU "in the loop or the interaction".

| Technology                                                                                                 | Here                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Hit test, anchors, light estimation, depth, planes, meshes, hands, image tracking, **layers**, DOM overlay | Written and used by the AR mode (`src/scripts/render/xr*.mjs`); the "AR features" list shows them live. Not yet seen on a real device |
| Compute shader                                                                                             | Blood flow: runs in the app (`docs/SHADERS.md`)                                                                                       |
| Hand-written WGSL                                                                                          | Not in `main`: the shaders are written in TSL, which Three.js compiles to WGSL. Proposed to the owner of `render/`                    |
| Immersive VR, body tracking, secondary views, camera access                                                | Not used, on purpose: this is an AR app for phones, and they would add nothing to learning anatomy                                    |

## In `main` (by area)

**3D and AR (Omar).** [`RENDERING_API.md`](RENDERING_API.md), [`SHADERS.md`](SHADERS.md). WebGPU
renderer, layers, picking, slicing with a filled cut, isolate, x-ray, labels, fly-to, shareable
views, blood flow with a compute shader, and the AR mode.

**Data and content (Adam).** [`DATA_CONTRACT.md`](DATA_CONTRACT.md). `heart.glb` and `lungs.glb`,
`organs.json` (45 records, FR/EN, all still `draft`), `quiz.json` (93 questions), the pipeline that
builds and checks them.

**Interface and platform (Amine).** Top bar, tools, search, Learn and Quiz modes, About window with
the credits, the "AR features" list, service worker and manifest, CI/CD, [`SETUP.md`](SETUP.md).

**Checks.** On every pull request: lint, 220 automated tests, data validation, a 5 MB limit on
`.glb` files, build.

## To do

| What                                                                                      | Who                 |
| ----------------------------------------------------------------------------------------- | ------------------- |
| Test AR on an Android phone with ARCore: `TEST_PLAN.md`, section 3b                       | Whoever has a phone |
| Test the installed app offline on a phone; measure the frame rate on a laptop and a phone | Amine               |
| User manual, design notebook, demo video                                                  | Amine               |
| Review the 45 texts with a medical reader, then mark them `reviewed`                      | Adam                |
| Fill in Track C's lines in `ATTRIBUTIONS.md` (icons, AI use in Weeks 1 and 2)             | Amine, through Adam |
| Update `ROADMAP.md`: it still plans two rendering backends                                | Whole team          |

## Decisions needed (whole team)

1. **WebGPU only.** The cahier des charges (§3.2) asks for a WebGL 2 fallback; the app has none, so
   browsers without WebGPU get a message instead of the organs. Confirm this choice with the
   supervisor, or bring the fallback back.
2. **Raw data in Git.** Both HRA hearts (`data/raw/hra/`) are committed, but `CONTRIBUTING.md` says no
   raw datasets in Git. Keep them and update the rule, or remove them.

## Known issues

| Issue                                                                                                               | Where                             | Owner | State                      |
| ------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----- | -------------------------- |
| Zooming with the wheel or touchpad may only show after the next movement or tap                                     | `src/scripts/render/index.mjs`    | Omar  | Fix proposed               |
| The zoom goes to the centre, not towards the pointer as the README says                                             | `src/scripts/render/controls.mjs` | Omar  | Fix proposed               |
| 3 heart structures are not closed meshes (`aortic_valve`, `papillary_muscles`, `right_atrium`): no filled cut there | `heart.glb`                       | Adam  | Open                       |
| Placeholder app icons                                                                                               | `src/icons/`                      | Amine | Open (needs a real design) |

## History

- **Weeks 1 and 2 (4 to 11 November):** renderer, `heart.glb`, `organs.json`, Learn mode, offline PWA.
- **Week 3 (from 12 November):** slicing, tests, data contract, CI/CD, main interface. WebGPU only from
  18 November.
- **2 to 3 December:** work split by feature with one owner per file. Lungs, search, Quiz mode,
  labels, share links, dark interface, current folder structure.
- **5 to 10 December:** the WebXR features in AR, then blood flow with a compute shader.
- **19 December:** "AR features" list and marker card; lungs credited in the About window; this file
  brought up to date.
