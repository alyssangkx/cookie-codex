-- Cookie Codex, migration 019: written answers need the parent's agreement to privacy notice version 2 (owner, 17 Dec 2026:
-- "start steps 1 and 2" of the 阅读理解二 go-live). APPLIED to the live project 17 Dec 2026 on the owner's "go live 2",
-- after parent-api was deployed, the secret set to 2 and the site pushed (verified read-only: trigger on, grants right,
-- the owner household's 1 answer kept, question counts unchanged).
-- Apply with:  supabase db query --remote --yes -f supabase/migrations/019_oe_consent.sql   (never `db push`).
-- Test: scripts/accounts/sqltest.sh applies it after 018 and runs test_oe.sql.
-- GO-LIVE ORDER (review, 17 Dec 2026): 1. deploy parent-api (register accepts the current notice and the one before);
-- 2. the owner sets the parent-api secret CONSENT_VERSION=2; 3. push the site (CONSENT_VERSION '2' in lib/supabase.ts);
-- 4. apply this migration. A sign-up between 2 and 3 records '1' and is asked again on the parent page (no failure).
-- Notice version 2 promises written answers go to no AI service: switching private.oe_settings.marking on (017) needs a
-- new notice version first.
--
-- Notice version 1 (sign-up until 17 Dec 2026) did not mention typed answers. A family still on '1' keeps everything else,
-- but no written answer of its children is stored until the parent agrees again on the parent page (parent-api 'consent'
-- sets families.consent_version to the current version). 'owner' (the owner's household) and version 2 or later pass.
--   * private.oe_consented(child): the child's family has agreed to a notice that covers written answers.
--   * public.oe_allowed(): the same for the signed-in child, so the pages can say why instead of failing on hand-in.
--   * a trigger on oe_answers refuses the insert otherwise, so no write path can skip the check.

begin;

create function private.oe_consented(p_child uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  -- an allowlist: the owner's household, or a numbered notice from version 2 on (anything else, '1' or unknown, is refused)
  select coalesce((select (f.consent_version = 'owner' or (f.consent_version ~ '^[0-9]{1,4}$' and f.consent_version::int >= 2))
                          and f.deleted_at is null
                     from public.profiles p join public.families f on f.parent_id = p.parent_id
                    where p.id = p_child and p.deleted_at is null), false)
$$;
revoke execute on function private.oe_consented(uuid) from public, anon, authenticated;

create function public.oe_allowed()
returns boolean
language sql stable security definer set search_path = '' as $$
  select private.oe_consented(auth.uid())
$$;
revoke execute on function public.oe_allowed() from public, anon;
grant execute on function public.oe_allowed() to authenticated;

create function private.oe_answers_consent()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.oe_consented(new.child) then
    raise exception 'consent needed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function private.oe_answers_consent() from public, anon, authenticated;

-- insert or update: a new answer and a change of its ticks (oe_ticks) both need the agreement
create trigger oe_answers_consent before insert or update on public.oe_answers
  for each row execute function private.oe_answers_consent();

-- answers a not-yet-agreed family stored between 017 and this migration go (none on 17 Dec 2026: kept only on agreement)
delete from public.oe_answers a
 where not private.oe_consented(a.child);

commit;
