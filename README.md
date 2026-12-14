# Enchanted

A tiny magical garden that appears on your table in augmented reality. A small hexagonal keepsake
box sits on the surface you point your phone at; tap it and it unfolds like a flower, glowing lilies
grow and bloom, and a little luminous, axolotl-like creature climbs out to explore, sniff the
flowers and react to you. Devices without AR can watch the same garden in a 3D preview on a
virtual table.

Live site: <https://shayanyarkhann.github.io/enchanted/>

## What it needs

| To see it                 | You need                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| In AR, on your own table  | Chrome on an Android phone with Google Play Services for AR (ARCore), over `https://`      |
| In 3D ("View in 3D")      | A current browser with WebGL 2 and import maps: Chrome, Edge, Firefox or Safari (including iPhone and iPad) |

The camera picture stays on the phone: nothing is recorded or sent anywhere. AR uses what the phone
offers and degrades gracefully without it. Without depth sensing the garden is always drawn in front
of real objects, and without light estimation it keeps its own soft studio light. The app says so
with a short note in either case.

## How it is built

A static site with no build step: `index.html`, ES modules in `src/` and an import map that pins
[three.js](https://threejs.org) 0.187.0 from jsDelivr. The import map also carries an integrity hash
for every three.js file the page loads, so the browser refuses any file that is not exactly that
release.

| File               | Role                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `index.html`       | Page, styles, intro and overlay UI, import map, boot guard (explains a failed load or start)  |
| `src/main.js`      | Boot, modes (intro / AR / 3D preview), UI, render loop, adaptive quality                       |
| `src/xr.js`        | WebXR `immersive-ar` session: hit testing, anchors, light estimation, depth, DOM overlay        |
| `src/world.js`     | The garden: lights, shadow catcher, phases (box → reveal → living → leaving)                   |
| `src/box.js`       | The keepsake box and its unfolding                                                             |
| `src/lily.js`      | The lilies: stems rebuilt every frame; leaves and flower heads instanced, with shader animation |
| `src/creature.js`  | The creature's procedural mesh (signed-distance modelling, skinned) and its shading            |
| `src/brain.js`     | The creature's behaviour: wandering, looking, sniffing flowers, reacting to taps and the viewer |
| `src/motes.js`     | Glowing particles                                                                              |
| `src/occlusion.js` | Depth-based occlusion of the garden by real objects                                            |
| `src/preview.js`   | The 3D preview: room lighting, table, orbit camera                                             |
| `src/util.js`      | Shared maths, easing, seeded randomness and GLSL noise                                         |

### Upgrading three.js

1. Replace `three@0.187.0` throughout `index.html` (the import map and the two `modulepreload` links)
   and set the same version for `three` in `package.json`'s `devDependencies`. Then run `npm install`.
2. Run `npm run test:static`. The integrity check fails, and its message gives the new release's
   hashes: the import map's `"integrity"` block and both preload links. Paste them into `index.html`.
3. Run `npm test`; every suite should pass.

## Run it locally

Requires Node.js 22 or later.

```sh
npm install
npm start          # serves the repository at http://127.0.0.1:8080/enchanted/
```

Any static file server works too: every path in the app is relative.

WebXR only runs in a secure context. To try AR on a phone against your local copy, connect the
phone by USB and open `chrome://inspect/#devices` in desktop Chrome. Under **Port forwarding**,
forward port `8080` to `localhost:8080`. Then open `http://localhost:8080/enchanted/` in Chrome on
the phone; `localhost` counts as secure.

## Tests

```sh
npm ci
npx playwright install chromium   # once, if Playwright has no Chromium yet
npm test
```

GitHub Actions runs the same suite on every push and pull request (`.github/workflows/test.yml`).

The tests use `node:test` and Playwright's Chromium. They are hermetic:

- The site is served under `/enchanted/`, the way GitHub Pages serves it.
- three.js is answered from `node_modules` instead of the CDN, and web fonts are stubbed.
- Nothing is fetched from the internet.

| Suite                     | Covers                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `tests/static.test.mjs`   | File references, manifest and icons, the import graph, the three.js version pins and integrity hashes, module syntax, the boot guard |
| `tests/ui.test.mjs`       | Phone viewports in portrait and landscape, the idle intro, boot failures (CDN down, no WebGL 2, no import maps, a broken module, three.js altered on the way) |
| `tests/preview.test.mjs`  | The whole 3D flow with pixel checks, Start over and Discover another, re-entry, interrupted behaviours, input handling    |
| `tests/ar.test.mjs`       | AR against an emulated WebXR device (see below)                                                                           |

The emulated device lives in `tests/helpers/xr-mock.js`. The AR suite covers:

- Starting a session, and every way that start can fail.
- Placement with both `XRWebGLLayer` and projection layers.
- Anchors, taps, and the occlusion viewport.
- Light estimation, tracking loss, adaptive quality, and teardown.

The emulator checks how the app uses the WebXR API. It cannot show how tracking, lighting, depth or
frame rate behave on a real phone; only a real device can.

Development flags in the URL:

- `?test`: a deterministic mode with no animation loop; the tests drive the clock through `window.__E`.
- `?xrtest`: the emulated-AR harness.
- `?speed=N`: scales time.

## Deployment

GitHub Pages publishes the `main` branch as a project site (Settings → Pages → Deploy from a branch).
Because every path is relative, the app works under `/enchanted/`. The `.nojekyll` file makes Pages
publish the files as they are, without a Jekyll build.

three.js comes from jsDelivr and the fonts from Google Fonts. If the CDN can't be reached, the
intro explains the problem and offers **Try again**. The same happens if a three.js file arrives
altered: the browser checks each file against its hash and refuses any that differ.
