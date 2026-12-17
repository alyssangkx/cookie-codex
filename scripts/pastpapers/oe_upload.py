#!/usr/bin/env python3
"""Upload open-ended past-paper questions and their rubrics (build step 3 of docs/open-ended-design.md): pp_items rows of
kind 'open' with their exam pages as pictures, and oe_rubrics rows. Only rubrics a PERSON approved (`oe_rubrics.py
approve`) whose passage was found and reads clean go up; a rubric no longer approved is switched off (approved false), its
question row stays so saves and reports still resolve. Needs migration 017 on the live project. Dry run by default.

  oe_upload.py LANG [--apply]     LANG is zh (Chinese 阅读理解二, section chi-yuedu-open-text)
  oe_upload.py selftest

--apply needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (the owner runs it in their own terminal).
Writes site/src/data/oe_counts.json ({section: approved questions}) for the site, numbers only.
"""
import argparse, hashlib, json, os, re, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import oe_rubrics as R  # noqa: E402
from load_pp import BUCKET, FIG_MAX, compress, pp_id  # noqa: E402

SECTION = {'zh': ('chinese', 'chi-yuedu-open-text')}
COUNTS = HERE.parent.parent / 'site' / 'src' / 'data' / 'oe_counts.json'
PAGE_W, PAGE_TARGET = 1400, 190 * 1024


def page_path(paper, page):
    """Bucket path of one exam page; shared by every question on it, so it is uploaded once."""
    return f"oe/{paper}-{Path(page).stem}.webp"


def clean_stem(stem):
    """The question without the section's instruction line ("根据短文……把答案填写在作答簿上。") printed above it."""
    lines = [x for x in stem.strip().splitlines()
             if x.strip() and not ('作答簿' in x or '答案簿' in x or x.strip().startswith('根据短文'))]
    return '\n'.join(lines).strip() or stem.strip()


MCQ_KEY = re.compile(r'\s*[(（]?[1-4][)）]?\s*$')  # a bare option number ("2", "(2)"): a multiple-choice item
DUP_Q = re.compile(r'[(（]([^)）]{4,})[)）]\s*\1')  # "(爸爸的反应是什么？) 爸爸的反应是什么？": a misread stem


def unfit(key, stem):
    """Why an approved rubric still cannot go up (approval review, 17 Dec 2026), or None. A multiple-choice item's
    options are not shown on the open-answer page; a stem with a fragment read twice confuses the child."""
    if MCQ_KEY.match(key):
        return 'multiple-choice key'
    if DUP_Q.search(stem):
        return 'question fragment repeated'
    return None


def apply_repair(stem, r, fix):
    """A checked repair (repairs.jsonl: a writer fixed it from the pages, a separate checker passed it) replaces the
    question, key, marks, points and lines; a multiple-choice item's options go under its question. Version + 1, so the
    parent page can say the checklist changed. -> (stem, rubric, why-held or None). A repair made against another
    version or key of the rubric (rubrics.jsonl changed since) is stale: the item is held, never sent half-repaired."""
    if not fix:
        return stem, r, None
    need = ('question', 'key', 'marks', 'points', 'child_lines', 'base_version', 'base_key')
    if any(k not in fix for k in need):
        return stem, r, 'repair line incomplete'
    if fix['base_version'] != r['version'] or fix['base_key'] != r['key_text']:
        return stem, r, 'stale repair (the rubric changed after it was checked)'
    if len(fix['points']) != len(fix['child_lines']) or sum(x['marks'] for x in fix['points']) != fix['marks']:
        return stem, r, 'repair points do not match its lines or marks'
    q = fix['question'].strip() + ('\n' + '\n'.join(o.strip() for o in fix['options']) if fix.get('options') else '')
    return q, {**r, 'key_text': fix['key'].strip(), 'points': fix['points'], 'child_lines': fix['child_lines'],
               'marks': fix['marks'], 'version': r['version'] + 1}, None

def rows(lang):
    """(pp_items rows, oe_rubrics rows, pages to send {bucket path: source jpg}) for the approved, clean rubrics."""
    subject, section = SECTION[lang]
    qs = {q['id']: q for q in R.questions(lang)}
    recs = R.written(lang)
    rp = R.WORK / lang / 'repairs.jsonl'
    fixes = {x['id']: x for x in R.jl(rp)} if rp.exists() else {}
    items, rubs, pages = [], [], {}
    for r in R.jl(R.WORK / lang / 'rubrics.jsonl'):
        q = qs.get(r['qid'])
        if not q or not r.get('approved') or r.get('garbled') or not r.get('passage_found'):
            continue
        rec = recs.get(r['qid'], {})
        stem, r, held = apply_repair(R.seen_question(q, rec) or q['question'], r, fixes.get(r['qid']))
        if (why := held or unfit(r['key_text'], stem)):
            print(f"held back {q['id']} ({q['src']}): {why}")
            continue
        figs = []
        for pg in q['pages']:
            path = page_path(q['paper'], pg)
            pages[path] = pg
            figs.append({'path': path})
        items.append({'id': q['id'], 'src_id': q['src'], 'subject': subject, 'subtopic': section, 'level': 'basic',
                      'stem': clean_stem(stem), 'options': [], 'answer': 0, 'figures': figs, 'year': q['year'],
                      'paper': q['paper'], 'qno': q['qno'], 'marks': r['marks'], 'blind_src': 'oe-rubric',
                      'active': True, 'kind': 'open', 'grp': f"{q['paper']}-oe", 'seq': q['qno']})
        rubs.append({'qid': q['id'], 'key_text': r['key_text'], 'points': r['points'], 'child_lines': r['child_lines'],
                     'marks': r['marks'], 'version': r['version'], 'approved': True})
    return items, rubs, pages


def cmd(a):
    items, rubs, pages = rows(a.lang)
    print(f"{len(items)} approved questions, {len(pages)} exam pages")
    if not items:
        print("nothing approved yet: run `oe_rubrics.py approve LANG FILE` with a person's list first")
    fdir = R.WORK / a.lang / 'figures'
    fdir.mkdir(parents=True, exist_ok=True)
    sizes = {}
    for path, src in pages.items():
        dst = fdir / Path(path).name
        if not dst.exists():
            compress(Path(src), dst, PAGE_W, PAGE_TARGET)
        if dst.stat().st_size > FIG_MAX:
            sys.exit(f"{dst.name} is over the bucket's {FIG_MAX // 1024} KB limit")
        from PIL import Image
        with Image.open(dst) as im:
            sizes[path] = (im.width, im.height)
    for it in items:
        it['figures'] = [{'path': f['path'], 'w': sizes[f['path']][0], 'h': sizes[f['path']][1]} for f in it['figures']]
    counts = {SECTION[a.lang][1]: len(items)}
    if not a.apply:
        print('dry run: nothing sent, oe_counts.json unchanged; add --apply after the owner\'s go-ahead')
        return
    url, k = os.environ.get('SUPABASE_URL', '').rstrip('/'), os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '').strip()
    if not url or not k:
        sys.exit('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set')
    import requests
    h = {'apikey': k}
    if k.startswith('eyJ'):
        h['authorization'] = f'Bearer {k}'
    s = requests.Session()
    s.headers.update(h)
    man_p = fdir / 'sent.json'
    man = json.loads(man_p.read_text()) if man_p.exists() else {}
    sent = 0
    try:
        for path in pages:
            body = (fdir / Path(path).name).read_bytes()
            digest = hashlib.sha1(body).hexdigest()
            if man.get(f'{url}|{path}') == digest:
                continue
            r = s.post(f'{url}/storage/v1/object/{BUCKET}/{path}', data=body,
                       headers={'content-type': 'image/webp', 'x-upsert': 'true', 'cache-control': '3600'}, timeout=60)
            if r.status_code >= 300:
                sys.exit(f'picture upload failed for {path}: HTTP {r.status_code}')
            man[f'{url}|{path}'] = digest
            sent += 1
    finally:
        man_p.write_text(json.dumps(man, indent=0))
    print(f'pictures: {sent} sent')
    for table, data, key in (('pp_items', items, 'id'), ('oe_rubrics', rubs, 'qid')):
        for i in range(0, len(data), 200):
            r = s.post(f'{url}/rest/v1/{table}?on_conflict={key}', json=data[i:i + 200], timeout=60,
                       headers={'prefer': 'resolution=merge-duplicates,return=minimal', 'content-type': 'application/json'})
            if r.status_code >= 300:
                sys.exit(f'{table} upsert failed at batch {i // 200}: HTTP {r.status_code} (is migration 017 applied?)')
    # a rubric approved before but not now: switched off (its question row stays for saves and reports)
    live = s.get(f'{url}/rest/v1/oe_rubrics', params={'select': 'qid', 'approved': 'eq.true'}, timeout=60)
    if live.status_code >= 300:
        sys.exit(f'oe_rubrics read failed: HTTP {live.status_code}')
    off = sorted({x['qid'] for x in live.json()} - {x['qid'] for x in rubs})
    if off:
        mine = {q['id'] for q in R.questions(a.lang)}
        off = [x for x in off if x in mine]  # only this language's questions
    for i in range(0, len(off), 100):
        r = s.patch(f'{url}/rest/v1/oe_rubrics', params={'qid': f"in.({','.join(off[i:i + 100])})"}, json={'approved': False},
                    headers={'prefer': 'return=minimal', 'content-type': 'application/json'}, timeout=60)
        if r.status_code >= 300:
            sys.exit(f'switch-off failed: HTTP {r.status_code}')
    old = json.loads(COUNTS.read_text()) if COUNTS.exists() else {}
    old.update(counts)
    COUNTS.write_text(json.dumps(old, indent=1, sort_keys=True) + '\n')
    print(f"rows: {len(items)} questions and rubrics upserted, {len(off)} rubrics switched off; {COUNTS.name} written")


def selftest():
    assert page_path('chi-2025-001', '/x/chinese/2025/pages/p0013.jpg') == 'oe/chi-2025-001-p0013.webp'
    assert pp_id('chi-2025-001-q33') == R.pp_id('chi-2025-001-q33')  # the same id the rubrics use
    assert clean_stem('根据短文和上下文的意思，回答问题，然后把答案填写在作答簿上。\n文中表示“糟糕”的词语是：') == '文中表示“糟糕”的词语是：'
    assert clean_stem('作者为什么哭了？') == '作者为什么哭了？'
    assert unfit('2', '哪一项是对的？') and unfit('(3)', 'x') and not unfit('1、他想帮忙。2、他很懂事。', 'x') and not unfit('3 天', 'x') and not unfit('12点', 'x')
    assert unfit('因为……', '(爸爸的反应是什么？) 爸爸的反应是什么？') and not unfit('因为……', '爸爸的反应是什么？')
    pts = [{'id': 'p1', 'marks': 2, 'idea': 'x', 'accept': [], 'reject': []}]
    base = {'qid': 'pp-1', 'key_text': '2', 'version': 1}
    fix = {'id': 'pp-1', 'question': '目的是什么？', 'options': ['(1) 甲', '(2) 乙'], 'key': '(2) 乙 \n', 'marks': 2, 'points': pts,
           'child_lines': ['选出目的'], 'base_version': 1, 'base_key': '2'}
    s, r, held = apply_repair('旧', base, fix)
    assert s == '目的是什么？\n(1) 甲\n(2) 乙' and r['key_text'] == '(2) 乙' and r['version'] == 2 and not held and not unfit(r['key_text'], s)
    assert apply_repair('旧', base, None) == ('旧', base, None)  # no repair: unchanged
    assert apply_repair('旧', {**base, 'version': 2}, fix)[2].startswith('stale')  # rubric rebuilt since the repair
    assert apply_repair('旧', base, {**fix, 'marks': 3})[2].startswith('repair points')  # marks do not add up: held
    assert apply_repair('旧', base, {k: v for k, v in fix.items() if k != 'child_lines'})[2] == 'repair line incomplete'
    s2, r2, _ = apply_repair('旧', base, {**fix, 'key': '2', 'options': None})
    assert unfit(r2['key_text'], s2)  # a repair that leaves a bare option number is still held back
    print('selftest ok')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('lang', choices=sorted(SECTION) + ['selftest'])
    ap.add_argument('--apply', action='store_true')
    a = ap.parse_args()
    if a.lang == 'selftest':
        return selftest()
    cmd(a)


if __name__ == '__main__':
    main()
