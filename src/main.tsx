// Cesium resolves workers / wasm / textures relative to this. Must be set
// before the engine first builds a module URL (i.e. before the widget exists).
// The folder is populated by vite-plugin-static-copy (see vite.config.ts).
window.CESIUM_BASE_URL = `${import.meta.env.BASE_URL}cesium/`

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@cesium/engine/Source/Widget/CesiumWidget.css'
import './index.css'
import App from './App.tsx'

// Persistent tile cache (public/tile-cache-sw.js). Without it the app works
// the same, just with only the browser's HTTP cache.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}tile-cache-sw.js`).catch((e) => console.warn('tile cache:', e))
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
