import { useEffect, useState } from 'react'
import type { DriveState, MarsScene } from '../mars/createMarsScene'
import { fmtLatLon } from '../places/data'

/** The gauge is logarithmic, since there is no top speed: full at this many km/h. */
const GAUGE_FULL = 100_000

/** Bottom-centre while driving: speedometer, camera switch, keys, and the model's credit. */
export function DriveHud({ scene, onExit }: { scene: MarsScene; onExit: () => void }) {
  const [s, setS] = useState<DriveState>(() => scene.drive.state())
  useEffect(() => scene.drive.onChange(setS), [scene])
  const kmh = Math.abs(s.kmh)

  return (
    <div className="drive-hud">
      <div className="drive-main">
        <div className="drive-speed">
          <span className="drive-kmh">{Math.round(kmh).toLocaleString('en-US')}</span>
          <span className="drive-unit">
            km/h
            <b>{s.loading ? 'landing' : s.airborne ? 'airborne' : s.kmh < -0.5 ? 'reverse' : s.cruise ? 'cruise' : 'drive'}</b>
          </span>
        </div>
        <div className="drive-gauge">
          <i style={{ width: `${Math.min(Math.log10(1 + kmh) / Math.log10(1 + GAUGE_FULL), 1) * 100}%` }} />
        </div>
        <div className="drive-row">
          <div className="seg">
            <button className={s.view === 'behind' ? 'on' : ''} onClick={() => scene.drive.setView('behind')}>
              Behind
            </button>
            <button className={s.view === 'first' ? 'on' : ''} onClick={() => scene.drive.setView('first')}>
              First person
            </button>
          </div>
          <button className="drive-exit" onClick={onExit} title="Stop driving (Esc)">
            Park
          </button>
        </div>
        <div className="drive-keys">
          <span><kbd>W</kbd><kbd>S</kbd> throttle · brake</span>
          <span><kbd>A</kbd><kbd>D</kbd> steer</span>
          <span><kbd>Space</kbd> brake</span>
          <span className={s.cruise ? 'on' : ''}><kbd>C</kbd> cruise{s.cruise ? ' · on' : ''}</span>
          <span><kbd>V</kbd> camera</span>
          <span><kbd>R</kbd> right it</span>
          <span>drag look · search to teleport</span>
        </div>
        <div className="drive-pos">{fmtLatLon(s.lat, s.lon, 4)}</div>
      </div>
      <div className="drive-credit">
        Model:{' '}
        <a href="https://commons.wikimedia.org/wiki/File%3ACuriosity%20Rover.stl" target="_blank" rel="noreferrer">
          “Curiosity Rover.stl”
        </a>{' '}
        by Fac-tory-o, own work,{' '}
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">
          CC BY-SA 4.0
        </a>
        , via Wikimedia Commons
      </div>
    </div>
  )
}
