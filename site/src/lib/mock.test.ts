import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  loadBlueprint, coveredMarks, allMarks, sectionMarks, availableSections, missingSections, blueprintVersion, mockMinutes,
  draftSections, draftMarks, sectionsMatch, mockOk, mockUnits, unitIndex, scoreMock, mockBand, bandText, cleanMock, isMockSubject, mockOpen,
  type Blueprint, type Status,
} from './mock.ts';
import { pickMock, type MockPoolItem } from './pick.ts';
import { newClock, draftOk, saveDraft, loadDraft, draftCurrent, clearDraft, type PaperDraft } from './paper.ts';
import { fresh, answer, finishQuiz, LEFT_BLANK } from './store.ts';
import { alBand, quizCrumbs, type Economy } from './crumbs.ts';
import { cleanSave } from './cleansave.ts';

const DAY = 86_400_000, MIN = 60_000, T = 1_790_000_000_000;
const EN = loadBlueprint('english'), ZH = loadBlueprint('chinese');

function memStore() {
  const data: Record<string, string> = {};
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => (k in data ? data[k] : null), setItem: (k: string, v: string) => { data[k] = String(v); }, removeItem: (k: string) => { delete data[k]; } },
  });
  return data;
}

// a seeded random, so a draw is repeatable in a test
const seeded = (seed: number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

// ------------------------------------------------------------------ step 1: blueprint and marks

test('blueprint: the sums are the paper totals; covered marks are 60 (English) and 58 (Chinese)', () => {
  for (const bp of [EN, ZH]) assert.equal(allMarks(bp), bp.totalMarks, bp.subject);
  assert.equal(EN.totalMarks, 90);
  assert.equal(ZH.totalMarks, 90);
  assert.equal(coveredMarks(EN), 60);
  assert.equal(coveredMarks(ZH), 58);
  assert.equal(coveredMarks(EN), EN.startingMarks);
  assert.equal(coveredMarks(ZH), ZH.startingMarks);
  assert.deepEqual(missingSections(EN).map((s) => s.id), ['eng-m-editing', 'eng-m-comp-oe']);
  assert.deepEqual(missingSections(ZH).map((s) => s.id), ['chi-m-yuedu2']);
  assert.equal(sectionMarks(ZH.sections.at(-1)!), 32); // no marks per question: the stated total
});

test('blueprint: every sub-topic of an available section is in the syllabus JSON', () => {
  for (const bp of [EN, ZH]) {
    const syl = JSON.parse(readFileSync(new URL(`../data/syllabus/${bp.subject}.json`, import.meta.url), 'utf8'));
    const ids = new Set<string>();
    const walk = (o: unknown) => {
      if (Array.isArray(o)) o.forEach(walk);
      else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) (k === 'subtopics' || k === 'subTopics') ? (v as { id: string }[]).forEach((s) => ids.add(s.id)) : walk(v);
    };
    walk(syl);
    for (const s of availableSections(bp)) for (const t of s.subTopics) assert.ok(ids.has(t), `${s.id}: ${t} missing from the syllabus`);
  }
});

test('blueprint: a set section states the blanks per set; ids are unique; the isMockSubject guard', () => {
  for (const bp of [EN, ZH]) {
    assert.equal(new Set(bp.sections.map((s) => s.id)).size, bp.sections.length);
    for (const s of bp.sections.filter((x) => x.wholeSets && x.available)) assert.ok((s.blanksPerSet ?? 0) > 0, s.id);
  }
  assert.equal(isMockSubject('english'), true);
  assert.equal(isMockSubject('math'), false);
});

test('clock: the minutes scale with the marks covered', () => {
  assert.equal(mockMinutes(EN, 60), 74); // 110 x 60/90 = 73.3
  assert.equal(mockMinutes(EN, 90), 110);
  assert.equal(mockMinutes(ZH, 58), 65); // 100 x 58/90 = 64.4
  assert.equal(mockMinutes(EN, 60, 1.5), 110); // extra time
  assert.ok(mockMinutes(EN, 30) < mockMinutes(EN, 60));
});

test('blueprint version changes when the shape changes', () => {
  const a = blueprintVersion(EN);
  assert.equal(a, blueprintVersion(structuredClone(EN)));
  const b = structuredClone(EN);
  b.sections[0].questions = 11;
  assert.notEqual(a, blueprintVersion(b));
  assert.notEqual(blueprintVersion(EN), blueprintVersion(ZH));
});

// ------------------------------------------------------------------ step 2: pickMock

const rows = (sub: string, n: number, set?: { group: string; size: number }): MockPoolItem[] =>
  set ? Array.from({ length: set.size }, (_, k) => ({ id: `${sub}-${set.group}-${k + 1}`, group: set.group, seq: k + 1 }))
    : Array.from({ length: n }, (_, k) => ({ id: `${sub}-${k}` }));
const enPools = (): Record<string, MockPoolItem[]> => ({
  'eng-grammar-mcq': rows('g', 40),
  'eng-vocab-mcq': rows('v', 20),
  'eng-vocab-cloze': [...rows('vc', 0, { group: 'vca', size: 5 }), ...rows('vc', 0, { group: 'vcb', size: 5 })],
  'eng-visual-text': [...rows('vt', 0, { group: 'vta', size: 5 })],
  'eng-grammar-cloze': [...rows('gc', 0, { group: 'gca', size: 10 }), ...rows('gc', 0, { group: 'gcb', size: 10 })],
  'eng-comp-cloze': rows('cc', 0, { group: 'cca', size: 15 }),
  'eng-synthesis': rows('sy', 12),
});

test('pickMock: sections in paper order, no duplicates, English 60 marks', () => {
  const out = pickMock(EN, enPools(), {}, T, seeded(1));
  assert.deepEqual(out.map((o) => o.sectionId), availableSections(EN).map((s) => s.id));
  const all = out.flatMap((o) => o.ids);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(out.map((o) => o.ids.length), [10, 5, 5, 5, 10, 15, 5]);
  const secs = draftSections(EN, out);
  assert.equal(draftMarks(secs), 60);
  assert.ok(sectionsMatch(secs, all));
});

test('pickMock: a passage set is never cut; singles never include a set member', () => {
  const pools = enPools();
  pools['eng-grammar-mcq'] = [...rows('g', 20), ...rows('g', 0, { group: 'gs', size: 4 })];
  for (let seed = 1; seed < 20; seed++) {
    const out = pickMock(EN, pools, {}, T, seeded(seed));
    const sec = (id: string) => out.find((o) => o.sectionId === id)!;
    assert.ok(!sec('eng-m-grammar').ids.some((id) => id.includes('-gs-')), 'a set member in a single section');
    const gc = sec('eng-m-grammar-cloze').ids;
    assert.equal(new Set(gc.map((id) => id.split('-')[1])).size, 1); // one set
    assert.equal(gc.length, 10);
    assert.deepEqual(gc, [...gc].sort((a, b) => Number(a.split('-').at(-1)) - Number(b.split('-').at(-1)))); // passage order
    assert.deepEqual(sec('eng-m-grammar-cloze').groups?.length, 1);
  }
});

test('pickMock: unseen before due retests before seen (singles)', () => {
  const pools = { ...enPools(), 'eng-grammar-mcq': rows('g', 16) };
  const seen: Record<string, { s: number; due: number }> = {};
  for (let k = 0; k < 4; k++) seen[`g-${k}`] = { s: 0, due: 0 };          // seen: answered right
  for (let k = 4; k < 8; k++) seen[`g-${k}`] = { s: 1, due: T - 1 };      // due retests
  // 8 unseen (8..15), 4 due, 4 seen: a section of 10 = all 8 unseen + 2 due, no seen
  const sec = pickMock(EN, pools, seen, T, seeded(3)).find((o) => o.sectionId === 'eng-m-grammar')!;
  assert.equal(sec.ids.length, 10);
  assert.equal(sec.ids.filter((id) => !seen[id]).length, 8);
  assert.equal(sec.ids.filter((id) => seen[id]?.s === 1).length, 2);
  assert.equal(sec.ids.filter((id) => seen[id]?.s === 0).length, 0);
  // a retest not due yet ranks with the seen ones
  seen['g-8'] = { s: 2, due: T + DAY };
  const sec2 = pickMock(EN, pools, seen, T, seeded(3)).find((o) => o.sectionId === 'eng-m-grammar')!;
  assert.ok(!sec2.ids.includes('g-8') && !sec2.ids.includes('g-0'));
  assert.equal(sec2.ids.filter((id) => seen[id]?.s === 1).length, 3); // 7 unseen + 3 of the 4 due
});

test('pickMock: a set that was never seen beats a seen one; a due set beats a seen one', () => {
  const seen = { 'gc-gca-1': { s: 0, due: 0 }, 'gc-gca-2': { s: 0, due: 0 } };
  for (let seed = 1; seed < 8; seed++) {
    const gc = pickMock(EN, enPools(), seen, T, seeded(seed)).find((o) => o.sectionId === 'eng-m-grammar-cloze')!;
    assert.ok(gc.ids.every((id) => id.startsWith('gc-gcb-')), 'unseen set b chosen');
  }
  const seen2 = { 'gc-gca-1': { s: 0, due: 0 }, 'gc-gcb-1': { s: 1, due: T - 5 } };
  for (let seed = 1; seed < 8; seed++) {
    const gc = pickMock(EN, enPools(), seen2, T, seeded(seed)).find((o) => o.sectionId === 'eng-m-grammar-cloze')!;
    assert.ok(gc.ids.every((id) => id.startsWith('gc-gcb-')), 'the set with a due retest comes before the seen one');
  }
});

test('pickMock: the set whose blank count is nearest wins among equals; an odd-sized set is last resort', () => {
  const pools = enPools();
  pools['eng-grammar-cloze'] = [...rows('gc', 0, { group: 'x8', size: 8 }), ...rows('gc', 0, { group: 'x10', size: 10 }), ...rows('gc', 0, { group: 'x12', size: 12 })];
  for (let seed = 1; seed < 8; seed++)
    assert.equal(pickMock(EN, pools, {}, T, seeded(seed)).find((o) => o.sectionId === 'eng-m-grammar-cloze')!.ids.length, 10);
  pools['eng-grammar-cloze'] = [...rows('gc', 0, { group: 'tiny', size: 1 }), ...rows('gc', 0, { group: 'x8', size: 8 })]; // 1 blank is under half of 10: skipped
  assert.equal(pickMock(EN, pools, {}, T, seeded(1)).find((o) => o.sectionId === 'eng-m-grammar-cloze')!.ids.length, 8);
  pools['eng-grammar-cloze'] = rows('gc', 0, { group: 'tiny', size: 1 }); // nothing else: the only set is used
  assert.equal(pickMock(EN, pools, {}, T, seeded(1)).find((o) => o.sectionId === 'eng-m-grammar-cloze')!.ids.length, 1);
});

test('pickMock: a short pool gives a shorter section and the marks follow; an empty pool drops the section', () => {
  const pools = { ...enPools(), 'eng-vocab-mcq': rows('v', 3), 'eng-synthesis': [] as MockPoolItem[], 'eng-grammar-cloze': rows('gc', 0, { group: 'x8', size: 8 }) };
  const out = pickMock(EN, pools, {}, T, seeded(2));
  const secs = draftSections(EN, out);
  assert.equal(secs.find((s) => s.id === 'eng-m-vocab')!.marks, 3);
  assert.equal(secs.find((s) => s.id === 'eng-m-grammar-cloze')!.marks, 8);
  assert.ok(!secs.some((s) => s.id === 'eng-m-synthesis'));
  assert.equal(draftMarks(secs), 10 + 3 + 5 + 5 + 8 + 15);
});

test('pickMock: Synthesis is 2 marks a question; Chinese 语文应用 spreads over its six sub-topics', () => {
  const syn = draftSections(EN, pickMock(EN, enPools(), {}, T, seeded(1))).find((s) => s.id === 'eng-m-synthesis')!;
  assert.equal(syn.marksEach, 2);
  assert.equal(syn.marks, 10);
  const zhPools: Record<string, MockPoolItem[]> = {};
  const yy = ZH.sections[0].subTopics;
  assert.equal(yy.length, 6);
  for (const t of yy) zhPools[t] = rows(t, 12);
  zhPools['chi-cloze-mcq'] = rows('cz', 0, { group: 'cza', size: 5 });
  zhPools['chi-yuedu-mcq-text'] = rows('y1', 0, { group: 'y1a', size: 5 });
  zhPools['chi-dialogue-mcq'] = rows('dl', 0, { group: 'dla', size: 4 });
  for (let seed = 1; seed < 10; seed++) {
    const out = pickMock(ZH, zhPools, {}, T, seeded(seed));
    assert.deepEqual(out.map((o) => o.ids.length), [15, 5, 5, 4]);
    const per = yy.map((t) => out[0].ids.filter((id) => id.startsWith(`${t}-`)).length).sort();
    assert.deepEqual(per, [2, 2, 2, 3, 3, 3]);
    assert.equal(draftMarks(draftSections(ZH, out)), 58);
  }
});

// ------------------------------------------------------------------ navigation units

test('mockUnits: a set is one screen; singles are one each; two sets side by side stay apart', () => {
  const g: Record<string, string | undefined> = { a: undefined, b: undefined, c1: 'c', c2: 'c', c3: 'c', d1: 'd', d2: 'd', e: undefined };
  const ids = Object.keys(g);
  const u = mockUnits(ids, (id) => g[id]);
  assert.deepEqual(u, [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 5 }, { from: 5, to: 7 }, { from: 7, to: 8 }]);
  assert.equal(unitIndex(u, 3), 2);
  assert.equal(unitIndex(u, 7), 4);
  assert.deepEqual(mockUnits([], () => null), []);
});

test('mockOk allows sets (8 options) and typed items that a WA/SA paper drops', () => {
  assert.equal(mockOk({ options: [1, 2, 3, 4] }), true);
  assert.equal(mockOk({ options: Array(8).fill('x') }), true);
  assert.equal(mockOk({ options: [], typed: { accept: ['a'], scaffold: null } }), true);
  assert.equal(mockOk({ options: [1, 2] }), false);
});

// ------------------------------------------------------------------ draft v2

const mockDraft = (o: Partial<PaperDraft> = {}): PaperDraft => {
  const ids = ['a', 'b', 'c'];
  const sections = draftSections(EN, [{ sectionId: 'eng-m-grammar', ids: ['a', 'b'] }, { sectionId: 'eng-m-vocab', ids: ['c'] }]);
  return { v: 2, kind: 'mock', subject: 'english', blueprintVersion: blueprintVersion(EN), sections, owner: 'u1|5', ts: T, rev: 0,
    topics: sections.map((s) => s.id), mix: 'mock', ids, picks: [null, null, null], texts: [null, null, null], at: 0, clock: newClock(T, 74 * MIN), mins: 74, ...o };
};

test('draft v2: loads; v1 still loads; a bad shape is rejected', () => {
  assert.equal(draftOk(mockDraft(), 'u1|5'), true);
  assert.equal(draftOk({ ...mockDraft(), v: 1, kind: undefined, sections: undefined, texts: undefined }, 'u1|5'), true); // a plain paper
  assert.equal(draftOk({ ...mockDraft(), v: 1 }, 'u1|5'), false); // a mock marked v 1: an older tab never mistakes it
  assert.equal(draftOk(mockDraft({ sections: undefined }), 'u1|5'), false);
  assert.equal(draftOk(mockDraft({ texts: [null] }), 'u1|5'), false);
  assert.equal(draftOk(mockDraft({ texts: [null, 3 as unknown as string, null] }), 'u1|5'), false);
  assert.equal(draftOk(mockDraft({ ids: ['a', 'c', 'b'] }), 'u1|5'), false); // sections no longer match the ids
  assert.equal(draftOk(mockDraft({ subject: 'math' as 'english' }), 'u1|5'), false);
  assert.equal(draftOk(mockDraft({ kind: undefined }), 'u1|5'), false);
  assert.equal(draftOk(mockDraft(), 'u2|5'), false); // another child on this device
  const bad = mockDraft(); bad.sections![0].marks = 99;
  assert.equal(draftOk(bad, 'u1|5'), false);
});

test('draft v2: a stale second tab cannot write; resume keeps typed answers; a blueprint edit does not change a live paper', () => {
  memStore();
  const a = saveDraft(mockDraft(), T + MIN)!;
  assert.ok(a && a.rev === 1);
  const tab2 = loadDraft('u1|5')!;
  const a2 = saveDraft({ ...a, picks: [1, null, null], texts: [null, 'because', null] })!; // tab 1
  assert.equal(saveDraft({ ...tab2, texts: ['x', 'x', 'x'] }), null); // tab 2 is stale
  const back = loadDraft('u1|5')!;
  assert.deepEqual(back.picks, [1, null, null]);
  assert.deepEqual(back.texts, [null, 'because', null]);
  assert.equal(draftCurrent(a2), true);
  // the live paper's marks come from the draft, not the blueprint
  const edited = structuredClone(EN);
  edited.sections.find((s) => s.id === 'eng-m-grammar')!.marksPerQuestion = 5;
  assert.equal(draftMarks(back.sections!), 3);
  assert.notEqual(blueprintVersion(edited), back.blueprintVersion);
  clearDraft();
  assert.equal(loadDraft('u1|5'), null);
});

// ------------------------------------------------------------------ scoring, band, retests, crumbs

const secs3 = () => draftSections(EN, [{ sectionId: 'eng-m-grammar', ids: ['g1', 'g2', 'g3', 'g4'] }, { sectionId: 'eng-m-synthesis', ids: ['s1', 's2'] }]);

test('scoreMock: marks by section, the covered total, blanks and wrongs listed', () => {
  const status: Record<string, Status> = { g1: 'right', g2: 'wrong', g3: 'blank', g4: 'right', s1: 'right', s2: 'wrong' };
  const r = scoreMock(secs3(), status, 'english', true);
  assert.equal(r.covered, 4 + 4); // 4 grammar x1 + 2 synthesis x2
  assert.equal(r.gained, 2 + 2);
  assert.deepEqual(r.sections.map((s) => [s.id, s.marks, s.gained, s.answered, s.blank, s.wrong]),
    [['eng-m-grammar', 4, 2, 3, 1, ['g2']], ['eng-m-synthesis', 4, 2, 2, 0, ['s2']]]);
  assert.equal(scoreMock(secs3(), {}, 'english', true).gained, 0); // nothing answered
  assert.equal(scoreMock(secs3(), {}, 'english', true).sections[0].blank, 4);
});

test('AL band: cut-offs on the marks covered; the estimate label stays next to the number while sections are missing', () => {
  const at = (gained: number, covered = 100) => ({ gained, covered, estimated: true });
  assert.equal(mockBand(at(90)), 1);
  assert.equal(mockBand(at(89)), 2);
  assert.equal(mockBand(at(85)), 2);
  assert.equal(mockBand(at(84)), 3);
  assert.equal(mockBand(at(0)), 8);
  assert.equal(mockBand(at(51, 60)), 2); // 85% of 60 marks
  assert.equal(mockBand(at(50, 60)), 3);
  assert.equal(alBand(51, 60), mockBand(at(51, 60)));
  const missing = missingSections(EN).map((s) => s.title);
  assert.match(bandText(at(51, 60), missing), /^AL 2 \(estimate: Editing for Spelling and Grammar, Comprehension \(Open-ended\) not included\)$/);
  assert.equal(bandText({ gained: 51, covered: 60, estimated: false }, []), 'AL 2'); // every section available: no label
  assert.equal(bandText(at(51, 60), []), 'AL 2');
});

test('retests: wrong, blank and ran-out answers book 1/3/7 days; right retires; nothing clears a tier', () => {
  const s = fresh();
  assert.equal(answer(s, 'w', false, T, true, 'B', false, false), false);
  assert.deepEqual([s.questions.w.s, s.questions.w.due, s.questions.w.a], [1, T + DAY, 'B']);
  answer(s, 'blank', false, T, true, LEFT_BLANK);
  assert.equal(s.questions.blank.a, LEFT_BLANK);
  assert.equal(s.questions.blank.s, 1);
  answer(s, 'ran', false, T, true, undefined); // time ran out: ''
  assert.equal(s.questions.ran.s, 1);
  assert.equal(s.questions.ran.a, '');
  answer(s, 'ok', true, T, true);
  assert.equal(s.questions.ok.s, 0); // right the first time retires at once
  // a wrong passage-set answer is held, not retested (ADR 0015)
  answer(s, 'pass', false, T, true, 'x', false, true);
  assert.equal(s.questions.pass.h, 1);
  // a finished mock paper clears no tier and records the mock result on the attempt
  const r = scoreMock(secs3(), { g1: 'right', g2: 'right', g3: 'right', g4: 'right', s1: 'right', s2: 'right' }, 'english', true);
  const res = finishQuiz(s, { mode: 'paper', topics: r.sections.map((x) => x.id), score: r.gained, total: r.covered, ms: 1000, tags: [], mock: r }, () => undefined, T, {}, T);
  assert.deepEqual(res.newlyCleared, []);
  assert.deepEqual(s.attempts.at(-1)!.mock, r);
});

test('crumbs: a mock paper pays the x3 rate; Legendary counts it as a paper (marks over 20, 3+ sections, AL1-2, once a week)', () => {
  const base = quizCrumbs(51, 60, 'paper');
  assert.equal(base, 7 * 3); // AL2 = 7 crumbs, x3 for 30+ questions' worth
  assert.equal(quizCrumbs(60, 60, 'paper'), (8 + 4) * 3);
  const eco: Economy = { order: { legendary: ['l1', 'l2'] }, rarityOf: () => 'legendary' };
  const topics = ['eng-m-grammar', 'eng-m-vocab', 'eng-m-synthesis'];
  const mockFinish = (s: ReturnType<typeof fresh>, gained: number, now: number, secsUsed = topics) =>
    finishQuiz(s, { mode: 'paper', topics: secsUsed, score: gained, total: 60, ms: 1, tags: [] }, () => undefined, now, {}, undefined, { eco, test: false, paperTopics: secsUsed });
  const s = fresh();
  assert.deepEqual(mockFinish(s, 40, T).achieved, []); // AL4
  assert.deepEqual(mockFinish(s, 59, T, topics.slice(0, 2)).achieved, []); // only 2 sections
  assert.equal(mockFinish(s, 51, T).achieved?.length, 1); // 85% of the marks covered
  assert.deepEqual(mockFinish(s, 59, T + DAY).achieved, []); // one a week
});

test('save: an attempt keeps its mock record through cleanSave, and a bad one is dropped', () => {
  const s = fresh();
  const r = scoreMock(secs3(), { g1: 'right' }, 'english', true);
  s.attempts.push({ ts: T, mode: 'paper', score: r.gained, total: r.covered, ms: 1, tags: [], mock: r });
  const c = cleanSave(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(c.attempts[0].mock, r);
  assert.equal(cleanMock({ subject: 'math', sections: [] }), null);
  assert.equal(cleanMock(null), null);
  assert.equal(cleanMock({ subject: 'english', sections: 'x' }), null);
  const odd = cleanMock({ subject: 'chinese', covered: 58, gained: 99, sections: [{ id: 5, wrong: [1, 'q'] }] })!;
  assert.equal(odd.gained, 58); // never above the covered marks
  assert.deepEqual(odd.sections[0].wrong, ['q']);
});

test('mock papers open only to the test account until MOCK_LIVE', () => {
  assert.equal(mockOpen(false, false), false);
  assert.equal(mockOpen(true, false), true);
  assert.equal(mockOpen(false, true), true);
});
