import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phaseOn, periodOn, daysTo, banner, timeLeft, topToFix, FIX_DAYS, type Plan } from './plan.ts';
import { fresh } from './store.ts';
import data from '../data/psle-2027.json' with { type: 'json' };

const plan = data as unknown as Plan;
const at = (y: number, m: number, d: number, h = 10) => new Date(y, m - 1, d, h).getTime();
const DAY = 86_400_000;

test('the calendar data is well formed: phases and periods in order, no gaps or overlaps in the phases', () => {
  for (const list of [plan.phases, plan.periods]) {
    for (const x of list) assert.ok(x.start <= x.end, `${x.name} ends before it starts`);
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].end < list[i].start, `${list[i].name} overlaps`);
  }
  for (let i = 1; i < plan.phases.length; i++) {
    const next = new Date(plan.phases[i - 1].end + 'T12:00:00'); next.setDate(next.getDate() + 1);
    const want = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
    assert.equal(plan.phases[i].start, want, `a gap before ${plan.phases[i].name}`);
  }
});

test('phase and period on a day', () => {
  assert.equal(phaseOn(plan, at(2026, 12, 15))?.id, 'prep');
  assert.equal(phaseOn(plan, at(2027, 1, 4))?.id, 'gaps');
  assert.equal(periodOn(plan, at(2027, 1, 4))?.name, 'Term 1');
  assert.equal(phaseOn(plan, at(2027, 6, 10))?.id, 'papers');
  assert.equal(periodOn(plan, at(2027, 6, 10))?.name, 'June holidays');
  assert.equal(phaseOn(plan, at(2027, 8, 20))?.id, 'prelims');
  assert.equal(phaseOn(plan, at(2027, 9, 20))?.id, 'final');
  assert.equal(phaseOn(plan, at(2027, 10, 5)), null);
});

test('days to the papers count whole local days', () => {
  assert.equal(daysTo('2027-09-30', at(2027, 9, 30, 23)), 0);
  assert.equal(daysTo('2027-09-30', at(2027, 9, 29, 0)), 1);
  assert.equal(daysTo('2027-09-30', at(2027, 10, 1)), -1);
  assert.equal(daysTo('soon', at(2027, 1, 1)), null);
});

test('the banner names the term, the phase and counts to the first written paper', () => {
  const b = banner(plan, at(2027, 1, 4));
  assert.ok(b);
  assert.match(b!.title, /^Term 1 · Close the gaps · \d+ weeks to the written papers$/);
  assert.match(b!.focus, /top 3/);
  const first = plan.exams.find((e) => e.name === 'Written papers')!.start; // 2027-09-23 in the file
  assert.equal(first, '2027-09-23');
  assert.match(banner(plan, at(2027, 9, 18))!.title, /5 days to the written papers/);
  assert.match(banner(plan, at(2027, 9, 25))!.title, /written papers are on this week/); // not "5 days to" during the papers
  assert.doesNotMatch(banner(plan, at(2027, 9, 30))!.title, /written papers/); // after the last paper: no countdown
  assert.match(banner(plan, at(2026, 12, 15))!.title, /^Before P6 · \d+ weeks to the written papers$/); // no term in December, the name once
  assert.match(banner(plan, at(2027, 8, 20))!.focus, /orals and composition at school/); // the site's papers are Paper 2 only
  assert.equal(banner(plan, at(2027, 11, 1)), null);
  assert.equal(timeLeft(17), '2 weeks'); assert.equal(timeLeft(13), '13 days'); assert.equal(timeLeft(1), '1 day');
});

test('top 3 to fix: most wrong answers in the last 14 days, one subject only', () => {
  const s = fresh(); const now = at(2027, 2, 1);
  const att = (sub: string, score: number, total: number, ago: number, extra = {}) =>
    s.attempts.push({ ts: now - ago * DAY, mode: 'tier', sub, tier: 'b', score, total, ms: 1, tags: [], ...extra });
  att('frac', 4, 10, 1); att('frac', 7, 10, 2); // 9 wrong
  att('ratio', 5, 10, 3); // 5 wrong
  att('rate', 9, 10, 1); att('rate', 6, 10, 1); // 5 wrong, but better accuracy than ratio
  att('area', 2, 10, FIX_DAYS + 1); // too old
  att('sci', 0, 10, 1); // another subject
  att('dec', 0, 10, 1, { open: true }); // unfinished
  att('perfect', 10, 10, 1); // nothing wrong
  s.attempts.push({ ts: now - DAY, mode: 'paper', topics: ['frac'], score: 0, total: 20, ms: 1, tags: [] }); // papers: no sub
  const subs = new Set(['frac', 'ratio', 'rate', 'area', 'dec', 'perfect']);
  assert.deepEqual(topToFix(s, subs, now).map((x) => x.sub), ['frac', 'ratio', 'rate']);
  assert.deepEqual(topToFix(s, subs, now)[0], { sub: 'frac', wrong: 9, acc: 55 });
  assert.deepEqual(topToFix(fresh(), subs, now), []);
});
