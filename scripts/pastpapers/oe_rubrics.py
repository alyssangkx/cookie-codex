#!/usr/bin/env python3
"""Rubrics and checklist lines for open-ended past-paper questions (build step 2 of docs/open-ended-design.md, ADR 0014).
One agent writes a rubric from the school key (and the passage pages), a SEPARATE agent checks it; this script packs,
lints, ties verdicts to the exact text checked, and applies. Nothing here uploads; nothing is approved without a person.

  oe_rubrics.py pack LANG [--per N] [--limit N]  writer packs -> WORK/LANG/pack_N.jsonl (writers fill out_N.jsonl)
  oe_rubrics.py lint LANG                         the rule checks, counted by reason
  oe_rubrics.py checkpack LANG                    lint-clean rubrics without a verdict that still holds -> cpack_rR_N.jsonl
                                                  (checkers fill check_rR_N.jsonl)
  oe_rubrics.py apply LANG                        lint-clean + checker-passed + no doubt -> WORK/LANG/rubrics.jsonl
                                                  (approved false); doubts -> WORK/LANG/doubts.jsonl
  oe_rubrics.py approve LANG FILE                 a PERSON's list of ids (one per line, after reading each passage) ->
                                                  approved true, except a question whose passage text is garbled
  oe_rubrics.py selftest

LANG is zh (Chinese 阅读理解二; English Comprehension OE comes later). WORK is /data/alvin/tmp/cookie-codex/oerub (private:
past-paper keys and passages never go in the repository).

WRITER OUTPUT: out_N.jsonl beside pack_N.jsonl, one object per question:
  {"id", "points": [{"id": "p1", "idea": "<one idea, in the passage's terms>", "accept": ["<phrasings that earn it>"],
                     "reject": ["<near misses that do not>"]}, ...],
   "child_lines": ["<one checklist line per point, for a 12-year-old, in the question's language>", ...],
   "doubt": "<only when the key is unreadable, cut off or looks wrong>"}
  One point per mark (the line count equals the marks). A child line names the idea, never copies the key's sentence.
  Rewrites after a failed check go in out_fix<anything>.jsonl (same shape), which override out_N in name order.
CHECKER OUTPUT: check_X.jsonl beside cpack_X.jsonl: {"id", "ok": true|false, "reason": "<when false>", "doubt": "<key>"}
"""
import argparse, collections, glob, hashlib, json, re, sys
from pathlib import Path

ROOT = Path('/data/alvin/tmp/cookie-codex')
WORK = ROOT / 'oerub'
PAPERS = ROOT / 'pastpapers'
LANGS = {'zh': ('chinese', '阅读理解二')}
CJK = re.compile(r'[一-鿿]')


def pp_id(src):
    return 'pp-' + hashlib.sha1(src.encode()).hexdigest()[:10]


def jl(p):
    return [json.loads(l) for l in open(p) if l.strip()] if Path(p).exists() else []


def write_jsonl(p, xs):
    Path(p).parent.mkdir(parents=True, exist_ok=True)
    Path(p).write_text(''.join(json.dumps(x, ensure_ascii=False) + '\n' for x in xs))


def squash(s):
    """Text for comparing: no spaces, no punctuation (OCR puts spaces between Chinese characters)."""
    return re.sub(r'[\s\W_]+', '', s or '').lower()


def garbled(text):
    """True when a passage text cannot be trusted as the marker's context: missing, short, or OCR debris (runs of Latin
    letters such as "ARR:", "BRE" inside a Chinese passage, or too few Chinese characters)."""
    t = re.sub(r'\s+', '', text or '')
    if len(t) < 80:
        return True
    cjk = len(CJK.findall(t))
    junk = len(re.findall(r'(?<![A-Za-z])[A-Z]{2,}(?![a-z])', text or ''))
    return cjk / len(t) < 0.6 or junk * 100 / len(t) > 0.5


def questions(lang):
    subj, section = LANGS[lang]
    out = []
    for f in sorted(glob.glob(str(PAPERS / subj / '*' / 'merged.jsonl'))):
        passages = [p for p in jl(Path(f).parent / 'passages.jsonl') if p.get('section') == section]
        for r in jl(f):
            if r.get('section') != section or r.get('format') != 'open' or not (r.get('answer') or '').strip():
                continue
            if not isinstance(r.get('marks'), int) or not 1 <= r['marks'] <= 12:
                continue
            pages = set(r.get('pages') or [])
            ps = [p for p in passages if p['paper'] == r['paper'] and pages & set(p.get('pages') or [])]
            year = Path(f).parent.name
            out.append({'id': pp_id(r['id']), 'src': r['id'], 'paper': r['paper'], 'qno': r.get('qno'), 'marks': r['marks'],
                        'question': r['text'], 'key': r['answer'].strip(),
                        'pages': sorted({str(PAPERS / subj / year / 'pages' / f'p{n:04d}.jpg')
                                         for n in sorted(pages | {n for p in ps for n in p.get('pages') or []})}),
                        'passage_text': '\n'.join(p['text'] for p in ps)})
    return out


def key_sentences(key):
    return [s for s in (squash(x) for x in re.split(r'[。！？!?；;\n]', key)) if len(s) >= 8]


def lint(q, rec):
    """Reasons a rubric fails the rules ([] = clean)."""
    bad = []
    pts, lines = rec.get('points'), rec.get('child_lines')
    if not isinstance(pts, list) or not isinstance(lines, list):
        return ['shape']
    if len(pts) != q['marks']:
        bad.append('points != marks')
    if len(lines) != len(pts):
        bad.append('lines != points')
    ids = [p.get('id') for p in pts if isinstance(p, dict)]
    if len(ids) != len(pts) or ids != [f'p{i + 1}' for i in range(len(pts))]:
        bad.append('point ids')
    for p in pts:
        if not isinstance(p, dict):
            continue
        if not isinstance(p.get('idea'), str) or not 4 <= len(p['idea'].strip()) <= 200:
            bad.append('idea')
        acc, rej = p.get('accept'), p.get('reject', [])
        if not isinstance(acc, list) or not 1 <= len(acc) <= 8 or not all(isinstance(a, str) and 1 <= len(a.strip()) <= 200 for a in acc):
            bad.append('accept')
        if not isinstance(rej, list) or len(rej) > 8 or not all(isinstance(a, str) and 1 <= len(a.strip()) <= 200 for a in rej):
            bad.append('reject')
    ks = key_sentences(q['key'])
    for c in lines:
        if not isinstance(c, str) or not 4 <= len(c.strip()) <= 80:
            bad.append('child line length')
        elif squash(c) == squash(q['key']) or any(k in squash(c) for k in ks):
            bad.append('child line copies the key')
        elif '!' in c or '！' in c:
            bad.append('exclamation')
    return sorted(set(bad))


def fp(q, rec):
    """What a checker's verdict is tied to: the key, the question and the rubric text."""
    body = json.dumps([q['key'], q['question'], rec.get('points'), rec.get('child_lines')], ensure_ascii=False, sort_keys=True)
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def written(lang):
    """Latest writer output per id: out_N first, then out_fix* in name order."""
    d = WORK / lang
    recs = {}
    for f in sorted(d.glob('out_*.jsonl'), key=lambda p: (p.name.startswith('out_fix'), p.name)):
        for x in jl(f):
            recs[x['id']] = x
    return recs


def verdicts(lang, qs, recs):
    """id -> verdict, counted only when the checker saw the exact text now on file (newest pack wins)."""
    d = WORK / lang
    out = {}
    for cp in sorted(d.glob('cpack_*.jsonl')):
        seen = {x['id']: x['fp'] for x in jl(cp)}
        for v in jl(cp.with_name(cp.name.replace('cpack_', 'check_'))):
            i = v.get('id')
            if i in seen and i in recs and i in qs and seen[i] == fp(qs[i], recs[i]):
                out[i] = v
    return out


def cmd_pack(a):
    qs = questions(a.lang)
    if a.limit:
        qs = qs[:a.limit]
    d = WORK / a.lang
    if list(d.glob('pack_*.jsonl')) and not a.force:
        sys.exit(f'packs already in {d}; pass --force to rewrite them')
    by = collections.defaultdict(list)
    for q in qs:
        by[q['paper']].append(q)
    packs, cur = [], []
    for paper in sorted(by):  # a paper's questions stay in one pack (they share passages)
        if cur and len(cur) + len(by[paper]) > a.per:
            packs.append(cur); cur = []
        cur += by[paper]
    if cur:
        packs.append(cur)
    for n, p in enumerate(packs, 1):
        write_jsonl(d / f'pack_{n}.jsonl', p)
    g = sum(garbled(q['passage_text']) for q in qs)
    print(f'{len(qs)} questions in {len(packs)} packs -> {d}; passage text garbled for {g} (writers read the page images)')


def cmd_lint(a):
    qs = {q['id']: q for q in questions(a.lang)}
    recs = written(a.lang)
    c = collections.Counter()
    for i, r in recs.items():
        if i not in qs:
            c['unknown id'] += 1
            continue
        for b in lint(qs[i], r) or ['clean']:
            c[b] += 1
        if r.get('doubt'):
            c['doubt'] += 1
    print(f'{len(recs)} written of {len(qs)}:', dict(c.most_common()))


def cmd_checkpack(a):
    qs = {q['id']: q for q in questions(a.lang)}
    recs = written(a.lang)
    have = verdicts(a.lang, qs, recs)
    todo = [dict(qs[i], rubric={k: r[k] for k in ('points', 'child_lines')}, fp=fp(qs[i], r)) for i, r in recs.items()
            if i in qs and not lint(qs[i], r) and not r.get('doubt') and i not in have]
    d = WORK / a.lang
    rnd = 1 + max([int(m.group(1)) for p in d.glob('cpack_r*_*.jsonl') if (m := re.match(r'cpack_r(\d+)_', p.name))] or [0])
    for n in range(0, len(todo), a.per):
        write_jsonl(d / f'cpack_r{rnd}_{n // a.per + 1}.jsonl', todo[n:n + a.per])
    print(f'{len(todo)} rubrics to check in round {rnd}')


def cmd_apply(a):
    qs = {q['id']: q for q in questions(a.lang)}
    recs = written(a.lang)
    vs = verdicts(a.lang, qs, recs)
    old = {x['qid']: x for x in jl(WORK / a.lang / 'rubrics.jsonl')}
    out, doubts, c = [], [], collections.Counter()
    for i, r in recs.items():
        q = qs.get(i)
        if not q:
            continue
        v = vs.get(i)
        if r.get('doubt') or (v and v.get('doubt')):
            doubts.append({'id': i, 'src': q['src'], 'key': q['key'], 'doubt': r.get('doubt') or v.get('doubt')})
            c['doubt'] += 1
        elif lint(q, r):
            c['lint'] += 1
        elif not v:
            c['unchecked'] += 1
        elif v.get('ok') is not True:
            c['failed check'] += 1
        else:
            prev = old.get(i)
            same = prev and prev['points'] == r['points'] and prev['child_lines'] == r['child_lines'] and prev['key_text'] == q['key']
            out.append({'qid': i, 'src': q['src'], 'key_text': q['key'], 'points': r['points'], 'child_lines': r['child_lines'],
                        'marks': q['marks'], 'version': prev['version'] if same else (prev['version'] + 1 if prev else 1),
                        'approved': bool(same and prev.get('approved')), 'garbled': garbled(q['passage_text'])})
            c['ready'] += 1
    write_jsonl(WORK / a.lang / 'rubrics.jsonl', out)
    write_jsonl(WORK / a.lang / 'doubts.jsonl', doubts)
    print(dict(c), f'-> {WORK / a.lang / "rubrics.jsonl"} (approved stays false until `approve`)')


def cmd_approve(a):
    ids = {l.split()[0] for l in open(a.file) if l.strip() and not l.startswith('#')}
    p = WORK / a.lang / 'rubrics.jsonl'
    rs = jl(p)
    c = collections.Counter()
    for r in rs:
        if r['qid'] in ids:
            if r['garbled']:
                c['refused: passage text garbled'] += 1
            else:
                r['approved'] = True
                c['approved'] += 1
    write_jsonl(p, rs)
    print(dict(c), f'of {len(ids)} listed')


def selftest():
    q = {'key': '因为他的小狗走丢了，所以他很伤心。他到处寻找小狗。', 'marks': 2, 'question': '小明为什么哭了？', 'passage_text': ''}
    good = {'points': [{'id': 'p1', 'idea': '小狗走丢了', 'accept': ['狗不见了'], 'reject': ['狗死了']},
                       {'id': 'p2', 'idea': '他很伤心', 'accept': ['难过']}],
            'child_lines': ['说出小狗不见了', '说出他的心情']}
    assert lint(q, good) == [], lint(q, good)
    assert 'points != marks' in lint(dict(q, marks=3), good)
    copy = dict(good, child_lines=['因为他的小狗走丢了，所以他很伤心', '说出他的心情'])
    assert 'child line copies the key' in lint(q, copy), lint(q, copy)
    assert 'idea' in lint(q, dict(good, points=[dict(good['points'][0], idea=''), good['points'][1]]))
    assert 'point ids' in lint(q, dict(good, points=[good['points'][1], good['points'][0]]))
    assert 'lines != points' in lint(q, dict(good, child_lines=['说出小狗不见了']))
    assert fp(q, good) != fp(q, copy) and fp(q, good) == fp(dict(q), json.loads(json.dumps(good)))
    clean = '小明放学回家，发现他心爱的小狗不见了。' * 6
    assert not garbled(clean)
    assert garbled('根据 短文 的 内 容 ARR: 足球 场 上 BRE ARE ERASE Q18 ' * 3) and garbled('') and garbled('太短了')
    print('selftest ok')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest='cmd', required=True)
    for name in ('pack', 'lint', 'checkpack', 'apply', 'approve'):
        s = sp.add_parser(name)
        s.add_argument('lang', choices=sorted(LANGS))
        if name == 'approve':
            s.add_argument('file')
        if name in ('pack', 'checkpack'):
            s.add_argument('--per', type=int, default=12)
        if name == 'pack':
            s.add_argument('--limit', type=int, default=0)
            s.add_argument('--force', action='store_true')
    sp.add_parser('selftest')
    a = ap.parse_args()
    if a.cmd == 'selftest':
        return selftest()
    {'pack': cmd_pack, 'lint': cmd_lint, 'checkpack': cmd_checkpack, 'apply': cmd_apply, 'approve': cmd_approve}[a.cmd](a)


if __name__ == '__main__':
    main()
