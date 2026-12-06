#!/usr/bin/env python3
"""
Builds the static Mars library index in public/library/ from English Wikipedia.

    python3 -I scripts/fetch_library.py

The index holds metadata only: title, Wikipedia's short description and a small lead-image
thumbnail. Full articles are fetched by the browser when one is opened.

Output (all in public/library/):
    shelves.json   the shelf tree with counts; loaded when the library opens
    <shelf>.json   every article on one shelf, grouped by sub-shelf; loaded when the shelf opens
    search.json    every title with its shelf; loaded on the first search

Wikipedia's category graph is messy and cyclic, so shelves are curated: each is seeded by a few
root categories crawled to a depth cap, and every article lands on exactly one shelf (the one it
is shallowest in, ties broken by the order below). Raw API responses are cached in
scripts/.cache/ so reruns are cheap; delete it to refresh.
"""

import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "library"
CACHE = Path(__file__).resolve().parent / ".cache"
UA = "openareography-static-build/0.2 (offline library index build; python-urllib)"
API = "https://en.wikipedia.org/w/api.php"
THUMB = 120
GAP = 0.5  # seconds between live requests (a faster crawl gets 429s)

# ───────── shelves ─────────
# roots: (category, max depth). split: the depth at which a path names its sub-shelf
# (articles shallower than that go to "Overview"). skip: categories never entered.

SHELVES = [
    dict(
        id="surface",
        title="Surface features",
        blurb="Craters, volcanoes, canyons, plains, dunes and the quadrangles that map them.",
        roots=[("Geography of Mars", 6)],
        split=2,
    ),
    dict(
        id="geology",
        title="Geology",
        blurb="Rocks, minerals, volcanism and the geologic time scale.",
        roots=[("Geology of Mars", 4)],
    ),
    dict(
        id="atmosphere",
        title="Atmosphere & climate",
        blurb="Air, weather, dust storms, seasons and climate history.",
        roots=[("Atmosphere of Mars", 4)],
        skip=["Mars atmosphere entry"],
    ),
    dict(
        id="water",
        title="Water & ice",
        blurb="Ancient oceans, polar caps, subsurface ice and the search for liquid water.",
        roots=[("Water on Mars", 3)],
    ),
    dict(
        id="moons",
        title="Moons",
        blurb="Phobos and Deimos, their features and the missions sent to them.",
        roots=[("Moons of Mars", 4)],
    ),
    dict(
        id="meteorites",
        title="Meteorites",
        blurb="Rocks blasted off Mars that landed on Earth.",
        roots=[("Martian meteorites", 3)],
    ),
    dict(
        id="exploration",
        title="Exploration",
        blurb="Orbiters, landers, rovers, instruments, programmes and the people behind them.",
        roots=[("Exploration of Mars", 5)],
        split=2,
        skip=["Water on Mars", "Colonization of Mars"],
    ),
    dict(
        id="culture",
        title="Culture & future",
        blurb="Mars in fiction, myth and art, and plans to settle it.",
        roots=[("Mars in culture", 4), ("Works about Mars", 3), ("Colonization of Mars", 3)],
        skip=["Martian deities"],
    ),
    dict(
        id="asteroids",
        title="Asteroids & orbits",
        blurb="Asteroids that cross or share Mars's orbit, and its trojans.",
        roots=[("Mars-crossing asteroids", 1), ("Mars trojans", 1)],
        overview="Mars-crossing asteroids",
    ),
    dict(
        id="planet",
        title="The planet",
        blurb="Orbit, rotation, interior, time-keeping and the planet as a whole.",
        roots=[
            ("Mars", 0),
            ("Mars orbits", 2),
            ("Mars timelines", 2),
            ("Years on Mars", 1),
            ("Decades on Mars", 1),
            ("Mars impact events", 1),
        ],
    ),
]
NOISE = re.compile(r"stubs?$|wikipedia|articles|commons|redirects|disambiguation|templates|^mars \(|chocolate", re.I)

# ───────── HTTP ─────────


def get(params: dict) -> dict:
    url = API + "?" + urllib.parse.urlencode({"format": "json", "formatversion": 2, **params}, doseq=True)
    path = CACHE / hashlib.sha1(url.encode()).hexdigest()
    if path.exists():
        return json.loads(path.read_bytes())
    for attempt in range(8):
        try:
            time.sleep(GAP)
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=90) as r:
                body = r.read()
            break
        except urllib.error.HTTPError as e:
            wait = int(e.headers.get("Retry-After") or 0) or min(2 ** attempt * 3, 60)
            print(f"\n  http {e.code} (try {attempt + 1}); waiting {wait}s", file=sys.stderr)
            if e.code in (429, 500, 502, 503, 504) and attempt < 7:
                time.sleep(wait)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"\n  {e} (try {attempt + 1})", file=sys.stderr)
            if attempt < 7:
                time.sleep(2 ** attempt)
                continue
            raise
    CACHE.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    return json.loads(body)


def members(cat: str) -> tuple[list[str], list[str]]:
    """(article titles, subcategory names) of one category."""
    pages: list[str] = []
    subs: list[str] = []
    cont: dict = {}
    while True:
        d = get(
            {
                "action": "query",
                "list": "categorymembers",
                "cmtitle": f"Category:{cat}",
                "cmtype": "page|subcat",
                "cmnamespace": "0|14",
                "cmlimit": 500,
                **cont,
            }
        )
        for m in d.get("query", {}).get("categorymembers", []):
            if m["ns"] == 14:
                subs.append(m["title"].removeprefix("Category:"))
            else:
                pages.append(m["title"])
        if "continue" not in d:
            return pages, subs
        cont = d["continue"]


# ───────── crawl ─────────


def crawl() -> dict[str, tuple[int, int, str]]:
    """title → (shelf index, depth, sub-shelf), the best claim over every shelf."""
    best: dict[str, tuple[int, int, int, str]] = {}  # title → (depth, shelf priority, shelf, sub)
    for si, sh in enumerate(SHELVES):
        split = sh.get("split", 1)
        skip = set(sh.get("skip", []))
        seen: set[str] = set()
        # BFS so a page is first seen at its shallowest depth
        frontier = [(cat, maxd, sh.get("overview", "Overview") if k == 0 else cat, 0, cat) for k, (cat, maxd) in enumerate(sh["roots"])]
        while frontier:
            nxt = []
            for cat, maxd, sub, depth, rootcat in frontier:
                if cat in seen or cat in skip:
                    continue
                seen.add(cat)
                pages, subs = members(cat)
                print(f"\r  {sh['id']:<11} depth {depth} {len(seen):>4} cats  {cat[:50]:<50}", end="", file=sys.stderr)
                for t in pages:
                    cur = best.get(t)
                    if cur is None or (depth, si) < (cur[0], cur[1]):
                        best[t] = (depth, si, si, sub)
                if depth < maxd:
                    for s in subs:
                        if NOISE.search(s) or s in skip:
                            continue
                        child = (depth + 1)
                        nsub = s if child == split else sub
                        nxt.append((s, maxd, nsub, child, rootcat))
            frontier = nxt
        print(file=sys.stderr)
    return {t: (v[2], v[0], v[3]) for t, v in best.items()}


# ───────── metadata ─────────


def metadata(titles: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for i in range(0, len(titles), 50):
        chunk = titles[i : i + 50]
        d = get(
            {
                "action": "query",
                "titles": "|".join(chunk),
                "prop": "pageimages|description|pageprops",
                "piprop": "thumbnail",
                "pithumbsize": THUMB,
                "pilimit": 50,
                "ppprop": "wikibase_item|disambiguation",
            }
        )
        for p in d.get("query", {}).get("pages", []):
            if p.get("missing"):
                continue
            out[p["title"]] = dict(
                desc=p.get("description", ""),
                thumb=(p.get("thumbnail") or {}).get("source", ""),
                q=(p.get("pageprops") or {}).get("wikibase_item", ""),
                dab="disambiguation" in (p.get("pageprops") or {}),
            )
        print(f"\r  metadata {min(i + 50, len(titles))}/{len(titles)}", end="", file=sys.stderr)
    print(file=sys.stderr)
    return out


def thumb_tail(url: str) -> str:
    """Drop the host and query, and mark the width with "~", so the client can ask for any size."""
    m = re.match(r"https://(?:thumb|upload)\.wikimedia\.org/wikipedia/([^?]+)", url)
    if not m:
        return ""
    tail = m.group(1)
    token = f"{THUMB}px-"
    i = tail.rfind(token)
    return tail if i < 0 else tail[:i] + "~" + tail[i + len(token) :]


def clean_sub(s: str, shelf: str) -> str:
    # "Impact craters on Mars" -> "Impact craters" where the shelf title already says Mars
    if shelf in ("surface", "geology", "atmosphere", "water"):
        s = re.sub(r"\s+(on|of|in) Mars$", "", s)
    return s[:1].upper() + s[1:]


def main() -> None:
    print("crawling categories", file=sys.stderr)
    found = crawl()
    titles = sorted(found)
    print(f"{len(titles)} articles; fetching metadata", file=sys.stderr)
    meta = metadata(titles)

    places = {}
    try:
        for p in json.loads((ROOT / "public" / "places" / "places.json").read_text())["places"]:
            if p.get("wiki"):
                places[p["wiki"]] = p["id"]
    except OSError:
        pass

    shelves = [dict(s) for s in SHELVES]
    by_shelf: dict[int, dict[str, list]] = {i: {} for i in range(len(shelves))}
    for t in titles:
        m = meta.get(t)
        if not m or m["dab"]:
            continue
        si, _depth, sub = found[t]
        by_shelf[si].setdefault(clean_sub(sub, shelves[si]['id']), []).append(
            [t, m["desc"], thumb_tail(m["thumb"]), places.get(t, "")]
        )

    OUT.mkdir(parents=True, exist_ok=True)
    for f in OUT.glob("*.json"):
        f.unlink()

    manifest = []
    search: list[list] = []
    total = 0
    for si, sh in enumerate(shelves):
        groups = by_shelf[si]
        # Overview first, then the biggest sub-shelves, then the rest alphabetically
        order = sorted(groups, key=lambda g: (g != "Overview", -len(groups[g]) if len(groups[g]) > 25 else 0, g.lower()))
        subs = []
        for g in order:
            rows = sorted(groups[g], key=lambda r: r[0].lower())
            subs.append(dict(title=g, count=len(rows), rows=rows))
            for r in rows:
                search.append([r[0], si])
        n = sum(s["count"] for s in subs)
        total += n
        (OUT / f"{sh['id']}.json").write_text(
            json.dumps(dict(id=sh["id"], subs=subs), ensure_ascii=False, separators=(",", ":"))
        )
        manifest.append(dict(id=sh["id"], title=sh["title"], blurb=sh["blurb"], count=n, subs=[dict(title=s["title"], count=s["count"]) for s in subs]))
        print(f"  {sh['title']:<24} {n:>6}  ({len(subs)} sub-shelves)", file=sys.stderr)

    (OUT / "shelves.json").write_text(
        json.dumps(dict(generated=time.strftime("%Y-%m-%d"), total=total, shelves=manifest), ensure_ascii=False, separators=(",", ":"))
    )
    (OUT / "search.json").write_text(json.dumps(search, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {total} articles", file=sys.stderr)


if __name__ == "__main__":
    main()
