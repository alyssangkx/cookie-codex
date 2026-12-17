// Open-ended answers, self-check mode (docs/open-ended-design.md, build step 3). Pure: the page (/open/) does the DOM,
// store.ts the storage, the database the rest (migration 017: oe_session, oe_submit, oe_ticks).
import { safeSignedUrl } from './pastpaper.ts';

export const OE_MAX_ZH = 300; // characters in the box (the database's hard stop is 1,200)
export const OE_SESSION = 3; // questions a session (one passage)
export const DRAFT_KEY = 'oe-draft'; // kv: the answer being typed, kept over a reload or a locked phone
/** Shown when the parent has not yet agreed to the privacy notice that covers written answers (migration 019). */
export const CONSENT_NOTE = 'Ask your grown-up to agree to the updated privacy notice on the parent page. Then you can write answers here.';
const DRAFT_DAYS = 7;
const ID_RE = /^pp-[0-9a-f]{10}$/;

export interface OeItem { id: string; stem: string; marks: number; seq: number | null; answered: boolean; pictures: string[]; texts: string[] }

/** A day block that stops open answers: the time limit, the evening cut-off and a rest day do; the quiz limit does not
 *  (open answers are not quizzes; they count toward the time limit only). */
export const blocksOpen = (b: string | null) => !!b && b !== 'quizzes';

/** The section is shown when it has approved questions and is switched on (or for the unlimited test account). */
export function openVisible(counts: Record<string, unknown>, sub: string, unlimited: boolean) {
  const n = counts[sub];
  return typeof n === 'number' && n > 0 && (counts._live === true || unlimited);
}

/** Characters a child has typed (spaces at the ends do not count). */
export const charCount = (t: string) => [...t.trim()].length;
/** Hand in only a real answer, not mid-way through a pinyin syllable, and within the box's limit. */
export const canHandIn = (t: string, composing: boolean) => !composing && charCount(t) > 0 && charCount(t) <= OE_MAX_ZH;

/** One served question, checked: a well-formed id and stem, whole marks, and every picture a signed URL of our project. */
export function toItem(row: unknown, supabaseUrl: string): OeItem | null {
  const r = row as { id?: unknown; stem?: unknown; marks?: unknown; seq?: unknown; answered?: unknown; figures?: unknown };
  if (!r || typeof r.id !== 'string' || !ID_RE.test(r.id) || typeof r.stem !== 'string' || !r.stem.trim()) return null;
  if (!Number.isInteger(r.marks) || (r.marks as number) < 1 || (r.marks as number) > 12) return null;
  const figs = Array.isArray(r.figures) ? r.figures as { url?: unknown; text?: unknown; path?: unknown }[] : [];
  // a passage turned into text (pp-serve passes {text} with no URL) is shown as text; anything else must be our signed picture
  const isText = (f: { text?: unknown; path?: unknown }) => typeof f?.text === 'string' && f.text.trim() !== '' && f.path === undefined;
  const texts = figs.filter(isText).map((f) => (f.text as string).trim());
  const pictures = figs.filter((f) => !isText(f)).map((f) => (typeof f?.url === 'string' && safeSignedUrl(f.url, supabaseUrl) ? f.url : null));
  if (pictures.some((p) => p === null)) return null; // a page we cannot show: leave the question out
  return { id: r.id, stem: r.stem.trim(), marks: r.marks as number, seq: Number.isInteger(r.seq) ? r.seq as number : null,
           answered: r.answered === true, pictures: pictures as string[], texts };
}

/** The draft for this player and question, if it is recent; otherwise empty. */
export function draftFor(raw: string | null, owner: string, qid: string, now: number) {
  try {
    const d = JSON.parse(raw ?? 'null') as { owner?: unknown; qid?: unknown; text?: unknown; ts?: unknown } | null;
    if (d && d.owner === owner && d.qid === qid && typeof d.text === 'string' && typeof d.ts === 'number'
        && now - d.ts < DRAFT_DAYS * 86_400_000) return d.text.slice(0, OE_MAX_ZH * 2);
  } catch { /* not ours */ }
  return '';
}
export const draftJson = (owner: string, qid: string, text: string, now: number) => JSON.stringify({ owner, qid, text, ts: now });

/** The checklist ticks as point ids ("p1", "p3"), for oe_ticks. */
export const ticksFrom = (checked: boolean[]) => checked.flatMap((c, i) => (c ? [`p${i + 1}`] : []));

/** What oe_submit returned, checked (the key and the checklist are shown only after the answer). */
export function toFeedback(x: unknown): { id: number; key: string; checklist: string[]; marks: number } | null {
  const r = x as { id?: unknown; key?: unknown; checklist?: unknown; marks?: unknown };
  if (!r || !Number.isInteger(r.id) || typeof r.key !== 'string' || !Array.isArray(r.checklist)
      || !r.checklist.every((c) => typeof c === 'string') || !Number.isInteger(r.marks)) return null;
  return { id: r.id as number, key: r.key, checklist: r.checklist as string[], marks: r.marks as number };
}
