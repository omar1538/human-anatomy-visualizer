# Setup

Everyone must use the same Node version and the same dependency versions.

1. Install **Node 26.3** (the version the CI uses; `package.json` "engines" accepts 20 or newer).
2. Install dependencies: `npm install`. The versions are pinned exactly in `package.json`;
   `package-lock.json` is not kept in Git.
3. Start the dev server: `npm run dev`, then open the printed address.
4. Before opening a pull request: `npm run lint`, `npm run validate` and `npm run build` must pass
   (`validate` needs Python 3, standard library only).
5. Format with `npm run format` (Prettier).

Dependencies are pinned to exact versions in `package.json`. Add or upgrade one only in a
dedicated pull request that all three review, because `package.json` is a shared file.

## WebGPU only

- WebGPU: recent Chrome or Edge. The panel shows `Renderer: WebGPU`.
- There is no WebGL 2 fallback. In a browser without WebGPU (or with it disabled) the app shows a "WebGPU is required" message instead of the viewer. Check that this message appears and is readable.

## Developer panel

Add `?dev` to the address (for example `http://localhost:5173/?dev`) to show the developer panel:
active renderer (always WebGPU), raw layer ids, and test controls. Users never see it.

## Deployment (GitHub Pages)

`.github/workflows/ci-cd.yml` has two jobs:

- **CI**, on every push and pull request to `main`: `npm install`, `npm run lint`, `npm run validate`
  (data contract: every GLB node has its EN/FR record, licence and attribution; the GLB exists;
  `quiz.json` is consistent), a check that fails if any `.glb` file in Git is larger than 5 MB
  (5 × 1024 × 1024 bytes), then `npm run build`. Node 26.3, Python 3.13.
- **CD**, only after a push to `main` whose CI passed: publishes the `dist/` built by the CI job
  to GitHub Pages. A pull request is checked but never deployed.

One-time setup (repository admin): **Settings > Pages > Build and deployment > Source: "GitHub Actions"**.
The site URL appears in the run summary and under Settings > Pages. A run can also be started by
hand from the Actions tab ("Run workflow").

## Deploying on Vercel (optional, in addition to GitHub Pages)

Vercel builds the site from GitHub by itself; the repository needs no Vercel file. Done once, by the
repository owner, in a browser:

1. Sign in at <https://vercel.com> with the GitHub account that owns the repository.
2. **Add New… > Project**, choose `human-anatomy-visualizer`, then **Import**.
3. Vercel detects **Vite**. Keep the defaults: build command `npm run build`, output directory
   `dist`, root directory `./`. Click **Deploy**.

After that, every push to `main` updates the production site (`https://<project>.vercel.app`), and
every push to another branch or pull request gets its own preview link, shown in the pull request.
The site is served over HTTPS, so the PWA and WebGPU work there as on GitHub Pages.

## Testing the PWA locally

The service worker is only registered in production builds (never in `npm run dev`, where it would
serve stale files). To test it:

```sh
npm run build && npm run preview
```

Open the printed address (`localhost` counts as a secure context, so the service worker works without HTTPS).
In Chrome DevTools > **Application**: check _Manifest_ (name, icons, no installability warning) and
_Service workers_ (status "activated"). The install icon appears at the right of the address bar.

Offline test: after the page has loaded once, stop `npm run preview` (Ctrl+C) and reload. The app
must still open with the real heart (five layers in the panel, not the placeholder body),
selecting a structure must still show its details in Learn mode, switching to the lungs in the top
bar must still show them (even if they were never opened online), and Quiz must still start.

What the service worker caches (`src/sw.mjs`):

| Files                                                                 | Strategy                          | Why                                                                                            |
| --------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------- |
| Pages (`index.html`)                                                  | Network first, cache when offline | Always the latest version when online                                                          |
| Vite build files (`assets/*-<hash>.js`, `.css`, `.woff2` fonts)       | Cache first                       | A new version gets a new name, so a cached copy is never stale                                 |
| `heart.glb`, `lungs.glb`, `organs.json`, `quiz.json`, icons, manifest | Stale-while-revalidate            | Instant from the cache, refreshed in the background, so content fixes arrive on the next visit |

The shell, every organ model and the content are cached at install, so the whole app works offline
right after the first visit. A new organ model must be added to the `SHELL` list in `src/sw.mjs`.

After changing `src/sw.mjs`, bump `CACHE_VERSION` in it so old caches are deleted. If the browser
keeps an old version, use _Unregister_ in DevTools > Application > Service workers, or _Clear site data_.
