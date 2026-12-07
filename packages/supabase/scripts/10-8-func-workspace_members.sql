-- Posts a synthetic notification message into the workspace's channel
-- when a new member joins, so the chat shows a "joined" line.
create or replace function notify_user_join_workspace()
returns trigger as $$
declare
    joining_username text;
    workspace_name text;
    workspace_channel_id varchar(36);
begin
    -- Get the username of the joining member
    select username into joining_username
    from public.users
    where id = new.member_id;

    -- Get the workspace name
    select name into workspace_name
    from public.workspaces
    where id = new.workspace_id;

    -- Check if channel exists for this workspace
    select id into workspace_channel_id
    from public.channels
    where id = new.workspace_id
    limit 1;

    -- If no channel exists, create one
    if workspace_channel_id is null then
        insert into public.channels (
            id,
            workspace_id,
            slug,
            name,
            created_by,
            description,
            type
        ) values (
            new.workspace_id,
            new.workspace_id,
            'c' || regexp_replace(lower(new.workspace_id), '[^a-z0-9]', '', 'g'),
            regexp_replace(lower(new.workspace_id), '[^a-z0-9]', '', 'g'),
            '992bb85e-78f8-4747-981a-fd63d9317ff1', -- System user ID
            'Main workspace channel',
            'PUBLIC'
        ) returning id into workspace_channel_id;
    end if;

    -- Create the notification message
    insert into public.messages (
        user_id,
        channel_id,
        type,
        content,
        metadata
    )
    values (
        new.member_id,
        workspace_channel_id,
        'notification',
        '@' || joining_username || ' joined the workspace ',
        jsonb_build_object(
            'type', 'user_join_workspace',
            'user_name', joining_username,
            'user_id', new.member_id,
            'workspace_name', workspace_name
        )
    );

    return new;
end;
$$ language plpgsql;

comment on function notify_user_join_workspace() is
'Creates a notification message when a user joins a workspace.';

-- Trigger: notify_on_workspace_join
drop trigger if exists notify_on_workspace_join on public.workspace_members;
create trigger notify_on_workspace_join
after insert on public.workspace_members
for each row
execute function notify_user_join_workspace();

comment on trigger notify_on_workspace_join on public.workspace_members is
'Creates a notification when a user joins a workspace.';


-- =============================================================================
-- Admin: document member counts (used by admin dashboard)
-- =============================================================================

-- Returns workspace member counts for a batch of documentIds.
-- SECURITY DEFINER bypasses RLS. Callable by service_role only: the admin
-- API calls it with the service key (adminStats.service.ts).
-- Keyed on workspaces.id: workspaces made before 2026-08-09 hold the human slug (#574).
drop function if exists public.admin_get_document_member_counts(text[]);
create function public.admin_get_document_member_counts(p_document_ids text[])
returns table (
    document_id text,
    member_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
    select
        w.id::text as document_id,
        count(wm.id) as member_count
    from public.workspaces w
    left join public.workspace_members wm
        on wm.workspace_id = w.id
        and wm.left_at is null
    where w.id = any(p_document_ids)
    group by w.id;
$$;

comment on function public.admin_get_document_member_counts(text[]) is
'Returns workspace member counts per documentId (workspaces.id, exact case). Service role only; bypasses RLS.';

revoke all on function public.admin_get_document_member_counts(text[]) from public, anon, authenticated;
grant execute on function public.admin_get_document_member_counts(text[]) to service_role;

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.notify_user_join_workspace() SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.notify_user_join_workspace() SECURITY DEFINER;


-- =============================================================================
-- Owner document member roster (Settings → My documents)
-- =============================================================================
-- Membership = "opened a document while signed in". No roles, no anonymous
-- viewers, no realtime presence. The gate is active document ownership in
-- public.document_access (not soft-deleted), so any non-owner or trashed
-- document gets 0 rows (never an error).
-- Both functions take the documentId verbatim and match workspaces.id. Never
-- match workspaces.slug: workspaces made before 2026-08-09 hold the human slug (#574).
-- Distinct from admin_get_document_member_counts, which is service-role only.

-- Batched avatar-cluster previews for the visible document list. Returns the
-- true member_count plus up to 4 earliest-joined members per document as jsonb.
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

-- Full roster for one document when the cluster popover opens. Caller sorts
-- first, then by join order. last_visit_at falls back to join time.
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

-- Content-change follow lives on workspace_members.follow_state ('none' | 'following' | 'muted').
-- content_email_muted_at stays synced during rollout ('muted' sets a timestamp, others clear null).

-- Explicitly follows or mutes content-change notifications for the caller on one document.
-- UPDATE-only: an upsert fires notify_on_workspace_join, which posts a
-- "joined" chat message. Never writes left_at (R4) or updated_at (roster "Last seen").
create or replace function public.set_document_follow(
    p_document_id varchar(36),
    p_follow boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    -- An explicit null would fall to the else arm and mute. Fail loudly
    -- instead of stopping someone's mail without them asking.
    if p_follow is null then
        raise exception 'follow_must_be_boolean' using errcode = '22004';
    end if;

    update public.workspace_members
       set follow_state = case when p_follow then 'following' else 'muted' end,
           content_email_muted_at = case when p_follow then null else timezone('utc', now()) end
     where workspace_id = p_document_id
       and member_id = v_user_id
       and left_at is null;

    return found;
end;
$$;

comment on function public.set_document_follow(varchar, boolean) is
'Sets the caller''s content-change follow state for one document (''following'' when true, sticky ''muted'' when false) and keeps content_email_muted_at synced. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id and workspaces.id, never workspaces.slug. UPDATE-only; never writes left_at or updated_at. Returns true when an active membership row matched, false otherwise.';

-- Reads the same state back. Passive 'none' and sticky 'muted' both read false;
-- null means the caller has no active membership row.
create or replace function public.get_document_follow_state(p_document_id varchar(36))
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select wm.follow_state = 'following'
    from public.workspace_members wm
    where wm.workspace_id = p_document_id
      and wm.member_id = auth.uid()
      and wm.left_at is null;
$$;

comment on function public.get_document_follow_state(varchar) is
'Returns the caller''s content-change follow state for one document: true when follow_state = ''following'', false when ''none'' (passive) or ''muted'', null when the caller has no active membership. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id, never workspaces.slug.';

-- Stated here like every other browser-facing function in this file. §5 of
-- 29-lint-hardening sweeps it away on a local seed and §6 restores it, but the
-- migration path never runs that sweep, so remote needs the grant written down.
revoke execute on function public.set_document_follow(varchar, boolean) from public, anon;
grant execute on function public.set_document_follow(varchar, boolean) to authenticated;
revoke execute on function public.get_document_follow_state(varchar) from public, anon;
grant execute on function public.get_document_follow_state(varchar) to authenticated;

-- Stamps the instant one live document session ended, for the worker only.
-- UPDATE-only: an upsert fires notify_on_workspace_join, which posts a "joined"
-- chat message. updated_at is join_workspace's arrival stamp and the roster
-- renders it as "Last seen", so this never names that column.
create or replace function public.mark_document_connection_closed(
    p_document_id varchar(36),
    p_user_id uuid,
    p_closed_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_closed_at timestamptz;
begin
    -- least() ignores a null, so an unclamped null argument would stamp now().
    -- Stamping now() at disconnect is the behaviour this column replaces.
    if p_closed_at is null then
        raise exception 'closed_at_required' using errcode = '22004';
    end if;

    -- greatest() below can never be undone, so a client clock ahead of the
    -- server would freeze the column at a future instant. now() is timestamptz,
    -- so this bound does not shift with the session TimeZone.
    v_closed_at := least(p_closed_at, now());

    update public.workspace_members
       set last_connection_closed_at = greatest(coalesce(last_connection_closed_at, v_closed_at), v_closed_at)
     where workspace_id = p_document_id
       and member_id = p_user_id
       and left_at is null;

    return found;
end;
$$;

comment on function public.mark_document_connection_closed(varchar, uuid, timestamptz) is
'Stamps the instant one live document session ended for one member. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id and workspaces.id, never workspaces.slug. UPDATE-only, so it never mints a membership row, and it never writes updated_at. The write is monotone, so a p_closed_at older than the stored value leaves the value alone. A p_closed_at after now() is clamped to now(). Returns true when an active membership row matched, which does not say the stamp advanced.';

-- The worker holds the service-role key and is the only caller. No browser path
-- exists, so this stays out of the 29-lint-hardening §6 authenticated list.
revoke execute on function public.mark_document_connection_closed(varchar, uuid, timestamptz) from public, anon, authenticated;
grant  execute on function public.mark_document_connection_closed(varchar, uuid, timestamptz) to service_role;
