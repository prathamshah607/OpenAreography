import type { DaylightState, MarsScene } from '../mars/createMarsScene'

const fill = (v: number, min: number, max: number) => ({ '--p': `${((v - min) / (max - min)) * 100}%` }) as React.CSSProperties

const RATES: { r: number; label: string }[] = [
  { r: 1, label: 'Real time' },
  { r: 60, label: '1 min / s' },
  { r: 600, label: '10 min / s' },
  { r: 3600, label: '1 h / s' },
  { r: 36000, label: '10 h / s' },
]

/** Mars hours (1/24 sol) as hh:mm. */
const hhmm = (h: number) => {
  const m = Math.round((((h % 24) + 24) % 24) * 60) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

const utc = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

/** The body of the sidebar's Sun & time section. */
export function SunControls({
  scene,
  sun,
  onShadows,
  moons,
  onMoons,
}: {
  scene: MarsScene
  sun: DaylightState
  onShadows: (on: boolean) => void
  moons: boolean
  onMoons: (on: boolean) => void
}) {
  const on = sun.mode === 'sun'
  const el = sun.elevation
  const where = el > 0.5 ? `${el.toFixed(1)}° up` : el > -0.5 ? 'on the horizon' : el > -16 ? `${(-el).toFixed(1)}° down · twilight` : `${(-el).toFixed(0)}° down · night`

  return (
    <div className={on ? '' : 'disabled'}>
      <div className="sun-readout">
        <div title="Local mean solar time: the evenly ticking clock Mars missions keep">
          <b className="num">{hhmm(sun.lmst)}</b>
          <span>mission clock · LMST</span>
        </div>
        <div title="Local true solar time: sundial time, 12:00 when the Sun is highest. Runs up to ~50 min off the mission clock over a Mars year.">
          <b className="num">{hhmm(sun.ltst)}</b>
          <span>sundial · LTST</span>
        </div>
      </div>

      <div className="sun-day">
        <span className="sun-where">Sun {where}</span>
        {'polar' in sun.day ? (
          <span className="sun-polar">{sun.day.polar === 'day' ? 'Polar day: no sunset' : 'Polar night: no sunrise'}</span>
        ) : (
          'rise' in sun.dayMean && (
            <table>
              <thead>
                <tr>
                  <th />
                  <th>LMST</th>
                  <th>LTST</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Sunrise</th>
                  <td className="num">{hhmm(sun.dayMean.rise)}</td>
                  <td className="num">{hhmm(sun.day.rise)}</td>
                </tr>
                <tr>
                  <th>Sunset</th>
                  <td className="num">{hhmm(sun.dayMean.set)}</td>
                  <td className="num">{hhmm(sun.day.set)}</td>
                </tr>
              </tbody>
            </table>
          )
        )}
      </div>

      <label className="slider">
        <span>Time</span>
        <input
          type="range"
          min={0}
          max={24}
          step={1 / 60}
          value={sun.lmst}
          style={fill(sun.lmst, 0, 24)}
          onChange={(e) => scene.setLocalTime(+e.target.value, 'mean')}
          title="Mission clock (local mean solar time) at the camera"
        />
        <span className="num val">{hhmm(sun.lmst)}</span>
      </label>
      <label className="slider">
        <span>Season</span>
        <input
          type="range"
          min={0}
          max={360}
          step={0.5}
          value={sun.ls}
          style={fill(sun.ls, 0, 360)}
          onChange={(e) => scene.setSeason(+e.target.value)}
          title="Solar longitude Ls: 0° northern spring equinox, 90° solstice, 180° autumn equinox, 270° solstice"
        />
        <span className="num val">{Math.round(sun.ls)}°</span>
      </label>

      <div className="sun-clock">
        <button className={`cam-toggle ${sun.playing ? 'on' : ''}`} onClick={() => scene.setTimePlaying(!sun.playing)} title="Run the clock">
          {sun.playing ? 'Pause' : 'Play'}
        </button>
        <select value={sun.rate} onChange={(e) => scene.setTimeRate(+e.target.value)} title="Clock speed">
          {RATES.map(({ r, label }) => (
            <option key={r} value={r}>
              {label}
            </option>
          ))}
          {!RATES.some(({ r }) => r === sun.rate) && <option value={sun.rate}>×{sun.rate}</option>}
        </select>
        <button className="cam-toggle" onClick={() => scene.timeNow()} title="Jump to the real present, at real speed">
          Now
        </button>
      </div>

      <label className="sun-check">
        <input type="checkbox" checked={sun.shadows} onChange={(e) => onShadows(e.target.checked)} />
        Cast terrain shadows <small>(within 40 km; costs GPU)</small>
      </label>
      <label className="sun-check">
        <input type="checkbox" checked={moons} onChange={(e) => onMoons(e.target.checked)} />
        Phobos &amp; Deimos
      </label>

      <div className="sun-date num">
        MY {sun.marsYear} · Sol {sun.sol.toLocaleString()} · Ls {sun.ls.toFixed(1)}° · {sun.season}
        <br />
        {utc(sun.utc)}
      </div>
    </div>
  )
}
