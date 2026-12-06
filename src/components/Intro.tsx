import { useEffect, useState } from 'react'
import { IconSearch } from './Icons'

const KEY = 'mx.intro.hidden'

const FEATURES = [
  ['Fly anywhere', 'Real terrain from orbit down to 5 m resolution. Search ‘/’ for any named place.'],
  ['Chase the Sun', 'Watch shadows and sunsets sweep the landscape at any hour.'],
  ['Drive Curiosity anywhere', 'Take the wheel and roll across the surface yourself.'],
  ['Learn as you go', 'Moons, landing sites and a library of Mars stories, one tap away.'],
] as const

/** Welcome dialog shown on first visit; "Don't show again" is remembered. */
export function Intro() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(KEY) !== '1'
    } catch {
      return true
    }
  })
  const [hide, setHide] = useState(false)

  const close = () => {
    if (hide) {
      try {
        localStorage.setItem(KEY, '1')
      } catch {
        // private mode: just don't persist
      }
    }
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault()
        e.stopImmediatePropagation()
        close()
      }
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  })

  if (!open) return null
  return (
    <div className="intro-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="intro" role="dialog" aria-modal="true" aria-labelledby="intro-title">
        <div className="intro-hero" style={{ backgroundImage: `url(${import.meta.env.BASE_URL}intro/hero.jpg)` }}>
          <span className="intro-credit">NASA/JPL/Cornell · Public domain</span>
        </div>
        <div className="intro-body">
          <h2 id="intro-title">Hello, Intrepid Adventurer</h2>
          <p className="intro-lead">
            Mars has mountains three times the height of Everest, a canyon that could
            swallow a continent, and ancient riverbeds no human has yet walked. Today, it&rsquo;s yours to explore.
          </p>
          <ul className="intro-feats">
            {FEATURES.map(([t, d]) => (
              <li key={t}>
                <b>{t}</b>
                <span>{d}</span>
              </li>
            ))}
          </ul>
          <div className="intro-foot">
            <label className="intro-check">
              <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
              Don&rsquo;t show this again
            </label>
            <button className="btn primary intro-go" onClick={close} autoFocus>
              <IconSearch size={14} /> Begin exploring
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
