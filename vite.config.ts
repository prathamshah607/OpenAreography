import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteStaticCopy } from 'vite-plugin-static-copy'

// Cesium loads web workers, wasm decoders and a few textures at runtime from
// CESIUM_BASE_URL. We only use @cesium/engine (no Viewer / widgets package),
// so only the engine's runtime folders are copied. src/main.tsx points
// window.CESIUM_BASE_URL at the same folder.
// stripBase: 4 drops node_modules/@cesium/engine/Build from the output path
const cesiumBuild = 'node_modules/@cesium/engine/Build'
const CESIUM_BASE_URL = 'cesium'

export default defineConfig({
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        { src: `${cesiumBuild}/Workers`, dest: CESIUM_BASE_URL, rename: { stripBase: 4 } },
        { src: `${cesiumBuild}/ThirdParty`, dest: CESIUM_BASE_URL, rename: { stripBase: 4 } },
        { src: `${cesiumBuild}/Assets`, dest: CESIUM_BASE_URL, rename: { stripBase: 4 } },
      ],
    }),
  ],
})
