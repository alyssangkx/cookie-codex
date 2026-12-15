#!/usr/bin/env python3
"""Rubrics and checklist lines for open-ended past-paper questions (build step 2 of docs/open-ended-design.md, ADR 0014).
One agent writes a rubric from the school key (and the passage pages), a SEPARATE agent checks it; this script packs,
lints, ties verdicts to the exact text checked, and applies. Nothing here uploads; nothing is approved without a person.

  oe_rubrics.py pack LANG [--per N] [--limit N] [--years Y1-Y2]  writer packs -> WORK/LANG/pack_N.jsonl (writers fill out_N.jsonl)
  oe_rubrics.py lint LANG                         the rule checks, counted by reason
  oe_rubrics.py checkpack LANG                    lint-clean rubrics without a verdict that still holds -> cpack_rR_N.jsonl
                                                  (checkers fill check_rR_N.jsonl)
  oe_rubrics.py apply LANG                        lint-clean + checker-passed + no doubt -> WORK/LANG/rubrics.jsonl
                                                  (approved false); doubts -> WORK/LANG/doubts.jsonl
  oe_rubrics.py approve LANG FILE                 a PERSON's list of ids (one per line, after reading each passage) ->
                                                  approved true, except a question whose passage text is garbled
  oe_rubrics.py sheet LANG                        WORK/LANG/review.html: a private local page (exam pages, question, school
                                                  answer, points, checklist) with a tick per question and a button that
                                                  copies the ticked ids for `approve`. Never publish it (past-paper content).
  oe_rubrics.py selftest

LANG is zh (Chinese 阅读理解二; English Comprehension OE comes later). WORK is /data/alvin/tmp/cookie-codex/oerub (private:
past-paper keys and passages never go in the repository).

WRITER OUTPUT: out_N.jsonl beside pack_N.jsonl, one object per question:
  {"id", "marks": <the marks printed on the page for this question>,
   "points": [{"id": "p1", "marks": <1-4>, "idea": "<one idea, in the passage's terms>", "accept": ["<phrasings that earn
               it>"], "reject": ["<near misses that do not>"]}, ...],
   "child_lines": ["<one checklist line per point, for a 12-year-old, in the question's language>", ...],
   "note": "<anything the checker should look at, e.g. a mark split the page does not print>",
   "doubt": "<only when the question or key is unreadable, cut off, not a question, or looks wrong; or the passage is
             on none of the pages>"}
  The points' marks add up to the printed marks (a one-word 2-mark answer is ONE point worth 2: all or nothing; PSLE
  Chinese 4-mark answers are usually two 2-mark points). One child line per point; it names the idea, never copies the
  key's sentence. The printed marks win over the stored ones (the extraction misread some); the checker confirms them.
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
    # OCRia markup is not debris: page headers and footers (school names, "TERM REVIEW") with their content, answer-grid
    # boxes "[ ]", other tags (<u>) and Markdown
    text = re.sub(r'```[a-z]*\n?', '', text or '')  # OCRia wraps a page in ```markdown fences
    text = re.sub(r'<page_(header|footer)>.*?</page_\1>', '', text, flags=re.S)
    text = re.sub(r'\[\s*\]|<[^>]{0,40}>|[`*_#|]', '', text)
    t = re.sub(r'\s+', '', text)
    if len(t) < 80:
        return True
    cjk = len(CJK.findall(t)) + len(re.findall(r'[\u3000-\u303f\uff00-\uffef“”‘’—…·]', t))  # Chinese punctuation counts
    junk = len(re.findall(r'(?<![A-Za-z])[A-Z]{2,}(?![a-z])', text))
    return cjk / len(t) < 0.75 or junk * 100 / len(t) > 0.5


OCRIA = ROOT / 'ocria' / 'oe_passages'  # queue 58 (29 Nov 2026): OCRia-1's read of every page, far cleaner than the old OCR


def ocria_pages():
    """(subject, year, page) -> OCRia-1 text, when the server's read has been fetched."""
    out = {}
    for f in sorted(OCRIA.glob('out-*.jsonl')):
        for x in jl(f):
            out[(x['subject'], str(x['year']), int(x['page']))] = x['text']
    return out


def questions(lang):
    subj, section = LANGS[lang]
    oc = ocria_pages()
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
            # every 阅读理解二 passage page of the paper goes along: a passage can sit on pages before its questions, and a
            # question page can overlap the OTHER passage (pilot, 29 Nov 2026: the right passage was then left out)
            extra = {n for p in passages if p['paper'] == r['paper'] for n in p.get('pages') or []}
            if pages:  # and the page before the first question page (the passage records miss some passages)
                extra.add(min(pages) - 1)
            year = Path(f).parent.name
            out.append({'id': pp_id(r['id']), 'src': r['id'], 'paper': r['paper'], 'year': int(year), 'qno': r.get('qno'), 'marks': r['marks'],
                        'question': r['text'], 'key': r['answer'].strip(),
                        'pages': sorted({str(PAPERS / subj / year / 'pages' / f'p{n:04d}.jpg')
                                         for n in sorted(pages | extra | {n for p in ps for n in p.get('pages') or []})
                                         if (PAPERS / subj / year / 'pages' / f'p{n:04d}.jpg').exists()}),
                        'passage_text': '\n'.join(p['text'] for p in ps)})
            # the marker's passage text comes only from the matched passage records' pages (the wider page set is for the
            # writer's eyes and may hold the other passage or the previous section); the OCRia read replaces the old text
            # when every one of those pages was read. No matched passage: no text, so it can never be approved.
            ppages = sorted({n for p in ps for n in p.get('pages') or []})
            pt = [oc.get((subj, year, n)) for n in ppages]
            if ppages and all(x is not None for x in pt):
                out[-1]['passage_text'] = '\n'.join(x for x in pt if x)
            out[-1]['passage_found'] = bool(ps)
    return out


def key_sentences(key):
    return [s for s in (squash(x) for x in re.split(r'[。！？!?；;\n]', key)) if len(s) >= 8]


def marks_of(q, rec):
    """The writer's printed marks when given (the stored ones are sometimes misread), else the stored ones."""
    m = rec.get('marks')
    return m if isinstance(m, int) and not isinstance(m, bool) and 1 <= m <= 12 else q['marks']


# instruction words, or a mark count after 得/给/足/多 ("得1分", "不足2分"); a bare score is an answer ("他考了85分")
MARKING_NOTE = re.compile(r'给分|扣分|酌情|只得|部分分|[给得]半分|[得给足多]\s*\d+\s*分(?![钟给开])')


def warn(q, rec):
    """Reasons a checker should look harder (never a failure): a single point worth 3+ marks usually bundles several of
    the key's ideas into all-or-nothing (the commonest checker fault, 1 Dec 2026)."""
    return ['one point of 3+ marks'] if any(isinstance(p, dict) and isinstance(p.get('marks'), int) and p['marks'] >= 3
                                           for p in rec.get('points') or []) else []


def copies_key(line, key, question='', n=6):
    """True when an n-character run of the line (no spaces or punctuation) is in the key but not in the question: a
    fragment of the key's wording gives the answer away even when no whole sentence is copied; words the question itself
    uses ("参加这个比赛", "赞同老父亲的决定") give nothing away."""
    a, b, qq = squash(line), squash(key), squash(question)
    return any(a[i:i + n] in b and a[i:i + n] not in qq for i in range(len(a) - n + 1))


def seen_question(q, rec):
    """The real question the writer read on the page (when the stored one is wrong), trusted as question wording only
    when it does not itself carry the key's wording: a writer cannot switch the copy rule off by pasting the key there."""
    s = str(rec.get('question_seen') or '')
    return '' if not s or copies_key(s, q['key'], q['question']) or any(k in squash(s) for k in key_sentences(q['key'])) else s


def lint(q, rec):
    """Reasons a rubric fails the rules ([] = clean)."""
    bad = []
    pts, lines = rec.get('points'), rec.get('child_lines')
    if not isinstance(pts, list) or not isinstance(lines, list) or not pts:
        return ['shape']
    pm = [p.get('marks') if isinstance(p, dict) else None for p in pts]
    if not all(isinstance(m, int) and not isinstance(m, bool) and 1 <= m <= 4 for m in pm):
        bad.append('point marks')
    elif sum(pm) != marks_of(q, rec):
        bad.append('point marks != marks')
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
        elif any(MARKING_NOTE.search(a) for a in rej):  # checkers, 1 Dec 2026: a reject line is an answer, never an instruction
            bad.append('marking note in reject')
    # one phrasing may earn one point only (round-2 checker, 1 Dec 2026: two points accepted the same sentence)
    acc_sets = [{squash(a) for a in p.get('accept') or [] if isinstance(a, str)} for p in pts if isinstance(p, dict)]
    if any(acc_sets[i] & acc_sets[j] for i in range(len(acc_sets)) for j in range(i + 1, len(acc_sets))):
        bad.append('same accept line in two points')
    ks = key_sentences(q['key'])
    for c in lines:
        if not isinstance(c, str) or not 4 <= len(c.strip()) <= 80:
            bad.append('child line length')
        elif squash(c) == squash(q['key']) or any(k in squash(c) for k in ks) or copies_key(c, q['key'], q['question'] + ' ' + seen_question(q, rec)):
            bad.append('child line copies the key')
        elif '!' in c or '！' in c:
            bad.append('exclamation')
    return sorted(set(bad))


def fp(q, rec):
    """What a checker's verdict is tied to: the key, the question and the rubric text."""
    body = json.dumps([q['key'], q['question'], marks_of(q, rec), rec.get('points'), rec.get('child_lines'),
                       str(rec.get('question_seen') or '')], ensure_ascii=False,
                      sort_keys=True)
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def natural(name):
    """Sort key that puts round or fix 10 after 2 (plain string order does not)."""
    return [int(x) if x.isdigit() else x for x in re.split(r'(\d+)', name)]


def written(lang):
    """Latest writer output per id: out_N first, then out_fix* in natural name order."""
    d = WORK / lang
    recs = {}
    for f in sorted(d.glob('out_*.jsonl'), key=lambda p: (p.name.startswith('out_fix'), natural(p.name))):
        for x in jl(f):
            recs[x['id']] = x
    return recs


def verdicts(lang, qs, recs):
    """id -> verdict, counted only when the checker saw the exact text now on file (newest pack wins)."""
    d = WORK / lang
    out = {}
    for cp in sorted(d.glob('cpack_*.jsonl'), key=lambda p: natural(p.name)):
        seen = {x['id']: x['fp'] for x in jl(cp)}
        m = re.match(r'cpack_r(\d+)_', cp.name)
        paged = bool(m) and int(m.group(1)) >= 2  # from round 2 (1 Dec 2026) a verdict must name the page it was read on
        for v in jl(cp.with_name(cp.name.replace('cpack_', 'check_'))):
            i = v.get('id')
            if i in seen and i in recs and i in qs and seen[i] == fp(qs[i], recs[i]):
                if paged and not re.match(r'\s*p\d{4}', str(v.get('reason') or '')):
                    out.pop(i, None)  # a newer check without its page: unverified, never the older verdict
                    continue
                out[i] = v
    return out


def cmd_pack(a):
    qs = questions(a.lang)
    if a.years:  # e.g. 2024-2026 (owner, 1 Dec 2026: the recent papers first)
        m = re.fullmatch(r'(\d{4})(?:-(\d{4}))?', a.years)
        if not m:
            sys.exit('--years takes YYYY or YYYY-YYYY')
        lo, hi = int(m.group(1)), int(m.group(2) or m.group(1))
        qs = [q for q in qs if lo <= q['year'] <= hi]
    if a.limit:
        qs = qs[:a.limit]
    d = WORK / a.lang
    if list(d.glob('pack_*.jsonl')) and not a.force:
        sys.exit(f'packs already in {d}; pass --force to rewrite them')
    if list(d.glob('out_*.jsonl')) or list(d.glob('cpack_*.jsonl')):  # renumbered packs would let writers overwrite them
        sys.exit(f'writer or checker output is in {d}; move it to a sub-folder before repacking')
    for p in d.glob('pack_*.jsonl'):  # --force: no stale pack from an earlier, larger run is left for a writer
        p.unlink()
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
        for b in warn(qs[i], r):
            c['WARN ' + b] += 1
        if r.get('doubt'):
            c['doubt'] += 1
    print(f'{len(recs)} written of {len(qs)}:', dict(c.most_common()))


def cmd_checkpack(a):
    qs = {q['id']: q for q in questions(a.lang)}
    recs = written(a.lang)
    have = verdicts(a.lang, qs, recs)
    todo = [dict(qs[i], marks=marks_of(qs[i], r), stored_marks=qs[i]['marks'], rubric={k: r[k] for k in ('points', 'child_lines')},
                 fp=fp(qs[i], r)) for i, r in recs.items()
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
                        'marks': marks_of(q, r), 'version': prev['version'] if same else (prev['version'] + 1 if prev else 1),
                        'approved': bool(same and prev.get('approved')), 'garbled': garbled(q['passage_text']),
                        'passage_found': q['passage_found']})
            c['ready'] += 1
    # versions only go up and nothing is forgotten: a rubric not ready now is carried forward, unapproved
    done = {x['qid'] for x in out}
    for i, prev in old.items():
        if i not in done:
            out.append(dict(prev, approved=False))
            c['carried (not ready now, unapproved)'] += 1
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
            if r['garbled'] or not r.get('passage_found', False):
                c['refused: passage text garbled or not found'] += 1
            else:
                r['approved'] = True
                c['approved'] += 1
    write_jsonl(p, rs)
    print(dict(c), f'of {len(ids)} listed')


def cmd_sheet(a):
    import html
    qs = {q['id']: q for q in questions(a.lang)}
    recs = written(a.lang)
    rs = [r for r in jl(WORK / a.lang / 'rubrics.jsonl') if r.get('passage_found') and not r.get('garbled')]
    e = html.escape
    parts = []
    for r in rs:
        q = qs.get(r['qid'])
        if not q:
            continue
        stem = seen_question(q, recs.get(r['qid'], {})) or q['question']
        pts = ''.join(f"<li>{e(p['id'])} ({p['marks']}): {e(p['idea'])}<br><small>accept: {e(' | '.join(p.get('accept') or []))}"
                      f"<br>reject: {e(' | '.join(p.get('reject') or []))}</small></li>" for p in r['points'])
        lines = ''.join(f'<li>{e(x)}</li>' for x in r['child_lines'])
        imgs = ''.join(f'<img loading="lazy" src="file://{e(pg)}" alt="page">' for pg in q['pages'])
        parts.append(f'<section id="{e(r["qid"])}"><h2><label><input type="checkbox" value="{e(r["qid"])}"> {e(q["src"])} · '
                     f'{r["marks"]} marks{" · approved" if r.get("approved") else ""}</label></h2><details><summary>Exam pages</summary>{imgs}</details>'
                     f'<p class="q">{e(stem)}</p><p><b>School answer:</b> {e(r["key_text"])}</p><ol>{pts}</ol>'
                     f'<p><b>Checklist the child sees:</b></p><ul>{lines}</ul></section>')
    page = ('<!doctype html><meta charset="utf-8"><title>Rubric review</title><style>body{font:16px/1.6 sans-serif;max-width:900px;'
            'margin:1rem auto;padding:0 1rem}section{border-top:2px solid #ccc;padding:.6rem 0}img{max-width:100%;display:block;'
            'margin:.4rem 0;border:1px solid #ddd}.q{font-size:1.15rem}#bar{position:sticky;top:0;background:#fff;padding:.5rem 0}'
            'small{color:#555}</style><div id="bar"><b>Read each passage, tick the rubrics you approve.</b> '
            '<button id="copy">Copy ticked ids</button> <span id="n"></span></div>' + ''.join(parts) +
            '<script>const b=document.getElementById("copy"),n=document.getElementById("n");'
            'const ids=()=>[...document.querySelectorAll("input:checked")].map(x=>x.value);'
            'document.addEventListener("change",()=>n.textContent=ids().length+" ticked");'
            'b.onclick=()=>navigator.clipboard.writeText(ids().join("\\n")).then(()=>n.textContent="copied "+ids().length);</script>')
    out = WORK / a.lang / 'review.html'
    out.write_text(page)
    print(f'{len(parts)} rubrics -> {out} (private: open it in your own browser; paste the copied ids into a file for `approve`)')


def selftest():
    q = {'key': '因为他的小狗走丢了，所以他很伤心。他到处寻找小狗。', 'marks': 2, 'question': '小明为什么哭了？', 'passage_text': ''}
    good = {'points': [{'id': 'p1', 'marks': 1, 'idea': '小狗走丢了', 'accept': ['狗不见了'], 'reject': ['狗死了']},
                       {'id': 'p2', 'marks': 1, 'idea': '他很伤心', 'accept': ['难过']}],
            'child_lines': ['说出小狗不见了', '说出他的心情']}
    assert lint(q, good) == [], lint(q, good)
    assert 'point marks != marks' in lint(dict(q, marks=3), good)
    assert lint(dict(q, marks=3), dict(good, marks=2)) == [] and marks_of(dict(q, marks=3), dict(good, marks=2)) == 2
    one = {'points': [{'id': 'p1', 'marks': 2, 'idea': '写出"慈祥"', 'accept': ['慈祥']}], 'child_lines': ['写出描写奶奶的一个词语']}
    assert lint(q, one) == [], lint(q, one)  # a one-word 2-mark answer: one point worth 2
    assert 'point marks' in lint(q, dict(one, points=[dict(one['points'][0], marks=0)]))
    copy = dict(good, child_lines=['因为他的小狗走丢了，所以他很伤心', '说出他的心情'])
    assert 'child line copies the key' in lint(q, copy), lint(q, copy)
    frag = dict(good, child_lines=['他的小狗走丢了', '说出他的心情'])
    assert 'child line copies the key' in lint(q, frag), lint(q, frag)
    sneak = dict(frag, question_seen=q['key'])
    assert 'child line copies the key' in lint(q, sneak), 'question_seen must not switch the copy rule off'
    assert fp(q, frag) != fp(q, sneak)
    assert not garbled('```markdown\n' + '今天早上在上课时，洁欣发现她心爱的原子笔不见了。' * 4 + '\n```')
    echo = dict(q, question='小明的小狗走丢了以后，他有什么感受？')
    assert not copies_key('说出小明的小狗走丢了以后的感受', echo['key'], echo['question'])  # words from the question are fine
    assert natural('cpack_r10_1.jsonl') > natural('cpack_r2_1.jsonl') and natural('out_fix10') > natural('out_fix2')
    assert 'idea' in lint(q, dict(good, points=[dict(good['points'][0], idea=''), good['points'][1]]))
    note = dict(good, points=[dict(good['points'][0], reject=['只写狗不见了，可酌情给分']), good['points'][1]])
    assert 'marking note in reject' in lint(q, note), lint(q, note)
    assert warn(q, {'points': [{'id': 'p1', 'marks': 3}]}) and not warn(q, good)
    assert not MARKING_NOTE.search('他考了85分') and MARKING_NOTE.search('只写一半（不足2分）')
    assert not MARKING_NOTE.search('他把饼一半分给了妹妹') and not MARKING_NOTE.search('多2分钟') and MARKING_NOTE.search('得10分')
    twice = dict(good, points=[good['points'][0], dict(good['points'][1], accept=['狗不见了'])])
    assert 'same accept line in two points' in lint(q, twice), lint(q, twice)
    assert 'point ids' in lint(q, dict(good, points=[good['points'][1], good['points'][0]]))
    assert 'lines != points' in lint(q, dict(good, child_lines=['说出小狗不见了']))
    assert fp(q, good) != fp(q, copy) and fp(q, good) == fp(dict(q), json.loads(json.dumps(good)))
    clean = '小明放学回家，发现他心爱的小狗不见了。' * 6
    assert not garbled(clean)
    assert garbled('根据 短文 的 内 容 ARR: 足球 场 上 BRE ARE ERASE Q18 ' * 3) and garbled('') and garbled('太短了')
    assert not garbled('<page_footer>CL TERM REVIEW 2025</page_footer>[ ][ ][ ][ ]' * 20 + '今天早上在上课时，洁欣发现她心爱的原子笔不见了。' * 4)
    assert not garbled('<page_header>B组（Q34—Q40）</page_header>\n今天早上在上课时，当洁欣打开文具盒想拿笔抄笔记时，<u>发现</u>她心爱的原子笔不见了。' * 3)
    import tempfile, shutil
    global WORK
    old, WORK = WORK, Path(tempfile.mkdtemp(prefix='oerub-selftest-', dir='/data/alvin/tmp/cookie-codex'))
    try:
        d = WORK / 'zh'; d.mkdir(parents=True)
        q1 = dict(q, id='pp-0000000001', src='x', paper='x', marks=2, pages=[], passage_found=True)
        f1 = fp(q1, good)
        write_jsonl(d / 'cpack_r1_1.jsonl', [{'id': q1['id'], 'fp': f1}]); write_jsonl(d / 'check_r1_1.jsonl', [{'id': q1['id'], 'ok': True}])
        write_jsonl(d / 'cpack_r2_1.jsonl', [{'id': q1['id'], 'fp': f1}]); write_jsonl(d / 'check_r2_1.jsonl', [{'id': q1['id'], 'ok': False, 'reason': 'no page'}])
        assert q1['id'] not in verdicts('zh', {q1['id']: q1}, {q1['id']: good}), 'an unpaged newer verdict must not leave the old pass'
    finally:
        shutil.rmtree(WORK); WORK = old
    print('selftest ok')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest='cmd', required=True)
    for name in ('pack', 'lint', 'checkpack', 'apply', 'approve', 'sheet'):
        s = sp.add_parser(name)
        s.add_argument('lang', choices=sorted(LANGS))
        if name == 'approve':
            s.add_argument('file')
        if name in ('pack', 'checkpack'):
            s.add_argument('--per', type=int, default=12)
        if name == 'pack':
            s.add_argument('--limit', type=int, default=0)
            s.add_argument('--years', default='', help='YYYY or YYYY-YYYY')
            s.add_argument('--force', action='store_true')
    sp.add_parser('selftest')
    a = ap.parse_args()
    if a.cmd == 'selftest':
        return selftest()
    {'pack': cmd_pack, 'lint': cmd_lint, 'checkpack': cmd_checkpack, 'apply': cmd_apply, 'approve': cmd_approve, 'sheet': cmd_sheet}[a.cmd](a)


if __name__ == '__main__':
    main()
