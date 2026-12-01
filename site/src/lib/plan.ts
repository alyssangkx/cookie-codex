// PSLE 2027 revision plan (docs/revision-plan-2027.md, steps 1-2). Pure: the calendar comes from data/psle-2027.json,
// the save from store.ts; no DOM, no storage.
import type { SaveV1 } from './store.ts';

export interface Span { name: string; start: string; end: string }
export interface Phase extends Span { id: string; focus: string }
export interface Plan { periods: Span[]; exams: (Span & { expected?: boolean })[]; phases: Phase[] }

const DAY = 86_400_000;
/** Local YYYY-MM-DD of a time (the same day key the save uses). */
export const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const within = (day: string, x: Span) => x.start <= day && day <= x.end;

export const phaseOn = (plan: Plan, now: number) => plan.phases.find((p) => within(ymd(now), p)) ?? null;
export const periodOn = (plan: Plan, now: number) => plan.periods.find((p) => within(ymd(now), p)) ?? null;

/** Whole days from today to a YYYY-MM-DD date (0 on the day, negative after it); null for a bad date. */
export function daysTo(date: string, now: number) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  if (!m) return null;
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const d = new Date(now); const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((target - start) / DAY);
}

/** "N weeks" (from two weeks out) or "N days": the one wording the banner and the parent page share. */
export const timeLeft = (days: number) =>
  days < 14 ? `${days} day${days === 1 ? '' : 's'}` : `${Math.round(days / 7)} weeks`;

/**
 * The banner: where the year is and what this stretch is for. Counts to the first written paper in the calendar file
 * (expected dates until SEAB publishes them; the owner edits the file), and says so while the papers are on. Null outside
 * the plan.
 */
export function banner(plan: Plan, now: number): { title: string; focus: string } | null {
  const phase = phaseOn(plan, now);
  if (!phase) return null;
  const papers = plan.exams.find((e) => e.name === 'Written papers');
  const period = periodOn(plan, now);
  const left = papers ? daysTo(papers.start, now) : null;
  const end = papers ? daysTo(papers.end, now) : null;
  const count = left == null || end == null || end < 0 ? ''
    : left <= 0 ? 'The written papers are on this week'
    : `${timeLeft(left)} to the written papers`;
  const parts = [period?.name, phase.name, count].filter((x, i, all): x is string => !!x && all.indexOf(x) === i); // no name twice
  return { title: parts.join(' · '), focus: phase.focus };
}

export const FIX_DAYS = 14;
/**
 * Top weak sub-topics of one subject (step 2): wrong answers in tier quizzes over the last FIX_DAYS days, most first,
 * ties broken by lower accuracy. Only sub-topics in `subIds` (the subject's), at most `n`.
 */
export function topToFix(s: SaveV1, subIds: Set<string>, now: number, n = 3) {
  const by = new Map<string, { wrong: number; total: number }>();
  for (const a of s.attempts) {
    if (a.open || a.mode !== 'tier' || !a.sub || !subIds.has(a.sub) || now - a.ts > FIX_DAYS * DAY) continue;
    const e = by.get(a.sub) ?? { wrong: 0, total: 0 };
    e.wrong += Math.max(0, a.total - a.score); e.total += a.total;
    by.set(a.sub, e);
  }
  return [...by].filter(([, e]) => e.wrong > 0)
    .map(([sub, e]) => ({ sub, wrong: e.wrong, acc: e.total ? Math.round((100 * (e.total - e.wrong)) / e.total) : 0 }))
    .sort((a, b) => b.wrong - a.wrong || a.acc - b.acc || a.sub.localeCompare(b.sub))
    .slice(0, n);
}
