-- ============================================================================
-- Migration: 20261207180000_owner_only_document_members_and_content_fallback.sql
-- Purpose:   1. Gate public.get_document_member_previews and
--               public.get_document_members to the active document owner in
--               public.document_access (not soft-deleted), so non-owner
--               visitors or collaborators cannot dump workspace member rosters.
--            2. Add an Invite-only owner fallback arm in
--               public.notify_document_content_change when p_only_user IS NULL
--               (e.g., active grants trigger full fan-out) so an eligible owner
--               without a workspace_members row (or in passive 'none') still
--               receives content-change alerts without duplicating an
--               already-following owner.
-- Objects:   public.get_document_member_previews(text[])
--            public.get_document_members(text)
--            public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
-- Safety:    Idempotent (safe to re-apply). Paired with
--            scripts/10-8-func-workspace_members.sql and
--            scripts/10-func-notifications.sql.
--            Re-states exact EXECUTE grants and verifies them post-apply.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Owner-only document member roster RPCs
-- ----------------------------------------------------------------------------

create or replace function public.get_document_member_previews(p_document_ids text[])
returns table (
    document_id text,
    member_count bigint,
    previews jsonb
)
language sql
stable
security definer
set search_path = public
as $$
    with ranked as (
        select
            w.id::text as ws_id,
            wm.member_id,
            u.display_name,
            u.avatar_url,
            u.avatar_updated_at,
            row_number() over (partition by w.id order by wm.created_at asc) as rn
        from public.workspaces w
        join public.workspace_members wm
            on wm.workspace_id = w.id
            and wm.left_at is null
        join public.users u
            on u.id = wm.member_id
        where w.id = any(p_document_ids)
          and w.deleted_at is null
          and exists (
              select 1
                from public.document_access da
               where da.document_id = w.id
                 and da.owner_id = (select auth.uid())
                 and not da.is_deleted
          )
    )
    select
        ws_id as document_id,
        count(*)::bigint as member_count,
        jsonb_agg(
            jsonb_build_object(
                'member_id', member_id,
                'display_name', display_name,
                'avatar_url', avatar_url,
                'avatar_updated_at', avatar_updated_at
            ) order by rn
        ) filter (where rn <= 4) as previews
    from ranked
    group by ws_id;
$$;

comment on function public.get_document_member_previews(text[]) is
'Owner-gated avatar-cluster previews (member_count + up to 4 earliest members) per documentId (workspaces.id, exact case). Caller must be the active document owner in public.document_access (not soft-deleted); any other document returns no row.';

revoke execute on function public.get_document_member_previews(text[]) from public, anon;
grant execute on function public.get_document_member_previews(text[]) to authenticated, service_role;

create or replace function public.get_document_members(p_document_id text)
returns table (
    member_id uuid,
    username text,
    display_name text,
    full_name text,
    avatar_url text,
    avatar_updated_at timestamptz,
    joined_at timestamptz,
    last_visit_at timestamptz,
    is_caller boolean
)
language sql
stable
security definer
set search_path = public
as $$
    select
        wm.member_id,
        u.username,
        u.display_name,
        u.full_name,
        u.avatar_url,
        u.avatar_updated_at,
        wm.created_at as joined_at,
        coalesce(wm.updated_at, wm.created_at) as last_visit_at,
        (wm.member_id = (select auth.uid())) as is_caller
    from public.workspaces w
    join public.workspace_members wm
        on wm.workspace_id = w.id
        and wm.left_at is null
    join public.users u
        on u.id = wm.member_id
    where w.id = p_document_id
      and w.deleted_at is null
      and exists (
          select 1
            from public.document_access da
           where da.document_id = w.id
             and da.owner_id = (select auth.uid())
             and not da.is_deleted
      )
    order by (wm.member_id = (select auth.uid())) desc, wm.created_at asc;
$$;

comment on function public.get_document_members(text) is
'Owner-gated full member roster for one documentId (workspaces.id, exact case), caller first, then join order. Caller must be the active document owner in public.document_access (not soft-deleted); any other caller returns no rows.';

revoke execute on function public.get_document_members(text) from public, anon;
grant execute on function public.get_document_members(text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Invite-only owner fallback in public.notify_document_content_change
-- ----------------------------------------------------------------------------

create or replace function public.notify_document_content_change(
    p_document_id varchar(36),
    p_editor_ids uuid[] default '{}',
    p_only_user uuid default null,
    p_actor_id uuid default null,
    p_action_url text default null,
    p_occupant_ids uuid[] default '{}'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_editor_ids uuid[] := array_remove(coalesce(p_editor_ids, '{}'::uuid[]), null::uuid);
    v_occupant_ids uuid[] := array_remove(coalesce(p_occupant_ids, '{}'::uuid[]), null::uuid);
    v_suppressed_ids uuid[] := v_editor_ids || v_occupant_ids;
    v_sender_user_id uuid;
    v_count integer := 0;
begin
    if not exists (
        select 1
          from public.workspaces
         where id = p_document_id
           and deleted_at is null
    ) then
        return 0;
    end if;

    if not exists (select 1 from public.channels where id = p_document_id) then
        return 0;
    end if;

    if cardinality(v_editor_ids) > 0 then
        update public.workspace_members
           set follow_state = 'following',
               content_email_muted_at = null
         where workspace_id = p_document_id
           and member_id = any (v_editor_ids)
           and left_at is null
           and follow_state = 'none';
    end if;

    v_sender_user_id := (select u.id from public.users u where u.id = p_actor_id);

    with recipients as (
        select
            wm.member_id as receiver_user_id,
            wm.last_connection_closed_at as baseline_at
          from public.workspace_members wm
         where p_only_user is null
           and wm.workspace_id = p_document_id
           and wm.left_at is null
           and wm.follow_state = 'following'
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union
        select
            wm.member_id as receiver_user_id,
            wm.last_connection_closed_at as baseline_at
          from public.workspace_members wm
          join public.document_access_grants g
            on g.document_id = wm.workspace_id
           and g.user_id = wm.member_id
           and (g.expires_at is null or g.expires_at > now())
         where p_only_user is not null
           and wm.workspace_id = p_document_id
           and wm.member_id <> p_only_user
           and wm.left_at is null
           and wm.follow_state = 'following'
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union
        select
            p_only_user as receiver_user_id,
            (
                select wm.last_connection_closed_at
                  from public.workspace_members wm
                 where wm.workspace_id = p_document_id
                   and wm.member_id = p_only_user
                   and wm.left_at is null
                 limit 1
            ) as baseline_at
         where p_only_user is not null
           and exists (
               select 1
                 from public.users u
                where u.id = p_only_user
                  and u.deleted_at is null
           )
           and not exists (
               select 1
                 from public.workspace_members wm
                where wm.workspace_id = p_document_id
                  and wm.member_id = p_only_user
                  and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null or wm.left_at is not null)
           )
        union
        select
            da.owner_id as receiver_user_id,
            (
                select wm.last_connection_closed_at
                  from public.workspace_members wm
                 where wm.workspace_id = p_document_id
                   and wm.member_id = da.owner_id
                   and wm.left_at is null
                 limit 1
            ) as baseline_at
          from public.document_access da
         where p_only_user is null
           and da.document_id = p_document_id
           and da.is_private
           and not da.is_deleted
           and da.owner_id is not null
           and exists (
               select 1
                 from public.users u
                where u.id = da.owner_id
                  and u.deleted_at is null
           )
           and not exists (
               select 1
                 from public.workspace_members wm
                where wm.workspace_id = p_document_id
                  and wm.member_id = da.owner_id
                  and (
                      wm.follow_state in ('following', 'muted')
                      or wm.content_email_muted_at is not null
                      or wm.left_at is not null
                  )
           )
    )
    insert into public.notifications (
        receiver_user_id,
        sender_user_id,
        type,
        message_id,
        channel_id,
        message_preview,
        action_url,
        baseline_at,
        created_at
    )
    select
        r.receiver_user_id,
        v_sender_user_id,
        'content_change'::notification_category,
        null::uuid,
        p_document_id,
        'Document content updated',
        p_action_url,
        r.baseline_at,
        timezone('utc', now())
      from recipients r
     where not (r.receiver_user_id = any (v_suppressed_ids))
       and internal.can_open_document(p_document_id, r.receiver_user_id)
       and not exists (
         select 1
           from public.notifications n
          where n.receiver_user_id = r.receiver_user_id
            and n.type = 'content_change'
            and n.channel_id = p_document_id
            and n.readed_at is null
            and n.created_at > now() - interval '24 hours'
     );

    get diagnostics v_count = row_count;
    return v_count;
end;
$$;

comment on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[]) is
'Service-role only fan-out of document content changes. Promotes confirmed p_editor_ids from follow_state ''none'' to ''following'' (never p_occupant_ids, never sticky ''muted''), inserts one content_change notification per eligible follower (preserving Last left as baseline_at) and returns the row count. Suppresses self-alerts for both p_editor_ids and p_occupant_ids, and skips anyone already holding an unread carrier from the last 24 hours. Returns 0 when the document has no workspaces row or no channels row.';

revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    to service_role;

-- ----------------------------------------------------------------------------
-- Post-apply assertions
-- ----------------------------------------------------------------------------

do $$
declare
    fn_previews regprocedure := 'public.get_document_member_previews(text[])'::regprocedure;
    fn_members  regprocedure := 'public.get_document_members(text)'::regprocedure;
    fn_notify   regprocedure := 'public.notify_document_content_change(character varying, uuid[], uuid, uuid, text, uuid[])'::regprocedure;
    v_src       text;
    v_count     integer;
    bad         text[] := '{}';
begin
    -- 1. Verify exact overload counts.
    select count(*) into v_count
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'get_document_member_previews';
    if v_count <> 1 then
        bad := bad || ('expected 1 get_document_member_previews overload, found ' || v_count::text);
    end if;

    select count(*) into v_count
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'get_document_members';
    if v_count <> 1 then
        bad := bad || ('expected 1 get_document_members overload, found ' || v_count::text);
    end if;

    select count(*) into v_count
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'notify_document_content_change';
    if v_count <> 1 then
        bad := bad || ('expected 1 notify_document_content_change overload, found ' || v_count::text);
    end if;

    -- 2. Verify SECURITY DEFINER and pinned search_path = public on all three.
    if exists (
        select 1
          from pg_proc p
         where p.oid in (fn_previews, fn_members, fn_notify)
           and (
               not p.prosecdef
               or not coalesce('search_path=public' = any(p.proconfig), false)
           )
    ) then
        bad := bad || 'one or more updated functions lack SECURITY DEFINER or search_path=public';
    end if;

    -- 3. Verify owner-only document_access gates in member roster RPCs.
    select prosrc into v_src from pg_proc where oid = fn_previews;
    if position('public.document_access' in v_src) = 0
       or position('da.owner_id' in v_src) = 0
       or position('da.is_deleted' in v_src) = 0
       or position('is_workspace_member' in v_src) > 0
    then
        bad := bad || 'get_document_member_previews missing owner-only document_access gate';
    end if;

    select prosrc into v_src from pg_proc where oid = fn_members;
    if position('public.document_access' in v_src) = 0
       or position('da.owner_id' in v_src) = 0
       or position('da.is_deleted' in v_src) = 0
       or position('is_workspace_member' in v_src) > 0
    then
        bad := bad || 'get_document_members missing owner-only document_access gate';
    end if;

    -- 4. Verify owner fallback arm in notify_document_content_change.
    select prosrc into v_src from pg_proc where oid = fn_notify;
    if position('public.document_access' in v_src) = 0
       or position('da.owner_id' in v_src) = 0
       or position('da.is_private' in v_src) = 0
    then
        bad := bad || 'notify_document_content_change missing Invite-only owner fallback arm';
    end if;

    -- 5. Verify EXECUTE privileges.
    if has_function_privilege('anon', fn_previews, 'EXECUTE')
       or has_function_privilege('anon', fn_members, 'EXECUTE')
       or has_function_privilege('anon', fn_notify, 'EXECUTE')
    then
        bad := bad || 'anon must not hold EXECUTE on any of the three RPCs';
    end if;

    if not has_function_privilege('authenticated', fn_previews, 'EXECUTE')
       or not has_function_privilege('authenticated', fn_members, 'EXECUTE')
    then
        bad := bad || 'authenticated lost EXECUTE on get_document_member_previews or get_document_members';
    end if;

    if has_function_privilege('authenticated', fn_notify, 'EXECUTE') then
        bad := bad || 'authenticated must not hold EXECUTE on notify_document_content_change';
    end if;

    if not has_function_privilege('service_role', fn_previews, 'EXECUTE')
       or not has_function_privilege('service_role', fn_members, 'EXECUTE')
       or not has_function_privilege('service_role', fn_notify, 'EXECUTE')
    then
        bad := bad || 'service_role lost EXECUTE on one of the three RPCs';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'owner-only roster and content fallback check failed: %', bad;
    end if;
end;
$$;

commit;
