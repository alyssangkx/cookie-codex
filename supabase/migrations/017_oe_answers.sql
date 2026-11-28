-- Cookie Codex, migration 017: open-ended answers (English Comprehension OE, Chinese 阅读理解二), build step 1 of
-- docs/open-ended-design.md (ADR 0014, proposed). NOT APPLIED. Apply only on the owner's word, and only together with the
-- privacy notice and consent version change (design step 7): no child may type an answer before the notice is live.
-- Apply with:  supabase db query --remote --yes -f supabase/migrations/017_oe_answers.sql   (never `db push`).
-- Test: scripts/accounts/sqltest.sh applies it after 016 and runs test_oe.sql.
--
-- What it adds:
--   * pp_items.kind 'open': a past-paper open-ended question (no options, answer 0, no accept list: its key lives only in
--     oe_rubrics, so pp_serve and pp_seen never send it).
--   * public.oe_rubrics (service role only): the school key, the marking points, the child's checklist lines, total marks,
--     approved. A question takes answers only while its rubric is approved and its pp_items row is active.
--   * public.oe_answers (service role only): one row per typed answer, 90 days. No client reads or writes it directly.
--   * public.oe_submit(qid, answer, ticks): the child's only write path. Returns the key and the checklist (shown at once;
--     the mark comes later from the home-server worker, design step 4).
--   * public.oe_results(since): the child's own rows, unapplied marks first. public.oe_applied(ids): the device took them.
--   * public.oe_for_parent(child): a parent's own child's rows (the admin: any child's), for the parent page.
--   * private.purge_oe(): deletes expired rows (run nightly with the other purge jobs).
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
  if (select count(*) from public.oe_answers a where a.status in ('queued', 'claimed')) >= 400 then
    raise exception 'try again tomorrow' using errcode = '53400';
  end if;
  if not public.rate_hit('oe:' || v_uid::text, 12, interval '1 day')
     or not public.rate_hit('oef:' || v_family::text, 40, interval '1 day') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  select a.id into v_prev from public.oe_answers a where a.child = v_uid and a.qid = p_qid
   order by a.submitted_at desc limit 1;
  insert into public.oe_answers (child, family, qid, lang, answer, marks_avail, self_ticks, resubmit_of, rubric_ver)
  values (v_uid, v_family, p_qid, case v_item.subject when 'english' then 'en' else 'zh' end, v_text, v_rub.marks,
          p_ticks, v_prev, v_rub.version)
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

-- a parent's own (not deleted) child, or the admin for any child
create function public.oe_for_parent(p_child uuid)
returns table (id bigint, qid text, answer text, marks_avail smallint, status text, marks_awarded smallint,
               confidence text, result jsonb, submitted_at timestamptz, marked_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin'
          or exists (select 1 from public.profiles p join public.families f on f.parent_id = p.parent_id
                      where p.id = p_child and p.parent_id = auth.uid() and p.deleted_at is null and f.deleted_at is null)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select a.id, a.qid, a.answer, a.marks_avail, a.status, a.marks_awarded, a.confidence, a.result, a.submitted_at, a.marked_at
      from public.oe_answers a
     where a.child = p_child and a.expires_at > now()
     order by a.submitted_at desc
     limit 500;
end $$;
revoke execute on function public.oe_for_parent(uuid) from public, anon;
grant execute on function public.oe_for_parent(uuid) to authenticated;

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
