import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { loadFile, type CommonsImage } from '../places/wiki'
import { IconChevron, IconClose, IconExternal } from './Icons'

/** Anything with a Commons file title; a thumb, when known, shows while the large size loads. */
export type LightboxItem = Pick<CommonsImage, 'title'> & Partial<CommonsImage>

const nice = (title: string) => title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' ')

const sizeFor = () => Math.min(2400, Math.round(innerWidth * devicePixelRatio))

export function Lightbox({ items, start, onClose }: { items: LightboxItem[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start)
  const n = items.length

  // warm the neighbours
  useEffect(() => {
    if (n > 1) for (const j of [i + 1, i - 1]) loadFile(items[(j + n) % n].title, sizeFor()).catch(() => {})
  }, [i, items, n])

  // capture phase on window: runs before the app's and the camera's key handlers, and stops them
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' && n > 1) setI((x) => (x + 1) % n)
      else if (e.key === 'ArrowLeft' && n > 1) setI((x) => (x - 1 + n) % n)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [n, onClose])

  return createPortal(
    <div className="lightbox" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Slide
        key={items[i].title}
        item={items[i]}
        counter={n > 1 ? `${i + 1} / ${n}` : ''}
        onClose={onClose}
        nav={
          n > 1 && (
            <>
              <button className="lb-nav prev" onClick={() => setI((i - 1 + n) % n)} title="Previous (←)">
                <IconChevron dir="left" size={20} />
              </button>
              <button className="lb-nav next" onClick={() => setI((i + 1) % n)} title="Next (→)">
                <IconChevron dir="right" size={20} />
              </button>
            </>
          )
        }
      />
    </div>,
    document.body,
  )
}

/** One image: shows the known thumb at once, then the large size when it arrives. */
function Slide({ item, counter, nav, onClose }: { item: LightboxItem; counter: string; nav: React.ReactNode; onClose: () => void }) {
  const [full, setFull] = useState<(CommonsImage & { large: string }) | null>(null)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let live = true
    loadFile(item.title, sizeFor()).then(
      (f) => live && setFull(f),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [item.title])

  const meta = full ?? item
  const src = full?.large ?? item.thumb

  return (
    <>
      <div className="lb-top">
        <span className="num dim">{counter}</span>
        <div className="lb-tools">
          {meta.page && (
            <a className="btn" href={meta.page} target="_blank" rel="noreferrer">
              Wikimedia Commons <IconExternal size={13} />
            </a>
          )}
          <button className="icon-btn" onClick={onClose} title="Close (Esc)">
            <IconClose />
          </button>
        </div>
      </div>

      <div className="lb-stage" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        {src && <img key={src} src={src} alt={meta.description ?? ''} className={loaded || !full ? 'in' : ''} onLoad={() => full && setLoaded(true)} />}
        {!src && !failed && <div className="spinner" />}
        {failed && !src && <div className="dim">This file is not on Wikimedia Commons.</div>}
        {nav}
      </div>

      <div className="lb-caption">
        <div className="lb-title">{nice(item.title)}</div>
        {meta.description && <p>{meta.description}</p>}
        <div className="lb-meta">
          {meta.artist && <span>{meta.artist}</span>}
          {meta.date && <span className="num">{meta.date}</span>}
          {meta.license && <span>{meta.license}</span>}
        </div>
      </div>
    </>
  )
}
