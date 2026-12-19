-- ============================================================================
-- Migration: 20261219120000_document_chat_moderation.sql
-- Purpose:   Add public.document_chat_bans for public-document chat host
--            moderation, add public.moderator_hide_message(uuid) for Owner /
--            Full access permanent soft-delete, enforce bans first across all
--            three internal.can_post_* write-gate helpers and public.join_workspace,
--            and clean ban rows in public.purge_document_footprint (#832).
-- Objects:   public.document_chat_bans (table + index + RLS),
--            public.purge_document_footprint(varchar, text),
--            internal.can_post_in_document(varchar, uuid),
--            internal.can_post_in_channel(varchar),
--            internal.can_post_as_channel_member(varchar),
--            public.moderator_hide_message(uuid),
--            public.join_workspace(varchar)
-- Safety:    Idempotent. Paired with scripts/03-4-document_chat_bans.sql,
--            09-document-views.sql, 10-0-func-helpers.sql, 10-3-func-message.sql,
--            10-functions.sql, 29-lint-hardening.sql, and check-grants.sql.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Table: public.document_chat_bans (zero client grants, RLS enabled)
-- ----------------------------------------------------------------------------
create table if not exists public.document_chat_bans (
    document_id varchar(36) not null,
    user_id     uuid not null references auth.users(id) on delete cascade,
    banned_by   uuid not null,
    created_at  timestamp with time zone not null default now(),
    primary key (document_id, user_id)
);

create index if not exists idx_document_chat_bans_user
    on public.document_chat_bans (user_id);

comment on table public.document_chat_bans is
'Per-document chat bans for public documents managed via service_role. Checked before general_access in chat write gates and join_workspace; clients have no direct access.';

comment on column public.document_chat_bans.document_id is
'Document ID (matches workspaces.id and document_access.document_id verbatim).';

comment on column public.document_chat_bans.user_id is
'Banned user ID; cascades on auth.users hard delete.';

comment on column public.document_chat_bans.banned_by is
'Moderator user ID (Owner or Full access) who issued the ban.';

alter table public.document_chat_bans enable row level security;
revoke all on table public.document_chat_bans from public, anon, authenticated;
grant all on table public.document_chat_bans to service_role;

-- ----------------------------------------------------------------------------
-- 2. Purge document_chat_bans in public.purge_document_footprint
-- ----------------------------------------------------------------------------
create or replace function public.purge_document_footprint(
    p_document_id varchar(36),
    p_slug text
)
returns void
language plpgsql
security definer
set search_path = public, storage
as $$
declare
    v_channel_ids varchar(36)[];
begin
    perform set_config('storage.allow_delete_query', 'true', true);

    select array_agg(id) into v_channel_ids
    from public.channels
    where workspace_id = p_document_id;

    delete from storage.objects
    where bucket_id = 'media'
      and split_part(name, '/', 2) = any(v_channel_ids);

    delete from public.document_views
    where document_slug in (lower(p_document_id), lower(p_slug));
    delete from public.document_view_stats
    where document_slug in (lower(p_document_id), lower(p_slug));
    delete from public.document_views_daily
    where document_slug in (lower(p_document_id), lower(p_slug));

    delete from public.document_chat_bans where document_id = p_document_id;
    delete from public.document_access_grants where document_id = p_document_id;
    delete from public.document_access where document_id = p_document_id;

    delete from public.workspaces where id = p_document_id;
end;
$$;

revoke all on function public.purge_document_footprint(varchar, text) from public, anon, authenticated;
grant execute on function public.purge_document_footprint(varchar, text) to service_role;

-- ----------------------------------------------------------------------------
-- 3. Enforce document_chat_bans first in all three write-gate helpers
-- ----------------------------------------------------------------------------
create or replace function internal.can_post_in_document(p_document_id varchar, p_user_id uuid)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select p_document_id is not null
    and p_user_id is not null
    and not exists (
      select 1 from public.document_chat_bans b
      where b.document_id = p_document_id
        and b.user_id = p_user_id
    )
    and not exists (
      select 1 from public.document_access da
      where da.document_id = p_document_id
        and (
          da.is_deleted
          or (
            da.general_access not in ('edit', 'comment')
            and coalesce(da.owner_id = p_user_id, false) = false
            and not exists (
              select 1 from public.document_access_grants g
              where g.document_id = da.document_id
                and g.user_id = p_user_id
                and g.can_post = true
                and (g.expires_at is null or g.expires_at > now())
            )
          )
        )
    );
$$;

comment on function internal.can_post_in_document(varchar, uuid) is
'True when the caller is non-null, not chat-banned on the document, the document is not soft-deleted, and the caller may post via general_access (edit/comment), ownership, or an active document_access_grants row with can_post = true.';

create or replace function internal.can_post_in_channel(p_channel_id varchar)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.channels c
      where c.id = p_channel_id
        and not exists (
          select 1 from public.document_chat_bans b
          where b.document_id = c.workspace_id
            and b.user_id = auth.uid()
        )
        and not exists (
          select 1 from public.document_access da
          where da.document_id = c.workspace_id
            and (
              da.is_deleted
              or (
                da.general_access not in ('edit', 'comment')
                and coalesce(da.owner_id = auth.uid(), false) = false
                and not exists (
                  select 1 from public.document_access_grants g
                  where g.document_id = da.document_id
                    and g.user_id = auth.uid()
                    and g.can_post = true
                    and (g.expires_at is null or g.expires_at > now())
                )
              )
            )
        )
        and (
          c.type = 'PUBLIC'
          or exists (
            select 1 from public.channel_members cm
            where cm.channel_id = c.id
              and cm.member_id  = auth.uid()
              and cm.left_at is null
          )
        )
    );
$$;

comment on function internal.can_post_in_channel(varchar) is
'Single-hop channel post-eligibility predicate: authenticated caller, not chat-banned on the document, readable PUBLIC or active member channel, not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

create or replace function internal.can_post_as_channel_member(p_channel_id varchar)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.channel_members cm
      join public.channels c on c.id = cm.channel_id
      where cm.channel_id = p_channel_id
        and cm.member_id  = auth.uid()
        and cm.left_at is null
        and not exists (
          select 1 from public.document_chat_bans b
          where b.document_id = c.workspace_id
            and b.user_id = auth.uid()
        )
        and not exists (
          select 1 from public.document_access da
          where da.document_id = c.workspace_id
            and (
              da.is_deleted
              or (
                da.general_access not in ('edit', 'comment')
                and coalesce(da.owner_id = auth.uid(), false) = false
                and not exists (
                  select 1 from public.document_access_grants g
                  where g.document_id = da.document_id
                    and g.user_id = auth.uid()
                    and g.can_post = true
                    and (g.expires_at is null or g.expires_at > now())
                )
              )
            )
        )
    );
$$;

comment on function internal.can_post_as_channel_member(varchar) is
'Single-hop active channel member + post-eligibility predicate (for chat media uploads): authenticated active channel member (left_at IS NULL), not chat-banned on the document, not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

revoke all on function internal.can_post_in_document(varchar, uuid) from public, anon, authenticated;
revoke all on function internal.can_post_in_channel(varchar) from public, anon, authenticated;
revoke all on function internal.can_post_as_channel_member(varchar) from public, anon, authenticated;
grant execute on function internal.can_post_in_document(varchar, uuid) to authenticated, service_role;
grant execute on function internal.can_post_in_channel(varchar) to authenticated, service_role;
grant execute on function internal.can_post_as_channel_member(varchar) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Moderator permanent soft-delete RPC: public.moderator_hide_message(uuid)
-- ----------------------------------------------------------------------------
create or replace function public.moderator_hide_message(
  p_message_id uuid
) returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg_user_id uuid;
  v_msg_type public.message_type;
  v_msg_deleted_at timestamp with time zone;
  v_workspace_id varchar(36);
  v_owner_id uuid;
  v_is_deleted boolean;
  v_is_moderator boolean := false;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.users u
     where u.id = v_uid
       and u.deleted_at is null
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select
    m.user_id,
    m.type,
    m.deleted_at,
    c.workspace_id,
    da.owner_id,
    coalesce(da.is_deleted, false)
  into
    v_msg_user_id,
    v_msg_type,
    v_msg_deleted_at,
    v_workspace_id,
    v_owner_id,
    v_is_deleted
  from public.messages m
  join public.channels c on c.id = m.channel_id
  left join public.document_access da on da.document_id = c.workspace_id
  where m.id = p_message_id
    and c.deleted_at is null;

  if not found or v_owner_id is null or v_is_deleted then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_is_moderator := (
    v_owner_id = v_uid
    or exists (
      select 1
        from public.document_access_grants g
       where g.document_id = v_workspace_id
         and g.user_id = v_uid
         and g.role = 'full'
         and (g.expires_at is null or g.expires_at > now())
    )
  );

  if not v_is_moderator then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_msg_type = 'notification'::public.message_type then
    raise exception 'cannot moderate notification message' using errcode = '42501';
  end if;

  if v_msg_user_id = v_owner_id then
    raise exception 'cannot moderate owner message' using errcode = '42501';
  end if;

  if v_msg_deleted_at is not null then
    return false;
  end if;

  update public.messages
     set deleted_at = now()
   where id = p_message_id
     and deleted_at is null;

  return found;
end;
$$;

comment on function public.moderator_hide_message(uuid) is
'Soft-deletes a non-owner, non-notification chat message when the caller is the document Owner or holds an active Full access grant. Fires existing clear_deleted_message_text and message_soft_delete cleanup triggers.';

revoke all on function public.moderator_hide_message(uuid) from public, anon;
grant execute on function public.moderator_hide_message(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5. Enforce document_chat_bans in public.join_workspace(varchar)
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
    v_user_id uuid;
    v_was_left boolean;
begin
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'Authentication required. User ID is NULL.';
    end if;

    if not internal.can_open_document(_workspace_id, v_user_id) then
        raise exception 'Access denied' using errcode = '42501';
    end if;

    if exists (
        select 1 from public.document_chat_bans b
        where b.document_id = _workspace_id
          and b.user_id = v_user_id
    ) then
        raise exception 'Removed from chat' using errcode = '42501';
    end if;

    if not exists (
        select 1 from public.workspaces
        where id = _workspace_id and deleted_at is null
    ) then
        insert into public.workspaces (id, name, slug, created_by)
        values (_workspace_id, _workspace_id, lower(_workspace_id), v_user_id);
    end if;

    select (wm.left_at is not null)
    into v_was_left
    from public.workspace_members wm
    where wm.workspace_id = _workspace_id and wm.member_id = v_user_id;

    if found then
        update public.workspace_members
        set updated_at = timezone('utc', now()),
            left_at = null,
            follow_state = case when left_at is not null then 'none' else follow_state end,
            content_email_muted_at = case when left_at is not null then null else content_email_muted_at end
        where workspace_id = _workspace_id and member_id = v_user_id;

        if v_was_left then
            update public.channel_members cm
            set left_at = null,
                updated_at = timezone('utc', now())
            from public.channels c
            where cm.channel_id = c.id
              and c.workspace_id = _workspace_id
              and c.deleted_at is null
              and c.type = 'PUBLIC'
              and cm.member_id = v_user_id
              and cm.left_at is not null;
        end if;

        return true;
    end if;

    insert into public.workspace_members (workspace_id, member_id, follow_state)
    values (_workspace_id, v_user_id, 'none');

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
        v_user_id,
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
Raises 42501 when the document is trashed, Invite-only without access, or the caller is chat-banned on the document.';

revoke all on function public.join_workspace(varchar(36)) from public, anon;
grant execute on function public.join_workspace(varchar(36)) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. Post-apply RLS and privilege assertions
-- ----------------------------------------------------------------------------
do $$
declare
  v_mod oid := 'public.moderator_hide_message(uuid)'::regprocedure;
  bad text[] := '{}';
begin
  if not exists (
    select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'document_chat_bans'
       and c.relrowsecurity
  ) then
    bad := bad || 'public.document_chat_bans RLS is disabled';
  end if;

  if has_table_privilege('anon', 'public.document_chat_bans', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege('anon', 'public.document_chat_bans', 'SELECT,INSERT,UPDATE,REFERENCES')
     or has_table_privilege('authenticated', 'public.document_chat_bans', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege('authenticated', 'public.document_chat_bans', 'SELECT,INSERT,UPDATE,REFERENCES') then
    bad := bad || 'browser roles must have zero privileges on public.document_chat_bans';
  end if;

  if has_function_privilege('public', v_mod, 'EXECUTE')
     or has_function_privilege('anon', v_mod, 'EXECUTE') then
    bad := bad || 'public/anon must not execute moderator_hide_message';
  end if;

  if not has_function_privilege('authenticated', v_mod, 'EXECUTE')
     or not has_function_privilege('service_role', v_mod, 'EXECUTE') then
    bad := bad || 'authenticated/service_role must execute moderator_hide_message';
  end if;

  if cardinality(bad) > 0 then
    raise exception 'document_chat_moderation verification failed: %', bad;
  end if;
end;
$$;

commit;
