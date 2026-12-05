#!/usr/bin/env python3
"""
Builds the static gazetteer in public/places/ from Wikidata, Wikipedia and Commons.

    python3 -I scripts/fetch_places.py

Output:
    public/places/places.json   every Wikidata item with a coordinate on Mars (globe Q111),
                                with hot-linked Commons thumbnail URLs

Raw API responses are cached in scripts/.cache/ so reruns are cheap; delete it to refresh.
"""

import hashlib
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "places"
CACHE = Path(__file__).resolve().parent / ".cache"
UA = "openareography-static-build/0.2 (offline gazetteer build; python-urllib)"

# ───────── HTTP ─────────


def get(url: str, data: dict | None = None, accept="application/json", cache=True, tries=6, timeout=90) -> bytes:
    key = hashlib.sha1((url + json.dumps(data, sort_keys=True)).encode()).hexdigest()
    path = CACHE / key
    if cache and path.exists():
        return path.read_bytes()
    body = urllib.parse.urlencode(data).encode() if data else None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=body, headers={"User-Agent": UA, "Accept": accept})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                out = r.read()
            break
        except urllib.error.HTTPError as e:
            print(f"\n  http {e.code} (try {attempt + 1}): {url[:110]}", file=sys.stderr)
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                time.sleep(min(int(e.headers.get("Retry-After") or 0) or 2 ** attempt * 2, 20))
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"\n  {e} (try {attempt + 1}): {url[:110]}", file=sys.stderr)
            if attempt < tries - 1:
                time.sleep(2 ** attempt)
                continue
            raise
    if cache:
        CACHE.mkdir(parents=True, exist_ok=True)
        path.write_bytes(out)
    return out


def sparql(q: str) -> list[dict]:
    raw = get("https://query.wikidata.org/sparql", {"query": q}, "application/sparql-results+json")
    rows = json.loads(raw)["results"]["bindings"]
    return [{k: v["value"] for k, v in r.items()} for r in rows]


def qid(uri: str) -> str:
    return uri.rsplit("/", 1)[-1]


# ───────── Wikidata ─────────

META = """
SELECT ?item ?label ?desc ?sl ?article
  (GROUP_CONCAT(DISTINCT ?typeLabel; separator="|") AS ?types)
  (SAMPLE(?image) AS ?img)
  (MAX(?diamM) AS ?diam)
WHERE {
  ?item p:P625/psv:P625/wikibase:geoGlobe wd:Q111 .
  ?item rdfs:label ?label . FILTER(LANG(?label) = "en")
  OPTIONAL { ?item schema:description ?desc . FILTER(LANG(?desc) = "en") }
  OPTIONAL { ?item wikibase:sitelinks ?sl }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?item wdt:P31 ?type . ?type rdfs:label ?typeLabel . FILTER(LANG(?typeLabel) = "en") }
  OPTIONAL { ?item wdt:P18 ?image }
  OPTIONAL { ?item p:P2386/psn:P2386/wikibase:quantityAmount ?diamM }
}
GROUP BY ?item ?label ?desc ?sl ?article
"""

# Kept apart from META: joined into one query, WDQS times out.
EXTRA = {
    "named": """SELECT ?item ?named ?namedDesc WHERE {
  ?item p:P625/psv:P625/wikibase:geoGlobe wd:Q111 .
  ?item wdt:P138 ?na . ?na rdfs:label ?named . FILTER(LANG(?named) = "en")
  OPTIONAL { ?na schema:description ?namedDesc . FILTER(LANG(?namedDesc) = "en") }
}""",
    "part": """SELECT ?item ?part WHERE {
  ?item p:P625/psv:P625/wikibase:geoGlobe wd:Q111 .
  ?item wdt:P361 ?pt . ?pt rdfs:label ?part . FILTER(LANG(?part) = "en")
}""",
    "date": """SELECT ?item ?date WHERE {
  ?item p:P625/psv:P625/wikibase:geoGlobe wd:Q111 .
  { ?item wdt:P620 ?date } UNION { ?item wdt:P571 ?date }
}""",
}

COORDS = """
SELECT ?item ?lat ?lon ?rank ?when ?sol WHERE {
  ?item p:P625 ?st . ?st psv:P625 ?v ; wikibase:rank ?rank .
  ?v wikibase:geoGlobe wd:Q111 ; wikibase:geoLatitude ?lat ; wikibase:geoLongitude ?lon .
  OPTIONAL { ?st pq:P585 ?when }
  OPTIONAL { ?st pq:P4895 ?sol }
}
"""

# P31 label → category. First match in this order wins.
CATEGORIES = [
    ("spacecraft", {"lander", "Mars rover", "robotic spacecraft", "launch and/or landing site", "memorial",
                    "artificial object", "uncrewed spaceflight", "NASA program", "space probe", "Mars helicopter",
                    "unmanned aerial vehicle", "helicopter", "space mission"}),
    ("crater", {"Mars crater", "impact crater", "crater", "crater chain", "catena", "double crater"}),
    ("volcano", {"mons", "tholus", "patera", "volcano", "shield volcano", "extinct volcano", "volcanic plateau",
                 "fluctus", "caldera"}),
    ("valley", {"vallis", "valley", "chasma", "fossa", "canyon", "labyrinthus", "graben", "outflow channel",
                "V-shaped valley", "cavus", "rupes", "scopulus", "sulcus", "linea"}),
    ("mountain", {"mountain range", "hill", "colles", "mensa", "mesa", "dorsum", "montes", "mountain",
                  "boulder or hill on Mars smaller than 100 m", "outcrop", "highland"}),
    ("rock", {"rock", "meteorite", "iron meteorite", "stony meteorite", "boulder"}),
    ("region", {"planum", "planitia", "terra", "palus", "plain", "plateau", "albedo feature", "sinus", "lingula",
                "chaos terrain", "unda", "labes", "serpens", "region", "surface feature", "quadrangle"}),
]

# Rough extent (km) when Wikidata has no diameter: decides at what zoom a label appears.
DEFAULT_KM = {"spacecraft": 4, "crater": 20, "volcano": 150, "valley": 300, "mountain": 60, "rock": 0.05,
              "region": 900}


def category(types: list[str], name: str) -> str:
    for cat, labels in CATEGORIES:
        if any(t in labels for t in types):
            return cat
    if re.search(r"crater", name, re.I):
        return "crater"
    return "region"


def lon180(lon: float) -> float:
    return ((lon + 180) % 360) - 180


# ───────── Wikipedia & Commons ─────────


def extracts(titles: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for i in range(0, len(titles), 20):
        batch = titles[i:i + 20]
        raw = get("https://en.wikipedia.org/w/api.php", {
            "action": "query", "format": "json", "formatversion": "2", "prop": "extracts",
            "exintro": "1", "explaintext": "1", "exlimit": "20", "redirects": "1", "titles": "|".join(batch),
        })
        d = json.loads(raw)["query"]
        alias = {n["to"]: n["from"] for n in d.get("normalized", [])}
        for r in d.get("redirects", []):
            alias[r["to"]] = alias.get(r["from"], r["from"])
        for p in d.get("pages", []):
            text = clean(p.get("extract") or "")
            if text:
                out[alias.get(p["title"], p["title"])] = text
        print(f"  wikipedia {min(i + 20, len(titles))}/{len(titles)}", end="\r", file=sys.stderr)
    print(file=sys.stderr)
    return out


def clean(text: str) -> str:
    text = re.sub(r"\s*\([^()]*\)", lambda m: "" if re.search(r"[ⓘ/;]|pronounced|listen", m.group()) else m.group(), text)
    text = re.sub(r"\s+\n", "\n", text).strip()
    paras = [p.strip() for p in text.split("\n") if p.strip()]
    out = ""
    for p in paras:
        if len(out) + len(p) > 1400 and out:
            break
        out += ("\n\n" if out else "") + p
    if len(out) > 1600:
        cut = out[:1600]
        out = cut[: cut.rfind(". ") + 1] or cut
    return out


def strip_html(s: str) -> str:
    s = re.sub(r"<[^>]+>", "", s or "")
    s = re.sub(r"\s+", " ", s).strip()
    return s[:160]


def image_info(files: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for i in range(0, len(files), 40):
        batch = files[i:i + 40]
        raw = get("https://commons.wikimedia.org/w/api.php", {
            "action": "query", "format": "json", "formatversion": "2", "prop": "imageinfo",
            "iiprop": "url|size|extmetadata", "iiurlwidth": "500",  # a standard Wikimedia width: cached, not throttled
            "iiextmetadatafilter": "Artist|LicenseShortName|Credit",
            "titles": "|".join("File:" + f for f in batch),
        })
        d = json.loads(raw)["query"]
        alias = {n["to"]: n["from"] for n in d.get("normalized", [])}
        for p in d.get("pages", []):
            ii = (p.get("imageinfo") or [None])[0]
            if not ii:
                continue
            md = ii.get("extmetadata", {})
            name = alias.get(p["title"], p["title"])[len("File:"):]
            out[name] = {
                # a standard 500 px Commons thumbnail, hot-linked by the app
                "url": (ii.get("thumburl") or ii["url"]).split("?")[0],
                "w": ii.get("thumbwidth") or ii.get("width"),
                "h": ii.get("thumbheight") or ii.get("height"),
                "page": ii.get("descriptionurl"),
                "artist": strip_html(md.get("Artist", {}).get("value", "")),
                "license": strip_html(md.get("LicenseShortName", {}).get("value", "")),
            }
        print(f"  commons {min(i + 40, len(files))}/{len(files)}", end="\r", file=sys.stderr)
    print(file=sys.stderr)
    return out


# ───────── main ─────────


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    print("wikidata: metadata", file=sys.stderr)
    meta = {qid(r["item"]): r for r in sparql(META)}
    for name, q in EXTRA.items():
        print(f"wikidata: {name}", file=sys.stderr)
        for r in sparql(q):
            m = meta.get(qid(r["item"]))
            if m is None:
                continue
            for k, v in r.items():
                if k == "item":
                    continue
                if k == "date":  # earliest wins (landing before later events)
                    v = v if not m.get(k) or v < m[k] else m[k]
                elif m.get(k):
                    continue  # first value wins
                m[k] = v
    print("wikidata: coordinates", file=sys.stderr)
    coords: dict[str, list[dict]] = {}
    for r in sparql(COORDS):
        coords.setdefault(qid(r["item"]), []).append(r)
    print(f"  {len(meta)} items, {sum(map(len, coords.values()))} coordinates", file=sys.stderr)

    titles = sorted({urllib.parse.unquote(m["article"].rsplit("/", 1)[-1]).replace("_", " ")
                     for m in meta.values() if m.get("article")})
    print("wikipedia: extracts", file=sys.stderr)
    text = extracts(titles)

    files = sorted({urllib.parse.unquote(m["img"].rsplit("/", 1)[-1]) for m in meta.values() if m.get("img")})
    print("commons: image info", file=sys.stderr)
    info = image_info(files)

    places = []
    for q, m in meta.items():
        cs = [c for c in coords.get(q, []) if not c["rank"].endswith("DeprecatedRank")]
        if not cs:
            continue
        types = [t for t in (m.get("types") or "").split("|") if t]
        cat = category(types, m["label"])
        # one point per statement (a statement can repeat with several qualifiers)
        pts = {}
        for c in cs:
            k = (round(float(c["lat"]), 6), round(float(c["lon"]), 6))
            p = pts.setdefault(k, {"lat": k[0], "lon": lon180(k[1]), "when": None, "sol": None,
                                   "pref": c["rank"].endswith("PreferredRank")})
            p["when"] = p["when"] or (c.get("when") or "")[:10] or None
            if c.get("sol"):
                p["sol"] = int(float(c["sol"]))
        pts = list(pts.values())
        dated = sorted([p for p in pts if p["when"]], key=lambda p: (p["when"], p["sol"] or 0))
        # where to put the marker: latest dated point (a rover's current spot), else preferred, else first
        main_pt = dated[-1] if dated else next((p for p in pts if p["pref"]), pts[0])
        name = m["label"]
        article = m.get("article")
        title = urllib.parse.unquote(article.rsplit("/", 1)[-1]).replace("_", " ") if article else None
        diam = float(m["diam"]) / 1000 if m.get("diam") else None
        if diam and diam > 7000:  # bad unit in Wikidata: wider than Mars
            diam = None
        place = {
            "id": q,
            "name": name,
            "cat": cat,
            "types": types,
            "lat": round(main_pt["lat"], 4),
            "lon": round(main_pt["lon"], 4),
            "km": round(diam, 2) if diam else None,
            "sl": int(m.get("sl") or 0),
        }
        if m.get("desc"):
            place["desc"] = m["desc"]
        if title:
            place["wiki"] = title
            if title in text:
                place["text"] = text[title]
        if m.get("named"):
            place["named"] = m["named"]
            if m.get("namedDesc"):
                place["namedDesc"] = m["namedDesc"]
        if m.get("part"):
            place["part"] = m["part"]
        if m.get("date"):
            place["date"] = m["date"][:10].lstrip("+")
        if len(dated) > 1:
            place["track"] = [[round(p["lat"], 5), round(p["lon"], 5), p["sol"], p["when"]] for p in dated]
        if m.get("img"):
            f = urllib.parse.unquote(m["img"].rsplit("/", 1)[-1])
            if f in info:
                place["img"] = {"file": f, **{k: v for k, v in info[f].items() if v}}
        places.append(place)

    # importance: what wins when labels collide, and the order of search results
    for p in places:
        km = p["km"] or DEFAULT_KM[p["cat"]]
        p["rank"] = round(math.log1p(p["sl"]) * 1.6 + math.log10(km + 1) * 1.2
                          + (1.5 if p["cat"] == "spacecraft" else 0) + (0.4 if "img" in p else 0)
                          + (0.4 if "text" in p else 0), 3)
        if not p["km"]:
            p["km"] = None
    places.sort(key=lambda p: -p["rank"])
    (OUT / "places.json").write_text(json.dumps({
        "generated": time.strftime("%Y-%m-%d"),
        "source": "Wikidata (CC0), Wikipedia (CC BY-SA 4.0), Wikimedia Commons (per-image licences)",
        "places": places,
    }, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {len(places)} places, {sum('img' in p for p in places)} with images", file=sys.stderr)


if __name__ == "__main__":
    main()
