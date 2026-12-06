# OpenAreography

An interactive 3D globe of Mars that runs in the browser. CTX 5 m detail fused into Viking colour over MOLA
terrain, a gazetteer of every named place on Mars from Wikidata with Wikipedia articles and Commons galleries,
sunlight and moons placed for any date by NASA's Mars24 algorithm, and a Curiosity rover you can drive.

<img width="1920" height="1200" alt="Screenshot from 2026-12-06 13-24-51" src="https://github.com/user-attachments/assets/b0ebf0cb-be00-4c6b-a9a2-defd16177fcb" />



Built with React, Vite and CesiumJS. No API keys and no backend: tiles come from public, CORS-enabled servers,
and the site is plain static files.

## Running it

<img width="1920" height="1200" alt="Screenshot from 2026-12-06 13-22-13" src="https://github.com/user-attachments/assets/241288c3-b559-4620-8214-ef0022f82155" />


Needs Node 22.12 or newer (`.nvmrc` pins 22).

```sh
npm install
npm run dev       # dev server on http://localhost:5173
npm run build     # type-check, then build the static site into dist/
npm run preview   # serve dist/ locally
npm run lint
```

## Layout

<img width="1920" height="1200" alt="Screenshot from 2026-12-06 13-20-37" src="https://github.com/user-attachments/assets/36b78f0f-4613-4266-b32e-dfdbdcf73766" />

<img width="1920" height="1200" alt="Screenshot from 2026-12-06 13-22-59" src="https://github.com/user-attachments/assets/57a2c5d9-d84d-488e-92fe-a5db87f97e8b" />



- `src/mars/sources.ts`: the three tile sources (Viking colour 232 m, CTX 5 m, MOLA DEM). Point these at your own servers.
- `src/mars/FusedImageryProvider.ts`: the globe's single colour layer. Each tile fuses CTX detail into Viking
  colour in a WebGL2 shader (high-pass modulation with a locally estimated gain; the method and its caveats are
  documented at the top of the file). The sidebar's Colour menu switches to either source alone for comparison.
- `src/mars/DemTerrainProvider.ts`: turns PNG elevation tiles into Cesium terrain.
- `src/mars/createMarsScene.ts`: the Cesium setup (Mars ellipsoid, globe, camera, HUD readout).
- `src/mars/marsSun.ts`: where the Sun is from Mars for any date (NASA Mars24 algorithm): subsolar point, Ls, local
  solar time, sunrise/sunset, Mars Year and sol.
- `src/mars/marsFrames.ts`: makes Mars Cesium's central body: the star SkyBox turns with Mars (IAU rotational
  elements) and Cesium's Sun sits where Mars24 puts it.
- `src/mars/MarsDaylight.ts`: the Sun & time controls behind the sidebar section: a scene light aimed by Mars24,
  reddened at a low Sun, twilight skylight, sky and ground haze lit from the same direction, optional terrain shadows.
  `DemTerrainProvider.ts` emits quantized meshes with normals so the terrain is shaded by slope.
- `src/mars/marsMoonsOrbit.ts`, `MarsMoons.ts`: Phobos and Deimos from JPL mean elements (MAR099), true-size
  tidally locked bodies lit by the Sun, shown as phase-dimmed points when smaller than a pixel, dark in Mars's shadow.
  Their surfaces are the greyscale maps in `public/moons/`, tinted one colour; `scripts/moon_textures.py` builds them
  from `scripts/source/mar1kuu2.tif` (Phobos) and `mar2kuu2.tif` (Deimos), kept out of git.
- `src/mars/MoonOrbit.ts`: the Phobos / Deimos viewpoints: the camera circles a moon in its own frame (Mars stays
  put behind it), drag to turn, wheel to zoom, Esc to leave.
- `src/components/`: React wrapper and HUD. `PlaceCard.tsx` is the encyclopedia panel (Overview, Article, Gallery, Links).
- `src/places/wiki.ts`: on-demand data for a selected place, fetched in the browser (anonymous CORS, memoised per session):
  the full English Wikipedia article (sanitised, restyled; links to mapped places open in-app), Wikidata identifiers
  for external links (USGS Gazetteer, Britannica, authority records…), and a Wikimedia Commons gallery from the
  place's Commons category, falling back to a Commons search.
- `src/mars/RoverDrive.ts`: **Drive** mode (button next to Discover / Tour). Spawns the Curiosity rover under the centre
  of the view and drives it anywhere: W/S throttle and brake, A/D steer, Space brake, V switches between the chase
  camera and first person from the Mastcam, R rights it, drag to look, Esc parks. Top speed 200 km/h. Picking a
  place while driving teleports the rover there.
- `src/assets/fonts/`: Manrope (variable, woff2, SIL OFL), the UI's only typeface. Theme tokens are at the top of `src/index.css`.

<img width="1920" height="1200" alt="Screenshot from 2026-12-06 13-25-35" src="https://github.com/user-attachments/assets/34378097-8699-4470-9fc5-2ea0ac72714e" />


## Cesium, minimal

Only `@cesium/engine` and `@cesium/core` are used, through named imports. There is no `Viewer` and no
`@cesium/widgets`. `vite.config.ts` copies the engine's runtime files (workers, wasm, textures) to
`/cesium/`, and `src/main.tsx` sets `window.CESIUM_BASE_URL` to that folder.

## Data files

Both are committed, so building the site needs neither script. They need Python 3.10+ and NumPy.

- `scripts/fetch_places.py` rebuilds `public/places/places.json` from Wikidata, Wikipedia and Commons. Raw API
  responses are cached in `scripts/.cache/` (ignored by git); delete it to refresh. The
  [Refresh gazetteer](.github/workflows/refresh-places.yml) workflow reruns it on the 1st of every month (or on
  demand from the Actions tab) and commits the result to `master` if the data changed.
- `scripts/stl_to_glb.py` rebuilds `public/models/curiosity.glb`. Download the
  [source STL](https://commons.wikimedia.org/wiki/File%3ACuriosity%20Rover.stl) into `scripts/source/` first.

## Deployment

The site is hosted on Cloudflare Pages through its Git integration: every push to `master` is built and published
by Cloudflare. The Pages project uses build command `npm run build`, output directory `dist`, and production
branch `master`. `public/_headers` sets cache lifetimes there.

`.github/workflows/ci.yml` separately lints and builds every push and pull request, so a broken change shows up
on GitHub. Any other static host works too: serve `dist/`.

## Licence

The code is licensed under the [Apache License 2.0](LICENSE). Some bundled data and assets carry their own
licences; see [NOTICE](NOTICE) and the credits below.

## Credits

- Rover model: [“Curiosity Rover.stl”](https://commons.wikimedia.org/wiki/File%3ACuriosity%20Rover.stl) by
  Fac-tory-o, own work, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), via Wikimedia Commons.
  The converted `public/models/curiosity.glb` is a derivative under the same licence. The app shows this credit
  while driving.
- Gazetteer: [Wikidata](https://www.wikidata.org/) (CC0), with article excerpts from
  [English Wikipedia](https://en.wikipedia.org/) (CC BY-SA 4.0).
- Imagery and elevation: Viking MDIM 2.1 colour and MGS MOLA elevation from NASA/JPL/USGS via
  [Solar System Treks](https://trek.nasa.gov/); the CTX global mosaic by NASA/JPL/MSSS/The Murray Lab (Caltech),
  hosted by Esri. Tile URLs are in `src/mars/sources.ts`.
- Typeface: [Manrope](https://github.com/googlefonts/manrope), SIL Open Font License 1.1.
- Globe engine: [CesiumJS](https://cesium.com/platform/cesiumjs/), Apache 2.0.
# OpenAreography
