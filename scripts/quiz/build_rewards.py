"""Build site/src/data/rewards.json: the fixed, previewed card reward for every (sub-topic, tier).

Implements docs/game-design.md section 4. No randomness at play time: a seeded shuffle here
decides every reward once, and the site shows it before the quiz.

    python scripts/quiz/build_rewards.py
"""
import json
import random
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "site" / "src" / "data"
SCHOOLS = ["math", "science", "english", "chinese"]
# new (non-duplicate) cards per school and tier, from the design's school table
NEW = {"math": (20, 22, 17), "science": (22, 24, 19), "english": (8, 9, 7), "chinese": (8, 9, 7)}
HIGH_SHARE = {"math": 8, "science": 9, "english": 3, "chinese": 4}  # legendary + super-epic capstones (24)
FIRST_DUP = 7  # no duplicate in the first 7 slots (so the 7 commons open Math)
SEED = "ccx-rewards-2027"
# English moved to the PSLE Paper 2 sections (9 sub-topics instead of 12, owner decision 20 Nov 2026). Its star-slot
# draws now use their own RNG, and the main RNG still makes the 12 draws (these list lengths) the old English layout
# made, so every school drawn after English (Chinese) keeps exactly the rewards it had.
LEGACY_ENGLISH_DRAWS = [7, 7, 7, 7, 7, 7, 8, 7, 7, 7, 7, 7]
# Sections removed from the syllabus (owner, 15 Dec 2026: no past paper tests them). They still take their old place in
# the draw, so every other slot keeps its card; their slots are dropped and their new cards move to REHOME, in order
# (slots no tier can have cleared yet: 阅读理解二 is open answers, which never clear a tier).
RETIRED = {"chinese": [
    {"id": "chi-juzi-order", "topic": "chi-juzi-yunyong", "after": "chi-juzi-guanlian", "home": 6},  # 句子排列
    {"id": "chi-tingli-text", "topic": "chi-tingli-types", "after": "chi-yuedu-open-text", "home": 6},  # 听后选答
]}
REHOME = {"chinese": ["chi-yuedu-open-text|b", "chi-yuedu-open-text|i", "chi-yuedu-open-text|c"]}


def playable_subs():
    """Sub-topics with at least 20 questions in some tier, from the built banks."""
    from collections import Counter
    c = Counter()
    for f in (DATA / "quiz").glob("*/*.json"):
        for q in json.loads(f.read_text())["questions"]:
            c[(re.sub(r"-\d+$", "", q["outcomes"][0]), q["level"])] += 1
    return {sub for (sub, _), n in c.items() if n >= 20}


PLAYABLE = playable_subs()


def level_num(level):
    m = re.match(r"P(\d)", level or "")
    return int(m.group(1)) if m else 9


def ordered_subtopics(school):
    """Sub-topics sorted by home level (highest P-level among outcomes), then syllabus order."""
    syl = json.loads((DATA / "syllabus" / f"{school}.json").read_text())
    subs, i = [], 0
    for strand in syl["strands"]:
        for topic in strand["topics"]:
            for st in topic["subtopics"]:
                home = max((level_num(o.get("level")) for o in st["outcomes"]), default=9)
                subs.append({"id": st["id"], "name": st["name"], "topic": topic["id"],
                             "topicName": topic["name"], "home": home, "i": i})
                i += 1
    for r in RETIRED.get(school, []):  # back in its old place, for the draw only (dropped in main)
        at = next(k for k, s in enumerate(subs) if s["id"] == r["after"]) + 1
        subs.insert(at, {"id": r["id"], "name": "", "topic": r["topic"], "topicName": "", "home": r["home"], "retired": True})
    for k, s in enumerate(subs):
        s["i"] = k
    # sub-topics that have questions come first, so early rewards (the 7 commons) are earnable now
    subs.sort(key=lambda s: (s["id"] not in PLAYABLE, s["home"], s["i"]))
    last_of_topic = {s["topic"]: s["id"] for s in subs}  # later sub-topics overwrite earlier ones
    for s in subs:
        s["capstone"] = last_of_topic[s["topic"]] == s["id"]
        if school == "english":  # every section is its own topic: only playable ones are capstones, so the
            s["capstone"] = s["id"] in PLAYABLE  # legendary/super-epic Competent cards sit on earnable tiers
    return subs


def spread(n_slots, n_dups, avoid):
    """Indices for duplicate slots: evenly spread over [FIRST_DUP, n_slots), avoiding capstones if possible."""
    cand = [i for i in range(FIRST_DUP, n_slots) if i not in avoid] or list(range(FIRST_DUP, n_slots))
    if n_dups > len(cand):
        cand = list(range(FIRST_DUP, n_slots))
    step = len(cand) / n_dups if n_dups else 0
    return {cand[int(k * step)] for k in range(n_dups)}


FROZEN = Path(__file__).with_name("english_frozen.json")


def freeze_english(slots, pins, rarity_of, caps_of):
    """Owner decision 20 Nov 2026: an English slot of a tier that can already have been cleared never changes.
    `pins` (english_frozen.json) holds those slots; the unpinned English slots keep what the draw gave them
    unless that cookie is now held by a pinned slot, then they take a cookie nobody holds (same rarity class).
    Non-English slots are never touched."""
    eng = [k for k in slots if k.startswith("eng-")]
    for t in "bic":
        keys = [k for k in eng if k.endswith("|" + t)]
        pool = {slots[k]["slug"] for k in keys if not slots[k]["dup"]}  # this tier's English cookies, order-free
        before = [k for k in keys if k not in pins]
        for k in keys:
            if k in pins:
                slots[k] = dict(pins[k])
        held = {slots[k]["slug"] for k in keys if k in pins and not slots[k]["dup"]}
        need = len(pool)
        for k in before:  # keep the draw's cookie unless a pinned slot holds it or it repeats
            if not slots[k]["dup"]:
                if slots[k]["slug"] in held:
                    slots[k]["slug"] = None
                else:
                    held.add(slots[k]["slug"])
        free = sorted(pool - held)
        def take(k):
            want_high = caps_of[k] and t == "c"
            pick = next((c for c in free if (rarity_of[c] in ("legendary", "super-epic")) == want_high), free[0])
            free.remove(pick)
            held.add(pick)
            return pick
        n_nondup = sum(1 for k in keys if not slots[k]["dup"])
        for k in reversed(before):  # a pinned duplicate/new mix can leave too many new slots: demote the extra
            if n_nondup > need and not slots[k]["dup"] and slots[k]["slug"] is None:
                slots[k] = {"slug": None, "dup": True}
                n_nondup -= 1
        for k in reversed(before):
            if n_nondup > need and not slots[k]["dup"]:
                held.discard(slots[k]["slug"])
                slots[k] = {"slug": None, "dup": True}
                n_nondup -= 1
        free = sorted(pool - held)
        for k in before:
            if not slots[k]["dup"] and slots[k]["slug"] is None:
                slots[k]["slug"] = take(k)
        for k in before:  # a pinned duplicate may have left a cookie unused: promote an unpinned duplicate
            if n_nondup < need and slots[k]["dup"]:
                slots[k] = {"slug": take(k), "dup": False}
                n_nondup += 1
        for k in before:  # duplicates must repeat a card of this tier
            if slots[k]["dup"] and slots[k]["slug"] not in held:
                slots[k]["slug"] = sorted(held)[0]
        assert {slots[k]["slug"] for k in keys if not slots[k]["dup"]} == pool, ("English tier cookies changed: the English draw now deals tier " + t + " a different cookie set, so a pinned "
            "slot no longer fits. Deliberately loud (a silent fix could move a cleared card): re-pin english_frozen.json by hand", t)
    for k, v in pins.items():
        assert slots[k] == v, ("frozen English slot moved", k)


def main(playable=None, out_path=None):
    global PLAYABLE
    if playable is not None:
        PLAYABLE = set(playable)
    rng = random.Random(SEED)
    cookies = json.loads((DATA / "cookies.json").read_text())["cookies"]
    by = {}
    for c in cookies:
        by.setdefault(c["rarity"], []).append(c["slug"])
    for v in by.values():
        rng.shuffle(v)
    epics = by["epic"][:]
    basic_epic, inter_epic, comp_epic = epics[:40], epics[40:90], epics[90:116]

    basic = by["common"] + rng.sample(by["special"] + basic_epic, 51)  # 7 commons open Math
    inter = rng.sample(by["rare"] + inter_epic, 64)
    high = rng.sample(by["legendary"] + by["super-epic"], 24)
    comp_low = comp_epic[:]

    order, slots = {}, {}
    pos = {"b": 0, "i": 0, "high": 0, "low": 0}
    main_rng = rng
    for school in SCHOOLS:
        rng = random.Random(f"{SEED}-english") if school == "english" else main_rng
        if school == "chinese":
            for n in LEGACY_ENGLISH_DRAWS:
                main_rng.choice(range(n))
        subs = ordered_subtopics(school)  # slots are assigned in this order (playable first)
        # the training pages list sub-topics in rewards.json order: English shows the paper's section order
        order[school] = sorted(subs, key=lambda s: s["i"]) if school == "english" else subs
        n = len(subs)
        caps = {k for k, s in enumerate(subs) if s["capstone"]}
        for tier, pool, n_new in (("b", basic, NEW[school][0]), ("i", inter, NEW[school][1])):
            dups = spread(n, n - n_new, set())
            earned = []
            for k, s in enumerate(subs):
                if k in dups:
                    slots[f"{s['id']}|{tier}"] = {"slug": rng.choice(earned), "dup": True}
                else:
                    slug = pool[pos[tier]]
                    pos[tier] += 1
                    earned.append(slug)
                    slots[f"{s['id']}|{tier}"] = {"slug": slug, "dup": False}
        # competent: legendaries and super-epics at capstones, epics elsewhere
        n_new = NEW[school][2]
        n_high = HIGH_SHARE[school]
        dups = spread(n, n - n_new, caps)
        high_left, earned = n_high, []
        new_slots = [k for k in range(n) if k not in dups]
        cap_new = [k for k in new_slots if k in caps]
        # capstones first; if there are fewer capstones than high cards, the latest other new slots
        high_at = cap_new[-n_high:] + [k for k in reversed(new_slots) if k not in caps][:max(0, n_high - len(cap_new))]
        high_at = set(high_at)
        for k, s in enumerate(subs):
            key = f"{s['id']}|c"
            if k in dups:
                slots[key] = {"slug": rng.choice(earned), "dup": True}
            elif k in high_at and high_left:
                slug = high[pos["high"]]
                pos["high"] += 1
                high_left -= 1
                earned.append(slug)
                slots[key] = {"slug": slug, "dup": False}
            else:
                slug = comp_low[pos["low"]]
                pos["low"] += 1
                earned.append(slug)
                slots[key] = {"slug": slug, "dup": False}

    rarity_of_all = {c["slug"]: c["rarity"] for c in cookies}
    keys_before, old_place = list(slots), {}  # a moved card keeps its old place in rarityOrder
    for school, gone in RETIRED.items():
        ids = {r["id"] for r in gone}
        # the rarest freed card goes to the highest tier (REHOME lists Basic, Intermediate, Competent)
        rank = {"common": 0, "special": 1, "rare": 2, "epic": 3, "super-epic": 4, "legendary": 5}
        freed = sorted((v["slug"] for k, v in slots.items() if k.split("|")[0] in ids and not v["dup"]),
                       key=lambda c: rank[rarity_of_all[c]])
        assert len(freed) == len(REHOME[school]), ("retired sections freed", freed)
        for key, slug in zip(REHOME[school], freed):
            assert slots[key]["dup"], ("REHOME slot already gives a new card", key)
            old_place[slug] = next(k for k, v in slots.items() if v["slug"] == slug and not v["dup"])
            slots[key] = {"slug": slug, "dup": False}
        for k in [k for k in slots if k.split("|")[0] in ids]:
            del slots[k]
        order[school] = [s for s in order[school] if s["id"] not in ids]

    pins = json.loads(FROZEN.read_text())
    caps_of = {f"{s['id']}|{t}": s["capstone"] for s in order["english"] for t in "bic"}
    freeze_english(slots, pins, {c["slug"]: c["rarity"] for c in cookies}, caps_of)

    milestones = {"ancient": by["ancient"], "dragon": by["dragon"], "beast": by["beast"], "witch": by["witch"]}
    # Replacement order per rarity (docs/game-economy.md section 1): every non-milestone card once, in the order its
    # slot appears above (school, then tier, then sub-topic). Derived only from `slots`, after them, so adding it moves
    # no slot. When a cleared tier's card is already owned, store.ts gives the first unowned card of the same rarity
    # in this list; Super Epic and Legendary achievements use it too.
    rarity_of = {c["slug"]: c["rarity"] for c in cookies}
    rarity_order = {}
    place = {v["slug"]: keys_before.index(old_place.get(v["slug"], k)) for k, v in slots.items() if not v["dup"]}
    for slug in sorted(place, key=place.get):
        rarity_order.setdefault(rarity_of[slug], []).append(slug)
    out = {"seed": SEED, "order": order, "slots": slots, "milestones": milestones, "rarityOrder": rarity_order}
    (out_path or DATA / "rewards.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))

    # self-check: every cookie used exactly once as a new card or milestone
    new = [v["slug"] for v in slots.values() if not v["dup"]]
    ms = [s for v in milestones.values() for s in v]
    assert len(new) == len(set(new)) == 172, len(set(new))
    assert sorted(new + ms) == sorted(c["slug"] for c in cookies)
    ordered = [s for v in rarity_order.values() for s in v]
    assert sorted(ordered) == sorted(new), "rarityOrder must list every non-milestone card exactly once"
    first_math_basic = [slots[f"{s['id']}|b"]["slug"] for s in order["math"][:7]]
    assert set(first_math_basic) == set(by["common"]), "first 7 Math Basic rewards should be the commons"
    print(f"rewards.json: {len(slots)} slots, {len(new)} new cards, {len(slots) - len(new)} star slots, "
          f"{len(ms)} milestone cards")
    return slots


if __name__ == "__main__":
    main()
