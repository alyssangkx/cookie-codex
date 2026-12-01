# A PSLE 2027 revision plan on the site (design, 1 Dec 2026)

Status: steps 1-3 **built 1 Dec 2026** (owner asked; neutral defaults while the questions below are open: the banner shows the calendar and phase, rest days and the cut-off are off until a parent sets them). Steps 4-6 not built. Source: The Singapore Syllabus, "PSLE Revision Plan 2027"
(published 8 Nov 2026, updated 23 Nov 2026), checked against MOE's 2027 school terms. Builds on
[game-design.md](game-design.md) (PSLE countdown, parent-set daily cap), [mock-paper-design.md](mock-paper-design.md)
(ADR 0013) and [learning-loop-design.md](learning-loop-design.md).

## The calendar

| What | 2027 | Status |
|---|---|---|
| Term 1 | Mon 4 Jan to Fri 12 Mar | MOE, confirmed |
| March holidays | 13 to 21 Mar | confirmed |
| Term 2 | 22 Mar to 28 May | confirmed |
| June holidays | 29 May to 27 Jun | confirmed |
| Term 3 | 28 Jun to 3 Sep | confirmed |
| September holidays | 4 to 12 Sep | confirmed |
| Orals | mid-August (12-13 Aug in 2026) | expected; SEAB has not published 2027 |
| Listening | mid-September (15 Sep in 2026) | expected |
| Written papers | late September (24-30 Sep in 2026) | expected |

The exam days are guesses until SEAB publishes them, so they live in one data file the owner edits
(`site/src/data/psle-2027.json`), never in code.

## The four phases, and what the site does in each

| Phase | The plan says | The site has today | To build |
|---|---|---|---|
| 1. Close gaps (Jan to May) | Top 3 weak areas per subject; revise each new P6 topic within a week of teaching; error log; one timed section a week | "Suggested for you" weak cards (`suggest.ts`); the parent "assign" (up to 10 sub-topics); wrong answers come back after 1, 3 and 7 days (the error log); WA/SA papers | A **"Top 3 to fix" card per subject** from the last 14 days' wrong answers (counts already in `recentAccuracy`/mistake tags); the parent sees the same three |
| 2. Full papers (June holidays, July) | One full timed paper per subject per week, corrected the next day; two rest days a week | WA/SA papers (mixed topics, timed, submit then review) | **Mock paper mode** (ADR 0013: sections in paper order, real timings, marks); a **weekly paper goal** in the June holidays ("Maths paper: done this week"); **rest days** a parent sets (no quiz on those days, Daily Review optional) |
| 3. Prelims and orals (August) | Sort lost marks into "did not know", "slipped", "ran out of time"; pick 3 fixes per subject; retest in two weeks | Blank and time-ran-out answers are already recorded (`LEFT_BLANK`, `ran_out_of_time` tags) | On a paper's review screen, one tap per wrong answer: **"I didn't know" / "I slipped"** (time is automatic); a **fix list** of the 3 sub-topics with the most marks lost, sent as the revision test (exists: `REVISION_MAX`) and **re-checked 14 days later** |
| 4. Light review (September) | Fix list only; no new material in the final week; sleep 9+ hours | Daily cap (45-180 minutes); Daily Review | A **final-week mode** from the data file's date: new tiers and new papers closed, Daily Review and the fix list stay open; an optional **evening cut-off** a parent sets (no quizzes after, e.g., 8.30pm) |

Across the year: a **phase banner and countdown** on the home and train pages ("Term 2 · 17 weeks to the written
papers · this week: revise the topics taught in school") from the same data file. It is the game-design PSLE countdown,
with the phase added.

## Not covered (be honest with parents)

Oral and listening are 30% of English and 35% of Chinese. Composition is another 20-25%. The site covers none of them
yet (listening needs audio, ADR in roadmap-2027; oral needs speech). The banner should say so in the August phase and point to
school practice, not imply the site covers them.

## Build order (each step ships alone)

1. **Data file + phase banner + countdown** (S). `psle-2027.json` (terms, holidays, expected exam days, phase start
   dates), a pure `phase(date)` in a new `lib/plan.ts` with tests, the banner on home and train.
2. **Top 3 to fix per subject** (S). A pure function over the save (wrong answers in the last 14 days, weighted by how
   often), shown on the subject page and the parent page.
3. **Rest days and evening cut-off** (S). Two optional parent settings (no schema bump: optional fields, as
   `dailyQuizCap`), enforced through `dayBlock()` like the daily cap.
4. **Mock paper mode** (L). ADR 0013, already designed; the June holidays are its deadline (29 May 2027).
5. **"Didn't know / slipped" on the paper review, and the fix list with a 14-day re-check** (M). Stored on the
   question state (optional field), the fix list uses the revision test that exists.
6. **Final-week mode** (S). From the data file's dates; Daily Review and the fix list only.

Steps 1-3 can ship in December so the plan is live from 4 January 2027.

## Questions for the owner

- Follow this plan as the site's default, or keep the site neutral and only show the calendar?
- Rest days: a parent setting, or a default of one rest day a week?
- Evening cut-off: wanted, and what default?
- Final-week mode: close new tiers automatically, or only suggest it?
- Mock papers before June 2027: Maths and Science first (fully MCQ-playable), English and Chinese without open sections?
