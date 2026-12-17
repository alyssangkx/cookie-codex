"""Add cookies to site/src/data/cookies.json from the CRK fandom wiki alone (owner, 17 Dec 2026: add the new cookies).

noff.gg, the source of build_cookie_data.py's list and portraits, now answers scripts with a Cloudflare check (403), so
new cookies come from the wiki: rarity from the infobox, lore as build_cookie_data.py reads it, and the wiki's standing
("default") picture, sized like the existing portraits (312 x 312, transparent, webp). Existing cookies are left as they
are; a name already present is skipped.

    python3 scripts/add_wiki_cookies.py [--images DIR] "Rambutan Cookie" "Doughael" ...

The wiki's picture server refuses scripts (403), so pass --images DIR with each cookie's standing picture saved from its
wiki page in a browser, named by slug: DIR/rambutan-cookie.png (or .webp/.jpg).
    python3 scripts/add_wiki_cookies.py selftest
"""
import io
import json
import re
import sys
import time
import unicodedata
from pathlib import Path

import requests
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_cookie_data import OUT, ROOT, UA, WIKI_API, get, tags_for, wiki_lore  # noqa: E402

RAW = ROOT / "downloads" / "crk_cookies"
PUBLIC = ROOT / "site" / "public" / "cookies"
SIZE = 312
RARITY = {"common": "common", "rare": "rare", "epic": "epic", "special": "special", "super epic": "super-epic",
          "legendary": "legendary", "guest": "guest", "dragon": "dragon", "ancient": "ancient", "beast": "beast", "witch": "witch"}


def slug(name):
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def rarity(session, name):
    w = get(session, WIKI_API, action="parse", page=name, prop="wikitext", section=0, redirects=1, format="json").json()
    m = re.search(r"\|\s*rarity\s*=\s*([^\n|]+)", w["parse"]["wikitext"]["*"], re.I)
    r = RARITY.get(m.group(1).strip().lower()) if m else None
    if not r:
        raise SystemExit(f"{name}: rarity {m.group(1).strip() if m else '?'!r} is not one the site has")
    return r


def portrait(session, name):
    """The standing picture: the page's image whose name has 'default' and a word of the cookie's name."""
    q = get(session, WIKI_API, action="query", titles=name, prop="images", imlimit=500, redirects=1, format="json").json()
    imgs = [i["title"] for p in q["query"]["pages"].values() for i in p.get("images", [])]
    word = re.sub(r"\s*cookie\b.*", "", name, flags=re.I).split()[0].lower()
    hits = [t for t in imgs if "default" in t.lower() and unicodedata.normalize("NFKD", word).encode("ascii", "ignore").decode()
            in unicodedata.normalize("NFKD", t.lower()).encode("ascii", "ignore").decode()]
    if not hits:
        raise SystemExit(f"{name}: no default picture among {len(imgs)} images")
    info = get(session, WIKI_API, action="query", titles=hits[0], prop="imageinfo", iiprop="url", format="json").json()
    url = next(iter(info["query"]["pages"].values()))["imageinfo"][0]["url"]
    r = session.get(url, timeout=60)
    r.raise_for_status()
    if not r.headers.get("content-type", "").startswith("image/"):
        raise SystemExit(f"{name}: {hits[0]} did not come back as a picture")
    return r.content


def square(raw):
    """Fit inside SIZE x SIZE on a transparent square, like the existing portraits."""
    im = Image.open(io.BytesIO(raw)).convert("RGBA")
    im = im.crop(im.getbbox() or (0, 0, *im.size))
    im.thumbnail((SIZE, SIZE), Image.LANCZOS)
    out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    out.paste(im, ((SIZE - im.width) // 2, (SIZE - im.height) // 2), im)
    return out


def local_picture(folder, name):
    for ext in (".png", ".webp", ".jpg", ".jpeg"):
        f = Path(folder) / (slug(name) + ext)
        if f.exists():
            return f.read_bytes()
    raise SystemExit(f"{name}: no picture {slug(name)}.png/.webp/.jpg in {folder}")


def main(names, images=None):
    data = json.loads(OUT.read_text())
    have = {c["name"] for c in data["cookies"]} | {c["slug"] for c in data["cookies"]}
    s = requests.Session()
    s.headers.update(UA)
    RAW.mkdir(parents=True, exist_ok=True)
    for name in names:
        if name in have or slug(name) in have:
            print(f"{name}: already there")
            continue
        lore = wiki_lore(s, name) or {"backstory": "", "personality": "", "wikiUrl": ""}
        if lore["wikiUrl"] and lore["wikiUrl"] in {c.get("wikiUrl") for c in data["cookies"]}:  # renamed on the wiki
            print(f"{name}: already there under its old name (same wiki page)")
            continue
        r = rarity(s, name)
        raw = local_picture(images, name) if images else portrait(s, name)
        file = slug(name).replace("-", "_") + ".webp"
        (RAW / ("wiki_" + file)).write_bytes(raw)
        square(raw).save(PUBLIC / file, "WEBP", quality=90)
        for k in ("backstory", "personality"):  # a wiki placeholder ("WIP.", "TBA") is no text
            if re.fullmatch(r"\W*(wip|tba|tbd|coming soon)\W*", lore[k], re.I):
                lore[k] = ""
        if r not in data["rarityOrder"]:  # a rarity the Codex has no shelf for yet
            order = data["rarityOrder"]
            order.insert(order.index("special") + 1 if r == "guest" and "special" in order else order.index("rare"), r)
        data["cookies"].append({"slug": slug(name), "name": name, "rarity": r, "image": f"/cookies/{file}",
                                "backstory": lore["backstory"], "personality": lore["personality"],
                                "personalityTags": tags_for(lore["personality"]), "wikiUrl": lore["wikiUrl"]})
        print(f"{name}: {r}, backstory {len(lore['backstory'])} chars, personality {len(lore['personality'])} chars")
        time.sleep(0.5)
    OUT.write_text(json.dumps(data, indent=1, ensure_ascii=False))
    print(f"cookies: {len(data['cookies'])}")


def selftest():
    assert slug("Bouchéael Cookie") == "boucheael-cookie" and slug("Doughael") == "doughael"
    assert slug("Rajapendra Cookie of Mortality") == "rajapendra-cookie-of-mortality"
    im = square(_png(600, 300))
    assert im.size == (SIZE, SIZE) and im.getpixel((0, 0))[3] == 0 and im.getpixel((SIZE // 2, SIZE // 2))[3] == 255
    print("selftest ok")


def _png(w, h):
    b = io.BytesIO()
    Image.new("RGBA", (w, h), (255, 0, 0, 255)).save(b, "PNG")
    return b.getvalue()


if __name__ == "__main__":
    args = sys.argv[1:]
    if args == ["selftest"]:
        selftest()
    elif args[:1] == ["--images"]:
        main(args[2:], images=args[1])
    else:
        main(args)
