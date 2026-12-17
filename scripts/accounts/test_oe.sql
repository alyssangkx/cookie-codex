-- Run by sqltest.sh after 017: the open-answer rules (docs/open-ended-design.md section 3). A child writes only through
-- oe_submit and reads only their own rows; a parent reads only their own children's rows; nobody reads the tables; the
-- limits hold; expired rows are invisible and purged; deleting a child removes its rows. Raises on failure.
\set QUIET on
create function pg_temp.as_user(p_id uuid, p_role text default null) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_id is null then '' else jsonb_build_object('sub', p_id, 'aal', 'aal1',
    'app_metadata', case when p_role is null then '{}'::jsonb else jsonb_build_object('role', p_role) end)::text end, false) $$;
create function pg_temp.ok(c boolean, what text) returns void language plpgsql as $$
begin if c is not true then raise exception 'FAIL: %', what; end if; raise notice 'ok  %', what; end $$;
create function pg_temp.fails(q text, what text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then raise notice 'ok  % (%)', what, sqlerrm; return; end;
  raise exception 'FAIL: % (no error)', what;
end $$;
create function pg_temp.fails_with(q text, msg text, what text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm <> msg then raise exception 'FAIL: % (wrong error: %)', what, sqlerrm; end if;
    raise notice 'ok  % (%)', what, sqlerrm; return;
  end;
  raise exception 'FAIL: % (no error)', what;
end $$;
grant execute on all functions in schema pg_temp to anon, authenticated;

-- two families: parent A with children A1, A2; parent B with child B1
insert into auth.users (id, email) values
  ('e0e0e0e0-0000-0000-0000-0000000000a0', 'oe-a@x.test'), ('e0e0e0e0-0000-0000-0000-0000000000b0', 'oe-b@x.test'),
  ('e0e0e0e0-0000-0000-0000-0000000000a1', 'child-oea1@children.invalid'),
  ('e0e0e0e0-0000-0000-0000-0000000000a2', 'child-oea2@children.invalid'),
  ('e0e0e0e0-0000-0000-0000-0000000000b1', 'child-oeb1@children.invalid');
insert into public.families (parent_id, consent_version) values
  ('e0e0e0e0-0000-0000-0000-0000000000a0', '2'), ('e0e0e0e0-0000-0000-0000-0000000000b0', '2');
insert into public.profiles (id, parent_id, name, role) values
  ('e0e0e0e0-0000-0000-0000-0000000000a1', 'e0e0e0e0-0000-0000-0000-0000000000a0', 'Oekida', 'child'),
  ('e0e0e0e0-0000-0000-0000-0000000000a2', 'e0e0e0e0-0000-0000-0000-0000000000a0', 'Oekidb', 'child'),
  ('e0e0e0e0-0000-0000-0000-0000000000b1', 'e0e0e0e0-0000-0000-0000-0000000000b0', 'Oekidc', 'child');

insert into public.pp_items (id, src_id, subject, subtopic, level, stem, options, answer, year, blind_src, kind) values
  ('pp-e0e0000001', 'oe-1', 'chinese', 'chi-yuedu-open-text', 'basic', '小明为什么哭了？', '[]', 0, 2024, 'b', 'open'),
  ('pp-e0e0000002', 'oe-2', 'english', 'eng-comp-oe', 'basic', 'Why did Tom leave?', '[]', 0, 2024, 'b', 'open'),
  ('pp-e0e0000003', 'oe-3', 'chinese', 'chi-yuedu-open-text', 'basic', '未审核', '[]', 0, 2024, 'b', 'open'),
  ('pp-e0e0000004', 'oe-4', 'chinese', 'chi-yuedu-open-text', 'basic', '已撤下', '[]', 0, 2024, 'b', 'open'),
  ('pp-e0e0000005', 'oe-5', 'chinese', 'chi-ciyu-choose', 'basic', '选择题', '["一","二","三","四"]', 1, 2024, 'b', 'mcq');
update public.pp_items set active = false where id = 'pp-e0e0000004';
insert into public.oe_rubrics (qid, key_text, points, child_lines, marks, approved) values
  ('pp-e0e0000001', 'SECRETKEY 因为他的狗走丢了。', '[{"id":"p1","marks":2}]', '["说出狗走丢了"]', 2, true),
  ('pp-e0e0000002', 'SECRETKEY He was late.', '[{"id":"p1","marks":1}]', '["He was late"]', 1, true),
  ('pp-e0e0000003', 'SECRETKEY', '[{"id":"p1","marks":2}]', '["x"]', 2, false),
  ('pp-e0e0000004', 'SECRETKEY', '[{"id":"p1","marks":2}]', '["x"]', 2, true),
  ('pp-e0e0000005', 'SECRETKEY', '[{"id":"p1","marks":2}]', '["x"]', 2, true);

select pg_temp.fails($$insert into public.pp_items (id, src_id, subject, subtopic, level, stem, options, answer, blind_src, kind, accept)
  values ('pp-e0e000000f', 'oe-f', 'chinese', 'chi-yuedu-open-text', 'basic', 'x', '[]', 0, 'b', 'open', '["key"]')$$,
  'an open row cannot carry an accept list (its key lives only in oe_rubrics)');
select pg_temp.fails($$insert into public.pp_items (id, src_id, subject, subtopic, level, stem, options, answer, blind_src, kind)
  values ('pp-e0e000000e', 'oe-e', 'chinese', 'chi-yuedu-open-text', 'basic', 'x', '["a","b","c","d"]', 0, 'b', 'open')$$,
  'an open row has no options');

-- ---- child A1 submits
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a1');
select pg_temp.ok((select (r->>'key') like 'SECRETKEY%' and (r->'checklist') = '["说出狗走丢了"]' and (r->>'marks')::int = 2
                     from (select public.oe_submit('pp-e0e0000001', '  因为狗不见了  ', '["p1"]') r) x),
                  'submit returns the key, the checklist and the marks');
select pg_temp.fails($$select count(*) from public.oe_answers$$, 'a child cannot read the answers table');
select pg_temp.fails($$select count(*) from public.oe_rubrics$$, 'a child cannot read the rubrics table');
select pg_temp.fails($$insert into public.oe_answers (child, family, qid, lang, answer, marks_avail, rubric_ver)
  values (auth.uid(), auth.uid(), 'pp-e0e0000001', 'zh', 'x', 2, 1)$$, 'a child cannot insert directly');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000003', 'x')$$, 'an unapproved rubric takes no answers');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000004', 'x')$$, 'a withdrawn question takes no answers');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000005', 'x')$$, 'an MCQ takes no open answer');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000009', 'x')$$, 'an unknown question takes no answer');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', '   ')$$, 'a blank answer is refused');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', repeat('字', 1201))$$, 'an answer over 1,200 characters is refused');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', 'x', '{"a":1}')$$, 'ticks must be a list');
select public.oe_submit('pp-e0e0000001', '第二次');
select pg_temp.ok((select count(*) = 2 from public.oe_results()), 'the child reads their own rows');
select pg_temp.ok((select bool_and(answer in ('因为狗不见了', '第二次')) from public.oe_results()), 'the answer is stored trimmed and unchanged');
select public.oe_submit('pp-e0e0000001', '第三次');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', '第四次')$$, 'a fourth answer to one question in 7 days is refused');
select public.oe_submit('pp-e0e0000002', 'He was late.');
reset role;
select pg_temp.ok((select count(*) = 4 from public.oe_answers where child = 'e0e0e0e0-0000-0000-0000-0000000000a1'), 'four rows stored');
select pg_temp.ok((select resubmit_of is not null from public.oe_answers where answer = '第三次'), 'a resubmit links to the earlier answer');
select pg_temp.ok((select lang = 'en' from public.oe_answers where qid = 'pp-e0e0000002')
              and (select bool_and(lang = 'zh') from public.oe_answers where qid = 'pp-e0e0000001'), 'the language follows the subject');
select pg_temp.ok((select bool_and(status = 'skipped' and family = 'e0e0e0e0-0000-0000-0000-0000000000a0') from public.oe_answers),
                  'self-check mode (marking off): new rows are stored skipped under the family, no queue');

-- ---- daily limits
update private.rate_hits set n = 12, window_start = now() where key = 'oe:e0e0e0e0-0000-0000-0000-0000000000a1';
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a1');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000002', 'again')$$, 'over 12 answers a day is refused');
reset role;
insert into private.rate_hits (key, n, window_start) values ('oef:e0e0e0e0-0000-0000-0000-0000000000a0', 40, now())
  on conflict (key) do update set n = 40, window_start = now();
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a2');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000002', 'sibling')$$, 'over 40 a day per family: a sibling is refused too');
select pg_temp.ok((select count(*) = 0 from public.oe_results()), 'a sibling sees none of the other child''s rows');
reset role;

-- ---- queue size (only while marking is on)
update private.oe_settings set marking = true;
insert into public.oe_answers (child, family, qid, lang, answer, marks_avail, rubric_ver)
  select 'e0e0e0e0-0000-0000-0000-0000000000b1', 'e0e0e0e0-0000-0000-0000-0000000000b0', 'pp-e0e0000002', 'en', 'filler', 1, 1
    from generate_series(1, 400);
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', 'full')$$, 'a queue of 400 open rows refuses new answers');
reset role;
delete from public.oe_answers where answer = 'filler';
update private.oe_settings set marking = false;

-- ---- child B1 (another family)
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select public.oe_submit('pp-e0e0000002', 'B answer');
select pg_temp.ok((select count(*) = 1 from public.oe_results()), 'another family''s child sees only their own row');
reset role;
select string_agg(id::text, ',') as all_ids from public.oe_answers \gset
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select public.oe_applied(string_to_array(:'all_ids', ',')::bigint[]);
reset role;
select pg_temp.ok((select count(*) = 0 from public.oe_answers where applied_at is not null), 'applied: only marked rows of the caller');

-- ---- marks and applied
update public.oe_answers set status = 'marked', marks_awarded = 2, marked_at = now(), confidence = 'high'
 where answer = '因为狗不见了';
select pg_temp.fails($$update public.oe_answers set marks_awarded = 3 where answer = '第二次'$$, 'a mark cannot exceed the marks available');
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a1');
select pg_temp.ok((select status = 'marked' from public.oe_results() limit 1), 'unapplied marks come first');
select public.oe_applied(array(select id from public.oe_results()));
reset role;
select pg_temp.ok((select count(*) = 1 from public.oe_answers where applied_at is not null), 'the child marks their marked row applied');

-- ---- parents and the admin
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a0');
select pg_temp.ok((select count(*) = 4 from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000a1')), 'a parent reads their own child''s rows');
select pg_temp.fails($$select * from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000b1')$$, 'a parent cannot read another family''s child');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', 'parent')$$, 'a parent cannot submit');
select pg_temp.fails($$select * from public.oe_results()$$, 'a parent has no results of their own');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000ad', 'admin');
select pg_temp.fails($$select * from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000b1')$$, 'an admin without the authenticator code (aal1) is refused');
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-0000-0000-0000000000ad', 'aal', 'aal2',
  'app_metadata', jsonb_build_object('role', 'admin'))::text, false);
select pg_temp.ok((select count(*) = 1 from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000b1')), 'the admin at aal2 reads any child''s rows');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', 'admin')$$, 'the admin (no profile) cannot submit');
select public.report_question('pp-e0e0000001', 'mark', 'my mark is wrong');
reset role;
set role anon;
select pg_temp.as_user(null);
select pg_temp.fails($$select public.oe_submit('pp-e0e0000001', 'anon')$$, 'anon cannot submit');
select pg_temp.fails($$select * from public.oe_results()$$, 'anon cannot read results');
select pg_temp.fails($$select * from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000a1')$$, 'anon cannot read a child''s rows');
reset role;
select pg_temp.ok((select count(*) = 1 from public.question_reports where kind = 'mark'), 'a "my mark is wrong" report is accepted');

-- ---- the quiz readers skip open rows (the key never travels with a question)
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a2');
select pg_temp.ok((select jsonb_array_length(public.pp_serve(array['pp-e0e0000001'])->'items') = 0), 'pp_serve sends no open question');
select pg_temp.ok((select public.pp_serve(array['pp-e0e0000001'])::text not like '%SECRETKEY%'), 'pp_serve never sends an open question''s key');
select pg_temp.ok((select count(*) = 0 from public.pp_pool('chinese', array['chi-yuedu-open-text'])), 'pp_pool lists no open question');
select pg_temp.ok((select count(*) = 1 from public.pp_pool('chinese', array['chi-ciyu-choose']) where id = 'pp-e0e0000005'), 'pp_pool still lists the MCQ');
reset role;
select pg_temp.ok((select not exists (select 1 from public.pp_counts() c where c.subtopic in ('chi-yuedu-open-text', 'eng-comp-oe'))),
                  'pp_counts counts no open question');

-- ---- self-check mode: serving, ticks, progress
update public.pp_items set grp = 'g-zh', seq = 34 where id = 'pp-e0e0000001';
insert into public.pp_items (id, src_id, subject, subtopic, level, stem, options, answer, year, blind_src, kind, grp, seq) values
  ('pp-e0e0000006', 'oe-6', 'chinese', 'chi-yuedu-open-text', 'basic', '第二题', '[]', 0, 2024, 'b', 'open', 'g-zh', 9),
  ('pp-e0e0000008', 'oe-8', 'chinese', 'chi-yuedu-open-text', 'basic', '第四题', '[]', 0, 2024, 'b', 'open', 'g-zh', 40),
  ('pp-e0e0000007', 'oe-7', 'chinese', 'chi-yuedu-open-text', 'basic', '第三题', '[]', 0, 2024, 'b', 'open', 'g-zh', 36);
insert into public.oe_rubrics (qid, key_text, points, child_lines, marks, approved) values
  ('pp-e0e0000006', 'SECRETKEY two', '[{"id":"p1","marks":2}]', '["x"]', 2, true),
  ('pp-e0e0000008', 'SECRETKEY four', '[{"id":"p1","marks":2}]', '["x"]', 2, true),
  ('pp-e0e0000007', 'SECRETKEY three', '[{"id":"p1","marks":2}]', '["x"]', 2, false);
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select pg_temp.ok((select public.oe_session('chi-yuedu-open-text', 3)::text not like '%SECRETKEY%'), 'oe_session never sends the key');
select pg_temp.ok((select jsonb_array_length(public.oe_session('chi-yuedu-open-text', 5)->'items') = 3), 'one passage''s approved questions (an unapproved one is left out)');
select pg_temp.ok((select array(select x->>'id' from jsonb_array_elements(public.oe_session('chi-yuedu-open-text', 5)->'items') x)
                   = array['pp-e0e0000006', 'pp-e0e0000001', 'pp-e0e0000008']), 'in paper order (question 9 before 34 before 40)');
select pg_temp.ok((select jsonb_array_length(public.oe_session('chi-yuedu-open-text', 2)->'items') = 2), 'at most n questions');
select pg_temp.ok((select total = 3 and answered = 0 from public.oe_progress('chi-yuedu-open-text')), 'progress counts the approved questions');
select public.oe_submit('pp-e0e0000001', '答案');
select pg_temp.ok((select array(select x->>'id' from jsonb_array_elements(public.oe_session('chi-yuedu-open-text', 5)->'items') x)
                   = array['pp-e0e0000006', 'pp-e0e0000008']), 'an answered question is not served again while others wait');
select pg_temp.ok((select answered = 1 from public.oe_progress('chi-yuedu-open-text')), 'progress counts answered ones');
select public.oe_ticks((select id from public.oe_results() where qid = 'pp-e0e0000001' limit 1), '["p1"]');
select pg_temp.fails($$select public.oe_ticks(1, '["drop table"]')$$, 'ticks must be point ids');
select pg_temp.fails($$select public.oe_session('chi-yuedu-open-text', 9)$$, 'at most 5 questions a session');
select pg_temp.fails($$select public.oe_session('bad sub!', 3)$$, 'a malformed section is refused');
reset role;
select pg_temp.ok((select self_ticks = '["p1"]' and status = 'skipped' from public.oe_answers
                    where child = 'e0e0e0e0-0000-0000-0000-0000000000b1' and qid = 'pp-e0e0000001'), 'the child''s ticks are saved on their row');
select id as b1_row from public.oe_answers where child = 'e0e0e0e0-0000-0000-0000-0000000000b1' and qid = 'pp-e0e0000001' \gset
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a2');
select public.oe_ticks(:b1_row, '[]');
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b0');
select pg_temp.ok((select bool_or(key_text like 'SECRETKEY%' and self_ticks = '["p1"]') from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000b1')),
                  'the parent sees the school answer and the child''s ticks');
select pg_temp.fails($$select public.oe_session('chi-yuedu-open-text', 3)$$, 'a parent gets no session');
reset role;
select pg_temp.ok((select self_ticks = '["p1"]' from public.oe_answers where id = :b1_row), 'another child cannot change a row''s ticks');

-- ---- 018: a passage without a group, trying again, the daily serve log, one line per point, versions for the parent
insert into public.pp_items (id, src_id, subject, subtopic, level, stem, options, answer, year, blind_src, kind) values
  ('pp-e0e000000a', 'oe-a', 'chinese', 'chi-yuedu-open-text', 'basic', '没有组的题目', '[]', 0, 2024, 'b', 'open');
insert into public.oe_rubrics (qid, key_text, points, child_lines, marks, approved) values
  ('pp-e0e000000a', 'SECRETKEY solo', '[{"id":"p1","marks":2}]', '["x"]', 2, true);
select pg_temp.fails($$insert into public.oe_rubrics (qid, key_text, points, child_lines, marks) values
  ('pp-e0e0000005', 'k', '[{"id":"p1"},{"id":"p2"}]', '["one line"]', 2)$$, 'a rubric needs one checklist line per point');
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select public.oe_submit('pp-e0e0000006', '答案'); select public.oe_submit('pp-e0e0000008', '答案');
select pg_temp.ok((select (s->>'all_answered')::boolean = false and jsonb_array_length(s->'items') = 1 and s->'items'->0->>'id' = 'pp-e0e000000a'
                     from (select public.oe_session('chi-yuedu-open-text', 3) s) x), 'a question without a group is its own passage, not "all answered"');
select public.oe_submit('pp-e0e000000a', '答案');
select pg_temp.ok((select (s->>'all_answered')::boolean and jsonb_array_length(s->'items') >= 1
                          and (select count(distinct coalesce(e->>'grp', e->>'id')) from jsonb_array_elements(s->'items') e) = 1
                     from (select public.oe_session('chi-yuedu-open-text', 5) s) x), 'trying again serves ONE passage, not a mix');
select pg_temp.fails($$select * from public.oe_progress('bad sub!')$$, 'oe_progress refuses a malformed section');
reset role;
select pg_temp.ok((select count(*) >= 3 from private.pp_served where user_id = 'e0e0e0e0-0000-0000-0000-0000000000b1' and item_id like 'pp-e0e0%'),
                  'served open questions are logged like pp_serve (daily limit and alert)');
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b0');
select pg_temp.ok((select bool_and(rubric_ver is not null and rubric_now is not null) from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000b1')),
                  'the parent gets the rubric version the answer was given under and the current one');
reset role;

-- ---- expiry and purge
update public.oe_answers set expires_at = now() - interval '1 second' where answer = '第二次';
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a1');
select pg_temp.ok((select count(*) = 3 from public.oe_results()), 'an expired row is invisible to the child');
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a0');
select pg_temp.ok((select count(*) = 3 from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000a1')), 'an expired row is invisible to the parent');
select pg_temp.fails($$select private.purge_oe()$$, 'only the service role purges');
reset role;
select private.purge_oe();
select pg_temp.ok((select count(*) = 0 from public.oe_answers where answer = '第二次'), 'purge deletes expired rows');

-- ---- a family still on privacy notice version 1 (019): no written answer is stored until the parent agrees again
update public.families set consent_version = '1' where parent_id = 'e0e0e0e0-0000-0000-0000-0000000000b0';
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select pg_temp.ok((select public.oe_allowed() = false), 'oe_allowed is false on notice version 1');
select pg_temp.fails_with($$select public.oe_submit('pp-e0e0000001', '没有同意')$$, 'consent needed', 'no answer stored on notice version 1');
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a2');
select pg_temp.ok((select public.oe_allowed()), 'oe_allowed is true on a later notice');
reset role;
select pg_temp.ok((select count(*) = 0 from public.oe_answers where answer = '没有同意'), 'the refused answer left no row');
select pg_temp.ok((select count(*) > 0 from public.oe_answers where child = 'e0e0e0e0-0000-0000-0000-0000000000a1'), 'a1 has answers to tick');
update public.families set consent_version = '1' where parent_id = 'e0e0e0e0-0000-0000-0000-0000000000a0';
select pg_temp.fails_with($$update public.oe_answers set self_ticks = '["p1"]' where child = 'e0e0e0e0-0000-0000-0000-0000000000a1'$$, 'consent needed', 'ticks cannot change on notice version 1');
update public.families set consent_version = 'test' where parent_id = 'e0e0e0e0-0000-0000-0000-0000000000a0';
select pg_temp.ok((select not private.oe_consented('e0e0e0e0-0000-0000-0000-0000000000a1')), 'an unknown notice value is not agreement');
update public.families set consent_version = '2' where parent_id in ('e0e0e0e0-0000-0000-0000-0000000000a0', 'e0e0e0e0-0000-0000-0000-0000000000b0');
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000b1');
select pg_temp.ok((select public.oe_allowed()), 'agreeing again (version 2) allows answers');
select pg_temp.fails($$select private.oe_consented('e0e0e0e0-0000-0000-0000-0000000000a1')$$, 'a child cannot call the private check');
reset role;
select pg_temp.ok((select not has_function_privilege('authenticated', 'private.oe_consented(uuid)', 'execute')), 'the private check is not granted to children');

-- ---- deleting a child
update public.profiles set deleted_at = now() where id = 'e0e0e0e0-0000-0000-0000-0000000000a1';
set role authenticated;
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a1');
select pg_temp.fails($$select public.oe_submit('pp-e0e0000002', 'deleted')$$, 'a deleted child cannot submit');
select pg_temp.as_user('e0e0e0e0-0000-0000-0000-0000000000a0');
select pg_temp.fails($$select * from public.oe_for_parent('e0e0e0e0-0000-0000-0000-0000000000a1')$$, 'a deleted child''s rows are not shown');
reset role;
delete from public.profiles where id = 'e0e0e0e0-0000-0000-0000-0000000000a1';
select pg_temp.ok((select count(*) = 0 from public.oe_answers where child = 'e0e0e0e0-0000-0000-0000-0000000000a1'), 'removing a child removes its answers');
\echo OE CHECKS PASSED
