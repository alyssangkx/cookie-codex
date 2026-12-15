-- Cookie Codex, migration 017: open-ended answers (English Comprehension OE, Chinese 阅读理解二), build step 1 of
-- docs/open-ended-design.md (ADR 0014, accepted 15 Dec 2026). APPLIED to the live project 15 Dec 2026 (owner asked; verified: question
-- counts unchanged, oe_* functions present, marking off, no client grants on the tables, the quiz readers skip open rows).
-- No child may type an answer before the privacy notice and consent version change (design step 7) are live.
-- Apply with:  supabase db query --remote --yes -f supabase/migrations/017_oe_answers.sql   (never `db push`).
-- Test: scripts/accounts/sqltest.sh applies it after 016 and runs test_oe.sql.
--
-- What it adds:
--   * pp_items.kind 'open': a past-paper open-ended question (no options, answer 0, no accept list: its key lives only in
--     oe_rubrics). pp_counts, pp_pool, pp_serve and pp_seen are re-created to skip open rows: the quiz cannot play them,
--     so they must not count towards tiers or spend the serve quota (the answer page, step 3, gets its own read path).
--   * public.oe_rubrics (service role only): the school key, the marking points, the child's checklist lines, total marks,
--     approved. A question takes answers only while its rubric is approved and its pp_items row is active.
--   * public.oe_answers (service role only): one row per typed answer, 90 days. No client reads or writes it directly.
--   * public.oe_submit(qid, answer, ticks): the child's only write path. Returns the key and the checklist (shown at once;
--     the mark comes later from the home-server worker, design step 4).
--   * public.oe_results(since): the child's own rows, unapplied marks first. public.oe_applied(ids): the device took them.
--   * public.oe_for_parent(child): a parent's own child's rows (the admin: any child's), for the parent page.
--   * private.purge_oe(): deletes expired rows (run nightly with the other purge jobs).
--   * self-check mode (build step 3, 15 Dec 2026): private.oe_settings.marking is false until the home-server marker
--     exists; answers are then stored 'skipped' (no queue). oe_session(sub, n) serves a set of open questions (never the
--     key), oe_ticks(id, ticks) saves the child's self-check ticks, oe_progress(sub) counts answered questions.
--   * question_reports.kind 'mark': "I think my mark is wrong" (design step 6).
-- Limits (design section 3): 12 answers per child per day, 3 per child per question per 7 days, 40 per family per day,
-- 400 open rows in the queue, 1,200 characters.

begin;

-- ---------------------------------------------------------------- pp_items: the open kind
alter table public.pp_items drop constraint pp_items_kind_check;
alter table public.pp_items add constraint pp_items_kind_check check (kind in ('mcq', 'typed', 'open'));
alter table public.pp_items drop constraint pp_items_options_check;
alter table public.pp_items drop constraint pp_items_answer_check;
alter table public.pp_items drop constraint pp_items_typed_check;
alter table public.pp_items add constraint pp_items_options_check check (
  jsonb_typeof(options) = 'array' and (
    (kind in ('typed', 'open') and jsonb_array_length(options) = 0)
    or (kind = 'mcq' and (jsonb_array_length(options) = 4 or (subtopic = 'chi-dialogue-mcq' and jsonb_array_length(options) = 8)))));
alter table public.pp_items add constraint pp_items_answer_check check (
  (kind in ('typed', 'open') and answer = 0)
  or (kind = 'mcq' and answer >= 0 and answer < (case when jsonb_typeof(options) = 'array' then jsonb_array_length(options) else 4 end)));
-- a typed row has its accepted answers; an MCQ or open row has neither field (an open key is in oe_rubrics only)
alter table public.pp_items add constraint pp_items_typed_check check (
  (kind = 'typed' and accept is not null) or (kind in ('mcq', 'open') and accept is null and scaffold is null));

-- ---------------------------------------------------------------- rubrics (private)
create table public.oe_rubrics (
  qid         text primary key references public.pp_items (id) on delete cascade,
  key_text    text not null check (length(btrim(key_text)) between 1 and 4000),
  points      jsonb not null check (jsonb_typeof(points) = 'array' and jsonb_array_length(points) between 1 and 12),
  child_lines jsonb not null check (jsonb_typeof(child_lines) = 'array' and jsonb_array_length(child_lines) between 1 and 12),
  marks       smallint not null check (marks between 1 and 12),
  version     smallint not null default 1 check (version >= 1),
  approved    boolean not null default false
);
alter table public.oe_rubrics enable row level security;
revoke all on public.oe_rubrics from public, anon, authenticated;
grant all on public.oe_rubrics to service_role;

-- ---------------------------------------------------------------- answers (private)
create table public.oe_answers (
  id            bigint generated always as identity primary key,
  child         uuid not null references public.profiles (id) on delete cascade,
  family        uuid not null,                                  -- the child's parent_id at submit (family limit)
  qid           text not null check (qid ~ '^pp-[0-9a-f]{10}$'),
  lang          text not null check (lang in ('en', 'zh')),
  answer        text not null check (length(btrim(answer)) between 1 and 1200),
  marks_avail   smallint not null check (marks_avail between 1 and 12),
  self_ticks    jsonb check (self_ticks is null or (jsonb_typeof(self_ticks) = 'array' and jsonb_array_length(self_ticks) <= 12)),
  resubmit_of   bigint references public.oe_answers (id) on delete set null,
  submitted_at  timestamptz not null default now(),
  status        text not null default 'queued' check (status in ('queued', 'claimed', 'marked', 'failed', 'skipped')),
  claimed_at    timestamptz,
  claim_id      uuid,
  tries         smallint not null default 0 check (tries between 0 and 10),
  marked_at     timestamptz,
  marks_awarded smallint check (marks_awarded >= 0 and marks_awarded <= marks_avail),
  result        jsonb,
  model         text,
  rubric_ver    smallint not null,
  confidence    text check (confidence in ('high', 'medium', 'low')),
  applied_at    timestamptz,
  expires_at    timestamptz not null default now() + interval '90 days'
);
create index oe_answers_queue_idx on public.oe_answers (submitted_at) where status in ('queued', 'claimed');
create index oe_answers_child_idx on public.oe_answers (child, submitted_at desc);
alter table public.oe_answers enable row level security;
revoke all on public.oe_answers from public, anon, authenticated;
grant all on public.oe_answers to service_role;

-- ---------------------------------------------------------------- marking switch (self-check mode until the marker runs)
create table private.oe_settings (id boolean primary key default true check (id), marking boolean not null default false);
insert into private.oe_settings default values;
alter table private.oe_settings enable row level security;
revoke all on private.oe_settings from public, anon, authenticated;

-- ---------------------------------------------------------------- the child's write path
create function public.oe_submit(p_qid text, p_answer text, p_ticks jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_family uuid;
  v_item public.pp_items;
  v_rub public.oe_rubrics;
  v_prev bigint;
  v_id bigint;
  v_text text := btrim(coalesce(p_answer, ''));
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- a child or the Test Player (a profile); the admin has no profile and cannot submit
  select p.parent_id into v_family from public.profiles p where p.id = v_uid and p.deleted_at is null;
  if v_family is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- the child's own counter first: rate_hit locks its row until commit, so a child's parallel submits run one at a time
  -- and the per-question count below cannot be raced
  if not public.rate_hit('oe:' || v_uid::text, 12, interval '1 day') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  if length(v_text) not between 1 and 1200 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if p_ticks is not null and (jsonb_typeof(p_ticks) <> 'array' or jsonb_array_length(p_ticks) > 12) then
    raise exception 'bad request' using errcode = '22023';
  end if;
  select * into v_item from public.pp_items i where i.id = p_qid and i.active and i.kind = 'open';
  select * into v_rub from public.oe_rubrics r where r.qid = p_qid and r.approved;
  if v_item.id is null or v_rub.qid is null or v_item.subject not in ('english', 'chinese') then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  if (select count(*) from public.oe_answers a where a.child = v_uid and a.qid = p_qid
        and a.submitted_at > now() - interval '7 days') >= 3 then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  if (select marking from private.oe_settings) and (select count(*) from public.oe_answers a where a.status in ('queued', 'claimed')) >= 400 then
    raise exception 'try again tomorrow' using errcode = '53400';
  end if;
  if not public.rate_hit('oef:' || v_family::text, 40, interval '1 day') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  select a.id into v_prev from public.oe_answers a where a.child = v_uid and a.qid = p_qid
   order by a.submitted_at desc limit 1;
  insert into public.oe_answers (child, family, qid, lang, answer, marks_avail, self_ticks, resubmit_of, rubric_ver, status)
  values (v_uid, v_family, p_qid, case v_item.subject when 'english' then 'en' else 'zh' end, v_text, v_rub.marks,
          p_ticks, v_prev, v_rub.version,
          case when (select marking from private.oe_settings) then 'queued' else 'skipped' end)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'key', v_rub.key_text, 'checklist', v_rub.child_lines, 'marks', v_rub.marks);
end $$;
revoke execute on function public.oe_submit(text, text, jsonb) from public, anon;
grant execute on function public.oe_submit(text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------- read paths
create function public.oe_results(p_since timestamptz default null)
returns table (id bigint, qid text, answer text, marks_avail smallint, status text, marks_awarded smallint,
               confidence text, result jsonb, submitted_at timestamptz, marked_at timestamptz, applied_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select a.id, a.qid, a.answer, a.marks_avail, a.status, a.marks_awarded, a.confidence, a.result, a.submitted_at,
           a.marked_at, a.applied_at
      from public.oe_answers a
     where a.child = auth.uid() and a.expires_at > now() and (p_since is null or a.submitted_at >= p_since)
     order by (a.status = 'marked' and a.applied_at is null) desc, a.submitted_at desc
     limit 200;
end $$;
revoke execute on function public.oe_results(timestamptz) from public, anon;
grant execute on function public.oe_results(timestamptz) to authenticated;

create function public.oe_applied(p_ids bigint[])
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_read_pp() or coalesce(cardinality(p_ids), 0) > 200 then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.oe_answers a set applied_at = now()
   where a.id = any (p_ids) and a.child = auth.uid() and a.status = 'marked' and a.applied_at is null;
end $$;
revoke execute on function public.oe_applied(bigint[]) from public, anon;
grant execute on function public.oe_applied(bigint[]) to authenticated;

-- a parent's own (not deleted) child, or the admin (at aal2, as pp_seen and pp_usage_report) for any child
create function public.oe_for_parent(p_child uuid)
returns table (id bigint, qid text, answer text, marks_avail smallint, status text, marks_awarded smallint,
               confidence text, result jsonb, submitted_at timestamptz, marked_at timestamptz,
               question text, key_text text, child_lines jsonb, self_ticks jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not ((coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin' and coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
          or exists (select 1 from public.profiles p left join public.families f on f.parent_id = p.parent_id
                      where p.id = p_child and p.parent_id = auth.uid() and p.deleted_at is null and f.deleted_at is null)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select a.id, a.qid, a.answer, a.marks_avail, a.status, a.marks_awarded, a.confidence, a.result, a.submitted_at, a.marked_at,
           i.stem, r.key_text, r.child_lines, a.self_ticks
      from public.oe_answers a
      left join public.pp_items i on i.id = a.qid
      left join public.oe_rubrics r on r.qid = a.qid
     where a.child = p_child and a.expires_at > now()
     order by a.submitted_at desc
     limit 500;
end $$;
revoke execute on function public.oe_for_parent(uuid) from public, anon;
grant execute on function public.oe_for_parent(uuid) to authenticated;

-- ---------------------------------------------------------------- self-check mode: serving, ticks, progress
-- A set of open questions for the child: one passage (grp) at a time, its unanswered questions in paper order, at most
-- p_n. Never the key or the checklist (oe_submit returns those after the answer). The pp-serve function signs the pictures.
create function public.oe_session(p_subtopic text, p_n int default 3)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_grp text;
begin
  if not private.can_read_pp()
     or not exists (select 1 from public.profiles p where p.id = v_uid and p.deleted_at is null) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_subtopic is null or p_subtopic !~ '^[a-z0-9-]{3,120}$' or coalesce(p_n, 0) not between 1 and 5 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if not public.rate_hit('oes:' || v_uid::text, case when private.pp_trusted() then 600 else 60 end, interval '1 hour') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  -- the passage to work on: the first (in a per-child, per-day order) with a question this child has not answered
  select i.grp into v_grp
    from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
   where i.active and i.kind = 'open' and i.subtopic = p_subtopic
     and not exists (select 1 from public.oe_answers a where a.child = v_uid and a.qid = i.id and a.expires_at > now())
   order by md5(coalesce(i.grp, i.id) || v_uid::text || private.sg_today()::text), i.seq nulls last, i.id
   limit 1;
  return jsonb_build_object('items', coalesce((
    select jsonb_agg(x order by (x->>'seq')::int nulls last, x->>'id') from (
      select jsonb_build_object('id', i.id, 'stem', i.stem, 'marks', r.marks, 'figures', i.figures, 'grp', i.grp,
                                'seq', i.seq, 'year', i.year, 'answered', exists (select 1 from public.oe_answers a
                                  where a.child = v_uid and a.qid = i.id and a.expires_at > now())) as x
        from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
       where i.active and i.kind = 'open' and i.subtopic = p_subtopic
         and (v_grp is null or i.grp is not distinct from v_grp)
         and (v_grp is null or not exists (select 1 from public.oe_answers a where a.child = v_uid and a.qid = i.id and a.expires_at > now()))
       order by i.seq nulls last, i.id
       limit p_n) q), '[]'::jsonb), 'all_answered', v_grp is null);
end $$;
revoke execute on function public.oe_session(text, int) from public, anon;
grant execute on function public.oe_session(text, int) to authenticated;

-- the child's self-check ticks on their own answer, until a day after submit (never a mark)
create function public.oe_ticks(p_id bigint, p_ticks jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_ticks is null or jsonb_typeof(p_ticks) <> 'array' or jsonb_array_length(p_ticks) > 12
     or exists (select 1 from jsonb_array_elements(p_ticks) e where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^p[0-9]{1,2}$') then
    raise exception 'bad request' using errcode = '22023';
  end if;
  update public.oe_answers a set self_ticks = p_ticks
   where a.id = p_id and a.child = auth.uid() and a.submitted_at > now() - interval '1 day';
end $$;
revoke execute on function public.oe_ticks(bigint, jsonb) from public, anon;
grant execute on function public.oe_ticks(bigint, jsonb) to authenticated;

-- how many open questions the section has (approved) and how many this child has answered (last 90 days)
create function public.oe_progress(p_subtopic text)
returns table (total int, answered int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select count(*)::int,
           count(*) filter (where exists (select 1 from public.oe_answers a where a.child = auth.uid() and a.qid = i.id and a.expires_at > now()))::int
      from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
     where i.active and i.kind = 'open' and i.subtopic = p_subtopic;
end $$;
revoke execute on function public.oe_progress(text) from public, anon;
grant execute on function public.oe_progress(text) to authenticated;

-- ---------------------------------------------------------------- the quiz readers skip open rows
-- (013 pp_counts, 010 pp_pool, 016 pp_serve and pp_seen, unchanged except for `and i.kind <> 'open'`; grants stay)
create or replace function public.pp_counts()
returns table (subject text, subtopic text, level text, n int)
language sql stable security definer set search_path = '' as $$
  select i.subject, i.subtopic, i.level, count(*)::int from public.pp_items i where i.active and i.kind <> 'open' group by i.subject, i.subtopic, i.level
$$;

create or replace function public.pp_pool(p_subject text, p_subtopics text[])
returns table (id text, subtopic text, level text, ord int, grp text, seq int)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_subtopics), 0) not between 1 and 40 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if not public.rate_hit('ppp:' || auth.uid()::text, case when private.pp_trusted() then 1200 else 120 end, interval '1 hour') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  return query
    select i.id, i.subtopic, i.level, i.ord, i.grp, i.seq from public.pp_items i
     where i.active and i.kind <> 'open' and i.subject = p_subject and i.subtopic = any (p_subtopics)
     order by i.subtopic, i.ord nulls last, i.id;
end $$;

create or replace function public.pp_serve(p_ids text[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_day date := private.sg_today();
  v_trusted boolean := private.pp_trusted();
  v_family uuid;
  v_created timestamptz;
  v_limit int;
  v_new text[];
  v_mine int;
  v_fam int;
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_ids), 0) not between 1 and 15
     or exists (select 1 from unnest(p_ids) x where x is null or x !~ '^pp-[0-9a-f]{10}$') then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if not public.rate_hit('pps:' || v_uid::text, case when v_trusted then 400 else 40 end, interval '1 hour') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  select p.parent_id, p.created_at into v_family, v_created from public.profiles p where p.id = v_uid;
  v_limit := case when v_trusted then 2000 when v_created > now() - interval '7 days' then 125 else 250 end;
  -- ids this account has not been served today (the same question again the same day costs nothing)
  select coalesce(array_agg(distinct x), '{}') into v_new from unnest(p_ids) x
   where exists (select 1 from public.pp_items i where i.id = x and i.active and i.kind <> 'open')  -- 008: an inactive or unknown id costs nothing
     and not exists (select 1 from private.pp_served s where s.user_id = v_uid and s.item_id = x and s.day = v_day);
  if cardinality(v_new) > 0 then
    select count(*) into v_mine from private.pp_served s where s.user_id = v_uid and s.day = v_day;
    select count(distinct s.item_id) into v_fam from private.pp_served s where s.family = v_family and s.day = v_day;
    if v_mine + cardinality(v_new) > v_limit
       or (not v_trusted and v_family is not null
           and v_fam + (select count(*) from unnest(v_new) x
                         where not exists (select 1 from private.pp_served s where s.family = v_family and s.day = v_day and s.item_id = x)) > 400) then
      insert into private.pp_flags (user_id, day, reason)
      values (v_uid, v_day, case when v_mine + cardinality(v_new) > v_limit then 'account daily limit ' || v_limit else 'family daily limit 400' end)
      on conflict (user_id, day) do nothing;
      return jsonb_build_object('status', 'limit');
    end if;
    insert into private.pp_served (user_id, family, item_id, day)
    select v_uid, v_family, x, v_day from unnest(v_new) x on conflict do nothing;
  end if;
  return jsonb_build_object('status', 'ok', 'items', coalesce((
    select jsonb_agg(jsonb_build_object('id', i.id, 'subtopic', i.subtopic, 'level', i.level, 'pattern', i.pattern,
                                        'stem', i.stem, 'options', i.options, 'answer', i.answer, 'figures', i.figures,
                                        'year', i.year, 'grp', i.grp, 'seq', i.seq, 'explain', i.explain,
                                        'kind', i.kind, 'accept', i.accept, 'scaffold', i.scaffold, 'seen', i.seen) order by i.id)
      from public.pp_items i where i.active and i.kind <> 'open' and i.id = any (p_ids)), '[]'::jsonb));
end $$;

create or replace function public.pp_seen(p_child uuid)
returns table (id text, subtopic text, level text, stem text, options jsonb, answer smallint, figures jsonb, grp text, seq int,
               explain jsonb, kind text, accept jsonb, scaffold text, seen smallint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_child is null or not private.may_see_child(p_child) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select i.id, i.subtopic, i.level, i.stem, i.options, i.answer, i.figures, i.grp, i.seq, i.explain, i.kind, i.accept, i.scaffold, i.seen
      from public.pp_items i
     where i.active and i.kind <> 'open'  -- a withdrawn item (migration 008) is never shown again
       and exists (select 1 from private.pp_served s where s.user_id = p_child and s.item_id = i.id)
     order by i.subtopic, i.grp nulls first, i.seq, i.id;
end $$;

-- ---------------------------------------------------------------- retention
create function private.purge_oe() returns void
language sql security definer set search_path = '' as $$
  delete from public.oe_answers where expires_at <= now()
$$;
revoke execute on function private.purge_oe() from public, anon, authenticated;
grant execute on function private.purge_oe() to service_role;

-- ---------------------------------------------------------------- "my mark is wrong" reports
alter table public.question_reports drop constraint question_reports_kind_check;
alter table public.question_reports add constraint question_reports_kind_check
  check (kind in ('picture', 'answer', 'question', 'other', 'mark'));

commit;
