# Tessera

[Open Tessera](https://jamiethompson.github.io/tessera/)

Tessera rebuilds a photo or live camera feed as a mosaic. Each rectangle borrows a crop from another part of the frame. The matcher compares colour, edges and texture, keeping a live crop in place while it still fits.

Try **Presets → Eight Pieces** to make a picture from just eight source crops. Choose **Inspect → Trace a tile** and tap a tile to see where it came from and which other tiles share it. Hold the picture to compare it with the original. **Save image** exports a PNG without inspection overlays.

The demo works without camera access. Photos and video stay on your device. Named presets store settings and a layout seed in your browser.

## Run locally

Use Node.js 24 and npm. From the repository root, run

```sh
npm ci
npm run dev
```

Open [127.0.0.1:8080](http://127.0.0.1:8080/). The browser loads the files in `public/` directly. There is no build step. Camera access requires permission and a secure context, such as localhost or the HTTPS site.

## Development

- `npm test` runs the Node test suite. The rendering and frame history tests use `@napi-rs/canvas`, installed by `npm ci`.
- `npm run format` formats the source and tests. `npm run format:check` checks formatting without changing files.
- `public/app.mjs` handles input, camera state and export. `controls.mjs` and `settings.mjs` handle the interface and presets.
- `mosaic.mjs` and `geometry.mjs` analyse the image and lay out tiles. `studio.mjs` and `search.mjs` match crops. `memory.mjs` and `render.mjs` manage frame history and painting.

GitHub Actions checks pull requests and pushes to `main`. After checks pass on `main`, it publishes only `public/` to GitHub Pages. Keep asset links relative so they resolve under `/tessera/`.

The bundled DM Sans fonts are distributed under the [SIL Open Font License](public/DM-Sans-Licence.txt).
