-- ============================================================================
-- Migration: 20261207160000_block_client_agent_metadata_spoof.sql
-- Purpose:   Block browser clients from forging server-managed message metadata
--            keys (`via_agent`, `pinned`, `replied`) on INSERT (#831).
--            `authenticated` holds no UPDATE grant on `public.messages.metadata`
--            (#400). Keeping `messages_self_update` free of a metadata filter
--            lets authors edit or soft-delete pinned, replied, and `via_agent`
--            rows.
-- Objects:   public.messages policy (messages_self_insert)
-- Safety:    Idempotent (safe to re-apply). Paired with scripts/13-RLS.sql.
--            Grants are unchanged; post-apply checks confirm column lock.
-- ============================================================================

begin;

set local lock_timeout = '5s';

drop policy if exists messages_self_insert on public.messages;

create policy messages_self_insert on public.messages
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and internal.can_post_in_channel(channel_id)
    and type is distinct from 'notification'
    and (
      metadata is null
      or (
        jsonb_typeof(metadata) = 'object'
        and (metadata - 'comment') = '{}'::jsonb
      )
    )
  );

-- ----------------------------------------------------------------------------
-- Post-apply RLS and column-privilege assertions
-- ----------------------------------------------------------------------------

do $$
declare
    v_with_check text;
    bad text[] := '{}';
begin
    if not exists (
        select 1
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public'
           and c.relname = 'messages'
           and c.relrowsecurity
    ) then
        bad := bad || 'public.messages RLS is disabled';
    end if;

    select p.with_check
      into v_with_check
      from pg_policies p
     where p.schemaname = 'public'
       and p.tablename = 'messages'
       and p.policyname = 'messages_self_insert'
       and p.cmd = 'INSERT'
       and 'authenticated' = any(p.roles);

    if v_with_check is null then
        bad := bad || 'messages_self_insert policy missing';
    else
        if position('can_post_in_channel' in v_with_check) = 0 then
            bad := bad || 'messages_self_insert missing can_post_in_channel';
        end if;
        if position('notification' in v_with_check) = 0 then
            bad := bad || 'messages_self_insert missing notification guard';
        end if;
        if position('jsonb_typeof(metadata)' in v_with_check) = 0
           or position('metadata - ''comment''' in v_with_check) = 0
        then
            bad := bad || 'messages_self_insert missing metadata anti-spoof guard';
        end if;
    end if;

    if not exists (
        select 1
          from pg_policies p
         where p.schemaname = 'public'
           and p.tablename = 'messages'
           and p.policyname = 'messages_self_update'
           and p.cmd = 'UPDATE'
           and 'authenticated' = any(p.roles)
    ) then
        bad := bad || 'messages_self_update policy missing';
    end if;

    if not has_column_privilege('authenticated', 'public.messages', 'metadata', 'INSERT') then
        bad := bad || 'authenticated lost INSERT on public.messages.metadata';
    end if;

    if has_column_privilege('authenticated', 'public.messages', 'metadata', 'UPDATE') then
        bad := bad || 'authenticated must not hold UPDATE on public.messages.metadata';
    end if;

    if has_table_privilege('anon', 'public.messages', 'INSERT,UPDATE')
       or has_any_column_privilege('anon', 'public.messages', 'INSERT,UPDATE')
    then
        bad := bad || 'anon must not hold write privileges on public.messages';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'messages metadata anti-spoof check failed: %', bad;
    end if;
end;
$$;

commit;
