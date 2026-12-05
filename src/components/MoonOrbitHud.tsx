import type { MarsScene, MoonName } from '../mars/createMarsScene'

/** Bottom-centre while circling a moon: which one, a switch to the other, the controls, and the way out. */
export function MoonOrbitHud({ scene, moon }: { scene: MarsScene; moon: MoonName }) {
  return (
    <div className="drive-hud">
      <div className="drive-main">
        <div className="drive-row">
          <div className="seg">
            {(['Phobos', 'Deimos'] as const).map((m) => (
              <button key={m} className={moon === m ? 'on' : ''} onClick={() => scene.orbitMoon(m)}>
                {m}
              </button>
            ))}
          </div>
          <button className="drive-exit" onClick={() => scene.orbitMoon(null)} title="Back to Mars (Esc)">
            Leave
          </button>
        </div>
        <div className="drive-keys">
          <span>drag to turn</span>
          <span>scroll to zoom</span>
          <span>
            <kbd>Esc</kbd> leave
          </span>
        </div>
      </div>
    </div>
  )
}
