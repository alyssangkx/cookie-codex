// Mock papers (docs/mock-paper-design.md, ADR 0013): PSLE Paper 2 shaped papers on the paper runner. Pure rules only:
// the blueprint (the one place the numbers live), marks, the clock, navigation units, scoring and the AL estimate. The
// draft shape and its kv storage are in paper.ts; the draw is pickMock in pick.ts; the screens are in pages/quiz.
import english from '../data/mockpaper/english.json' with { type: 'json' };
import chinese from '../data/mockpaper/chinese.json' with { type: 'json' };
import { alBand } from './crumbs.ts';

export type MockSubject = 'english' | 'chinese';
export const MOCK_SUBJECTS: readonly MockSubject[] = ['english', 'chinese'];
export const isMockSubject = (x: unknown): x is MockSubject => x === 'english' || x === 'chinese';
/** Switched on for every child (owner, 19 Dec 2026: the Test Player tries it first). False: only the unlimited test account. */
export const MOCK_LIVE = false;
export const mockOpen = (unlimited: boolean, live = MOCK_LIVE) => live || unlimited;

export interface Section {
  id: string;
  booklet?: string;
  subTopics: string[];
  title: string;
  instruction: string;
  questions: number;
  marksPerQuestion: number | null;
  totalMarksForSection?: number;
  wholeSets: boolean;
  blanksPerSet?: number;
  answerKind: string;
  available: boolean;
  note?: string;
  reason?: string;
}
export interface Blueprint {
  subject: MockSubject;
  paper: string;
  totalMarks: number;
  minutes: number;
  startingMarks: number;
  sections: Section[];
}

/** The blueprint of a subject, as written in site/src/data/mockpaper/. */
export const loadBlueprint = (subject: MockSubject): Blueprint => (subject === 'chinese' ? chinese : english) as unknown as Blueprint;

/** Marks of a full section: questions x marks each (a section with no per-question marks states its total). */
export const sectionMarks = (s: Section) => (s.marksPerQuestion != null ? s.questions * s.marksPerQuestion : s.totalMarksForSection ?? 0);
export const availableSections = (bp: Blueprint) => bp.sections.filter((s) => s.available);
/** The marks the paper can cover today: the available sections only (English 60 of 90, Chinese 58 of 90). */
export const coveredMarks = (bp: Blueprint) => availableSections(bp).reduce((n, s) => n + sectionMarks(s), 0);
export const allMarks = (bp: Blueprint) => bp.sections.reduce((n, s) => n + sectionMarks(s), 0);
/** Sections the paper leaves out for now (the AL band is then an estimate). */
export const missingSections = (bp: Blueprint) => bp.sections.filter((s) => !s.available);

/** A short fingerprint of what shapes a paper (ids, marks, availability), kept in the draft. A live paper copies its marks
 * and never reads the blueprint again, so a later edit cannot change it; the version only says it differs. */
export function blueprintVersion(bp: Blueprint): string {
  const str = JSON.stringify([bp.subject, bp.totalMarks, bp.minutes, bp.sections.map((s) => [s.id, s.subTopics, s.questions, s.marksPerQuestion, s.available])]);
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = (Math.imul(h, 33) ^ str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Minutes for a paper covering `marks` of the blueprint's total: the paper's minutes scaled by the marks covered
 * (English 110 x 60/90 = 74), so a shorter paper is not easier on time. Extra time (x1.5) is applied by the caller's factor. */
export const mockMinutes = (bp: Blueprint, marks: number, factor = 1) => Math.max(1, Math.ceil((bp.minutes * marks * factor) / bp.totalMarks));

/** One section of a drawn paper, copied into the draft (so the marks never change under a live paper). */
export interface DraftSection { id: string; title: string; instruction: string; ids: string[]; marksEach: number; marks: number; groups?: string[] }

/** The drawn paper as draft sections, from pickMock's result: the marks follow the questions actually drawn. */
export function draftSections(bp: Blueprint, drawn: { sectionId: string; ids: string[]; groups?: string[] }[]): DraftSection[] {
  return drawn.flatMap((d) => {
    const s = bp.sections.find((x) => x.id === d.sectionId);
    if (!s || !d.ids.length) return [];
    const each = s.marksPerQuestion ?? 0;
    return [{ id: s.id, title: s.title, instruction: s.instruction, ids: d.ids, marksEach: each, marks: each * d.ids.length, ...(d.groups?.length ? { groups: d.groups } : {}) }];
  });
}
export const draftMarks = (secs: readonly DraftSection[]) => secs.reduce((n, s) => n + s.marks, 0);

/** Shape check of a draft's sections against its ids: every id in exactly one section, in the same order. */
export function sectionsMatch(secs: unknown, ids: readonly string[]): secs is DraftSection[] {
  if (!Array.isArray(secs) || !secs.length) return false;
  const flat: string[] = [];
  for (const s of secs as DraftSection[]) {
    if (!s || typeof s.id !== 'string' || typeof s.title !== 'string' || typeof s.instruction !== 'string'
      || !Array.isArray(s.ids) || !s.ids.every((x) => typeof x === 'string')
      || typeof s.marksEach !== 'number' || !Number.isFinite(s.marksEach) || s.marksEach < 0
      || typeof s.marks !== 'number' || s.marks !== s.marksEach * s.ids.length) return false;
    flat.push(...s.ids);
  }
  return flat.length === ids.length && flat.every((x, k) => x === ids[k]);
}

/** A question item a mock paper can show: a typed one, or 4 options (8 for a dialogue). Unlike a WA/SA paper, sets and typed items are allowed. */
export const mockOk = (q: { options: unknown[]; typed?: unknown }) => !!q.typed || q.options.length === 4 || q.options.length === 8;

/** The screens of a paper: a question set read as one passage is one unit; every other question is a unit of its own. Units
 * are runs of consecutive ids with the same (non-null) group. Returns [from, to) index ranges in paper order. */
export function mockUnits(ids: readonly string[], groupOf: (id: string) => string | null | undefined): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let k = 0; k < ids.length; k++) {
    const g = groupOf(ids[k]);
    const last = out[out.length - 1];
    if (g && last && last.to === k && groupOf(ids[k - 1]) === g) last.to = k + 1;
    else out.push({ from: k, to: k + 1 });
  }
  return out;
}
export const unitIndex = (units: readonly { from: number; to: number }[], k: number) => Math.max(0, units.findIndex((u) => k >= u.from && k < u.to));

// ------------------------------------------------------------------ scoring

export type Status = 'right' | 'wrong' | 'blank';
/** One section's result, kept on the finished attempt and shown on the result screen. */
export interface SectionResult { id: string; title: string; marks: number; gained: number; answered: number; blank: number; wrong: string[] }
export interface MockResult {
  subject: MockSubject; covered: number; gained: number; estimated: boolean; sections: SectionResult[];
}

/** Score by section: a right answer earns the section's marks per question; wrong and blank earn none. `status` is by question id. */
export function scoreMock(secs: readonly DraftSection[], status: Readonly<Record<string, Status | undefined>>, subject: MockSubject, estimated: boolean): MockResult {
  const sections = secs.map((s) => {
    const st = s.ids.map((id) => status[id] ?? 'blank');
    const right = st.filter((x) => x === 'right').length, blank = st.filter((x) => x === 'blank').length;
    return { id: s.id, title: s.title, marks: s.marks, gained: right * s.marksEach, answered: s.ids.length - blank, blank,
      wrong: s.ids.filter((id, k) => st[k] === 'wrong') };
  });
  return { subject, covered: draftMarks(secs), gained: sections.reduce((n, s) => n + s.gained, 0), estimated, sections };
}

/** The AL band of the marks gained over the marks covered (crumbs.ts alBand: the same cut-offs as every paper). */
export const mockBand = (r: Pick<MockResult, 'gained' | 'covered'>) => alBand(r.gained, r.covered);

/** "AL 3" or, while sections are missing, "AL 3 (estimate: Editing and Comprehension (Open-ended) not included)". The label
 * stays next to the number: an estimate must never read as a prediction. */
export function bandText(r: Pick<MockResult, 'gained' | 'covered' | 'estimated'>, missing: readonly string[]): string {
  const al = `AL ${mockBand(r)}`;
  if (!r.estimated || !missing.length) return al;
  return `${al} (estimate: ${missing.join(', ')} not included)`;
}

/** Keep an attempt's optional `mock` record small and well-formed (cleansave.ts and tests share it). */
export function cleanMock(v: unknown): MockResult | null {
  const m = v as Partial<MockResult> | null;
  if (!m || typeof m !== 'object' || !isMockSubject(m.subject) || !Array.isArray(m.sections)) return null;
  const n = (x: unknown, hi = 1000) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(0, x)) : 0);
  const sections = m.sections.slice(0, 20).map((s: Partial<SectionResult>) => ({
    id: String(s?.id ?? '').slice(0, 60), title: String(s?.title ?? '').slice(0, 80), marks: n(s?.marks), gained: n(s?.gained),
    answered: n(s?.answered), blank: n(s?.blank), wrong: Array.isArray(s?.wrong) ? s.wrong.filter((x) => typeof x === 'string').slice(0, 100).map((x) => x.slice(0, 60)) : [],
  }));
  return { subject: m.subject, covered: n(m.covered), gained: Math.min(n(m.gained), n(m.covered)), estimated: m.estimated === true, sections };
}
