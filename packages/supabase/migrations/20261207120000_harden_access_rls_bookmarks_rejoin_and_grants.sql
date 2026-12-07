-- ============================================================================
-- Migration: 20261207120000_harden_access_rls_bookmarks_rejoin_and_grants.sql
-- Purpose:   Close private-document chat leaks and stale grant gaps:
--            1. Gate public.get_bookmark_stats on internal.can_read_channel.
--            2. Gate public.notifications SELECT/UPDATE RLS on channel access
--               while keeping the erased-account (users.deleted_at IS NULL)
--               check on UPDATE USING and WITH CHECK.
--            3. Clear public.channel_members.left_at for PUBLIC channels on
--               post-leave workspace re-join in public.join_workspace while
--               keeping follow_state = 'none' and content_email_muted_at = NULL.
--            4. Revoke public/anon EXECUTE on get_unread_notif_count and
--               get_channel_members_by_last_read_update.
--            5. Drop dead public.create_thread_message overloads.
-- Objects:   public.get_bookmark_stats(varchar)
--            public.notifications policies (notifications_self_select, notifications_self_update)
--            public.join_workspace(varchar)
--            public.get_unread_notif_count(varchar) grants
--            public.get_channel_members_by_last_read_update(varchar, timestamptz) grants
--            public.create_thread_message (dropped)
-- Safety:    Idempotent (safe to re-apply). Paired with scripts/07-bookmark-functions.sql,
--            scripts/10-functions.sql, and scripts/13-RLS.sql.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. public.get_bookmark_stats — match get_user_bookmarks channel read gate
-- ----------------------------------------------------------------------------

create or replace function public.get_bookmark_stats(
    p_workspace_id varchar(36) default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
    v_total int := 0;
    v_archived int := 0;
    v_unread int := 0;
    v_read int := 0;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    -- Tab buckets mirror the bookmark panel: in progress (active + unmarked),
    -- archive (archived_at set), read (active + marked_at set).
    select
        count(*)::int,
        count(case when mb.archived_at is not null then 1 end)::int,
        count(case when mb.archived_at is null and mb.marked_at is null then 1 end)::int,
        count(case when mb.archived_at is null and mb.marked_at is not null then 1 end)::int
    into v_total, v_archived, v_unread, v_read
    from message_bookmarks mb
    join messages m on mb.message_id = m.id
    join channels c on m.channel_id = c.id
    join workspaces w on c.workspace_id = w.id
    where mb.user_id = v_user_id
        and m.deleted_at is null
        and c.deleted_at is null
        and w.deleted_at is null
        and internal.can_read_channel(m.channel_id)
        and (p_workspace_id is null or w.id = p_workspace_id);

    return jsonb_build_object(
        'total', v_total,
        'archived', v_archived,
        'active', v_total - v_archived,
        'unread', v_unread,
        'read', v_read
    );
end;
$$;

comment on function public.get_bookmark_stats is 'Bookmark panel tab counts: unread = in progress (non-archived, unmarked), archived, read = non-archived marked.';

revoke all on function public.get_bookmark_stats(character varying) from public, anon;
grant execute on function public.get_bookmark_stats(character varying) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. public.notifications RLS — gate channel access, keep erased-account check
-- ----------------------------------------------------------------------------

drop policy if exists notifications_self_select on public.notifications;
drop policy if exists notifications_self_update on public.notifications;

create policy notifications_self_select on public.notifications
  for select to authenticated
  using (
    receiver_user_id = (select auth.uid())
    and (channel_id is null or internal.can_read_channel(channel_id))
  );

create policy notifications_self_update on public.notifications
  for update to authenticated
  using (
    receiver_user_id = (select auth.uid())
    and (channel_id is null or internal.can_read_channel(channel_id))
    and exists (
      select 1
        from public.users u
       where u.id = (select auth.uid())
         and u.deleted_at is null
    )
  )
  with check (
    receiver_user_id = (select auth.uid())
    and (channel_id is null or internal.can_read_channel(channel_id))
    and exists (
      select 1
        from public.users u
       where u.id = (select auth.uid())
         and u.deleted_at is null
    )
  );

-- ----------------------------------------------------------------------------
-- 3. public.join_workspace — clear PUBLIC channel_members.left_at on re-join
-- ----------------------------------------------------------------------------

create or replace function public.join_workspace(
    _workspace_id varchar(36)
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    user_id uuid;
    v_was_left boolean;
begin
    -- Get the current user ID
    user_id := auth.uid();

    -- Check if the user ID is valid
    if user_id is null then
        raise exception 'Authentication required. User ID is NULL.';
    end if;

    -- Refuse before the lazy workspace row, the joined notice and the channel enrolment.
    if not internal.can_open_document(_workspace_id, user_id) then
        raise exception 'Access denied' using errcode = '42501';
    end if;

    -- Check if the workspace exists and is not deleted, create if it doesn't exist
    if not exists (
        select 1 from public.workspaces
        where id = _workspace_id and deleted_at is null
    ) then
        -- Create the workspace with the given ID
        insert into public.workspaces (id, name, slug, created_by)
        values (_workspace_id, _workspace_id, lower(_workspace_id), user_id);
    end if;

    -- Check if user is already a member of this workspace
    select (wm.left_at is not null)
    into v_was_left
    from public.workspace_members wm
    where wm.workspace_id = _workspace_id and wm.member_id = user_id;

    if found then
        -- Refresh "last visit" so the member roster shows a real last-seen time.
        -- A passive re-join after leaving (left_at IS NOT NULL) restores active
        -- membership in passive 'none' state without inheriting stale follow/mute flags.
        update public.workspace_members
        set updated_at = timezone('utc', now()),
            left_at = null,
            follow_state = case when left_at is not null then 'none' else follow_state end,
            content_email_muted_at = case when left_at is not null then null else content_email_muted_at end
        where workspace_id = _workspace_id and member_id = user_id;

        if v_was_left then
            update public.channel_members cm
            set left_at = null,
                updated_at = timezone('utc', now())
            from public.channels c
            where cm.channel_id = c.id
              and c.workspace_id = _workspace_id
              and c.deleted_at is null
              and c.type = 'PUBLIC'
              and cm.member_id = user_id
              and cm.left_at is not null;
        end if;

        -- Return true if the user is already a member
        return true;
    end if;

    -- Insert new workspace member record in passive 'none' follow state
    insert into public.workspace_members (workspace_id, member_id, follow_state)
    values (_workspace_id, user_id, 'none');

    -- For new workspace members, create channel_members entries for all channels in this workspace
    -- Use a single INSERT with CTEs for optimal performance
    insert into public.channel_members (
        channel_id,
        member_id,
        unread_message_count,
        last_read_message_id,
        last_read_update_at
    )
    with channel_data as (
        select
            cmc.channel_id,
            cmc.message_count,
            c.created_at as channel_created_at
        from public.channel_message_counts cmc
        join public.channels c on c.id = cmc.channel_id
        where cmc.workspace_id = _workspace_id
          and c.deleted_at is null
          and c.type = 'PUBLIC'
    ),
    first_messages as (
        select distinct on (m.channel_id)
            m.channel_id,
            m.id as first_message_id
        from public.messages m
        where m.channel_id in (select channel_id from channel_data)
          and m.deleted_at is null
        order by m.channel_id, m.created_at asc
    )
    select
        cd.channel_id,
        user_id,
        cd.message_count,
        fm.first_message_id,
        cd.channel_created_at
    from channel_data cd
    left join first_messages fm on fm.channel_id = cd.channel_id
    on conflict (channel_id, member_id) do nothing;

    return true;
end;
$$;

comment on function public.join_workspace(varchar(36)) is
'Adds the currently authenticated user to the specified workspace.
Returns TRUE if successful or if user is already a member.
Raises 42501 for a Private document the caller does not own.';

revoke all on function public.join_workspace(varchar(36)) from public, anon;
grant execute on function public.join_workspace(varchar(36)) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Revoke remaining public/anon EXECUTE grants on signed-in-only RPCs
-- ----------------------------------------------------------------------------

revoke execute on function public.get_channel_members_by_last_read_update(character varying, timestamp with time zone) from public, anon;
grant execute on function public.get_channel_members_by_last_read_update(character varying, timestamp with time zone) to authenticated, service_role;

revoke execute on function public.get_unread_notif_count(character varying) from public, anon;
grant execute on function public.get_unread_notif_count(character varying) to authenticated, service_role;

revoke all on function public.notifications_summary(character varying) from public, anon;
grant execute on function public.notifications_summary(character varying) to authenticated;

revoke execute on function public.fetch_mentioned_users(character varying, text) from public, anon;
grant execute on function public.fetch_mentioned_users(character varying, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5. Drop dead public.create_thread_message overloads (destructive cleanup)
-- ----------------------------------------------------------------------------
-- No caller in apps/ or packages/ invokes create_thread_message.

drop function if exists public.create_thread_message(text, text, uuid, varchar, uuid);
drop function if exists public.create_thread_message(text, text, uuid, varchar);

-- ----------------------------------------------------------------------------
-- 6. Post-apply grant and drop assertions
-- ----------------------------------------------------------------------------

do $$
declare
    f regprocedure;
    bad text[] := '{}';
begin
    foreach f in array array[
        'public.get_bookmark_stats(character varying)'::regprocedure,
        'public.join_workspace(character varying)'::regprocedure,
        'public.get_unread_notif_count(character varying)'::regprocedure,
        'public.get_channel_members_by_last_read_update(character varying, timestamp with time zone)'::regprocedure,
        'public.notifications_summary(character varying)'::regprocedure,
        'public.fetch_mentioned_users(character varying, text)'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon can still execute ' || f::text);
        end if;
        if not has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated cannot execute ' || f::text);
        end if;
    end loop;

    if exists (
        select 1
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname = 'create_thread_message'
    ) then
        bad := bad || 'public.create_thread_message still exists';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'access hardening grant check failed: %', bad;
    end if;
end;
$$;

commit;
