import { useEffect, useMemo, useRef } from 'react'
import type { Article } from '../places/wiki'

/**
 * A sanitised Wikipedia article: contents strip, body and attribution.
 * Link clicks are routed here instead of leaving the page: in-page anchors scroll,
 * `data-place` (a gazetteer id) and `data-file` (a Commons file) go to the callbacks,
 * and, when `known` / `onWiki` are given, links to other known articles open in-app too.
 */
export function ArticleView({
  a,
  onPlace,
  onFile,
  known,
  onWiki,
  note = 'Links to places on this map open here; others open Wikipedia.',
}: {
  a: Article
  onPlace?: (id: string) => void
  onFile: (title: string) => void
  known?: (title: string) => boolean
  onWiki?: (title: string) => void
  note?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => ({ __html: a.html }), [a.html])

  const jump = (id: string) => {
    const el = ref.current?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
    if (!el) return
    const det = el.closest('details')
    if (det) det.open = true
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // mark the links that stay in the app (re-run when the set of known titles grows)
  useEffect(() => {
    if (!known) return
    ref.current?.querySelectorAll<HTMLAnchorElement>('a[data-wiki]').forEach((l) => {
      l.toggleAttribute('data-lib', known(l.dataset.wiki!))
    })
  }, [a.html, known])

  useEffect(() => {
    const root = ref.current
    if (!root) return
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>('a')
      if (!link || !root.contains(link) || e.ctrlKey || e.metaKey || e.shiftKey) return
      const { anchor, place, file, wiki } = link.dataset
      if (anchor) {
        e.preventDefault()
        jump(anchor)
      } else if (file) {
        e.preventDefault()
        onFile(file)
      } else if (onWiki && wiki && known?.(wiki)) {
        e.preventDefault()
        onWiki(wiki)
      } else if (place && onPlace) {
        e.preventDefault()
        onPlace(place)
      }
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  })

  return (
    <>
      {a.sections.length > 1 && (
        <nav className="contents">
          {a.sections.map((s) => (
            <button key={s.id} onClick={() => jump(s.id)}>
              {s.title}
            </button>
          ))}
        </nav>
      )}
      <div className="wiki" ref={ref} dangerouslySetInnerHTML={html} />
      <footer className="attribution">
        Text from the Wikipedia article{' '}
        <a href={a.url} target="_blank" rel="noreferrer">
          “{a.title}”
        </a>{' '}
        (
        <a href={`https://en.wikipedia.org/w/index.php?oldid=${a.revid}`} target="_blank" rel="noreferrer">
          revision {a.revid}
        </a>
        ,{' '}
        <a href={`https://en.wikipedia.org/w/index.php?title=${encodeURIComponent(a.title)}&action=history`} target="_blank" rel="noreferrer">
          authors
        </a>
        ), licensed{' '}
        <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer">
          CC BY-SA 4.0
        </a>
        . {note}
      </footer>
    </>
  )
}
