import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openVisible, charCount, canHandIn, toItem, draftFor, draftJson, ticksFrom, toFeedback, blocksOpen, OE_MAX_ZH } from './open.ts';

const SB = 'https://kxxnipzejmyctnziojzd.supabase.co';
const signed = (p: string) => `${SB}/storage/v1/object/sign/pp-figures/${p}?token=abc`;

test('the section shows only with approved questions, and only for the test account until switched on', () => {
  assert.equal(openVisible({ 'chi-yuedu-open-text': 12 }, 'chi-yuedu-open-text', false), false);
  assert.equal(openVisible({ 'chi-yuedu-open-text': 12 }, 'chi-yuedu-open-text', true), true);
  assert.equal(openVisible({ 'chi-yuedu-open-text': 12, _live: true }, 'chi-yuedu-open-text', false), true);
  assert.equal(openVisible({ 'chi-yuedu-open-text': 0, _live: true }, 'chi-yuedu-open-text', true), false);
  assert.equal(openVisible({}, 'chi-yuedu-open-text', true), false);
});

test('hand in only a real answer, never mid-syllable, within the limit', () => {
  assert.equal(charCount('  因为小狗走丢了  '), 7);
  assert.equal(canHandIn('   ', false), false);
  assert.equal(canHandIn('因为', true), false); // the pinyin keyboard is still composing
  assert.equal(canHandIn('因为', false), true);
  assert.equal(canHandIn('字'.repeat(OE_MAX_ZH + 1), false), false);
});

test('a served question is checked: id, stem, marks and our own signed pictures', () => {
  const ok = { id: 'pp-0123456789', stem: ' 作者为什么哭了？ ', marks: 2, seq: 36, answered: false, figures: [{ path: 'oe/a.webp', url: signed('oe/a.webp') }] };
  assert.deepEqual(toItem(ok, SB), { id: 'pp-0123456789', stem: '作者为什么哭了？', marks: 2, seq: 36, answered: false, pictures: [signed('oe/a.webp')], texts: [] });
  assert.deepEqual(toItem({ ...ok, figures: [{ text: ' 一篇短文 ' }] }, SB)!.texts, ['一篇短文']); // a text passage is kept, not dropped
  assert.equal(toItem({ ...ok, figures: [{ text: 'x', path: 'oe/a.webp' }] }, SB), null); // both: not a text figure, and unsigned
  assert.equal(toItem({ ...ok, id: 'x' }, SB), null);
  assert.equal(toItem({ ...ok, marks: 0 }, SB), null);
  assert.equal(toItem({ ...ok, figures: [{ path: 'oe/a.webp' }] }, SB), null); // an unsigned page
  assert.equal(toItem({ ...ok, figures: [{ url: 'https://evil.example/x.webp' }] }, SB), null);
  assert.equal(toItem({ ...ok, key: 'SECRET' }, SB)!.hasOwnProperty('key'), false); // nothing else is carried over
});

test('a draft belongs to one player and one question, and goes stale after a week', () => {
  const now = 1_800_000_000_000;
  const raw = draftJson('kid-1', 'pp-0123456789', '因为', now);
  assert.equal(draftFor(raw, 'kid-1', 'pp-0123456789', now + 1000), '因为');
  assert.equal(draftFor(raw, 'kid-2', 'pp-0123456789', now), '');
  assert.equal(draftFor(raw, 'kid-1', 'pp-9999999999', now), '');
  assert.equal(draftFor(raw, 'kid-1', 'pp-0123456789', now + 8 * 86_400_000), '');
  assert.equal(draftFor('not json', 'kid-1', 'pp-0123456789', now), '');
});

test('ticks and the submit reply', () => {
  assert.deepEqual(ticksFrom([true, false, true]), ['p1', 'p3']);
  assert.deepEqual(toFeedback({ id: 7, key: '因为……', checklist: ['说出原因'], marks: 2 }), { id: 7, key: '因为……', checklist: ['说出原因'], marks: 2 });
  assert.equal(toFeedback({ id: 7, key: 'x', checklist: [1], marks: 2 }), null);
});

test('open answers stop at the time limit, the cut-off and a rest day, not at the quiz limit', () => {
  assert.equal(blocksOpen(null), false);
  assert.equal(blocksOpen('quizzes'), false);
  for (const b of ['time', 'late', 'rest']) assert.equal(blocksOpen(b), true);
});
