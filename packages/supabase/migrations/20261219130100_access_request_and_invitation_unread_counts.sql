-- ============================================================================
-- Migration: 20261219130100_access_request_and_invitation_unread_counts.sql
-- Purpose:   Count 'access_request' (#830) and 'invitation' (#834) notifications
--            in direct_unread_count for both public.get_unread_notif_counts and
--            public.get_unread_counts_by_workspace. Both categories stay out of
--            PG push (07-4) and PG email (07-5) allowlists so BullMQ worker
--            emails never duplicate.
-- Objects:   public.get_unread_notif_counts(varchar),
--            public.get_unread_counts_by_workspace(text[])
-- Safety:    Idempotent. Paired with scripts/10-functions.sql. Must run after
--            20261219130000_add_access_request_enum_value.sql.
-- ============================================================================

begin;

set local lock_timeout = '5s';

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
                    'system_alert'::public.notification_category,
                    'invitation'::public.notification_category,
                    'access_request'::public.notification_category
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
    left join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where (
            g.channel_id is null
            or ac.channel_id is not null
          )
      and (
            p_workspace_id is null
            or g.channel_id is null
            or ac.workspace_id = p_workspace_id
          );
end;
$$;

comment on function public.get_unread_notif_counts(varchar) is
'Returns direct (mention, reply, channel_event, system_alert, invitation, access_request) and passive (content_change, reaction, message) unread notification counts for auth.uid(), grouped by channel_id before filtering via internal.accessible_channels. Includes channel_id IS NULL account-wide rows in every workspace.';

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
                    'system_alert'::public.notification_category,
                    'invitation'::public.notification_category,
                    'access_request'::public.notification_category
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
        ac.workspace_id,
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where ac.workspace_id = any(p_workspace_ids)
    group by ac.workspace_id
    having coalesce(sum(g.direct_count), 0) + coalesce(sum(g.passive_count), 0) > 0;
end;
$$;

comment on function public.get_unread_counts_by_workspace(text[]) is
'Returns per-workspace direct and passive unread notification counts for auth.uid() across the requested workspace IDs, grouped by channel_id before filtering via internal.accessible_channels.';

revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;

-- ----------------------------------------------------------------------------
-- Post-apply assertions: enum present & PG email trigger stays closed for both
-- ----------------------------------------------------------------------------
do $$
begin
    if not exists (
        select 1
          from pg_enum e
          join pg_type t on t.oid = e.enumtypid
          join pg_namespace n on n.oid = t.typnamespace
         where n.nspname = 'public'
           and t.typname = 'notification_category'
           and e.enumlabel = 'access_request'
    ) then
        raise exception 'notification_category enum value access_request is missing';
    end if;

    if internal.is_email_category_enabled('{}'::jsonb, 'access_request'::public.notification_category) then
        raise exception 'internal.is_email_category_enabled must return false for access_request';
    end if;

    if internal.is_email_category_enabled('{}'::jsonb, 'invitation'::public.notification_category) then
        raise exception 'internal.is_email_category_enabled must return false for invitation';
    end if;
end;
$$;

commit;
