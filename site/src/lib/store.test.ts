import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAILY_QUIZ_CAP, quizCapOf, DEFAULT_CAP_MIN, quizzesToday, quizCapReached, capReached, dayBlock, triesUsedUp, isUnlimited, resetUnlimitedCache, beginQuiz, tierOpen, setProgression, fresh, answer, finishQuiz, dayKey, liveStreak, power, openAttempt, attemptsToday, attemptsLeft, triesPerDay, migrate, syncTiers, SCHEMA, liveMastered, tierHash, syncParked, isDue, load, importCode, exportCode, reviewDueCount, milestoneAt, syncMilestones, poolProgress, milestoneReached, PICK_MAX, restDay, pastCutoff, blockMessage, addStudyTime } from './store.ts';
import { cleanSave } from './cleansave.ts';

const DAY = 86_400_000;
const t0 = new Date(2026, 10, 16, 10).getTime(); // Mon 16 Nov 2026, 10:00 local

test('spaced retest: wrong -> 1, 3, 7 days -> retired; wrong at any step resets', () => {
  const s = fresh();
  answer(s, 'a', true, t0);
  assert.deepEqual(s.questions.a, { s: 0, due: 0, w: 0 }); // new + correct = retired at once
  answer(s, 'b', false, t0);
  assert.equal(s.questions.b.s, 1);
  assert.equal(s.questions.b.due, t0 + DAY);
  answer(s, 'b', true, t0 + DAY);
  assert.equal(s.questions.b.due, t0 + 4 * DAY);
  answer(s, 'b', true, t0 + 4 * DAY);
  assert.equal(s.questions.b.s, 3);
  answer(s, 'b', false, t0 + 11 * DAY);
  assert.deepEqual([s.questions.b.s, s.questions.b.w], [1, 2]);
  answer(s, 'b', true, t0 + 12 * DAY); answer(s, 'b', true, t0 + 15 * DAY); answer(s, 'b', true, t0 + 22 * DAY);
  assert.equal(s.questions.b.s, 0);
});

test('a tier clears only when all its ids are retired; a wrong answer delays it; a duplicate card adds a star', () => {
  const s = fresh();
  const reward = () => ({ slug: 'muscle-cookie', dup: false });
  const ids = ['q1', 'q2', 'q3'];
  const tierIds = { 'x|b': ids };
  const q = { mode: 'tier' as const, sub: 'x', tier: 'b' as const, total: 10, ms: 600_000, tags: [], score: 9 };
  answer(s, 'q1', true, t0); answer(s, 'q2', false, t0); answer(s, 'q3', true, t0);
  let r = finishQuiz(s, q, reward, t0, tierIds);
  assert.equal(r.cleared, false); // q2 is wrong: not retired yet
  assert.deepEqual([s.progress.x.b.mastered, s.progress.x.b.total], [2, 3]);
  answer(s, 'q2', true, t0 + DAY); // step 2 (due in 3 days): still not retired
  assert.equal(finishQuiz(s, q, reward, t0 + DAY, tierIds).cleared, false);
  answer(s, 'q2', true, t0 + 4 * DAY);
  assert.equal(finishQuiz(s, q, reward, t0 + 4 * DAY, tierIds).cleared, false); // step 3
  answer(s, 'q2', true, t0 + 11 * DAY);
  r = finishQuiz(s, { ...q, score: 3 }, reward, t0 + 11 * DAY, tierIds); // a low score does not matter
  assert.ok(r.cleared);
  assert.deepEqual(r.reward, { slug: 'muscle-cookie', dup: false, stars: 1 });
  assert.equal(r.newlyCleared.length, 1);
  assert.equal(finishQuiz(s, q, reward, t0 + 12 * DAY, tierIds).cleared, false); // already cleared: no second award
  assert.equal(s.cards['muscle-cookie'].stars, 1);
  // a cleared tier is never un-cleared by a later wrong answer
  answer(s, 'q1', false, t0 + 13 * DAY);
  finishQuiz(s, q, reward, t0 + 13 * DAY, tierIds);
  assert.equal(s.progress.x.b.cleared, true);
  assert.equal(power({ acc: 95, stars: 2, last: t0 }, t0), 100);
  assert.equal(power({ acc: 80, stars: 1, last: t0 }, t0 + 5 * 7 * DAY), 70); // 2 idle weeks past 3: -10
  // a duplicate card adds a star
  const s2 = fresh();
  answer(s2, 'r1', true, t0);
  finishQuiz(s2, { ...q, sub: 'y' }, reward, t0, { 'y|b': ['r1'] });
  answer(s2, 'r2', true, t0);
  const d = finishQuiz(s2, { ...q, sub: 'z' }, () => ({ slug: 'muscle-cookie', dup: true }), t0, { 'z|b': ['r2'] });
  assert.equal(d.reward?.stars, 2);
  // papers do not retire new questions
  answer(s, 'p', true, t0, false);
  assert.equal(s.questions.p, undefined);
  // an abandoned quiz still counts as a try
  openAttempt(s, { sub: 'w', tier: 'b', total: 10 });
  assert.equal(attemptsToday(s, 'w', 'b'), 1);
});

test('streak: weeks with 4+ goal days; weekends never break it; a thin week does', () => {
  const s = fresh();
  const quiz = { mode: 'review' as const, score: 5, total: 5, ms: 300_000, tags: [] };
  const day = (n: number) => t0 + n * DAY; // day 0 = Monday
  const play = (n: number) => { finishQuiz(s, quiz, () => undefined, day(n)); return finishQuiz(s, quiz, () => undefined, day(n)); };
  assert.ok(play(0).goalJustMet);
  [1, 2, 3].forEach(play); // Mon-Thu: 4 goal days in week 1
  assert.equal(liveStreak(s, day(4)), 1);
  assert.equal(liveStreak(s, day(9)), 1); // week 2 in progress with 0 days: still 1
  [7, 8, 9, 10].forEach(play); // week 2: 4 days, weekend skipped
  assert.equal(liveStreak(s, day(11)), 2);
  [14, 15].forEach(play); // week 3: only 2 days
  assert.equal(liveStreak(s, day(21)), 0); // week 4 starts: week 3 was thin, streak resets
  assert.deepEqual([s.streak.best, s.streak.studyDays], [2, 10]);
  assert.equal(s.days[dayKey(day(15))].quizzes, 2);
});

test('review fixes: tiers skip unplayable lower tiers; goal days keep their status; short quizzes count', async () => {
  const { tierOpen, fresh: f, finishQuiz: fq, liveStreak: ls, today } = await import('./store.ts');
  const s = f();
  assert.equal(tierOpen(s, 'x', 'i'), false);
  assert.equal(tierOpen(s, 'x', 'i', { b: false, i: true, c: true }), true); // Basic unplayable: Intermediate opens
  assert.equal(tierOpen(s, 'x', 'c', { b: false, i: true, c: true }), false); // still needs Intermediate
  const quiz = { mode: 'review' as const, score: 5, total: 5, ms: 25_000, tags: [] };
  for (let d = 0; d < 4; d++) { fq(s, quiz, () => undefined, t0 + d * DAY); fq(s, quiz, () => undefined, t0 + d * DAY); }
  assert.equal(ls(s, t0 + 4 * DAY), 1);
  s.settings.dailyGoalQuizzes = 3; // a parent raises the goal: past goal days still count
  assert.equal(ls(s, t0 + 4 * DAY), 1);
  const s2 = f();
  for (let k = 0; k < 10; k++) fq(s2, quiz, () => undefined); // ten 25-second quizzes today
  assert.equal(today(s2).min, 4); // 250 s, not 10 x round(0.4 min) = 0
});

// ---------------------------------------------------------------- schema v1 -> v2 (stable question ids)

function mockStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  resetUnlimitedCache(); // isUnlimited() caches the flag per page load
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in data ? data[k] : null),
      setItem: (k: string, v: string) => { data[k] = String(v); },
      removeItem: (k: string) => { delete data[k]; },
    },
  });
  return data;
}
const v1Save = () => {
  const s: any = fresh();
  s.schemaVersion = 1;
  s.questions = { 'old-a': { s: 2, due: t0 + 3 * DAY, w: 2 }, 'old-b': { s: 0, due: 0, w: 1 } };
  s.progress = { x: { b: { passes: ['2026-11-15'], scores: [90], best: 90, cleared: false } } };
  s.cards = { 'muscle-cookie': { stars: 2, srcSub: 'x', srcTier: 'b', acc: 90 } };
  s.streak = { current: 3, best: 5, lastDay: '2026-11-15', freezeUsedWeek: null, studyDays: 12 };
  s.settings.playerName = 'Kept';
  return s;
};

test('v1 -> v2 keeps cards, progress and streak, clears questions, backs up the old save', () => {
  const v1 = v1Save();
  const data = mockStorage({ 'ccx:save': JSON.stringify(v1) });
  const s = load();
  assert.equal(s.schemaVersion, SCHEMA);
  assert.deepEqual(s.questions, {});
  assert.deepEqual(s.cards, v1.cards);
  assert.deepEqual(s.progress, v1.progress);
  assert.deepEqual(s.streak, v1.streak);
  assert.equal(s.settings.playerName, 'Kept');
  assert.deepEqual(JSON.parse(data['ccx:backup']), v1);
  assert.equal(JSON.parse(data['ccx:save']).schemaVersion, SCHEMA);
});

test('a v2 save loads untouched and writes no backup', () => {
  const v2: any = fresh();
  v2.questions = { 'new-a': { s: 1, due: t0, w: 1 } };
  const data = mockStorage({ 'ccx:save': JSON.stringify(v2) });
  assert.deepEqual(load().questions, v2.questions);
  assert.equal(data['ccx:backup'], undefined);
});

test('a failed migration preserves the raw save in ccx:failed:1 and leaves ccx:save and ccx:backup alone', () => {
  const raw = JSON.stringify({ ...fresh(), schemaVersion: 0 }); // no migration from 0
  const data = mockStorage({ 'ccx:save': raw });
  const s = load();
  assert.equal(s.schemaVersion, SCHEMA);
  assert.deepEqual(s.cards, {});
  assert.equal(data['ccx:failed:1'], raw);
  assert.equal(data['ccx:failed:2'], undefined);
  assert.equal(data['ccx:save'], raw);
  assert.equal(data['ccx:backup'], undefined);
});

test('two loads of the same broken save write ccx:failed:1 once and create no extra keys', () => {
  for (const raw of ['{not json', JSON.stringify({ ...fresh(), schemaVersion: SCHEMA + 1 })]) {
    const data = mockStorage({ 'ccx:save': raw, 'ccx:backup': 'old-backup' });
    let writes = 0;
    const set = (localStorage as any).setItem;
    (localStorage as any).setItem = (k: string, v: string) => { writes++; set(k, v); };
    load(); load();
    assert.equal(writes, 1);
    assert.deepEqual(Object.keys(data).sort(), ['ccx:backup', 'ccx:failed:1', 'ccx:save']);
    assert.equal(data['ccx:failed:1'], raw);
    assert.equal(data['ccx:backup'], 'old-backup');
  }
});

test('with all 3 slots full a new broken save rotates in: 2->1, 3->2, new->3', () => {
  const data = mockStorage({});
  for (const raw of ['{bad1', '{bad2', '{bad3', '{bad4']) { data['ccx:save'] = raw; load(); }
  assert.equal(data['ccx:failed:1'], '{bad2');
  assert.equal(data['ccx:failed:2'], '{bad3');
  assert.equal(data['ccx:failed:3'], '{bad4');
  data['ccx:save'] = '{bad3'; load(); // duplicate of a stored copy: no change
  assert.equal(data['ccx:failed:1'], '{bad2');
  assert.equal(data['ccx:failed:3'], '{bad4');
  assert.equal(Object.keys(data).filter((k) => k.startsWith('ccx:failed')).length, 3);
});

test('a legacy ccx:failed key is deduped against, folded into the slots once, then removed', () => {
  const data = mockStorage({ 'ccx:failed': '{old', 'ccx:save': '{old' });
  load(); // same as the legacy copy: folds it, adds nothing else
  assert.equal(data['ccx:failed:1'], '{old');
  assert.equal(data['ccx:failed:2'], undefined);
  assert.equal('ccx:failed' in data, false);
  data['ccx:save'] = '{new'; load();
  assert.equal(data['ccx:failed:1'], '{old');
  assert.equal(data['ccx:failed:2'], '{new');
  // legacy value folded even when the current save is different, and rotation keeps the newest
  const d2 = mockStorage({ 'ccx:failed': '{L', 'ccx:failed:1': '{a', 'ccx:failed:2': '{b', 'ccx:save': '{c' });
  load();
  assert.deepEqual([d2['ccx:failed:1'], d2['ccx:failed:2'], d2['ccx:failed:3']], ['{b', '{L', '{c']);
  assert.equal('ccx:failed' in d2, false);
});

test('importCode migrates a v1 code, refuses a newer one, and writes no backup', async () => {
  const data = mockStorage({ 'ccx:save': 'current-save' });
  const s = await importCode(await exportCode(v1Save() as any));
  assert.equal(s.schemaVersion, SCHEMA);
  assert.deepEqual(s.questions, {});
  assert.equal(data['ccx:backup'], undefined);
  assert.equal(data['ccx:save'], 'current-save');
  const newer: any = { ...fresh(), schemaVersion: SCHEMA + 1 };
  await assert.rejects(importCode(await exportCode(newer)), /newer version/);
  assert.equal(data['ccx:backup'], undefined);
});

// ---- P-level tries: P1-P5 get 5 tries a day per tier, P6 keeps 3
setProgression({ 'p5-sub': 5, 'p4-sub': 4 });

test('a P5 tier allows 5 tries a day; a P6 (or unlisted) tier allows 3', () => {
  const s = fresh();
  for (let i = 0; i < 3; i++) { openAttempt(s, { sub: 'p5-sub', tier: 'b', total: 10 }); openAttempt(s, { sub: 'p6-sub', tier: 'b', total: 10 }); }
  assert.equal(triesPerDay('p5-sub'), 5);
  assert.equal(triesPerDay('p6-sub'), 3);
  assert.equal(attemptsLeft(s, 'p5-sub', 'b'), 2);
  assert.equal(attemptsLeft(s, 'p6-sub', 'b'), 0);
  openAttempt(s, { sub: 'p5-sub', tier: 'b', total: 10 }); openAttempt(s, { sub: 'p5-sub', tier: 'b', total: 10 });
  assert.equal(attemptsLeft(s, 'p5-sub', 'b'), 0);
});

test('migration 2 -> 3 keeps cleared tiers, cards and everything else', () => {
  const v2: any = fresh();
  v2.schemaVersion = 2;
  v2.questions = { q1: { s: 1, due: t0, w: 1 } };
  v2.settings.playerName = 'Kept';
  v2.progress = {
    'p4-sub': { b: { passes: ['2026-11-14', '2026-11-15'], scores: [90, 90], best: 90, cleared: true } },
    'p6-sub': { b: { passes: ['2026-11-15'], scores: [90], best: 90, cleared: false } },
  };
  v2.cards = { 'muscle-cookie': { stars: 1, srcSub: 'p4-sub', srcTier: 'b', acc: 90 } };
  const before = JSON.stringify(v2);
  const s = migrate(v2);
  assert.equal(JSON.stringify(v2), before);
  assert.equal(s.schemaVersion, SCHEMA);
  assert.equal(s.progress['p4-sub'].b.cleared, true);
  assert.equal(s.progress['p6-sub'].b.cleared, false); // lazily judged from its questions at the next quiz
  assert.deepEqual(s.cards, v2.cards);
  assert.deepEqual(s.questions, v2.questions);
  assert.equal(s.settings.playerName, 'Kept');
});

test('a correct answer to a retest that is not due leaves it unchanged; a due one advances; a wrong one resets', () => {
  const s = fresh();
  answer(s, 'a', false, t0);
  const before = { ...s.questions.a };
  answer(s, 'a', true, t0 + 1000); // not due yet
  assert.deepEqual(s.questions.a, before);
  answer(s, 'a', true, t0 + DAY); // due
  assert.deepEqual([s.questions.a.s, s.questions.a.due], [2, t0 + 4 * DAY]);
  answer(s, 'a', true, t0 + DAY + 1000); // not due again
  assert.equal(s.questions.a.s, 2);
  answer(s, 'a', false, t0 + DAY + 2000); // wrong still resets
  assert.equal(s.questions.a.s, 1);
});

test('a tier cannot clear on the day a wrong answer happened', () => {
  const s = fresh();
  const reward = () => ({ slug: 'muscle-cookie', dup: false });
  const q = { mode: 'tier' as const, sub: 'x', tier: 'b' as const, total: 10, ms: 1, tags: [], score: 9 };
  answer(s, 'q1', false, t0);
  for (let i = 0; i < 5; i++) answer(s, 'q1', true, t0 + i * 1000);
  assert.equal(finishQuiz(s, q, reward, t0 + 5000, { 'x|b': ['q1'] }).cleared, false);
  assert.equal(s.questions.q1.s, 1);
});

test('syncTiers clears only open tiers, in b-i-c order within one pass', () => {
  const s = fresh();
  const reward = (sub: string, t: string) => ({ slug: `${sub}-${t}`, dup: false });
  answer(s, 'b1', true, t0); answer(s, 'i1', true, t0);
  // Intermediate is fully retired but Basic is not: Intermediate must stay uncleared
  answer(s, 'b2', false, t0);
  let out = syncTiers(s, { 'x|i': ['i1'], 'x|b': ['b1', 'b2'] }, reward, t0);
  assert.deepEqual(out, []);
  assert.equal(s.progress.x.i?.cleared, false);
  // Basic completes; listed after Intermediate, both clear in the same pass
  answer(s, 'b2', true, t0 + DAY); answer(s, 'b2', true, t0 + 4 * DAY); answer(s, 'b2', true, t0 + 11 * DAY);
  out = syncTiers(s, { 'x|i': ['i1'], 'x|b': ['b1', 'b2'] }, reward, t0 + 11 * DAY);
  assert.deepEqual(out.map((o) => o.tier), ['b', 'i']);
});

test('perfect first-ever Basic quiz clears Basic and awards the card; only that case', () => {
  const reward = (sub: string, t: string) => ({ slug: `${sub}-${t}`, dup: false });
  const q = (tier: 'b' | 'i' | 'c', score: number) => ({ mode: 'tier' as const, sub: 'x', tier, total: 10, ms: 1, tags: [], score });
  const ids = { 'x|b': ['b1', 'b2'], 'x|i': ['i1', 'i2'] };

  // 10/10 on the first Basic attempt: cleared at once, card awarded, Intermediate open
  let s = fresh();
  answer(s, 'b1', true, t0); answer(s, 'b2', false, t0); // not all retired: only the rule can clear it
  let r = finishQuiz(s, q('b', 10), reward, t0, ids);
  assert.equal(r.autoPromoted, true);
  assert.equal(r.cleared, true);
  assert.equal(r.reward?.slug, 'x-b');
  assert.equal(s.cards['x-b'].stars, 1);
  assert.equal(s.progress.x.b.cleared, true);
  assert.equal(tierOpen(s, 'x', 'i'), true);

  // a second attempt at 10/10 does not auto-clear
  s = fresh();
  finishQuiz(s, q('b', 8), reward, t0, ids);
  r = finishQuiz(s, q('b', 10), reward, t0 + 1000, ids);
  assert.equal(r.autoPromoted, false);
  assert.equal(s.progress.x.b.cleared, false);

  // 9/10 on the first try does not
  s = fresh();
  assert.equal(finishQuiz(s, q('b', 9), reward, t0, ids).autoPromoted, false);
  assert.equal(s.progress.x.b.cleared, false);

  // Competent first try at 10/10 does not
  s = fresh();
  assert.equal(finishQuiz(s, q('c', 10), reward, t0, { ...ids, 'x|c': ['c1', 'c2'] }).autoPromoted, false);
  assert.equal(s.progress.x.c.cleared, false);

  // a first-ever Intermediate 10/10 clears it, awards the card, and opens Competent
  const ids3 = { ...ids, 'x|c': ['c1', 'c2'] };
  s = fresh();
  answer(s, 'b1', true, t0); answer(s, 'b2', true, t0); // Basic cleared so Intermediate is a real play
  finishQuiz(s, q('b', 10), reward, t0 - 1000, ids3); // perfect first Basic clears it
  answer(s, 'i1', true, t0); answer(s, 'i2', false, t0);
  r = finishQuiz(s, q('i', 10), reward, t0, ids3);
  assert.equal(r.autoPromoted, true);
  assert.equal(r.reward?.slug, 'x-i');
  assert.equal(s.progress.x.i.cleared, true);
  assert.equal(tierOpen(s, 'x', 'c'), true);
  // a second Intermediate try does not, 9/10 does not
  s = fresh();
  finishQuiz(s, q('i', 8), reward, t0, ids3);
  assert.equal(finishQuiz(s, q('i', 10), reward, t0 + 1000, ids3).autoPromoted, false);
  s = fresh();
  assert.equal(finishQuiz(s, q('i', 9), reward, t0, ids3).autoPromoted, false);
  // an abandoned earlier Intermediate try blocks it
  s = fresh();
  openAttempt(s, { sub: 'x', tier: 'i', total: 10 }, t0 - 9000);
  openAttempt(s, { sub: 'x', tier: 'i', total: 10 }, t0 - 5000);
  assert.equal(finishQuiz(s, q('i', 10), reward, t0, ids3).autoPromoted, false);

  // this quiz's own open record is not an earlier try
  s = fresh();
  openAttempt(s, { sub: 'x', tier: 'b', total: 10 }, t0 - 5000);
  assert.equal(finishQuiz(s, q('b', 10), reward, t0, ids).autoPromoted, true);
  // but an earlier ABANDONED try does count: quitting after a mistake and retrying until perfect gets no promote
  s = fresh();
  openAttempt(s, { sub: 'x', tier: 'b', total: 10 }, t0 - 9000); // abandoned
  openAttempt(s, { sub: 'x', tier: 'b', total: 10 }, t0 - 5000); // this quiz
  assert.equal(finishQuiz(s, q('b', 10), reward, t0, ids).autoPromoted, false);
  // ...and neither does an open attempt for this very quiz
  s = fresh();
  openAttempt(s, { sub: 'x', tier: 'b', total: 10 }, t0);
  assert.equal(finishQuiz(s, q('b', 10), reward, t0 + 1, ids).cleared, true);
});

// ---- daily limits: 120 minutes or 10 quizzes; Admin has none
const rw = () => null;
const finish = (s: any, mode: 'tier' | 'paper' | 'review', n = 1, ms = 1000) => {
  for (let i = 0; i < n; i++) {
    const a: any = { mode, score: 5, total: 10, ms, tags: [] };
    if (mode === 'tier') { a.sub = 'x'; a.tier = 'b'; }
    finishQuiz(s, a, rw as any);
  }
};

test('quiz cap (when switched on): the 11th tier quiz is blocked; Daily Review after 10 is allowed and does not count', () => {
  mockStorage({});
  const s = fresh();
  finish(s, 'tier', 9);
  assert.equal(dayBlock(s, 'tier', DAILY_QUIZ_CAP), null);
  finish(s, 'paper', 1); // papers count too: 10 now
  assert.equal(quizzesToday(s), DAILY_QUIZ_CAP);
  assert.equal(quizCapReached(s, DAILY_QUIZ_CAP), true);
  assert.equal(dayBlock(s, 'tier', DAILY_QUIZ_CAP), 'quizzes');
  assert.equal(dayBlock(s, 'paper', DAILY_QUIZ_CAP), 'quizzes');
  assert.equal(dayBlock(s, 'review', DAILY_QUIZ_CAP), null);
  finish(s, 'review', 3);
  assert.equal(quizzesToday(s), DAILY_QUIZ_CAP); // reviews never count
  assert.equal(dayBlock(s, 'review', DAILY_QUIZ_CAP), null);
});

test('quiz cap is a per-child parent setting (owner, 26 Nov 2026): none by default; the time cap still applies', () => {
  mockStorage({});
  const s = fresh();
  assert.equal(quizCapOf(s), 0);
  finish(s, 'tier', 12, 60_000);
  assert.equal(quizCapReached(s), false);
  assert.equal(dayBlock(s, 'tier'), null);
  s.settings.dailyQuizCap = 10; // the parent sets 10 for this child
  assert.equal(quizCapReached(s), true);
  assert.equal(dayBlock(s, 'tier'), 'quizzes');
  assert.equal(dayBlock(s, 'review'), null);
  assert.equal(beginQuiz(s, 'paper', { total: 10 }), 'quizzes');
  s.settings.dailyQuizCap = 13;
  assert.equal(dayBlock(s, 'tier'), null);
  for (const [v, n] of [[0, 0], [-3, 0], [99, 30], ['x', 0], [7.6, 7]] as const) { s.settings.dailyQuizCap = v as number; assert.equal(quizCapOf(s), n); }
  delete s.settings.dailyQuizCap;
  finish(s, 'tier', 1, 120 * 60_000);
  assert.equal(dayBlock(s, 'tier'), 'time');
});

test('an open (started, unfinished) tier quiz counts toward the quiz cap once, not twice', () => {
  mockStorage({});
  const s = fresh();
  finish(s, 'tier', 9);
  openAttempt(s, { sub: 'x', tier: 'b', total: 10 });
  assert.equal(quizzesToday(s), 10);
  finish(s, 'tier', 1); // finishing replaces the open record
  assert.equal(quizzesToday(s), 10);
});

test('time cap still works at the 120-minute default; review is blocked too', () => {
  mockStorage({});
  const s = fresh();
  assert.equal(s.settings.dailyCapMin, DEFAULT_CAP_MIN);
  assert.equal(DEFAULT_CAP_MIN, 120);
  finish(s, 'tier', 1, 119 * 60_000);
  assert.equal(capReached(s), false);
  finish(s, 'tier', 1, 60_000);
  assert.equal(capReached(s), true);
  assert.equal(dayBlock(s, 'tier'), 'time');
  assert.equal(dayBlock(s, 'review'), 'time');
});

test('Admin: no time cap, no quiz cap, unlimited tries per day', () => {
  try {
    mockStorage({ 'ccx:profile-unlimited': '1', 'ccx:player-name': 'Admin' });
    assert.equal(isUnlimited(), true);
    const s = fresh();
    finish(s, 'tier', 12, 20 * 60_000); // 240 minutes, 12 quizzes
    for (let i = 0; i < 9; i++) openAttempt(s, { sub: 'x', tier: 'b', total: 10 });
    assert.equal(capReached(s), false);
    assert.equal(quizCapReached(s), false);
    assert.equal(dayBlock(s, 'tier'), null);
    assert.equal(triesUsedUp(s, 'x', 'b'), false);
    assert.equal(attemptsLeft(s, 'x', 'b'), Infinity);
    mockStorage({ 'ccx:player-name': 'Admin' }); // the name alone gives nothing
    assert.equal(isUnlimited(), false);
    assert.equal(triesUsedUp(s, 'x', 'b'), true);
    assert.equal(isUnlimited(true), true);
  } finally {
    mockStorage({});
  }
});

test('beginQuiz is blocked at the time cap and records nothing', () => {
  mockStorage({});
  const s = fresh();
  finish(s, 'tier', 10, 12 * 60_000); // 120 minutes
  const n = s.attempts.length;
  assert.equal(beginQuiz(s, 'tier', { sub: 'x', tier: 'b', total: 10 }), 'time');
  assert.equal(beginQuiz(s, 'paper', { total: 10 }), 'time');
  assert.equal(beginQuiz(s, 'review', { total: 5 }), 'time');
  assert.equal(s.attempts.length, n);
});

test('a started paper counts toward the 10; an abandoned one still counts; finishing does not double-count', () => {
  mockStorage({});
  const s = fresh();
  finish(s, 'tier', 8);
  assert.equal(beginQuiz(s, 'paper', { total: 10 }), null);
  assert.equal(quizzesToday(s), 9); // abandoned paper counts
  assert.equal(beginQuiz(s, 'paper', { total: 10 }), null);
  assert.equal(quizzesToday(s), 10);
  finish(s, 'paper', 1); // finishing replaces one open record
  assert.equal(quizzesToday(s), 10);
  assert.equal(dayBlock(s, 'paper', DAILY_QUIZ_CAP), 'quizzes');
});

test('migration 3 -> 4: a cap of exactly 45 becomes 120; other values stay', () => {
  const v3 = (cap: number): any => { const x: any = fresh(); x.schemaVersion = 3; x.settings.dailyCapMin = cap; return x; };
  assert.equal(migrate(v3(45)).settings.dailyCapMin, 120);
  assert.equal(migrate(v3(60)).settings.dailyCapMin, 60);
  assert.equal(migrate(v3(90)).schemaVersion, SCHEMA);
});

test('liveMastered hides a count made against a different or unknown bank size', () => {
  assert.equal(liveMastered({ mastered: 18, total: 25 }, 25), 18);
  assert.equal(liveMastered({ mastered: 18, total: 25 }, 100), 0);
  assert.equal(liveMastered({ mastered: 18, total: 25 }, undefined), 0);
  assert.equal(liveMastered({}, 25), 0);
});

test('tierHash ignores order and changes with the ids', () => {
  assert.equal(tierHash(['a', 'b', 'c']), tierHash(['c', 'a', 'b']));
  assert.notEqual(tierHash(['a', 'b', 'c']), tierHash(['a', 'b', 'd']));
  assert.match(tierHash(['a']), /^[a-z0-9]{1,16}$/);
  const ids = ['b', 'a']; tierHash(ids); assert.deepEqual(ids, ['b', 'a']); // the caller's array is not sorted in place
});

test('syncTiers stores the id hash; liveMastered uses it to catch a same-size redesign, size check without it', () => {
  const s = fresh();
  answer(s, 'q1', true, t0); answer(s, 'q2', true, t0);
  syncTiers(s, { 'x|b': ['q1', 'q2', 'q3'] }, () => undefined, t0);
  const st = s.progress.x!.b!;
  assert.deepEqual([st.mastered, st.total, st.hash], [2, 3, tierHash(['q3', 'q2', 'q1'])]);
  assert.equal(liveMastered(st, 3, tierHash(['q1', 'q2', 'q3'])), 2); // same questions
  assert.equal(liveMastered(st, 3, tierHash(['n1', 'n2', 'n3'])), 0); // redesigned, same size
  assert.equal(liveMastered(st, 3), 2); // caller without a hash: size check only
  assert.equal(liveMastered({ mastered: 2, total: 3 }, 3, tierHash(['n1', 'n2', 'n3'])), 2); // older state: size check
  assert.equal(liveMastered(st, 4, st.hash), 0); // the size must still match
});

test('syncParked: Daily Review parks retests of vanished questions, unparks them when they return; nothing is deleted', () => {
  const s = fresh();
  answer(s, 'live', false, t0); answer(s, 'gone', false, t0); answer(s, 'old-retired', true, t0);
  const now = t0 + 2 * DAY;
  assert.equal(syncParked(s, ['live'], true), true);
  assert.equal(s.questions.gone.parked, true);
  assert.equal(s.questions.live.parked, undefined);
  assert.equal(s.questions['old-retired'].parked, undefined); // retired states are never parked
  assert.deepEqual(Object.keys(s.questions).sort(), ['gone', 'live', 'old-retired']);
  assert.equal(isDue(s, 'gone', now), false);
  assert.equal(isDue(s, 'gone', now, true), true); // a caller that knows the id is in a bank
  assert.equal(syncParked(s, ['live'], true), false); // nothing new: no save needed
  // a partial load (tier quiz, paper) never parks, but unparks what it saw
  answer(s, 'other', false, t0);
  assert.equal(syncParked(s, ['gone'], false), true);
  assert.equal(s.questions.other.parked, undefined);
  assert.equal(s.questions.gone.parked, undefined);
  assert.equal(isDue(s, 'gone', now), true);
});

test('syncParked is reversible: an old build parks live states, the next Daily Review in a newer build unparks them', () => {
  const s = fresh();
  answer(s, 'v1', false, t0); answer(s, 'new-bank-q', false, t0);
  syncParked(s, ['v1'], true); // old tab: it lacks the newer bank file
  assert.equal(s.questions['new-bank-q'].parked, true);
  syncParked(s, ['v1', 'new-bank-q'], true); // newer build, before picking
  assert.equal(s.questions['new-bank-q'].parked, undefined);
  assert.equal(isDue(s, 'new-bank-q', t0 + DAY), true);
});

test('answering a parked question always unparks it, including a correct answer that changes nothing else', () => {
  const s = fresh();
  answer(s, 'a', false, t0); answer(s, 'b', false, t0); answer(s, 'c', true, t0);
  syncParked(s, [], true);
  s.questions.c.parked = true; // retired and parked (e.g. set by a hand-edited or future save)
  answer(s, 'a', false, t0 + DAY);
  assert.equal(s.questions.a.parked, undefined);
  answer(s, 'b', true, t0 + 0.5 * DAY); // retest not yet due: no step change, still unparked
  assert.deepEqual([s.questions.b.s, s.questions.b.parked], [1, undefined]);
  answer(s, 'c', true, t0 + DAY);
  assert.equal(s.questions.c.parked, undefined);
});

test('Admin: every tier is open with nothing cleared; a normal player is locked', () => {
  const s = fresh();
  try {
    mockStorage({ 'ccx:profile-unlimited': '1', 'ccx:player-name': 'Admin' });
    assert.equal(tierOpen(s, 'x', 'c'), true);
    assert.equal(tierOpen(s, 'x', 'i'), true);
    mockStorage({ 'ccx:player-name': 'Admin' }); // the name alone gives nothing
    assert.equal(tierOpen(s, 'x', 'c'), false);
  } finally {
    mockStorage({});
  }
});

test('a wrong answer keeps the picked option text (capped), through retests and retirement; old saves still load', () => {
  const s = fresh();
  const t0 = Date.UTC(2026, 10, 19);
  answer(s, 'q', false, t0, true, 'x'.repeat(PICK_MAX + 80));
  assert.equal(s.questions.q.a, 'x'.repeat(PICK_MAX));
  answer(s, 'q', false, t0, true, 'wrong again');
  assert.equal(s.questions.q.a, 'wrong again');
  assert.equal(s.questions.q.w, 2);
  answer(s, 'q', true, t0 + DAY); answer(s, 'q', true, t0 + 4 * DAY); answer(s, 'q', true, t0 + 11 * DAY);
  assert.deepEqual(s.questions.q, { s: 0, due: 0, w: 2, a: 'wrong again' }); // retired, still shows the last pick
  answer(s, 't', false, t0); // ran out of time: a blank answer
  assert.equal(s.questions.t.a, '');
  answer(s, 'q', false, t0 + 12 * DAY); // a later blank answer replaces the old pick
  assert.equal(s.questions.q.a, '');
  answer(s, 'n', true, t0);
  assert.deepEqual(s.questions.n, { s: 0, due: 0, w: 0 });
  const old = fresh(); old.questions.z = { s: 1, due: t0, w: 1 }; // a save from before the field existed
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(old))).questions.z, { s: 1, due: t0, w: 1 });
});

test('a state parked by an older build (or older tab) cannot hide Daily Review: the gate counts it until this build re-checks it', () => {
  const s = fresh();
  for (const id of ['live', 'gone', 'fresh']) answer(s, id, false, t0);
  const now = t0 + 2 * DAY;
  s.questions.live.parked = true; // an old tab, missing a newer bank file, parked a live retest
  s.questions.gone.parked = true;
  assert.equal(reviewDueCount(s, now, 'banksV2'), 3); // isDue alone would count 1 and hide the Daily Review button
  // Daily Review in this build loads every bank: unparks the live one, re-marks the vanished one with this bank set
  assert.equal(syncParked(s, ['live', 'fresh'], true, 'banksV2'), true);
  assert.equal(s.questions.live.parked, undefined);
  assert.equal(s.questions.gone.parked, 'banksV2');
  assert.equal(s.questions.gone.s, 1); // never deleted (ADR 0002)
  assert.equal(reviewDueCount(s, now, 'banksV2'), 2); // the true orphan stays out of the count
  assert.equal(syncParked(s, ['live', 'fresh'], true, 'banksV2'), false); // nothing changes on a second pass
  assert.equal(reviewDueCount(s, now, 'banksV3'), 3); // a newer bank set re-checks it once more
});

// ---------------------------------------------------------------- one pool per sub-topic, milestones (ADR 0011)

test('one-pool past-paper question: wrong comes back after 1 day and counts once right then (no 3- and 7-day steps)', () => {
  const s = fresh();
  answer(s, 'pp-0000000001', false, t0, true, 'x', true);
  assert.deepEqual([s.questions['pp-0000000001'].s, s.questions['pp-0000000001'].due], [1, t0 + DAY]);
  answer(s, 'pp-0000000001', true, t0 + 3600_000, true, undefined, true); // right again the same day: not counted yet
  assert.equal(s.questions['pp-0000000001'].s, 1);
  answer(s, 'pp-0000000001', true, t0 + DAY, true, undefined, true); // right on a later day: retired = counted
  assert.equal(s.questions['pp-0000000001'].s, 0);
  answer(s, 'pp-0000000002', true, t0, true, undefined, true); // right the first time counts at once
  assert.equal(s.questions['pp-0000000002'].s, 0);
});

test('milestones sit at a sixth, a third and a majority of the past-paper questions', () => {
  assert.deepEqual(milestoneAt(20), [4, 7, 11]);
  assert.deepEqual(milestoneAt(60), [10, 20, 31]);
  assert.deepEqual(milestoneAt(299), [50, 100, 150]);
});

test('syncMilestones reaches milestones in order, awards each slot card once, never takes one away, needs 20 questions', () => {
  const s = fresh();
  const ids = Array.from({ length: 24 }, (_, i) => `pp-${String(i).padStart(10, '0')}`);
  const slots: Record<string, string> = { b: 'card-b', i: 'card-i', c: 'card-c' };
  const rf = (_sub: string, t: 'b' | 'i' | 'c') => ({ slug: slots[t], dup: false });
  ids.slice(0, 3).forEach((id) => answer(s, id, true, t0));
  assert.equal(syncMilestones(s, { sci: ids }, rf, t0).length, 0); // 3 < 4
  ids.slice(3, 8).forEach((id) => answer(s, id, true, t0));         // 8 counted: milestones 1 (4) and 2 (8)
  assert.deepEqual(syncMilestones(s, { sci: ids }, rf, t0).map((x) => x.tier), ['b', 'i']);
  assert.ok(s.cards['card-b'] && s.cards['card-i'] && !s.cards['card-c']);
  assert.equal(syncMilestones(s, { sci: ids }, rf, t0).length, 0); // never twice
  ids.slice(8, 13).forEach((id) => answer(s, id, true, t0));        // 13 = majority of 24
  assert.deepEqual(syncMilestones(s, { sci: ids }, rf, t0).map((x) => x.tier), ['c']);
  const more = [...ids, ...Array.from({ length: 40 }, (_, i) => `pp-9${String(i).padStart(9, '0')}`)]; // the pool grows
  syncMilestones(s, { sci: more }, rf, t0);
  assert.equal(s.progress.sci.c?.cleared, true); // a reached milestone stays
  assert.equal(syncMilestones(fresh(), { small: ids.slice(0, 19) }, rf, t0).length, 0); // under 20: no milestones
});

test('a generated tier cleared before the switch keeps its clear and card, but its milestone is earned on the pool', () => {
  const s = fresh();
  s.progress.sci = { c: { passes: [], scores: [], best: 0, cleared: true, mastered: 25, total: 25 } }; // old Competent clear
  s.cards['card-c'] = { stars: 1, srcSub: 'sci', srcTier: 'c', acc: 90, last: t0 };
  assert.deepEqual(poolProgress(s, 'sci'), { counted: 0 });                // its count is not past-paper progress
  assert.equal(milestoneReached(s, 'sci', 'c'), false);
  const ids = Array.from({ length: 24 }, (_, i) => `pp-${String(i).padStart(10, '0')}`);
  const rf = (_sub: string, t: 'b' | 'i' | 'c') => ({ slug: `card-${t}`, dup: false });
  assert.equal(syncMilestones(s, { sci: ids }, rf, t0).length, 0);
  assert.deepEqual(poolProgress(s, 'sci'), { counted: 0, total: 24 });
  assert.equal(s.progress.sci.c?.cleared, true);                           // never un-cleared, card stays
  ids.slice(0, 13).forEach((id) => answer(s, id, true, t0));
  const got = syncMilestones(s, { sci: ids }, rf, t0);
  assert.deepEqual(got.map((x) => [x.tier, !!x.reward]), [['b', true], ['i', true], ['c', false]]); // c cleared before: no second reward
  assert.equal(milestoneReached(s, 'sci', 'c'), true);
  assert.ok(s.cards['card-c']);
});

test('a milestone the first one-pool build awarded (cleared, no ms marker) is marked, not awarded again', () => {
  const s = fresh();
  const ids = Array.from({ length: 24 }, (_, i) => `pp-${String(i).padStart(10, '0')}`);
  ids.slice(0, 5).forEach((id) => answer(s, id, true, t0));
  s.progress.sci = { b: { passes: [], scores: [], best: 0, cleared: true, mastered: 5, total: 24 } }; // old build: no ms
  let calls = 0;
  const rf = (_sub: string, t: 'b' | 'i' | 'c') => { calls++; return { slug: `card-${t}`, dup: false }; };
  const got = syncMilestones(s, { sci: ids }, rf, t0);
  assert.deepEqual(got.map((x) => [x.tier, x.reward]), [['b', null]]);  // announced, not paid again
  assert.equal(got[0].again, true);
  assert.equal(calls, 0);
  assert.equal(milestoneReached(s, 'sci', 'b'), true);
  assert.equal(syncMilestones(s, { sci: ids }, rf, t0).length, 0);         // marked once
});

test('a one-pool quiz (no tier): finishQuiz reaches milestones through opts.pools; tries count per sub-topic', () => {
  const s = fresh();
  const ids = Array.from({ length: 20 }, (_, i) => `pp-${String(i).padStart(10, '0')}`);
  const rf = () => ({ slug: 'muscle-cookie', dup: false });
  openAttempt(s, { sub: 'sci', total: 10 }, t0);
  ids.slice(0, 4).forEach((id) => answer(s, id, true, t0, true, undefined, true));
  const r = finishQuiz(s, { mode: 'tier', sub: 'sci', total: 10, score: 4, ms: 60_000, tags: [] }, rf, t0, {}, undefined, { pools: { sci: ids } });
  assert.equal(r.cleared, true);
  assert.deepEqual(r.newlyCleared.map((x) => x.tier), ['b']);
  assert.equal(r.autoPromoted, false); // no perfect-first-try clear without tiers
  s.attempts.push({ ts: Date.now(), mode: 'tier', sub: 'sci', tier: 'b', score: 0, total: 10, ms: 0, tags: [] });
  s.attempts.push({ ts: Date.now(), mode: 'tier', sub: 'sci', score: 0, total: 10, ms: 0, tags: [] });
  assert.equal(attemptsToday(s, 'sci'), 2); // any try at the sub-topic today, tier or none
  assert.equal(attemptsToday(s, 'sci', 'b'), 1);
});

test('revisionDue: a parent-sent revision test lists only its questions still due', async () => {
  const { fresh, revisionDue } = await import('./store.ts');
  const { cleanSave } = await import('./cleansave.ts');
  const s = fresh();
  s.questions = { a: { s: 1, w: 1, due: t0 - 1 }, b: { s: 0, w: 1, due: 0 }, c: { s: 2, w: 2, due: t0 + DAY }, d: { s: 1, w: 1, due: t0 - 1, parked: true } } as any;
  assert.deepEqual(revisionDue(s, t0), []);
  s.revision = { ids: ['a', 'b', 'c', 'd', 'gone'], ts: t0 };
  assert.deepEqual(revisionDue(s, t0), ['a', 'd']); // b retired, c not due yet, gone has no state; d parked by an older tab may be live
  s.questions.d.parked = 'h1';
  assert.deepEqual(revisionDue(s, t0, 'h1'), ['a']); // parked by these banks: its question is in no bank
  s.questions.a = { s: 2, w: 1, due: t0 + 3 * DAY }; // answered right after it was sent: it leaves the test for good
  assert.deepEqual(revisionDue(s, t0 + 4 * DAY, 'h1'), []);
  assert.deepEqual(cleanSave({ ...s, revision: { ids: ['x', 3, ...'abcdefghijkl'], ts: t0 } }).revision!.ids.length, 10); // strings only, at most 10
});

test('assignedPending: an assignment is done once a quiz on it finishes after it was assigned', async () => {
  const { fresh, assignedPending } = await import('./store.ts');
  const { cleanSave } = await import('./cleansave.ts');
  const s = fresh();
  s.attempts = [
    { ts: t0 - 1, mode: 'tier', sub: 'math-a', score: 10, total: 10, ms: 1, tags: [] }, // finished before it was assigned
    { ts: t0 + 1, mode: 'tier', sub: 'math-b', score: 2, total: 10, ms: 1, tags: [], open: true }, // started, not finished
  ] as any;
  // base counts the quizzes already finished when assigning (the parent's clock is never compared with the child's)
  s.assigned = [{ sub: 'math-a', name: 'A', href: '/train/math/a/', ts: t0 + 99, base: 1 }, { sub: 'math-b', name: 'B', href: '/train/math/b/', ts: t0, base: 0 }];
  assert.deepEqual(assignedPending(s).map((a) => a.sub), ['math-a', 'math-b']);
  s.attempts.push({ ts: t0 + 2, mode: 'tier', sub: 'math-a', score: 3, total: 10, ms: 1, tags: [] } as any); // its clock is behind the parent's
  assert.deepEqual(assignedPending(s).map((a) => a.sub), ['math-b']); // any finished quiz counts, whatever the score or clock
  const c = cleanSave({ ...s, assigned: [...s.assigned, { sub: 'x', name: 'X', href: 'javascript:alert(1)', ts: 1 }, { sub: 'y', href: '//evil.example/', ts: 1 }] });
  assert.deepEqual(c.assigned!.map((a) => a.sub), ['math-a', 'math-b']); // only sub-topic page links survive
});

test('answer: a wrong passage-set answer is held (done, not a retest)', () => {
  const s = fresh();
  answer(s, 'p1', false, 1000, true, 'went', false, true);
  assert.deepEqual(s.questions.p1, { s: 1, due: 1000 + 86400000, w: 1, h: 1, a: 'went' }, 'still wrong (never counted as right)');
  assert.equal(isDue(s, 'p1', 1e15), false, 'but never due');
  assert.equal(reviewDueCount(s, 1e15), 0);
  answer(s, 'p1', true, 1e15, true, undefined, false, true);
  assert.equal(s.questions.p1.s, 1, 'a right answer to a held one (a revision test, an older tab) leaves it held');
  answer(s, 'q1', false, 1000, true, 'x');
  assert.equal(s.questions.q1.s, 1, 'outside a passage a wrong answer is still a retest');
});

test('a held passage question finishes a tier for clearing but is never counted as mastered (ADR 0015)', () => {
  const s = fresh();
  const ids = Array.from({ length: 20 }, (_, i) => `q${i}`);
  for (const id of ids.slice(1)) answer(s, id, true, 1000);
  answer(s, 'q0', false, 1000, true, 'x', false, true); // held
  const r = syncTiers(s, { 'x|b': ids }, (sub: string, t: string) => ({ slug: `${sub}-${t}`, dup: false }), 1000);
  assert.equal(s.progress.x.b!.mastered, 19, 'the held one is not counted as right');
  assert.deepEqual(r.map((o) => o.tier), ['b'], 'but the tier clears, so the next one opens');
  answer(s, 'q1', false, 2000, true, 'y', false, true);
  assert.equal(s.questions.q1.s, 0, 'a question already right is never turned into a held wrong one');
});

test('rest days and the evening cut-off (revision plan step 3): off by default, rest keeps Daily Review, cut-off stops all', () => {
  mockStorage({});
  const s = fresh();
  const mon10 = t0, mon2131 = new Date(2026, 10, 16, 21, 31).getTime(), tue10 = t0 + DAY;
  assert.equal(dayBlock(s, 'tier', 0, mon10), null); // nothing set: nothing changes
  s.settings.restDays = [1]; // Monday
  assert.equal(restDay(s, mon10), true);
  assert.equal(restDay(s, tue10), false);
  assert.equal(dayBlock(s, 'tier', 0, mon10), 'rest');
  assert.equal(dayBlock(s, 'paper', 0, mon10), 'rest');
  assert.equal(dayBlock(s, 'review', 0, mon10), null); // Daily Review stays open on a rest day
  assert.equal(beginQuiz(s, 'tier', { total: 10 }, mon10), 'rest');
  assert.equal(dayBlock(s, 'tier', 0, tue10), null);
  s.settings.cutoff = '21:30';
  assert.equal(pastCutoff(s, mon2131), true);
  assert.equal(pastCutoff(s, mon10), false);
  assert.equal(dayBlock(s, 'review', 0, mon2131), 'late'); // past the cut-off nothing starts, not even review
  assert.match(blockMessage('late', s), /21:30/);
  assert.match(blockMessage('rest', s), /rest day/);
  s.settings.cutoff = '9pm'; // malformed: ignored
  assert.equal(pastCutoff(s, mon2131), false);
  mockStorage({ 'ccx:profile-unlimited': '1' }); resetUnlimitedCache(); // the test account skips both
  s.settings.cutoff = '21:30';
  assert.equal(dayBlock(s, 'tier', 0, mon2131), null);
  mockStorage({}); resetUnlimitedCache();
});

test('cleanSave keeps valid rest days and cut-off and drops bad ones', () => {
  const s = fresh();
  const raw = { ...s, settings: { ...s.settings, restDays: [0, 6, 6, 9, -1, 2.5, 'x'], cutoff: '20:45' } };
  const c = cleanSave(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(c.settings.restDays, [0, 6]);
  assert.equal(c.settings.cutoff, '20:45');
  const bad = cleanSave(JSON.parse(JSON.stringify({ ...s, settings: { ...s.settings, restDays: 'mon', cutoff: '25:00' } })));
  assert.equal(bad.settings.restDays, undefined);
  assert.equal(bad.settings.cutoff, undefined);
});

test('rest days count as goal days for the weekly streak, and the streak never counts weeks before the save', () => {
  const s = fresh();
  s.createdAt = new Date(2026, 10, 2).getTime(); // Mon 2 Nov 2026
  const goalOn = (y: number, m: number, d: number) => { s.days[dayKey(new Date(y, m, d, 12).getTime())] = { quizzes: 2, min: 20, correct: 1, total: 2, goal: true }; };
  s.settings.restDays = [0, 6, 3, 4]; // Sun, Sat, Wed, Thu: only Mon, Tue, Fri can hold quizzes
  goalOn(2026, 10, 9); goalOn(2026, 10, 10); // week of 9 Nov: 2 goal days + 4 rest days
  assert.equal(liveStreak(s, new Date(2026, 10, 15, 20).getTime()), 1); // Sun 15 Nov: that week reached 4
  s.settings.restDays = [0, 1, 2, 3, 4, 5, 6]; // every day a rest day: the week of 2 Nov has no real goal day, so no free week
  assert.equal(liveStreak(s, new Date(2026, 10, 15, 20).getTime()), 1);
  assert.equal(liveStreak(s, new Date(2026, 10, 22, 20).getTime()), 1); // an all-rest week in progress keeps it, adds nothing
  delete s.settings.restDays;
  assert.equal(liveStreak(s, new Date(2026, 10, 15, 20).getTime()), 0); // without rest days 2 goal days are not a week
});

test('an early-morning cut-off is ignored (it would block the whole day)', () => {
  mockStorage({}); resetUnlimitedCache();
  const s = fresh();
  s.settings.cutoff = '00:30';
  assert.equal(pastCutoff(s, new Date(2026, 10, 16, 10).getTime()), false);
  assert.equal(cleanSave(JSON.parse(JSON.stringify(s))).settings.cutoff, undefined);
  s.settings.cutoff = '12:00';
  assert.equal(pastCutoff(s, new Date(2026, 10, 16, 12, 0).getTime()), true);
});

test('open-answer time counts toward the daily limit but is not a quiz, at most 30 minutes at a time', () => {
  mockStorage({}); resetUnlimitedCache();
  const s = fresh();
  addStudyTime(s, 12 * 60000, t0);
  const d = s.days[dayKey(t0)];
  assert.equal(d.min, 12); assert.equal(d.quizzes, 0);
  addStudyTime(s, 5 * 3600000, t0); // a tab left open: capped
  assert.equal(s.days[dayKey(t0)].min, 42);
  addStudyTime(s, -5, t0); addStudyTime(s, NaN, t0);
  assert.equal(s.days[dayKey(t0)].min, 42);
});
