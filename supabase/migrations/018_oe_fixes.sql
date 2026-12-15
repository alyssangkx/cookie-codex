-- Cookie Codex, migration 018: review fixes for the open answers of 017 (code review, 15 Dec 2026). APPLIED to the live
-- project 15 Dec 2026 on the owner's word (verified: question counts unchanged, new oe_session and oe_for_parent, the
-- lines-per-point rule, grants kept, anon still refused).
-- Apply with:  supabase db query --remote --yes -f supabase/migrations/018_oe_fixes.sql   (never `db push`).
-- Test: scripts/accounts/sqltest.sh applies it right after 017 and runs test_oe.sql.
--
--   * oe_session: a passage is keyed by coalesce(grp, id), so a question without a group is its own passage and "nothing
--     left" is a separate flag; when every passage is answered it picks ONE passage by the same per-day order (try again)
--     instead of a mixed set; served open questions count toward the same daily serve limit and log as pp_serve
--     (private.pp_served, pp_flags), so the pp-serve function's limit reply and alert cover them.
--   * oe_progress: the section id is checked and a deleted profile is refused, like oe_session.
--   * oe_for_parent: also returns the rubric version the answer was given under and the current one, so the parent page
--     can say when the checklist changed since (the ticks index the checklist the child saw).
--   * oe_rubrics: one checklist line per point (the ticks p1..pN index both).

begin;

alter table public.oe_rubrics add constraint oe_rubrics_lines_per_point
  check (jsonb_array_length(points) = jsonb_array_length(child_lines));

create or replace function public.oe_session(p_subtopic text, p_n int default 3)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_day date := private.sg_today();
  v_trusted boolean := private.pp_trusted();
  v_family uuid;
  v_created timestamptz;
  v_limit int;
  v_key text;
  v_all boolean := false;
  v_ids text[];
  v_new text[];
  v_mine int;
begin
  if not private.can_read_pp() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select p.parent_id, p.created_at into v_family, v_created from public.profiles p where p.id = v_uid and p.deleted_at is null;
  if v_family is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_subtopic is null or p_subtopic !~ '^[a-z0-9-]{3,120}$' or coalesce(p_n, 0) not between 1 and 5 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if not public.rate_hit('oes:' || v_uid::text, case when v_trusted then 600 else 60 end, interval '1 hour') then
    raise exception 'too many requests' using errcode = '53400';
  end if;
  -- the passage (grp, or the question itself when it has none) with a question this child has not answered, in a
  -- per-child, per-day order; when there is none, the first passage in the same order (try one again)
  select coalesce(i.grp, i.id) into v_key
    from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
   where i.active and i.kind = 'open' and i.subtopic = p_subtopic
     and not exists (select 1 from public.oe_answers a where a.child = v_uid and a.qid = i.id and a.expires_at > now())
   order by md5(coalesce(i.grp, i.id) || v_uid::text || v_day::text), i.seq nulls last, i.id
   limit 1;
  if v_key is null then
    v_all := true;
    select coalesce(i.grp, i.id) into v_key
      from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
     where i.active and i.kind = 'open' and i.subtopic = p_subtopic
     order by md5(coalesce(i.grp, i.id) || v_uid::text || v_day::text), i.seq nulls last, i.id
     limit 1;
  end if;
  if v_key is null then
    return jsonb_build_object('items', '[]'::jsonb, 'all_answered', false);
  end if;
  -- that passage's questions in paper order: the unanswered ones, or (trying again) all of them
  select coalesce(array_agg(x.id order by x.seq nulls last, x.id), '{}') into v_ids from (
    select i.id, i.seq from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
     where i.active and i.kind = 'open' and i.subtopic = p_subtopic and coalesce(i.grp, i.id) = v_key
       and (v_all or not exists (select 1 from public.oe_answers a where a.child = v_uid and a.qid = i.id and a.expires_at > now()))
     order by i.seq nulls last, i.id
     limit p_n) x;
  -- the same daily serve limit and log as pp_serve (one account's served questions a day; a repeat the same day is free)
  v_limit := case when v_trusted then 2000 when v_created > now() - interval '7 days' then 125 else 250 end;
  select coalesce(array_agg(x), '{}') into v_new from unnest(v_ids) x
   where not exists (select 1 from private.pp_served s where s.user_id = v_uid and s.item_id = x and s.day = v_day);
  if cardinality(v_new) > 0 then
    select count(*) into v_mine from private.pp_served s where s.user_id = v_uid and s.day = v_day;
    if v_mine + cardinality(v_new) > v_limit then
      insert into private.pp_flags (user_id, day, reason) values (v_uid, v_day, 'account daily limit ' || v_limit)
      on conflict (user_id, day) do nothing;
      return jsonb_build_object('status', 'limit');
    end if;
    insert into private.pp_served (user_id, family, item_id, day)
    select v_uid, v_family, x, v_day from unnest(v_new) x on conflict do nothing;
  end if;
  return jsonb_build_object('items', coalesce((
    select jsonb_agg(jsonb_build_object('id', i.id, 'stem', i.stem, 'marks', r.marks, 'figures', i.figures, 'grp', i.grp,
                                        'seq', i.seq, 'year', i.year,
                                        'answered', exists (select 1 from public.oe_answers a where a.child = v_uid and a.qid = i.id and a.expires_at > now()))
                     order by i.seq nulls last, i.id)
      from public.pp_items i join public.oe_rubrics r on r.qid = i.id
     where i.id = any (v_ids)), '[]'::jsonb), 'all_answered', v_all);
end $$;

create or replace function public.oe_progress(p_subtopic text)
returns table (total int, answered int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can_read_pp()
     or not exists (select 1 from public.profiles p where p.id = auth.uid() and p.deleted_at is null) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_subtopic is null or p_subtopic !~ '^[a-z0-9-]{3,120}$' then
    raise exception 'bad request' using errcode = '22023';
  end if;
  return query
    select count(*)::int,
           count(*) filter (where exists (select 1 from public.oe_answers a where a.child = auth.uid() and a.qid = i.id and a.expires_at > now()))::int
      from public.pp_items i join public.oe_rubrics r on r.qid = i.id and r.approved
     where i.active and i.kind = 'open' and i.subtopic = p_subtopic;
end $$;

drop function public.oe_for_parent(uuid);  -- its returned columns change
create function public.oe_for_parent(p_child uuid)
returns table (id bigint, qid text, answer text, marks_avail smallint, status text, marks_awarded smallint,
               confidence text, result jsonb, submitted_at timestamptz, marked_at timestamptz,
               question text, key_text text, child_lines jsonb, self_ticks jsonb, rubric_ver smallint, rubric_now smallint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not ((coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin' and coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
          or exists (select 1 from public.profiles p left join public.families f on f.parent_id = p.parent_id
                      where p.id = p_child and p.parent_id = auth.uid() and p.deleted_at is null and f.deleted_at is null)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
    select a.id, a.qid, a.answer, a.marks_avail, a.status, a.marks_awarded, a.confidence, a.result, a.submitted_at, a.marked_at,
           i.stem, r.key_text, r.child_lines, a.self_ticks, a.rubric_ver, r.version
      from public.oe_answers a
      left join public.pp_items i on i.id = a.qid
      left join public.oe_rubrics r on r.qid = a.qid
     where a.child = p_child and a.expires_at > now()
     order by a.submitted_at desc
     limit 500;
end $$;
revoke execute on function public.oe_for_parent(uuid) from public, anon;
grant execute on function public.oe_for_parent(uuid) to authenticated;

commit;
