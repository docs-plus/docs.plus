-- =============================================================================
-- Admin Analytics & Platform Stats (Service-Role RPCs)
-- =============================================================================
-- Single-pass SQL RPCs for the admin dashboard.
-- Broken online_at period-over-period deltas and unused message/heatmap RPCs
-- are dropped explicitly below.
-- =============================================================================

drop function if exists public.get_retention_metrics();
drop function if exists public.get_dau_trend(integer);
drop function if exists public.get_activity_by_hour(integer);
drop function if exists public.get_top_active_documents(integer, integer);
drop function if exists public.get_message_type_distribution(integer);
drop function if exists public.get_communication_stats(integer);
drop function if exists public.get_notification_reach();

-- -----------------------------------------------------------------------------
-- 1. User Lifecycle Segments (contiguous 0-7d, 7-30d, >30d buckets summing to 100%)
-- -----------------------------------------------------------------------------
create or replace function public.get_user_lifecycle_segments()
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
    v_new integer;
    v_active integer;
    v_at_risk integer;
    v_churned integer;
    v_total integer;
begin
    select
        count(*) filter (where created_at >= now() - interval '7 days'),
        count(*) filter (where online_at >= now() - interval '7 days' and created_at < now() - interval '7 days'),
        count(*) filter (where
            created_at < now() - interval '7 days'
            and (
                (online_at < now() - interval '7 days' and online_at >= now() - interval '30 days')
                or (online_at is null and created_at >= now() - interval '30 days')
            )
        ),
        count(*) filter (where
            created_at < now() - interval '7 days'
            and (
                online_at < now() - interval '30 days'
                or (online_at is null and created_at < now() - interval '30 days')
            )
        ),
        count(*)
    into v_new, v_active, v_at_risk, v_churned, v_total
    from public.users
    where deleted_at is null;

    return jsonb_build_object(
        'new', v_new,
        'active', v_active,
        'at_risk', v_at_risk,
        'churned', v_churned,
        'total', v_total,
        'new_pct', case when v_total > 0 then round((v_new::numeric / v_total) * 100, 1) else 0 end,
        'active_pct', case when v_total > 0 then round((v_active::numeric / v_total) * 100, 1) else 0 end,
        'at_risk_pct', case when v_total > 0 then round((v_at_risk::numeric / v_total) * 100, 1) else 0 end,
        'churned_pct', case when v_total > 0 then round((v_churned::numeric / v_total) * 100, 1) else 0 end
    );
end;
$$;

comment on function public.get_user_lifecycle_segments() is
'Returns non-deleted user counts across contiguous lifecycle segments: New (<7d), Active (<7d online), At Risk (7-30d), Churned (>30d).';

-- -----------------------------------------------------------------------------
-- 2. Signups Per Day (non-deleted accounts only)
-- -----------------------------------------------------------------------------
create or replace function public.get_signups_per_day(p_days integer default 30)
returns table (
    day date,
    signups bigint
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
    v_days integer := least(greatest(coalesce(p_days, 30), 1), 365);
begin
    return query
    with date_series as (
        select generate_series(
            current_date - (v_days - 1),
            current_date,
            interval '1 day'
        )::date as d
    ),
    daily_counts as (
        select
            (created_at at time zone 'utc')::date as signup_date,
            count(*) as signups
        from public.users
        where deleted_at is null
          and created_at >= (current_date - (v_days - 1))::timestamptz
        group by (created_at at time zone 'utc')::date
    )
    select
        ds.d as day,
        coalesce(dc.signups, 0)::bigint as signups
    from date_series ds
    left join daily_counts dc on ds.d = dc.signup_date
    order by ds.d;
end;
$$;

comment on function public.get_signups_per_day(integer) is
'Returns non-deleted new-account counts per UTC day for the requested window.';

-- -----------------------------------------------------------------------------
-- 3. Direct Active Users Summary (event-backed counts from existing tables)
-- -----------------------------------------------------------------------------
create or replace function public.get_active_users_summary()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
    with bounds as (
        select
            now() - interval '7 days' as cutoff_7d,
            now() - interval '30 days' as cutoff_30d
    ),
    chatters as (
        select
            count(distinct m.user_id) filter (where m.created_at >= b.cutoff_7d)::bigint as c7,
            count(distinct m.user_id)::bigint as c30
        from public.messages m
        join public.channels c on c.id = m.channel_id
        cross join bounds b
        where m.deleted_at is null
          and c.deleted_at is null
          and m.user_id is not null
          and m.created_at >= b.cutoff_30d
    ),
    readers as (
        select
            count(distinct dv.user_id) filter (where dv.viewed_at >= b.cutoff_7d)::bigint as r7,
            count(distinct dv.user_id)::bigint as r30
        from public.document_views dv
        cross join bounds b
        where dv.user_id is not null
          and dv.is_authenticated = true
          and dv.is_anonymous = false
          and dv.viewed_at >= b.cutoff_30d
    ),
    seen as (
        select
            count(*) filter (where u.online_at >= b.cutoff_7d)::bigint as s7,
            count(*) filter (where u.online_at >= b.cutoff_30d)::bigint as s30,
            count(*)::bigint as total_users
        from public.users u
        cross join bounds b
        where u.deleted_at is null
    )
    select jsonb_build_object(
        'active_chatters_7d', (select c7 from chatters),
        'active_chatters_30d', (select c30 from chatters),
        'active_readers_7d', (select r7 from readers),
        'active_readers_30d', (select r30 from readers),
        'seen_recently_7d', (select s7 from seen),
        'seen_recently_30d', (select s30 from seen),
        'total_users', (select total_users from seen)
    );
$$;

comment on function public.get_active_users_summary() is
'Returns direct 7-day and 30-day distinct active chatters, authenticated readers, and recently seen accounts.';

-- -----------------------------------------------------------------------------
-- 4. Single-pass Platform Stats (replaces 13 parallel count:exact HEAD calls)
-- -----------------------------------------------------------------------------
create or replace function public.get_admin_platform_stats()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
    with bounds as (
        select
            date_trunc('day', now() at time zone 'utc') at time zone 'utc' as utc_today,
            now() - interval '7 days' as week_ago,
            now() - interval '30 days' as month_ago
    ),
    user_stats as (
        select
            count(*) filter (where deleted_at is null)::bigint as total,
            count(*) filter (where deleted_at is not null)::bigint as deleted,
            count(*) filter (where deleted_at is null and status = 'ONLINE')::bigint as online,
            count(*) filter (where deleted_at is null and created_at >= b.utc_today)::bigint as new_today,
            count(*) filter (where deleted_at is null and created_at >= b.week_ago)::bigint as new_this_week,
            count(*) filter (where deleted_at is null and created_at >= b.month_ago)::bigint as new_this_month
        from public.users
        cross join bounds b
    ),
    channel_stats as (
        select
            count(*) filter (where deleted_at is null and type = 'PUBLIC')::bigint as total_public,
            count(*) filter (where deleted_at is null and type = 'PUBLIC' and last_activity_at >= b.week_ago)::bigint as active_this_week
        from public.channels
        cross join bounds b
    ),
    message_stats as (
        select
            count(*) filter (where m.deleted_at is null and c.deleted_at is null and c.type = 'PUBLIC')::bigint as total,
            count(*) filter (where m.deleted_at is null and c.deleted_at is null and c.type = 'PUBLIC' and m.created_at >= b.utc_today)::bigint as today,
            count(*) filter (where m.deleted_at is null and c.deleted_at is null and c.type = 'PUBLIC' and m.created_at >= b.week_ago)::bigint as this_week
        from public.messages m
        join public.channels c on c.id = m.channel_id
        cross join bounds b
    ),
    notif_stats as (
        select
            count(*)::bigint as total,
            count(*) filter (where readed_at is null)::bigint as unread
        from public.notifications
    )
    select jsonb_build_object(
        'users', jsonb_build_object(
            'total', u.total,
            'deleted', u.deleted,
            'online', u.online,
            'newToday', u.new_today,
            'newThisWeek', u.new_this_week,
            'newThisMonth', u.new_this_month
        ),
        'channels', jsonb_build_object(
            'total', ch.total_public,
            'activeThisWeek', ch.active_this_week
        ),
        'messages', jsonb_build_object(
            'total', msg.total,
            'today', msg.today,
            'thisWeek', msg.this_week
        ),
        'notifications', jsonb_build_object(
            'total', n.total,
            'unread', n.unread
        )
    )
    from user_stats u, channel_stats ch, message_stats msg, notif_stats n;
$$;

comment on function public.get_admin_platform_stats() is
'Single-pass UTC platform counts across users, PUBLIC channels, messages, and notifications.';

-- -----------------------------------------------------------------------------
-- 5. Single-pass Notification Category Stats (all 10 notification_category values)
-- -----------------------------------------------------------------------------
create or replace function public.get_admin_notification_stats()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
    with totals as (
        select
            count(*)::bigint as total,
            count(*) filter (where readed_at is null)::bigint as unread
        from public.notifications
    ),
    by_cat as (
        select
            e.enumlabel as category,
            count(n.id)::bigint as cnt
        from pg_enum e
        join pg_type t on t.oid = e.enumtypid
        join pg_namespace ns on ns.oid = t.typnamespace
        left join public.notifications n on n.type::text = e.enumlabel
        where ns.nspname = 'public'
          and t.typname = 'notification_category'
        group by e.enumlabel, e.enumsortorder
        order by e.enumsortorder
    )
    select jsonb_build_object(
        'total', t.total,
        'unread', t.unread,
        'readRate', case
            when t.total > 0 then round(((t.total - t.unread)::numeric / t.total) * 100)::integer
            else 0
        end,
        'byType', coalesce((select jsonb_object_agg(category, cnt) from by_cat), '{}'::jsonb)
    )
    from totals t;
$$;

comment on function public.get_admin_notification_stats() is
'Single-pass notification totals, read rate, and counts for every notification_category enum value.';

-- -----------------------------------------------------------------------------
-- 6. Paginated Admin User Directory (filters role/status/delivery/search in SQL)
-- -----------------------------------------------------------------------------
create or replace function public.list_admin_users(
    p_search text default null,
    p_role text default 'all',
    p_status text default 'active',
    p_delivery text default 'all',
    p_sort_by text default 'created_at',
    p_sort_dir text default 'desc',
    p_limit integer default 20,
    p_offset integer default 0
)
returns table (
    id uuid,
    username text,
    email text,
    full_name text,
    avatar_url text,
    avatar_updated_at timestamptz,
    status text,
    created_at timestamptz,
    online_at timestamptz,
    deleted_at timestamptz,
    is_admin boolean,
    web boolean,
    ios boolean,
    android boolean,
    email_enabled boolean,
    total_count bigint
)
language sql
security definer
stable
set search_path = public
as $$
    with params as (
        select
            replace(
                replace(
                    replace(nullif(btrim(coalesce(p_search, '')), ''), '\', '\\'),
                    '%',
                    '\%'
                ),
                '_',
                '\_'
            ) as q_escaped,
            coalesce(nullif(p_role, ''), 'all') as role_filter,
            coalesce(nullif(p_status, ''), 'active') as status_filter,
            coalesce(nullif(p_delivery, ''), 'all') as delivery_filter,
            coalesce(nullif(p_sort_by, ''), 'created_at') as sort_col,
            case when lower(coalesce(p_sort_dir, 'desc')) = 'asc' then 'asc' else 'desc' end as sort_dir,
            least(greatest(coalesce(p_limit, 20), 1), 100) as lim,
            greatest(coalesce(p_offset, 0), 0) as off
    ),
    filtered as (
        select u.*
        from public.users u
        cross join params p
        where
            (
                p.status_filter = 'all'
                or (p.status_filter = 'active' and u.deleted_at is null)
                or (p.status_filter = 'online' and u.deleted_at is null and u.status = 'ONLINE')
                or (p.status_filter = 'deleted' and u.deleted_at is not null)
            )
            and (
                p.role_filter <> 'admin'
                or exists (select 1 from public.admin_users au where au.user_id = u.id)
            )
            and (
                p.delivery_filter = 'all'
                or (
                    p.delivery_filter = 'push'
                    and exists (
                        select 1
                        from public.push_subscriptions ps
                        where ps.user_id = u.id and ps.is_active = true
                    )
                )
                or (
                    p.delivery_filter = 'email'
                    and coalesce((u.notification_preferences->>'email_enabled')::boolean, false) = true
                )
                or (
                    p.delivery_filter = 'bounced'
                    and u.email is not null
                    and exists (
                        select 1
                        from public.email_bounces eb
                        where eb.email = lower(u.email)
                    )
                )
            )
            and (
                p.q_escaped is null
                or u.username ilike '%' || p.q_escaped || '%' escape '\'
                or u.email ilike '%' || p.q_escaped || '%' escape '\'
                or u.full_name ilike '%' || p.q_escaped || '%' escape '\'
            )
    ),
    ranked as (
        select
            f.*,
            count(*) over ()::bigint as total_count,
            row_number() over (
                order by
                    case when p.sort_dir = 'asc' and p.sort_col = 'username' then lower(f.username) end asc nulls last,
                    case when p.sort_dir = 'desc' and p.sort_col = 'username' then lower(f.username) end desc nulls last,
                    case when p.sort_dir = 'asc' and p.sort_col = 'email' then lower(f.email) end asc nulls last,
                    case when p.sort_dir = 'desc' and p.sort_col = 'email' then lower(f.email) end desc nulls last,
                    case when p.sort_dir = 'asc' and p.sort_col = 'full_name' then lower(f.full_name) end asc nulls last,
                    case when p.sort_dir = 'desc' and p.sort_col = 'full_name' then lower(f.full_name) end desc nulls last,
                    case when p.sort_dir = 'asc' and p.sort_col = 'status' then f.status::text end asc nulls last,
                    case when p.sort_dir = 'desc' and p.sort_col = 'status' then f.status::text end desc nulls last,
                    case when p.sort_dir = 'asc' and p.sort_col = 'online_at' then f.online_at end asc nulls last,
                    case when p.sort_dir = 'desc' and p.sort_col = 'online_at' then f.online_at end desc nulls last,
                    case when p.sort_dir = 'asc' and p.sort_col = 'created_at' then f.created_at end asc nulls last,
                    case when p.sort_dir = 'desc' and p.sort_col = 'created_at' then f.created_at end desc nulls last,
                    f.created_at desc,
                    f.id asc
            ) as rn
        from filtered f
        cross join params p
    ),
    paged as (
        select r.*
        from ranked r
        order by r.rn asc
        limit (select lim from params)
        offset (select off from params)
    ),
    push_flags as (
        select
            ps.user_id,
            bool_or(ps.platform = 'web') as web,
            bool_or(ps.platform = 'ios') as ios,
            bool_or(ps.platform = 'android') as android
        from public.push_subscriptions ps
        where ps.is_active = true
          and ps.user_id in (select p.id from paged p)
        group by ps.user_id
    )
    select
        p.id,
        p.username::text,
        p.email::text,
        p.full_name::text,
        p.avatar_url::text,
        p.avatar_updated_at,
        p.status::text,
        p.created_at,
        p.online_at,
        p.deleted_at,
        exists (select 1 from public.admin_users au where au.user_id = p.id) as is_admin,
        coalesce(pf.web, false) as web,
        coalesce(pf.ios, false) as ios,
        coalesce(pf.android, false) as android,
        coalesce((p.notification_preferences->>'email_enabled')::boolean, false) as email_enabled,
        p.total_count
    from paged p
    left join push_flags pf on pf.user_id = p.id
    order by p.rn asc;
$$;

comment on function public.list_admin_users(text, text, text, text, text, text, integer, integer) is
'Paginated admin user directory filtering role, status, delivery channel, and trigram search in SQL with page-scoped push/email/admin flags.';

-- -----------------------------------------------------------------------------
-- 7. Document Chat Deletion Impact (single SQL RPC filtering deleted_at IS NULL)
-- -----------------------------------------------------------------------------
create or replace function public.get_document_chat_deletion_impact(p_document_id varchar(36))
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
    with ws as (
        select id, slug, name
        from public.workspaces
        where id = p_document_id
    ),
    live_channels as (
        select id
        from public.channels
        where workspace_id = p_document_id
          and deleted_at is null
    ),
    counts as (
        select
            (select count(*)::bigint from live_channels) as channel_count,
            (
                select count(*)::bigint
                from public.messages m
                where m.channel_id in (select id from live_channels)
                  and m.deleted_at is null
            ) as message_count,
            (
                select count(*)::bigint
                from public.workspace_members wm
                where wm.workspace_id = p_document_id
            ) as member_count,
            coalesce((
                select u.total_bytes
                from internal.workspace_media_usage u
                where u.workspace_id = p_document_id
            ), 0)::bigint as media_bytes,
            coalesce((
                select u.object_count
                from internal.workspace_media_usage u
                where u.workspace_id = p_document_id
            ), 0)::bigint as media_objects
    )
    select jsonb_build_object(
        'hasWorkspace', exists(select 1 from ws),
        'channels', c.channel_count,
        'messages', c.message_count,
        'members', c.member_count,
        'mediaBytes', c.media_bytes,
        'mediaObjects', c.media_objects
    )
    from counts c;
$$;

comment on function public.get_document_chat_deletion_impact(varchar) is
'Returns live channel, message, member, and chat media counts for one document workspace.';

-- -----------------------------------------------------------------------------
-- Grants (service_role only)
-- -----------------------------------------------------------------------------
revoke all on function public.get_user_lifecycle_segments() from public, anon, authenticated;
grant execute on function public.get_user_lifecycle_segments() to service_role;

revoke all on function public.get_signups_per_day(integer) from public, anon, authenticated;
grant execute on function public.get_signups_per_day(integer) to service_role;

revoke all on function public.get_active_users_summary() from public, anon, authenticated;
grant execute on function public.get_active_users_summary() to service_role;

revoke all on function public.get_admin_platform_stats() from public, anon, authenticated;
grant execute on function public.get_admin_platform_stats() to service_role;

revoke all on function public.get_admin_notification_stats() from public, anon, authenticated;
grant execute on function public.get_admin_notification_stats() to service_role;

revoke all on function public.list_admin_users(text, text, text, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_admin_users(text, text, text, text, text, text, integer, integer) to service_role;

revoke all on function public.get_document_chat_deletion_impact(varchar) from public, anon, authenticated;
grant execute on function public.get_document_chat_deletion_impact(varchar) to service_role;
