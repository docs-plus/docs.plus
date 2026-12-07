-- ============================================================================
-- Migration: 20261207140000_four_tier_roles_and_grants.sql
-- Purpose:   Four-tier document roles, orthogonal per-user grants, and chat/media
--            write-gate enforcement (#826):
--            1. Extend public.document_access with general_access and lockstep CHECKs
--               (is_deleted already exists from v2.3.9).
--            2. Create public.document_access_grants with RLS enabled, zero browser
--               policies, and service_role-only grants.
--            3. Update the 4 read-access internal helpers to honor active grants
--               while keeping is_deleted closed.
--            4. Add internal.can_post_in_document and internal.can_post_in_channel
--               write-gate helpers with authenticated + service_role EXECUTE.
--            5. Update all 8 inline document_access queries across the 5 SECURITY
--               DEFINER notification RPCs so granted collaborators on Invite-only
--               documents see notifications and bell counts.
--            6. Update notify_document_content_change, process_email_queue, and
--               compile_digest_emails to honor active grants and drop revoked/trashed
--               recipients at send/compile time.
--            7. Wire write gates into channels_member_insert, messages_self_insert,
--               messages_self_update, add_reaction, remove_reaction, and storage.objects
--               media INSERT/UPDATE/DELETE policies (qualifying objects.name).
--            8. Update purge_document_footprint to remove document_access_grants rows.
-- Safety:    Idempotent (safe to re-apply). Paired with scripts/03-2, 03-3, 07-1,
--            07-5, 09, 10-0, 10-3, 10-func-notifications, 10-functions, 12-buckets,
--            and 13-RLS.
-- ============================================================================

begin;

set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Extend public.document_access with general_access + atomic backfill + CHECKs
-- ----------------------------------------------------------------------------

alter table public.document_access
    add column if not exists general_access text not null default 'edit';

-- Backfill rows that are out of lockstep with is_private (preserves already-migrated
-- 'comment' / 'view' rows if the migration is re-applied).
update public.document_access
   set general_access = case when is_private then 'invite' else 'edit' end
 where (general_access = 'invite') <> is_private
    or general_access not in ('edit', 'comment', 'view', 'invite');

do $$
begin
    if not exists (
        select 1
          from pg_constraint
         where conrelid = 'public.document_access'::regclass
           and conname = 'document_access_general_access_check'
    ) then
        alter table public.document_access
            add constraint document_access_general_access_check
            check (general_access in ('edit', 'comment', 'view', 'invite'));
    end if;

    if not exists (
        select 1
          from pg_constraint
         where conrelid = 'public.document_access'::regclass
           and conname = 'document_access_private_lockstep_check'
    ) then
        alter table public.document_access
            add constraint document_access_private_lockstep_check
            check ((general_access = 'invite') = is_private);
    end if;
end;
$$;

comment on table public.document_access is
'Four-tier access and soft-delete mirror copied from Prisma by Hocuspocus with the service role. A missing row means open (edit) and live. Clients have no access.';

-- ----------------------------------------------------------------------------
-- 2. Create public.document_access_grants (service_role only, RLS enabled)
-- ----------------------------------------------------------------------------

create table if not exists public.document_access_grants (
    document_id varchar(36) not null,
    user_id     uuid not null references auth.users(id) on delete cascade,
    role        text not null check (role in ('full', 'edit', 'comment', 'view')),
    can_post    boolean generated always as (role <> 'view') stored,
    expires_at  timestamp with time zone,
    created_at  timestamp with time zone not null default now(),
    primary key (document_id, user_id)
);

create index if not exists idx_document_access_grants_user
    on public.document_access_grants (user_id);

create index if not exists idx_document_access_grants_expires
    on public.document_access_grants (expires_at)
    where expires_at is not null;

comment on table public.document_access_grants is
'Per-user document access grants mirrored from Prisma by Hocuspocus with the service role. Clients have no direct access.';

alter table public.document_access_grants enable row level security;
revoke all on table public.document_access_grants from public, anon, authenticated;
grant all on table public.document_access_grants to service_role;

-- ----------------------------------------------------------------------------
-- 3. Update the 4 read-access helpers + add 2 write-gate helpers in internal
-- ----------------------------------------------------------------------------

create schema if not exists internal;
grant usage on schema internal to anon, authenticated, service_role;

create or replace function internal.can_open_document(p_document_id varchar, p_user_id uuid)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select not exists (
    select 1 from public.document_access da
    where da.document_id = p_document_id
      and (
        da.is_deleted
        or (
          da.is_private
          and coalesce(da.owner_id = p_user_id, false) = false
          and not exists (
            select 1 from public.document_access_grants g
            where g.document_id = da.document_id
              and g.user_id = p_user_id
              and (g.expires_at is null or g.expires_at > now())
          )
        )
      )
  );
$$;

comment on function internal.can_open_document(varchar, uuid) is
'False when the document is soft-deleted or is Invite only and the user is neither its owner nor an active grantee. Reads public.document_access and public.document_access_grants.';

create or replace function internal.is_workspace_member(p_workspace_id varchar)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.workspace_members
    where workspace_id = p_workspace_id
      and member_id    = auth.uid()
      and left_at is null
  )
  and not exists (
    select 1 from public.document_access da
    where da.document_id = p_workspace_id
      and (
        da.is_deleted
        or (
          da.is_private
          and coalesce(da.owner_id = auth.uid(), false) = false
          and not exists (
            select 1 from public.document_access_grants g
            where g.document_id = da.document_id
              and g.user_id = auth.uid()
              and (g.expires_at is null or g.expires_at > now())
          )
        )
      )
  );
$$;

comment on function internal.is_workspace_member(varchar) is
'Active workspace membership predicate for RLS policies. False on a trashed document or an Invite-only document where the caller is neither owner nor active grantee.';

create or replace function internal.is_channel_member(p_channel_id varchar)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.channel_members cm
    join public.channels c on c.id = cm.channel_id
    where cm.channel_id = p_channel_id
      and cm.member_id  = auth.uid()
      and cm.left_at is null
      and not exists (
        select 1 from public.document_access da
        where da.document_id = c.workspace_id
          and (
            da.is_deleted
            or (
              da.is_private
              and coalesce(da.owner_id = auth.uid(), false) = false
              and not exists (
                select 1 from public.document_access_grants g
                where g.document_id = da.document_id
                  and g.user_id = auth.uid()
                  and (g.expires_at is null or g.expires_at > now())
              )
            )
          )
      )
  );
$$;

comment on function internal.is_channel_member(varchar) is
'Active channel membership predicate for RLS policies. False on a trashed document or an Invite-only document where the caller is neither owner nor active grantee.';

create or replace function internal.can_read_channel(p_channel_id varchar)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.channels c
    where c.id = p_channel_id
      and not exists (
        select 1 from public.document_access da
        where da.document_id = c.workspace_id
          and (
            da.is_deleted
            or (
              da.is_private
              and coalesce(da.owner_id = auth.uid(), false) = false
              and not exists (
                select 1 from public.document_access_grants g
                where g.document_id = da.document_id
                  and g.user_id = auth.uid()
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

comment on function internal.can_read_channel(varchar) is
'PUBLIC bypass + active channel membership; read-eligibility predicate. False on a trashed document or an Invite-only document where the caller is neither owner nor active grantee.';

create or replace function internal.can_post_in_document(p_document_id varchar, p_user_id uuid)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select p_document_id is not null
    and p_user_id is not null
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
'True when the caller is non-null, the document is not soft-deleted, and the caller may post via general_access (edit/comment), ownership, or an active document_access_grants row with can_post = true.';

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
'Single-hop channel post-eligibility predicate: authenticated caller, readable PUBLIC or active member channel, not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

revoke all on function internal.can_open_document(varchar, uuid)    from public, anon, authenticated;
revoke all on function internal.is_workspace_member(varchar)        from public, anon, authenticated;
revoke all on function internal.is_channel_member(varchar)          from public, anon, authenticated;
revoke all on function internal.can_read_channel(varchar)           from public, anon, authenticated;
revoke all on function internal.can_post_in_document(varchar, uuid) from public, anon, authenticated;
revoke all on function internal.can_post_in_channel(varchar)        from public, anon, authenticated;
grant execute on function internal.can_open_document(varchar, uuid)    to anon, authenticated, service_role;
grant execute on function internal.is_workspace_member(varchar)        to authenticated, service_role;
grant execute on function internal.is_channel_member(varchar)          to authenticated, service_role;
grant execute on function internal.can_read_channel(varchar)           to authenticated, service_role;
grant execute on function internal.can_post_in_document(varchar, uuid) to authenticated, service_role;
grant execute on function internal.can_post_in_channel(varchar)        to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. Update all 5 SECURITY DEFINER notification RPCs (8 inline clauses)
-- ----------------------------------------------------------------------------

create or replace function public.notifications_summary(
    _workspace_id varchar(36) default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid                   uuid   := auth.uid();
    v_unread_count          bigint := 0;
    v_unread_mention_count  bigint := 0;
    v_last_unread           jsonb  := '[]'::jsonb;
    v_last_unread_mention   jsonb  := '[]'::jsonb;
begin
    if v_uid is null then
        return jsonb_build_object(
            'unread_count',         0,
            'unread_mention_count', 0,
            'last_unread',          '[]'::jsonb,
            'last_unread_mention',  '[]'::jsonb
        );
    end if;

    -- 1) Single COUNT(*) FILTER pass over the partial unread index, grouped by channel_id
    --    before joining channels and document_access so access checks run once per channel.
    with grouped as (
        select
            n.channel_id,
            count(*) as unread_count,
            count(*) filter (
                where n.type = 'mention'::public.notification_category
            ) as unread_mention_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.unread_count), 0)::bigint,
        coalesce(sum(g.unread_mention_count), 0)::bigint
    into v_unread_count, v_unread_mention_count
    from grouped as g
    left join public.channels as c on c.id = g.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    where (
            _workspace_id is null
            or g.channel_id is null
            or c.workspace_id = _workspace_id
          )
      and (
            g.channel_id is null
            or (
                c.id is not null
                and (
                    da.document_id is null
                    or (
                        not da.is_deleted
                        and (
                            not da.is_private
                            or coalesce(da.owner_id = v_uid, false)
                            or exists (
                                select 1
                                from public.document_access_grants as dag
                                where dag.document_id = da.document_id
                                  and dag.user_id = v_uid
                                  and (dag.expires_at is null or dag.expires_at > now())
                            )
                        )
                    )
                )
                and (
                    c.type = 'PUBLIC'
                    or exists (
                        select 1
                        from public.channel_members as cm
                        where cm.channel_id = c.id
                          and cm.member_id = v_uid
                          and cm.left_at is null
                    )
                )
            )
          );

    -- 2) Last 10 unread notifications (with workspace/heading context and embedded sender data)
    if v_unread_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                c.workspace_id,
                c.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join public.channels as c on c.id = n.channel_id
            left join public.document_access as da on da.document_id = c.workspace_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or c.workspace_id = _workspace_id
              )
              and (
                  n.channel_id is null
                  or (
                      c.id is not null
                      and (
                          da.document_id is null
                          or (
                              not da.is_deleted
                              and (
                                  not da.is_private
                                  or coalesce(da.owner_id = v_uid, false)
                                  or exists (
                                      select 1
                                      from public.document_access_grants as dag
                                      where dag.document_id = da.document_id
                                        and dag.user_id = v_uid
                                        and (dag.expires_at is null or dag.expires_at > now())
                                  )
                              )
                          )
                      )
                      and (
                          c.type = 'PUBLIC'
                          or exists (
                              select 1
                              from public.channel_members as cm
                              where cm.channel_id = c.id
                                and cm.member_id = v_uid
                                and cm.left_at is null
                          )
                      )
                  )
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    -- 3) Last 10 unread "mention" notifications (with workspace/heading context and embedded sender data)
    if v_unread_mention_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread_mention
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                c.workspace_id,
                c.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join public.channels as c on c.id = n.channel_id
            left join public.document_access as da on da.document_id = c.workspace_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.type = 'mention'::public.notification_category
              and n.readed_at is null
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or c.workspace_id = _workspace_id
              )
              and (
                  n.channel_id is null
                  or (
                      c.id is not null
                      and (
                          da.document_id is null
                          or (
                              not da.is_deleted
                              and (
                                  not da.is_private
                                  or coalesce(da.owner_id = v_uid, false)
                                  or exists (
                                      select 1
                                      from public.document_access_grants as dag
                                      where dag.document_id = da.document_id
                                        and dag.user_id = v_uid
                                        and (dag.expires_at is null or dag.expires_at > now())
                                  )
                              )
                          )
                      )
                      and (
                          c.type = 'PUBLIC'
                          or exists (
                              select 1
                              from public.channel_members as cm
                              where cm.channel_id = c.id
                                and cm.member_id = v_uid
                                and cm.left_at is null
                          )
                      )
                  )
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    return jsonb_build_object(
        'unread_count',         v_unread_count,
        'unread_mention_count', v_unread_mention_count,
        'last_unread',          v_last_unread,
        'last_unread_mention',  v_last_unread_mention
    );
end;
$$;

comment on function public.notifications_summary(varchar) is
'Returns unread counts (via a single channel-grouped COUNT(*) FILTER pass) and the latest 10 unread / mention notifications with workspace/heading context for auth.uid(), enforcing inline document_access and channel visibility.';

revoke all on function public.notifications_summary(character varying) from public, anon;
grant execute on function public.notifications_summary(character varying) to authenticated;

create or replace function public.get_unread_notifications_paginated(
    _workspace_id varchar(36) default null,
    _type         text        default null,
    _page         int         default 1,
    _page_size    int         default 10
)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_limit  int  := greatest(coalesce(_page_size, 10), 0);
    v_offset int  := greatest(coalesce(_page, 1) - 1, 0) * v_limit;
begin
    if v_uid is null or v_limit = 0 then
        return;
    end if;

    return query
        select to_jsonb(sub.*)
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                c.workspace_id,
                c.heading_id,
                n.message_preview,
                n.action_url,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join public.channels as c on c.id = n.channel_id
            left join public.document_access as da on da.document_id = c.workspace_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              and (
                  _type is null
                  or n.type::text = _type
              )
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or c.workspace_id = _workspace_id
              )
              and (
                  n.channel_id is null
                  or (
                      c.id is not null
                      and (
                          da.document_id is null
                          or (
                              not da.is_deleted
                              and (
                                  not da.is_private
                                  or coalesce(da.owner_id = v_uid, false)
                                  or exists (
                                      select 1
                                      from public.document_access_grants as dag
                                      where dag.document_id = da.document_id
                                        and dag.user_id = v_uid
                                        and (dag.expires_at is null or dag.expires_at > now())
                                  )
                              )
                          )
                      )
                      and (
                          c.type = 'PUBLIC'
                          or exists (
                              select 1
                              from public.channel_members as cm
                              where cm.channel_id = c.id
                                and cm.member_id = v_uid
                                and cm.left_at is null
                          )
                      )
                  )
              )
            order by n.created_at desc
            limit v_limit
            offset v_offset
        ) as sub;
end;
$$;

comment on function public.get_unread_notifications_paginated(varchar, text, int, int) is
'Returns paginated unread notifications with workspace/heading context for auth.uid(), enforcing inline document_access and channel visibility.';

revoke execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) from public, anon;
grant execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) to authenticated;

create or replace function public.get_unread_notif_counts(
    p_workspace_id varchar default null
)
returns table (
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then
        return query select 0::bigint, 0::bigint;
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where n.type in (
                    'mention'::public.notification_category,
                    'reply'::public.notification_category,
                    'channel_event'::public.notification_category,
                    'system_alert'::public.notification_category
                )
            ) as direct_count,
            count(*) filter (
                where n.type in (
                    'content_change'::public.notification_category,
                    'reaction'::public.notification_category,
                    'message'::public.notification_category
                )
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    left join public.channels as c on c.id = g.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    where (
            p_workspace_id is null
            or g.channel_id is null
            or c.workspace_id = p_workspace_id
          )
      and (
            g.channel_id is null
            or (
                c.id is not null
                and (
                    da.document_id is null
                    or (
                        not da.is_deleted
                        and (
                            not da.is_private
                            or coalesce(da.owner_id = v_uid, false)
                            or exists (
                                select 1
                                from public.document_access_grants as dag
                                where dag.document_id = da.document_id
                                  and dag.user_id = v_uid
                                  and (dag.expires_at is null or dag.expires_at > now())
                            )
                        )
                    )
                )
                and (
                    c.type = 'PUBLIC'
                    or exists (
                        select 1
                        from public.channel_members as cm
                        where cm.channel_id = c.id
                          and cm.member_id = v_uid
                          and cm.left_at is null
                    )
                )
            )
          );
end;
$$;

comment on function public.get_unread_notif_counts(varchar) is
'Returns direct (mention, reply, channel_event, system_alert) and passive (content_change, reaction, message) unread notification counts for auth.uid(), grouped by channel_id before inline document_access filtering. Includes channel_id IS NULL account-wide rows in every workspace.';

revoke all on function public.get_unread_notif_counts(character varying) from public, anon;
grant execute on function public.get_unread_notif_counts(character varying) to authenticated;

create or replace function public.get_unread_counts_by_workspace(
    p_workspace_ids text[]
)
returns table (
    workspace_id varchar,
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null
       or p_workspace_ids is null
       or coalesce(array_length(p_workspace_ids, 1), 0) = 0
    then
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where n.type in (
                    'mention'::public.notification_category,
                    'reply'::public.notification_category,
                    'channel_event'::public.notification_category,
                    'system_alert'::public.notification_category
                )
            ) as direct_count,
            count(*) filter (
                where n.type in (
                    'content_change'::public.notification_category,
                    'reaction'::public.notification_category,
                    'message'::public.notification_category
                )
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
          and n.channel_id is not null
        group by n.channel_id
    )
    select
        c.workspace_id,
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    join public.channels as c on c.id = g.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    where c.workspace_id = any(p_workspace_ids)
      and (
          da.document_id is null
          or (
              not da.is_deleted
              and (
                  not da.is_private
                  or coalesce(da.owner_id = v_uid, false)
                  or exists (
                      select 1
                      from public.document_access_grants as dag
                      where dag.document_id = da.document_id
                        and dag.user_id = v_uid
                        and (dag.expires_at is null or dag.expires_at > now())
                  )
              )
          )
      )
      and (
          c.type = 'PUBLIC'
          or exists (
              select 1
              from public.channel_members as cm
              where cm.channel_id = c.id
                and cm.member_id = v_uid
                and cm.left_at is null
          )
      )
    group by c.workspace_id
    having coalesce(sum(g.direct_count), 0) + coalesce(sum(g.passive_count), 0) > 0;
end;
$$;

comment on function public.get_unread_counts_by_workspace(text[]) is
'Returns per-workspace direct and passive unread notification counts for auth.uid() across the requested workspace IDs, grouped by channel_id before inline document_access and channel visibility checks.';

revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;

create or replace function public.get_workspace_notifications(
  p_user_id uuid default null,
  p_workspace_id varchar default null,
  p_limit int default 10,
  p_offset int default 0,
  p_is_read boolean default true
)
returns setof json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset int := greatest(coalesce(p_offset, 0), 0);
begin
  if v_uid is null then
    return;
  end if;

  if p_user_id is not null and p_user_id <> v_uid then
    return;
  end if;

  if p_is_read then
    return query
    select json_build_object(
      'id', n.id,
      'type', n.type,
      'sender_user_id', n.sender_user_id,
      'receiver_user_id', n.receiver_user_id,
      'message_id', n.message_id,
      'channel_id', n.channel_id,
      'workspace_id', c.workspace_id,
      'heading_id', c.heading_id,
      'message_preview', n.message_preview,
      'created_at', n.created_at,
      'readed_at', n.readed_at,
      'action_url', n.action_url,
      'baseline_at', n.baseline_at,
      'sender', json_build_object(
        'id', u.id,
        'avatar_updated_at', u.avatar_updated_at,
        'avatar_url', u.avatar_url,
        'display_name', u.display_name,
        'full_name', u.full_name,
        'username', u.username
      )
    )
    from public.notifications as n
    left join public.channels as c on c.id = n.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    left join public.users as u on n.sender_user_id = u.id
    where n.receiver_user_id = v_uid
      and n.readed_at is not null
      and (
        p_workspace_id is null
        or n.channel_id is null
        or c.workspace_id = p_workspace_id
      )
      and (
        n.channel_id is null
        or (
          c.id is not null
          and (
            da.document_id is null
            or (
              not da.is_deleted
              and (
                not da.is_private
                or coalesce(da.owner_id = v_uid, false)
                or exists (
                  select 1
                  from public.document_access_grants as dag
                  where dag.document_id = da.document_id
                    and dag.user_id = v_uid
                    and (dag.expires_at is null or dag.expires_at > now())
                )
              )
            )
          )
          and (
            c.type = 'PUBLIC'
            or exists (
              select 1
              from public.channel_members as cm
              where cm.channel_id = c.id
                and cm.member_id = v_uid
                and cm.left_at is null
            )
          )
        )
      )
    order by n.created_at desc
    limit v_limit offset v_offset;
  else
    return query
    select json_build_object(
      'id', n.id,
      'type', n.type,
      'sender_user_id', n.sender_user_id,
      'receiver_user_id', n.receiver_user_id,
      'message_id', n.message_id,
      'channel_id', n.channel_id,
      'workspace_id', c.workspace_id,
      'heading_id', c.heading_id,
      'message_preview', n.message_preview,
      'created_at', n.created_at,
      'readed_at', n.readed_at,
      'action_url', n.action_url,
      'baseline_at', n.baseline_at,
      'sender', json_build_object(
        'id', u.id,
        'avatar_updated_at', u.avatar_updated_at,
        'avatar_url', u.avatar_url,
        'display_name', u.display_name,
        'full_name', u.full_name,
        'username', u.username
      )
    )
    from public.notifications as n
    left join public.channels as c on c.id = n.channel_id
    left join public.document_access as da on da.document_id = c.workspace_id
    left join public.users as u on n.sender_user_id = u.id
    where n.receiver_user_id = v_uid
      and n.readed_at is null
      and (
        p_workspace_id is null
        or n.channel_id is null
        or c.workspace_id = p_workspace_id
      )
      and (
        n.channel_id is null
        or (
          c.id is not null
          and (
            da.document_id is null
            or (
              not da.is_deleted
              and (
                not da.is_private
                or coalesce(da.owner_id = v_uid, false)
                or exists (
                  select 1
                  from public.document_access_grants as dag
                  where dag.document_id = da.document_id
                    and dag.user_id = v_uid
                    and (dag.expires_at is null or dag.expires_at > now())
                )
              )
            )
          )
          and (
            c.type = 'PUBLIC'
            or exists (
              select 1
              from public.channel_members as cm
              where cm.channel_id = c.id
                and cm.member_id = v_uid
                and cm.left_at is null
            )
          )
        )
      )
    order by n.created_at desc
    limit v_limit offset v_offset;
  end if;
end;
$$;

comment on function public.get_workspace_notifications(uuid, varchar, int, int, boolean) is
'Returns notifications for the authenticated caller, optionally filtered by workspace, with workspace/heading context, pagination, read/unread filtering, and inline channel/document access checks.';

revoke execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) from public, anon;
grant execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- 5. Content-change fan-out and email/digest send-time access gating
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

create or replace function public.process_email_queue()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    pending_email record;
    enqueued int := 0;
    skipped int := 0;
    doc_workspace_id varchar(36);
begin
    for pending_email in
        select
            eq.id as queue_id,
            eq.notification_id,
            eq.user_id,
            eq.workspace_id as eq_workspace_id,
            eq.email_type,
            n.type as notification_type,
            n.message_preview,
            n.channel_id,
            n.message_id,
            n.sender_user_id,
            n.readed_at,
            c.workspace_id as channel_workspace_id,
            c.type as channel_type,
            m.deleted_at as message_deleted_at,
            u.email as recipient_email,
            u.id as recipient_id,
            u.display_name as recipient_name,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            s.display_name as sender_name,
            s.id as sender_id,
            s.avatar_url as sender_avatar_url
        from public.email_queue eq
        join public.notifications n on n.id = eq.notification_id
        join public.users u on u.id = eq.user_id
        left join public.channels c on c.id = n.channel_id
        left join public.messages m on m.id = n.message_id
        left join public.users s on s.id = n.sender_user_id
        where eq.status = 'pending'
          and eq.email_type = 'immediate'
          and eq.scheduled_for <= now()
        order by eq.scheduled_for
        limit 100
        for update of eq skip locked
    loop
        if pending_email.recipient_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Recipient account deleted'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        if not coalesce((pending_email.recipient_prefs->>'email_enabled')::boolean, false) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email disabled by user'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        if (case
            when pending_email.notification_type::text in ('mention', 'channel_event') then not coalesce((pending_email.recipient_prefs->>'email_mentions')::boolean, true)
            when pending_email.notification_type::text = 'reply' then not coalesce((pending_email.recipient_prefs->>'email_replies')::boolean, true)
            when pending_email.notification_type::text = 'reaction' then not coalesce((pending_email.recipient_prefs->>'email_reactions')::boolean, false)
            when pending_email.notification_type::text = 'content_change' then not coalesce((pending_email.recipient_prefs->>'email_content_changes')::boolean, true)
            else true
        end) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Notification type disabled by user'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        if pending_email.message_id is not null and pending_email.message_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Message deleted'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        if pending_email.readed_at is not null
           or (pending_email.notification_type <> 'reaction' and exists (
               select 1
                 from public.channel_members cm
                 join public.messages m on m.id = pending_email.message_id
                where cm.channel_id = pending_email.channel_id
                  and cm.member_id = pending_email.user_id
                  and cm.last_read_seq >= m.seq
           )) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Notification already read'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        if internal.is_email_suppressed(pending_email.recipient_email) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email address suppressed (hard bounce)'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        doc_workspace_id := coalesce(pending_email.eq_workspace_id, pending_email.channel_workspace_id);

        if (doc_workspace_id is not null and not internal.can_open_document(doc_workspace_id, pending_email.user_id))
           or (
               pending_email.channel_id is not null
               and pending_email.channel_type is distinct from 'PUBLIC'
               and not exists (
                   select 1
                     from public.channel_members cm
                    where cm.channel_id = pending_email.channel_id
                      and cm.member_id = pending_email.user_id
                      and cm.left_at is null
               )
           ) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Access revoked'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        if not internal.check_email_rate_limit(pending_email.user_id, 50, doc_workspace_id, 200) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Daily email rate limit exceeded'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        update public.email_queue
        set status = 'processing',
            attempts = attempts + 1
        where id = pending_email.queue_id;

        perform pgmq.send(
            'email_notifications_queue',
            jsonb_build_object(
                'queue_id', pending_email.queue_id::text,
                'to', pending_email.recipient_email,
                'recipient_name', coalesce(pending_email.recipient_name, ''),
                'recipient_id', pending_email.recipient_id::text,
                'sender_name', coalesce(pending_email.sender_name, 'Someone'),
                'sender_id', pending_email.sender_id::text,
                'sender_avatar_url', pending_email.sender_avatar_url,
                'notification_type', pending_email.notification_type,
                'message_preview', coalesce(pending_email.message_preview, ''),
                'channel_id', pending_email.channel_id,
                'workspace_id', doc_workspace_id,
                'message_id', pending_email.message_id::text,
                'enqueued_at', now()::text
            )
        );

        enqueued := enqueued + 1;
    end loop;

    return jsonb_build_object(
        'enqueued', enqueued,
        'skipped', skipped,
        'timestamp', now()
    );
end;
$$;

comment on function public.process_email_queue() is
'Moves due immediate emails from email_queue to pgmq for backend consumption. Run via pg_cron.';

revoke execute on function public.process_email_queue() from public, anon, authenticated;
grant execute on function public.process_email_queue() to service_role;

create or replace function public.compile_digest_emails()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user record;
    v_compiled int := 0;
    v_skipped int := 0;
    v_prepass_batch int := 0;
    v_prepass_loops int := 0;
    v_notifications jsonb;
    v_queue_ids uuid[];
    v_compiled_queue_ids uuid[];
begin
    loop
        with to_skip as (
            select
                eq.id,
                case
                    when n.message_id is not null and exists (
                        select 1 from public.messages m
                         where m.id = n.message_id and m.deleted_at is not null
                    ) then 'Message deleted'
                    else 'Notification already read'
                end as skip_reason
            from public.email_queue eq
            join public.notifications n on n.id = eq.notification_id
            where eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
              and (
                  n.readed_at is not null
                  or (n.message_id is not null and exists (
                      select 1 from public.messages m
                       where m.id = n.message_id and m.deleted_at is not null
                  ))
                  or (n.type <> 'reaction' and exists (
                      select 1
                        from public.channel_members cm
                        join public.messages m on m.id = n.message_id
                       where cm.channel_id = n.channel_id
                         and cm.member_id = eq.user_id
                         and cm.last_read_seq >= m.seq
                  ))
              )
            order by eq.scheduled_for
            limit 1000
            for update of eq skip locked
        )
        update public.email_queue eq
           set status = 'skipped',
               error_message = ts.skip_reason
          from to_skip ts
         where eq.id = ts.id;

        get diagnostics v_prepass_batch = row_count;
        v_prepass_loops := v_prepass_loops + 1;
        exit when v_prepass_batch < 1000 or v_prepass_loops >= 5;
    end loop;

    for v_user in
        with due_users as (
            select
                eq.user_id,
                min(eq.scheduled_for) as earliest_scheduled_for
            from public.email_queue eq
            where eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
            group by eq.user_id
            order by earliest_scheduled_for asc
            limit 500
        )
        select
            du.user_id,
            u.email as recipient_email,
            u.display_name as recipient_name,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            coalesce(
                u.notification_preferences->>'email_frequency',
                'daily'
            ) as frequency
        from due_users du
        join public.users u on u.id = du.user_id
        order by du.earliest_scheduled_for asc
    loop
        if v_user.recipient_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Recipient account deleted'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        if not coalesce((v_user.recipient_prefs->>'email_enabled')::boolean, false)
           or v_user.frequency = 'never'
        then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email disabled by user'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        if internal.is_email_suppressed(v_user.recipient_email) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email address suppressed (hard bounce)'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        select array_agg(id)
        into v_queue_ids
        from (
            select eq.id
            from public.email_queue eq
            where eq.user_id = v_user.user_id
              and eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
            for update of eq skip locked
        ) locked_items;

        if v_queue_ids is null or array_length(v_queue_ids, 1) = 0 then
            continue;
        end if;

        select
            array_agg(eq.id order by n.created_at),
            jsonb_agg(
                jsonb_build_object(
                    'queue_id', eq.id,
                    'notification_type', n.type,
                    'sender_name', coalesce(s.display_name, 'Someone'),
                    'sender_avatar_url', s.avatar_url,
                    'message_preview', coalesce(n.message_preview, ''),
                    'channel_id', n.channel_id,
                    'heading_id', c.heading_id,
                    'channel_name', coalesce(c.name, 'General'),
                    'workspace_id', c.workspace_id,
                    'workspace_name', coalesce(w.name, c.slug),
                    'workspace_slug', coalesce(w.slug, c.slug),
                    'created_at', n.created_at
                )
                order by n.created_at
            )
        into v_compiled_queue_ids, v_notifications
        from public.email_queue eq
        join public.notifications n on n.id = eq.notification_id
        left join public.messages m on m.id = n.message_id
        left join public.users s on s.id = n.sender_user_id
        left join public.channels c on c.id = n.channel_id
        left join public.workspaces w on w.id = c.workspace_id
        where eq.id = any(v_queue_ids)
          and n.readed_at is null
          and (n.message_id is null or m.deleted_at is null)
          and (
              coalesce(eq.workspace_id, c.workspace_id) is null
              or internal.can_open_document(coalesce(eq.workspace_id, c.workspace_id), eq.user_id)
          )
          and (
              n.channel_id is null
              or c.type = 'PUBLIC'
              or exists (
                  select 1
                    from public.channel_members cm
                   where cm.channel_id = n.channel_id
                     and cm.member_id = eq.user_id
                     and cm.left_at is null
              )
          )
          and not (
              n.type <> 'reaction'
              and n.message_id is not null
              and exists (
                  select 1
                    from public.channel_members cm
                   where cm.channel_id = n.channel_id
                     and cm.member_id = eq.user_id
                     and cm.last_read_seq >= m.seq
              )
          )
          and not exists (
              select 1
                from public.workspace_members wm
               where wm.workspace_id = coalesce(eq.workspace_id, c.workspace_id)
                 and wm.member_id = eq.user_id
                 and wm.left_at is null
                 and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null)
          )
          and (case
              when n.type::text in ('mention', 'channel_event') then coalesce((v_user.recipient_prefs->>'email_mentions')::boolean, true)
              when n.type::text = 'reply' then coalesce((v_user.recipient_prefs->>'email_replies')::boolean, true)
              when n.type::text = 'reaction' then coalesce((v_user.recipient_prefs->>'email_reactions')::boolean, false)
              when n.type::text = 'content_change' then coalesce((v_user.recipient_prefs->>'email_content_changes')::boolean, true)
              else false
          end);

        update public.email_queue eq
        set status = 'skipped',
            error_message = case
                when exists (
                    select 1
                      from public.notifications n
                      left join public.channels c on c.id = n.channel_id
                     where n.id = eq.notification_id
                       and (
                           (
                               coalesce(eq.workspace_id, c.workspace_id) is not null
                               and not internal.can_open_document(coalesce(eq.workspace_id, c.workspace_id), eq.user_id)
                           )
                           or (
                               n.channel_id is not null
                               and c.type is distinct from 'PUBLIC'
                               and not exists (
                                   select 1
                                     from public.channel_members cm
                                    where cm.channel_id = n.channel_id
                                      and cm.member_id = eq.user_id
                                      and cm.left_at is null
                               )
                           )
                       )
                ) then 'Access revoked'
                when exists (
                    select 1
                      from public.notifications n
                      join public.messages m on m.id = n.message_id
                     where n.id = eq.notification_id
                       and m.deleted_at is not null
                ) then 'Message deleted'
                when exists (
                    select 1
                      from public.notifications n
                      left join public.channels c on c.id = n.channel_id
                      join public.workspace_members wm
                        on wm.workspace_id = coalesce(eq.workspace_id, c.workspace_id)
                       and wm.member_id = eq.user_id
                       and wm.left_at is null
                     where n.id = eq.notification_id
                       and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null)
                ) then 'Document unfollowed'
                when exists (
                    select 1
                      from public.notifications n
                     where n.id = eq.notification_id
                       and not (case
                           when n.type::text in ('mention', 'channel_event') then coalesce((v_user.recipient_prefs->>'email_mentions')::boolean, true)
                           when n.type::text = 'reply' then coalesce((v_user.recipient_prefs->>'email_replies')::boolean, true)
                           when n.type::text = 'reaction' then coalesce((v_user.recipient_prefs->>'email_reactions')::boolean, false)
                           when n.type::text = 'content_change' then coalesce((v_user.recipient_prefs->>'email_content_changes')::boolean, true)
                           else false
                       end)
                ) then 'Notification type disabled by user'
                else 'Notification already read'
            end
        where eq.id = any(v_queue_ids)
          and not (eq.id = any(coalesce(v_compiled_queue_ids, '{}'::uuid[])));

        if v_notifications is null or jsonb_array_length(v_notifications) = 0 then
            v_skipped := v_skipped + 1;
            continue;
        end if;

        update public.email_queue
        set status = 'processing',
            attempts = attempts + 1
        where id = any(v_compiled_queue_ids);

        perform pgmq.send(
            'email_notifications_queue',
            jsonb_build_object(
                'type', 'digest',
                'recipient_email', v_user.recipient_email,
                'recipient_name', coalesce(v_user.recipient_name, ''),
                'recipient_id', v_user.user_id::text,
                'frequency', v_user.frequency,
                'queue_ids', to_jsonb(v_compiled_queue_ids),
                'notifications', v_notifications,
                'enqueued_at', now()::text
            )
        );

        v_compiled := v_compiled + 1;
    end loop;

    return jsonb_build_object(
        'compiled', v_compiled,
        'skipped', v_skipped,
        'timestamp', now()
    );
end;
$$;

comment on function public.compile_digest_emails() is
'Compiles pending digest notifications per user (up to 500 users per 5-min run, with batched already-read pre-pass and muted-doc/category opt-out filtering) into a single pgmq message. Run via pg_cron.';

revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant execute on function public.compile_digest_emails() to service_role;

-- ----------------------------------------------------------------------------
-- 6. Gate reactions on internal.can_post_in_channel
-- ----------------------------------------------------------------------------

create or replace function public.add_reaction(
  p_message_id uuid,
  p_emoji      text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_channel_id varchar(36);
  v_reactions jsonb;
  v_users jsonb;
  v_already_reacted boolean;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if length(p_emoji) = 0 or length(p_emoji) > 16 then
    raise exception 'invalid emoji' using errcode = '22023';
  end if;

  select channel_id into v_channel_id
  from public.messages
  where id = p_message_id and deleted_at is null;
  if v_channel_id is null then
    raise exception 'message not found' using errcode = '42501';
  end if;
  if not internal.can_post_in_channel(v_channel_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(reactions, '{}'::jsonb) into v_reactions
  from public.messages where id = p_message_id for update;

  v_users := coalesce(v_reactions -> p_emoji, '[]'::jsonb);
  v_already_reacted := exists (
    select 1 from jsonb_array_elements(v_users) elt
    where elt->>'user_id' = v_uid::text
  );

  if not v_already_reacted then
    v_users := v_users || jsonb_build_array(
      jsonb_build_object(
        'user_id', v_uid::text,
        'created_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
    );
    v_reactions := v_reactions || jsonb_build_object(p_emoji, v_users);
    update public.messages set reactions = v_reactions where id = p_message_id;
  end if;

  return v_reactions;
end;
$$;

grant execute on function public.add_reaction(uuid, text) to authenticated;
revoke execute on function public.add_reaction(uuid, text) from anon, public;

create or replace function public.remove_reaction(
  p_message_id uuid,
  p_emoji      text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_channel_id varchar(36);
  v_reactions jsonb;
  v_users jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select channel_id into v_channel_id
  from public.messages
  where id = p_message_id and deleted_at is null;
  if v_channel_id is null then
    raise exception 'message not found' using errcode = '42501';
  end if;
  if not internal.can_post_in_channel(v_channel_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(reactions, '{}'::jsonb) into v_reactions
  from public.messages where id = p_message_id for update;

  v_users := coalesce(v_reactions -> p_emoji, '[]'::jsonb);
  v_users := coalesce((
    select jsonb_agg(elt)
    from jsonb_array_elements(v_users) elt
    where elt->>'user_id' <> v_uid::text
  ), '[]'::jsonb);

  if jsonb_array_length(v_users) = 0 then
    v_reactions := v_reactions - p_emoji;
  else
    v_reactions := v_reactions || jsonb_build_object(p_emoji, v_users);
  end if;

  update public.messages set reactions = v_reactions where id = p_message_id;

  delete from public.notifications
   where message_id = p_message_id
     and sender_user_id = v_uid
     and type = 'reaction'::public.notification_category
     and readed_at is null
     and (message_preview = p_emoji or message_preview like p_emoji || ' %');

  return v_reactions;
end;
$$;

grant execute on function public.remove_reaction(uuid, text) to authenticated;
revoke execute on function public.remove_reaction(uuid, text) from anon, public;

-- ----------------------------------------------------------------------------
-- 7. Wire write-gate RLS policies on channels, messages, and storage.objects
-- ----------------------------------------------------------------------------

drop policy if exists channels_member_insert on public.channels;
create policy channels_member_insert on public.channels
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and internal.is_workspace_member(workspace_id)
    and internal.can_post_in_document(workspace_id, (select auth.uid()))
  );

drop policy if exists messages_self_insert on public.messages;
drop policy if exists messages_self_update on public.messages;

create policy messages_self_insert on public.messages
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and internal.can_post_in_channel(channel_id)
    and type is distinct from 'notification'
  );

create policy messages_self_update on public.messages
  for update to authenticated
  using (
    user_id = (select auth.uid())
    and type is distinct from 'notification'
    and internal.can_post_in_channel(channel_id)
  )
  with check (
    user_id = (select auth.uid())
    and type is distinct from 'notification'
    and internal.can_post_in_channel(channel_id)
  );

-- Media bucket write policies: qualify objects.name and gate INSERT/UPDATE/DELETE
-- on internal.can_post_in_channel. SELECT policies stay intact for upload readback.
drop policy if exists "User can upload own channel chat media" on storage.objects;
drop policy if exists "User can update own chat media" on storage.objects;
drop policy if exists "User can delete own chat media" on storage.objects;

create policy "User can upload own channel chat media" on storage.objects
    for insert to authenticated with check (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.is_channel_member((storage.foldername(objects.name))[2])
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    );

create policy "User can update own chat media" on storage.objects
    for update to authenticated
    using (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    )
    with check (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    );

create policy "User can delete own chat media" on storage.objects
    for delete to authenticated using (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    );

-- ----------------------------------------------------------------------------
-- 8. Purge cleanup — remove document_access_grants rows on document purge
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

    delete from public.document_access_grants where document_id = p_document_id;
    delete from public.document_access where document_id = p_document_id;

    delete from public.workspaces where id = p_document_id;
end;
$$;

comment on function public.purge_document_footprint(varchar, text) is
'Service-role GC for a soft-deleted document: storage objects first, analytics and Private mirror rows, workspace cascade last.';

revoke all on function public.purge_document_footprint(varchar, text) from public, anon, authenticated;
grant execute on function public.purge_document_footprint(varchar, text) to service_role;

-- ----------------------------------------------------------------------------
-- 9. Post-apply schema, policy, and grant assertions
-- ----------------------------------------------------------------------------

do $$
declare
    f regprocedure;
    bad text[] := '{}';
begin
    if not exists (
        select 1
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public'
           and c.relname = 'document_access_grants'
           and c.relrowsecurity
    ) then
        bad := bad || 'public.document_access_grants missing or RLS disabled';
    end if;

    if has_table_privilege('anon', 'public.document_access_grants', 'SELECT')
       or has_table_privilege('authenticated', 'public.document_access_grants', 'SELECT')
    then
        bad := bad || 'browser role has privilege on public.document_access_grants';
    end if;

    if exists (
        select 1
          from pg_policies
         where schemaname = 'public'
           and tablename = 'document_access_grants'
    ) then
        bad := bad || 'public.document_access_grants must have zero browser policies';
    end if;

    foreach f in array array[
        'internal.can_post_in_document(character varying, uuid)'::regprocedure,
        'internal.can_post_in_channel(character varying)'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE') then
            bad := bad || ('anon can execute ' || f::text);
        end if;
        if not has_function_privilege('authenticated', f, 'EXECUTE') then
            bad := bad || ('authenticated cannot execute ' || f::text);
        end if;
        if not has_function_privilege('service_role', f, 'EXECUTE') then
            bad := bad || ('service_role cannot execute ' || f::text);
        end if;
    end loop;

    foreach f in array array[
        'public.notify_document_content_change(character varying, uuid[], uuid, uuid, text, uuid[])'::regprocedure,
        'public.process_email_queue()'::regprocedure,
        'public.compile_digest_emails()'::regprocedure,
        'public.purge_document_footprint(character varying, text)'::regprocedure
    ]
    loop
        if has_function_privilege('anon', f, 'EXECUTE')
           or has_function_privilege('authenticated', f, 'EXECUTE')
        then
            bad := bad || ('browser role can execute service-only ' || f::text);
        end if;
    end loop;

    if not exists (
        select 1
          from pg_policies
         where schemaname = 'storage'
           and tablename = 'objects'
           and policyname = 'Authed can read chat media'
    ) then
        bad := bad || 'storage.objects missing SELECT policy "Authed can read chat media"';
    end if;

    if cardinality(bad) > 0 then
        raise exception 'four-tier roles migration check failed: %', bad;
    end if;
end;
$$;

commit;
