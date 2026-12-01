-- =============================================================================
-- Admin Dashboard Integrity, Security, and Performance Hardening
-- =============================================================================
-- Paired with edits in:
--   - scripts/00-bootstrap.sql (pg_trgm extension in extensions schema)
--   - scripts/07-4-push-notifications-pgmq.sql (pgmq.delete, pgmq.metrics, failed filter, archive prune)
--   - scripts/07-5-email-notifications-pgmq.sql (drop unused get_email_notification_stats)
--   - scripts/09-document-views.sql (watermark rollup, rolling decay, exact visitors, 1m cron, queue index)
--   - scripts/10-4-func-chat-media-features.sql (internal.workspace_media_usage rollup + SQL pagination)
--   - scripts/11-indexes.sql (btree, functional, partial, trigram indexes)
--   - scripts/22-user-retention.sql (drop dead RPCs, contiguous lifecycle, single-pass admin RPCs)
--   - scripts/27-failed-notifications-audit.sql (unified push helpers, single-pass health, summary/delete RPCs)
--   - scripts/28-ghost-accounts-audit.sql (drop dead get_inactive_users, auth.users SQL RPCs)
--
-- Safety:
--   - Idempotent (safe to re-apply locally without db reset).
--   - All admin RPCs revoke EXECUTE from public, anon, authenticated and grant service_role only.
--   - Keeps public.users.online_at unindexed to preserve HOT heartbeat updates.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extensions & Indexes
-- -----------------------------------------------------------------------------
create extension if not exists pg_trgm with schema extensions;

create index if not exists idx_users_created_at_desc
    on public.users (created_at desc);

create index if not exists idx_users_lower_email
    on public.users (lower(email));

create index if not exists idx_users_username_trgm
    on public.users using gin (username extensions.gin_trgm_ops);

create index if not exists idx_users_email_trgm
    on public.users using gin (email extensions.gin_trgm_ops);

create index if not exists idx_users_full_name_trgm
    on public.users using gin (full_name extensions.gin_trgm_ops);

create index if not exists idx_email_bounces_created_at_desc
    on public.email_bounces (created_at desc);

create index if not exists idx_push_subscriptions_failed
    on public.push_subscriptions (failed_count desc, updated_at desc)
    where failed_count > 0 or last_error is not null;

create index if not exists idx_push_subscriptions_active_last_used
    on public.push_subscriptions (last_used_at desc)
    where is_active = true;

create index if not exists idx_notifications_type
    on public.notifications (type);

create index if not exists idx_channels_public_activity
    on public.channels (last_activity_at desc)
    where type = 'PUBLIC' and deleted_at is null;

-- -----------------------------------------------------------------------------
-- 2. Drop Dead Admin Analytics RPCs
-- -----------------------------------------------------------------------------
drop function if exists public.get_email_notification_stats();
drop function if exists public.get_retention_metrics();
drop function if exists public.get_dau_trend(integer);
drop function if exists public.get_activity_by_hour(integer);
drop function if exists public.get_top_active_documents(integer, integer);
drop function if exists public.get_message_type_distribution(integer);
drop function if exists public.get_communication_stats(integer);
drop function if exists public.get_notification_reach();
drop function if exists public.get_inactive_users(integer);

-- -----------------------------------------------------------------------------
-- 3. Push Queue Archive & Failure Filter Fixes (07-4)
-- -----------------------------------------------------------------------------
create or replace function public.ack_push_message(p_msg_id bigint)
returns boolean
language sql
security definer
set search_path = public
as $$
    select pgmq.delete('push_notifications', p_msg_id);
$$;

revoke all on function public.ack_push_message(bigint) from public, anon, authenticated;
grant execute on function public.ack_push_message(bigint) to service_role;

create or replace function public.get_push_queue_stats()
returns jsonb
language sql
security definer
set search_path = public
as $$
    with queue_metrics as (
        select
            coalesce(queue_length, 0) as queue_length,
            coalesce(oldest_msg_age_sec, 0) as oldest_msg_age_sec,
            coalesce(total_messages, 0) as total_messages
        from pgmq.metrics('push_notifications')
    ),
    subscription_stats as (
        select
            count(*) filter (where is_active) as active_subscriptions,
            count(*) filter (where not is_active) as inactive_subscriptions,
            count(*) filter (where failed_count > 0 or last_error is not null) as failed_subscriptions,
            max(last_used_at) as last_push_sent
        from public.push_subscriptions
    )
    select jsonb_build_object(
        'queue_length', coalesce((select queue_length from queue_metrics), 0),
        'oldest_message_age_seconds', coalesce((select oldest_msg_age_sec from queue_metrics), 0),
        'active_subscriptions', coalesce(s.active_subscriptions, 0),
        'inactive_subscriptions', coalesce(s.inactive_subscriptions, 0),
        'failed_subscriptions', coalesce(s.failed_subscriptions, 0),
        'messages_processed', greatest(
            coalesce((select total_messages from queue_metrics), 0)
            - coalesce((select queue_length from queue_metrics), 0),
            0
        ),
        'last_push_sent', s.last_push_sent,
        'consumer_status', case
            when coalesce((select queue_length from queue_metrics), 0) = 0 then 'idle'
            when coalesce((select queue_length from queue_metrics), 0) < 100 then 'healthy'
            when coalesce((select queue_length from queue_metrics), 0) < 1000 then 'backlog'
            else 'critical'
        end
    )
    from subscription_stats s;
$$;

revoke all on function public.get_push_queue_stats() from public, anon, authenticated;
grant execute on function public.get_push_queue_stats() to service_role;

create or replace function public.admin_get_failed_push_subs(p_limit int default 10)
returns table (
    id uuid,
    user_id uuid,
    username text,
    device_name text,
    platform text,
    is_active boolean,
    failed_count int,
    last_error text,
    last_used_at timestamptz,
    created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
    if not public.is_admin(auth.uid()) then
        raise exception 'Access denied: user is not an admin.';
    end if;

    return query
    select
        ps.id,
        ps.user_id,
        u.username,
        ps.device_name,
        ps.platform,
        ps.is_active,
        ps.failed_count,
        ps.last_error,
        ps.last_used_at,
        ps.created_at
    from public.push_subscriptions ps
    join public.users u on ps.user_id = u.id
    where ps.failed_count > 0 or ps.last_error is not null
    order by ps.failed_count desc, ps.updated_at desc
    limit p_limit;
end;
$$;

revoke execute on function public.admin_get_failed_push_subs(int) from public, anon;
grant execute on function public.admin_get_failed_push_subs(int) to authenticated;

create or replace function internal.cleanup_push_subscriptions()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
    v_deleted int;
begin
    -- Deactivate subscriptions that have failed too many times
    update public.push_subscriptions
    set is_active = false
    where is_active = true and failed_count >= 5;

    -- Delete very old inactive subscriptions
    delete from public.push_subscriptions
    where is_active = false
    and updated_at < now() - interval '30 days';

    get diagnostics v_deleted = row_count;

    -- Prune legacy archived push messages so pgmq.a_push_notifications stays bounded
    delete from pgmq.a_push_notifications
    where archived_at < now() - interval '30 days';

    return v_deleted;
end;
$$;

revoke all on function internal.cleanup_push_subscriptions() from public, anon, authenticated;
grant execute on function internal.cleanup_push_subscriptions() to service_role;

-- -----------------------------------------------------------------------------
-- 4. Document Views Rollup, Decay, Exact Visitors & Queue Index (09)
-- -----------------------------------------------------------------------------
alter table public.document_views_daily
    add column if not exists total_duration_ms bigint not null default 0,
    add column if not exists duration_views_count integer not null default 0;

create index if not exists idx_document_views_daily_date_cover
    on public.document_views_daily (view_date desc)
    include (document_slug, views, unique_users, total_duration_ms, duration_views_count, bounce_count);

create index if not exists idx_q_document_views_view_id
    on pgmq.q_document_views ((message->>'view_id'));

create table if not exists internal.document_views_rollup_state (
    id                boolean primary key default true check (id),
    last_processed_at timestamp with time zone not null default now()
);

create or replace function public.aggregate_document_view_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_docs_updated integer := 0;
    v_docs_decayed integer := 0;
    v_daily_updated integer := 0;
    v_start_time timestamp := clock_timestamp();
    v_now timestamptz := now();
    v_last_run timestamptz;
    v_rebuild_since date;
    v_cutoff_7d timestamptz := (current_date - 6)::timestamptz;
    v_cutoff_30d timestamptz := (current_date - 29)::timestamptz;
begin
    select last_processed_at
    into v_last_run
    from internal.document_views_rollup_state
    where id = true;

    v_last_run := coalesce(v_last_run, v_cutoff_30d);
    v_rebuild_since := least((v_last_run - interval '15 minutes')::date, current_date - 1);

    -- 1. Rebuild daily rollups from the stored watermark (recovers from cron outages
    --    and captures late update_view_duration writes without rewriting history).
    with daily_raw as (
        select
            document_slug,
            view_date,
            count(*) as views,
            count(distinct session_id) as unique_sessions,
            count(distinct user_id) filter (where user_id is not null) as unique_users,
            coalesce(sum(duration_ms) filter (where duration_ms > 0), 0)::bigint as total_duration_ms,
            count(*) filter (where duration_ms > 0)::integer as duration_views_count,
            coalesce(avg(duration_ms) filter (where duration_ms > 0), 0)::integer as avg_duration_ms,
            count(*) filter (where is_bounce) as bounce_count
        from public.document_views
        where view_date >= v_rebuild_since
        group by document_slug, view_date
    )
    insert into public.document_views_daily (
        document_slug, view_date, views, unique_sessions,
        unique_users, total_duration_ms, duration_views_count, avg_duration_ms, bounce_count
    )
    select * from daily_raw
    on conflict (document_slug, view_date) do update set
        views = excluded.views,
        unique_sessions = excluded.unique_sessions,
        unique_users = excluded.unique_users,
        total_duration_ms = excluded.total_duration_ms,
        duration_views_count = excluded.duration_views_count,
        avg_duration_ms = excluded.avg_duration_ms,
        bounce_count = excluded.bounce_count;

    get diagnostics v_daily_updated = row_count;

    -- 2. Upsert lifetime counters for documents touched since watermark - 15m.
    --    Use greatest() floors so dropping 6-month partitions never erases lifetime totals.
    with docs_to_update as (
        select distinct document_slug
        from public.document_views
        where viewed_at >= v_last_run - interval '15 minutes'
    ),
    raw_stats as (
        select
            dv.document_slug,
            count(*) as total_views,
            count(distinct session_id) as unique_sessions,
            count(distinct user_id) filter (where user_id is not null) as unique_users,
            count(*) filter (where is_authenticated and not is_anonymous) as authenticated_views,
            count(*) filter (where is_anonymous) as anonymous_views,
            count(*) filter (where not is_authenticated and not is_anonymous) as guest_views,
            count(*) filter (where device_type = 'desktop') as views_desktop,
            count(*) filter (where device_type = 'mobile') as views_mobile,
            count(*) filter (where device_type = 'tablet') as views_tablet,
            coalesce(sum(duration_ms) filter (where duration_ms > 0), 0) as total_duration_ms,
            coalesce(avg(duration_ms) filter (where duration_ms > 0), 0)::integer as avg_duration_ms,
            count(*) filter (where is_bounce) as bounce_count,
            count(*) filter (where viewed_at >= current_date) as views_today,
            count(*) filter (where viewed_at >= v_cutoff_7d) as views_7d,
            count(*) filter (where viewed_at >= v_cutoff_30d) as views_30d,
            count(distinct coalesce(user_id::text, session_id)) filter (
                where viewed_at >= v_cutoff_7d
            ) as unique_users_7d,
            count(distinct coalesce(user_id::text, session_id)) filter (
                where viewed_at >= v_cutoff_30d
            ) as unique_users_30d,
            min(viewed_at) as first_viewed_at,
            max(viewed_at) as last_viewed_at
        from public.document_views dv
        where dv.document_slug in (select document_slug from docs_to_update)
        group by dv.document_slug
    )
    insert into public.document_view_stats (
        document_slug, total_views, unique_sessions, unique_users,
        authenticated_views, anonymous_views, guest_views,
        views_desktop, views_mobile, views_tablet,
        total_duration_ms, avg_duration_ms, bounce_count, bounce_rate,
        views_today, views_7d, views_30d, unique_users_7d, unique_users_30d,
        first_viewed_at, last_viewed_at, stats_updated_at
    )
    select
        document_slug, total_views, unique_sessions, unique_users,
        authenticated_views, anonymous_views, guest_views,
        views_desktop, views_mobile, views_tablet,
        total_duration_ms, avg_duration_ms, bounce_count,
        case when total_views > 0
            then round((bounce_count::numeric / total_views) * 100, 2)
            else 0
        end,
        views_today, views_7d, views_30d, unique_users_7d, unique_users_30d,
        first_viewed_at, last_viewed_at, v_now
    from raw_stats
    on conflict (document_slug) do update set
        total_views = greatest(document_view_stats.total_views, excluded.total_views),
        unique_sessions = greatest(document_view_stats.unique_sessions, excluded.unique_sessions),
        unique_users = greatest(document_view_stats.unique_users, excluded.unique_users),
        authenticated_views = greatest(document_view_stats.authenticated_views, excluded.authenticated_views),
        anonymous_views = greatest(document_view_stats.anonymous_views, excluded.anonymous_views),
        guest_views = greatest(document_view_stats.guest_views, excluded.guest_views),
        views_desktop = greatest(document_view_stats.views_desktop, excluded.views_desktop),
        views_mobile = greatest(document_view_stats.views_mobile, excluded.views_mobile),
        views_tablet = greatest(document_view_stats.views_tablet, excluded.views_tablet),
        total_duration_ms = greatest(document_view_stats.total_duration_ms, excluded.total_duration_ms),
        avg_duration_ms = excluded.avg_duration_ms,
        bounce_count = greatest(document_view_stats.bounce_count, excluded.bounce_count),
        bounce_rate = excluded.bounce_rate,
        views_today = excluded.views_today,
        views_7d = excluded.views_7d,
        views_30d = excluded.views_30d,
        unique_users_7d = excluded.unique_users_7d,
        unique_users_30d = excluded.unique_users_30d,
        first_viewed_at = least(coalesce(document_view_stats.first_viewed_at, excluded.first_viewed_at), excluded.first_viewed_at),
        last_viewed_at = greatest(coalesce(document_view_stats.last_viewed_at, excluded.last_viewed_at), excluded.last_viewed_at),
        stats_updated_at = v_now;

    get diagnostics v_docs_updated = row_count;

    -- 3. Decay rolling 1d/7d/30d counters across quiet documents so frozen counts
    --    expire automatically even when no new views arrive.
    with active_window as (
        select
            document_slug,
            count(*) filter (where viewed_at >= current_date)::integer as views_today,
            count(*) filter (where viewed_at >= v_cutoff_7d)::integer as views_7d,
            count(*)::integer as views_30d,
            count(distinct coalesce(user_id::text, session_id)) filter (
                where viewed_at >= v_cutoff_7d
            )::integer as unique_users_7d,
            count(distinct coalesce(user_id::text, session_id))::integer as unique_users_30d
        from public.document_views
        where viewed_at >= v_cutoff_30d
        group by document_slug
    )
    update public.document_view_stats s
    set
        views_today = coalesce(aw.views_today, 0),
        views_7d = coalesce(aw.views_7d, 0),
        views_30d = coalesce(aw.views_30d, 0),
        unique_users_7d = coalesce(aw.unique_users_7d, 0),
        unique_users_30d = coalesce(aw.unique_users_30d, 0),
        stats_updated_at = v_now
    from (
        select s2.document_slug
        from public.document_view_stats s2
        where s2.views_today > 0 or s2.views_7d > 0 or s2.views_30d > 0
           or s2.unique_users_7d > 0 or s2.unique_users_30d > 0
    ) candidates
    left join active_window aw on aw.document_slug = candidates.document_slug
    where s.document_slug = candidates.document_slug
      and (
        s.views_today is distinct from coalesce(aw.views_today, 0)
        or s.views_7d is distinct from coalesce(aw.views_7d, 0)
        or s.views_30d is distinct from coalesce(aw.views_30d, 0)
        or s.unique_users_7d is distinct from coalesce(aw.unique_users_7d, 0)
        or s.unique_users_30d is distinct from coalesce(aw.unique_users_30d, 0)
      );

    get diagnostics v_docs_decayed = row_count;

    insert into internal.document_views_rollup_state (id, last_processed_at)
    values (true, v_now)
    on conflict (id) do update set last_processed_at = excluded.last_processed_at;

    return jsonb_build_object(
        'success', true,
        'documents_updated', v_docs_updated,
        'documents_decayed', v_docs_decayed,
        'daily_records_updated', v_daily_updated,
        'duration_ms', extract(milliseconds from clock_timestamp() - v_start_time)::integer
    );
end;
$$;

revoke all on function public.aggregate_document_view_stats() from public, anon, authenticated;
grant execute on function public.aggregate_document_view_stats() to service_role;

create or replace function public.get_document_views_summary()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
    with lifetime as (
        select
            coalesce(sum(total_views), 0) as total_views,
            coalesce(sum(authenticated_views), 0) as authenticated_views,
            coalesce(sum(anonymous_views), 0) as anonymous_views,
            coalesce(sum(guest_views), 0) as guest_views,
            coalesce(sum(views_desktop), 0) as views_desktop,
            coalesce(sum(views_mobile), 0) as views_mobile,
            coalesce(sum(views_tablet), 0) as views_tablet,
            coalesce(sum(bounce_count), 0) as bounce_count,
            count(*) as documents_with_views,
            max(stats_updated_at) as last_updated
        from public.document_view_stats
    ),
    daily_windows as (
        select
            coalesce(sum(views) filter (where view_date = current_date), 0)::bigint as views_today,
            coalesce(sum(views) filter (where view_date >= current_date - 6), 0)::bigint as views_7d,
            coalesce(sum(views) filter (where view_date >= current_date - 29), 0)::bigint as views_30d,
            coalesce(sum(views) filter (where view_date >= current_date - 89), 0)::bigint as views_90d,
            coalesce(sum(total_duration_ms) filter (where view_date >= current_date - 29), 0)::bigint as dur_sum_30d,
            coalesce(sum(duration_views_count) filter (where view_date >= current_date - 29), 0)::bigint as dur_cnt_30d
        from public.document_views_daily
        where view_date >= current_date - 89
    ),
    distinct_visitors as (
        select
            count(distinct coalesce(user_id::text, session_id)) filter (
                where viewed_at >= (current_date - 6)::timestamptz
            )::bigint as visitors_7d,
            count(distinct coalesce(user_id::text, session_id)) filter (
                where viewed_at >= (current_date - 29)::timestamptz
            )::bigint as visitors_30d,
            count(distinct coalesce(user_id::text, session_id))::bigint as visitors_90d
        from public.document_views
        where viewed_at >= (current_date - 89)::timestamptz
    )
    select jsonb_build_object(
        'total_views', l.total_views,
        'unique_visitors', dv.visitors_30d,
        'unique_visitors_7d', dv.visitors_7d,
        'unique_visitors_30d', dv.visitors_30d,
        'unique_visitors_90d', dv.visitors_90d,
        'views_today', dw.views_today,
        'views_7d', dw.views_7d,
        'views_30d', dw.views_30d,
        'views_90d', dw.views_90d,
        'avg_duration_ms', coalesce((dw.dur_sum_30d::numeric / nullif(dw.dur_cnt_30d, 0))::integer, 0),
        'bounce_rate', coalesce(round((l.bounce_count::numeric / nullif(l.total_views, 0)) * 100, 2), 0),
        'user_types', jsonb_build_object(
            'authenticated', l.authenticated_views,
            'anonymous', l.anonymous_views,
            'guest', l.guest_views
        ),
        'devices', jsonb_build_object(
            'desktop', l.views_desktop,
            'mobile', l.views_mobile,
            'tablet', l.views_tablet
        ),
        'documents_with_views', l.documents_with_views,
        'last_updated', l.last_updated
    )
    from lifetime l, daily_windows dw, distinct_visitors dv;
$$;

revoke execute on function public.get_document_views_summary() from public, anon, authenticated;
grant execute on function public.get_document_views_summary() to service_role;

create or replace function public.get_top_viewed_documents(
    p_limit integer default 10,
    p_days integer default 7
)
returns table (
    document_slug text,
    views bigint,
    unique_visitors bigint,
    avg_duration_ms integer,
    bounce_rate numeric
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
    v_days integer := least(greatest(coalesce(p_days, 0), 0), 365);
    v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 100);
begin
    if p_days is null or v_days = 0 then
        return query
        select
            s.document_slug,
            s.total_views as views,
            s.unique_users as unique_visitors,
            s.avg_duration_ms,
            s.bounce_rate
        from public.document_view_stats s
        order by s.total_views desc
        limit v_limit;
    else
        return query
        with top_docs as (
            select
                d.document_slug,
                sum(d.views)::bigint as views,
                coalesce((sum(d.total_duration_ms)::numeric / nullif(sum(d.duration_views_count), 0))::integer, 0) as avg_duration_ms,
                coalesce(round((sum(d.bounce_count)::numeric / nullif(sum(d.views), 0)) * 100, 2), 0) as bounce_rate
            from public.document_views_daily d
            where d.view_date >= current_date - (v_days - 1)
            group by d.document_slug
            order by sum(d.views) desc
            limit v_limit
        ),
        exact_visitors as (
            select
                dv.document_slug,
                count(distinct coalesce(dv.user_id::text, dv.session_id))::bigint as unique_visitors
            from public.document_views dv
            where dv.document_slug in (select t.document_slug from top_docs t)
              and dv.viewed_at >= (current_date - (v_days - 1))::timestamptz
            group by dv.document_slug
        )
        select
            t.document_slug,
            t.views,
            coalesce(ev.unique_visitors, 0)::bigint as unique_visitors,
            t.avg_duration_ms,
            t.bounce_rate
        from top_docs t
        left join exact_visitors ev on ev.document_slug = t.document_slug
        order by t.views desc;
    end if;
end;
$$;

revoke execute on function public.get_top_viewed_documents(integer, integer) from public, anon, authenticated;
grant execute on function public.get_top_viewed_documents(integer, integer) to service_role;

create or replace function public.get_document_views_trend(
    p_document_slug text default null,
    p_days integer default 30
)
returns table (
    view_date date,
    views bigint,
    unique_visitors bigint
)
language sql
security definer
stable
set search_path = public
as $$
    with days_series as (
        select generate_series(
            current_date - (least(greatest(coalesce(p_days, 30), 1), 180) - 1),
            current_date,
            interval '1 day'
        )::date as d
    ),
    daily_views as (
        select
            d.view_date,
            sum(d.views)::bigint as views
        from public.document_views_daily d
        where d.view_date >= current_date - (least(greatest(coalesce(p_days, 30), 1), 180) - 1)
          and (p_document_slug is null or d.document_slug = lower(trim(p_document_slug)))
        group by d.view_date
    ),
    daily_visitors as (
        select
            dv.view_date,
            count(distinct coalesce(dv.user_id::text, dv.session_id))::bigint as unique_visitors
        from public.document_views dv
        where dv.viewed_at >= current_date - (least(greatest(coalesce(p_days, 30), 1), 180) - 1)
          and (p_document_slug is null or dv.document_slug = lower(trim(p_document_slug)))
        group by dv.view_date
    )
    select
        ds.d as view_date,
        coalesce(v.views, 0)::bigint as views,
        coalesce(u.unique_visitors, 0)::bigint as unique_visitors
    from days_series ds
    left join daily_views v on v.view_date = ds.d
    left join daily_visitors u on u.view_date = ds.d
    order by ds.d;
$$;

revoke execute on function public.get_document_views_trend(text, integer) from public, anon, authenticated;
grant execute on function public.get_document_views_trend(text, integer) to service_role;

create or replace function public.get_document_view_stats_batch(p_slugs text[])
returns table (
    document_slug text,
    views_7d integer,
    views_30d integer,
    unique_users_7d integer,
    last_viewed_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
    select
        s.document_slug,
        s.views_7d,
        s.views_30d,
        s.unique_users_7d,
        s.last_viewed_at
    from public.document_view_stats s
    where s.document_slug = any(coalesce(p_slugs, array[]::text[]));
$$;

revoke execute on function public.get_document_view_stats_batch(text[]) from public, anon, authenticated;
grant execute on function public.get_document_view_stats_batch(text[]) to service_role;

do $$
begin
    perform cron.schedule(
        'process_document_views_queue',
        '* * * * *',
        'select public.process_document_views_queue();'
    );
exception when others then
    raise notice 'pg_cron not available for process_document_views_queue';
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. Workspace Media Usage Rollup Table, Trigger & Backfill (10-4)
-- -----------------------------------------------------------------------------
create table if not exists internal.workspace_media_usage (
  workspace_id varchar(36) primary key references public.workspaces(id) on delete cascade,
  total_bytes bigint not null default 0,
  object_count bigint not null default 0,
  updated_at timestamptz not null default now()
);

create index if not exists idx_workspace_media_usage_bytes
  on internal.workspace_media_usage (total_bytes desc);

-- Backfill current chat media totals atomically
insert into internal.workspace_media_usage (workspace_id, total_bytes, object_count, updated_at)
select
  c.workspace_id,
  coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint as total_bytes,
  count(*)::bigint as object_count,
  now()
from storage.objects o
inner join public.channels c on c.id = split_part(o.name, '/', 2)
inner join public.workspaces w on w.id = c.workspace_id
where o.bucket_id = 'media'
group by c.workspace_id
on conflict (workspace_id) do update set
  total_bytes = excluded.total_bytes,
  object_count = excluded.object_count,
  updated_at = now();

create or replace function internal.sync_workspace_media_usage()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  v_old_ws varchar(36);
  v_new_ws varchar(36);
  v_old_bytes bigint := 0;
  v_new_bytes bigint := 0;
begin
  if tg_op in ('DELETE', 'UPDATE') and old.bucket_id = 'media' then
    select c.workspace_id into v_old_ws
    from public.channels c
    where c.id = split_part(old.name, '/', 2);
    v_old_bytes := coalesce((old.metadata->>'size')::bigint, 0);
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.bucket_id = 'media' then
    select c.workspace_id into v_new_ws
    from public.channels c
    where c.id = split_part(new.name, '/', 2);
    v_new_bytes := coalesce((new.metadata->>'size')::bigint, 0);
  end if;

  if v_old_ws is not null and v_old_ws = v_new_ws then
    update internal.workspace_media_usage
    set total_bytes = greatest(0, total_bytes - v_old_bytes + v_new_bytes),
        updated_at = now()
    where workspace_id = v_new_ws;
    return coalesce(new, old);
  end if;

  if v_old_ws is not null then
    update internal.workspace_media_usage
    set total_bytes = greatest(0, total_bytes - v_old_bytes),
        object_count = greatest(0, object_count - 1),
        updated_at = now()
    where workspace_id = v_old_ws;
  end if;

  if v_new_ws is not null then
    insert into internal.workspace_media_usage (workspace_id, total_bytes, object_count, updated_at)
    values (v_new_ws, v_new_bytes, 1, now())
    on conflict (workspace_id) do update set
      total_bytes = internal.workspace_media_usage.total_bytes + excluded.total_bytes,
      object_count = internal.workspace_media_usage.object_count + 1,
      updated_at = now();
  end if;

  return coalesce(new, old);
end;
$$;

revoke all on function internal.sync_workspace_media_usage() from public, anon, authenticated;

drop trigger if exists sync_workspace_media_usage on storage.objects;
create trigger sync_workspace_media_usage
after insert or update or delete on storage.objects
for each row
execute function internal.sync_workspace_media_usage();

create or replace function internal.media_workspace_usage_rows()
returns table(
  workspace_id varchar(36),
  total_bytes bigint,
  object_count bigint
)
language sql
stable
security definer
set search_path = public, storage
as $$
  select
    u.workspace_id,
    u.total_bytes,
    u.object_count
  from internal.workspace_media_usage u
  where u.total_bytes > 0 or u.object_count > 0;
$$;

revoke all on function internal.media_workspace_usage_rows() from public, anon, authenticated;

create or replace function public.list_workspace_media_storage(
  p_search text default null,
  p_sort_by text default 'total_bytes',
  p_sort_dir text default 'desc',
  p_limit integer default 20,
  p_offset integer default 0
)
returns table(
  workspace_id varchar(36),
  slug text,
  name text,
  total_bytes bigint,
  object_count bigint,
  quota_bytes bigint,
  usage_percent int,
  total_count bigint
)
language sql
stable
security definer
set search_path = public, storage
as $$
  with quota as (
    select internal.media_workspace_quota_bytes() as q
  ),
  filtered as (
    select
      u.workspace_id,
      w.slug,
      w.name,
      u.total_bytes,
      u.object_count,
      quota.q as quota_bytes,
      case
        when quota.q > 0 then round((u.total_bytes::numeric / quota.q) * 100)::int
        else 0
      end as usage_percent
    from internal.media_workspace_usage_rows() u
    left join public.workspaces w on w.id = u.workspace_id
    cross join quota
    where p_search is null
       or trim(p_search) = ''
       or u.workspace_id ilike '%' || trim(p_search) || '%'
       or coalesce(w.slug, '') ilike '%' || trim(p_search) || '%'
       or coalesce(w.name, '') ilike '%' || trim(p_search) || '%'
  )
  select
    f.workspace_id,
    f.slug,
    f.name,
    f.total_bytes,
    f.object_count,
    f.quota_bytes,
    f.usage_percent,
    count(*) over ()::bigint as total_count
  from filtered f
  order by
    case when p_sort_by = 'object_count' and p_sort_dir = 'asc' then f.object_count end asc,
    case when p_sort_by = 'object_count' and p_sort_dir <> 'asc' then f.object_count end desc,
    case when p_sort_by = 'name' and p_sort_dir = 'asc' then coalesce(f.name, f.slug, f.workspace_id) end asc,
    case when p_sort_by = 'name' and p_sort_dir <> 'asc' then coalesce(f.name, f.slug, f.workspace_id) end desc,
    case when p_sort_by not in ('object_count', 'name') and p_sort_dir = 'asc' then f.total_bytes end asc,
    case when p_sort_by not in ('object_count', 'name') and p_sort_dir <> 'asc' then f.total_bytes end desc,
    f.workspace_id asc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.list_workspace_media_storage(text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_workspace_media_storage(text, text, text, integer, integer) to service_role;

create or replace function internal.enforce_media_workspace_quota()
returns trigger
language plpgsql
security definer
set search_path = public, storage
as $$
declare
    v_workspace_id text;
    v_used bigint;
    v_incoming bigint;
    v_quota bigint;
begin
    select c.workspace_id into v_workspace_id
    from public.channels c
    where c.id = split_part(new.name, '/', 2);

    if v_workspace_id is null then
        return new;
    end if;

    v_incoming := coalesce((new.metadata->>'size')::bigint, 0);
    v_quota := internal.media_workspace_quota_bytes();

    select coalesce(u.total_bytes, 0) into v_used
    from internal.workspace_media_usage u
    where u.workspace_id = v_workspace_id;
    v_used := coalesce(v_used, 0);

    if v_used + v_incoming > v_quota then
        raise exception 'Workspace media storage quota exceeded (10 GiB limit)'
            using errcode = 'check_violation';
    end if;

    return new;
end;
$$;

revoke all on function internal.enforce_media_workspace_quota() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Admin Analytics & Single-Pass Stats RPCs (22)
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

revoke all on function public.get_user_lifecycle_segments() from public, anon, authenticated;
grant execute on function public.get_user_lifecycle_segments() to service_role;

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

revoke all on function public.get_signups_per_day(integer) from public, anon, authenticated;
grant execute on function public.get_signups_per_day(integer) to service_role;

drop function if exists public.get_active_users_summary(integer);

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

revoke all on function public.get_active_users_summary() from public, anon, authenticated;
grant execute on function public.get_active_users_summary() to service_role;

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

revoke all on function public.get_admin_platform_stats() from public, anon, authenticated;
grant execute on function public.get_admin_platform_stats() to service_role;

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

revoke all on function public.get_admin_notification_stats() from public, anon, authenticated;
grant execute on function public.get_admin_notification_stats() to service_role;

drop function if exists public.get_users_notification_flags(uuid[]);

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
            nullif(btrim(coalesce(p_search, '')), '') as q,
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
                        where lower(eb.email) = lower(u.email)
                    )
                )
            )
            and (
                p.q is null
                or u.username ilike '%' || p.q || '%'
                or u.email ilike '%' || p.q || '%'
                or u.full_name ilike '%' || p.q || '%'
            )
    ),
    paged as (
        select
            f.*,
            count(*) over()::bigint as total_count
        from filtered f
        cross join params p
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
    left join push_flags pf on pf.user_id = p.id;
$$;

revoke all on function public.list_admin_users(text, text, text, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_admin_users(text, text, text, text, text, text, integer, integer) to service_role;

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

revoke all on function public.get_document_chat_deletion_impact(varchar) from public, anon, authenticated;
grant execute on function public.get_document_chat_deletion_impact(varchar) to service_role;

-- -----------------------------------------------------------------------------
-- 7. Unified Push Failure & Notification Health RPCs (27)
-- -----------------------------------------------------------------------------
create or replace function internal.classify_push_error(p_error text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when p_error ilike '%410%' or p_error ilike '%expired%' or p_error ilike '%invalid%' then 'EXPIRED'
    when p_error ilike '%404%' or p_error ilike '%not found%' then 'NOT_FOUND'
    when p_error ilike '%401%' or p_error ilike '%403%' or p_error ilike '%unauthorized%' then 'UNAUTHORIZED'
    when p_error ilike '%429%' or p_error ilike '%rate%' then 'RATE_LIMITED'
    when p_error ilike '%413%' or p_error ilike '%payload%' then 'PAYLOAD_TOO_LARGE'
    when p_error ilike '%timeout%' then 'TIMEOUT'
    when p_error ilike '%network%' or p_error ilike '%connect%' then 'NETWORK_ERROR'
    when p_error ilike '%500%' or p_error ilike '%502%' or p_error ilike '%503%' or p_error ilike '%504%' then 'PROVIDER_5XX'
    else 'OTHER'
  end;
$$;

revoke all on function internal.classify_push_error(text) from public, anon, authenticated;

create or replace function internal.classify_push_platform(p_platform text, p_endpoint text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when nullif(trim(coalesce(p_platform, '')), '') is not null then lower(trim(p_platform))
    when p_endpoint ilike '%web.push.apple.com%' then 'ios'
    when p_endpoint ilike '%fcm.googleapis.com%' then 'web'
    else 'web'
  end;
$$;

revoke all on function internal.classify_push_platform(text, text) from public, anon, authenticated;

create or replace function public.get_push_failure_summary()
returns table (
  error_category text,
  platform text,
  failure_count bigint,
  affected_users bigint,
  last_failure_at timestamptz,
  sample_errors text[]
)
language sql
security definer
stable
set search_path = public
as $$
  select
    internal.classify_push_error(ps.last_error) as error_category,
    internal.classify_push_platform(ps.platform, ps.push_credentials->>'endpoint') as platform,
    count(*) as failure_count,
    count(distinct ps.user_id) as affected_users,
    max(ps.updated_at) as last_failure_at,
    (array_agg(distinct ps.last_error order by ps.last_error) filter (where ps.last_error is not null))[1:3] as sample_errors
  from public.push_subscriptions ps
  where ps.failed_count > 0
     or ps.last_error is not null
  group by 1, 2
  order by failure_count desc;
$$;

revoke all on function public.get_push_failure_summary() from public, anon, authenticated;
grant execute on function public.get_push_failure_summary() to service_role;

create or replace function public.get_failed_push_subscriptions(
  p_min_failures integer default 0,
  p_limit integer default 100
)
returns table (
  subscription_id uuid,
  user_id uuid,
  username text,
  user_email text,
  platform text,
  error_category text,
  last_error text,
  failed_count integer,
  is_active boolean,
  last_failure_at timestamptz,
  created_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
  select
    ps.id as subscription_id,
    ps.user_id,
    u.username,
    u.email as user_email,
    internal.classify_push_platform(ps.platform, ps.push_credentials->>'endpoint') as platform,
    internal.classify_push_error(ps.last_error) as error_category,
    ps.last_error,
    ps.failed_count,
    ps.is_active,
    ps.updated_at as last_failure_at,
    ps.created_at
  from public.push_subscriptions ps
  left join public.users u on u.id = ps.user_id
  where (
    (coalesce(p_min_failures, 0) <= 0 and (ps.failed_count > 0 or ps.last_error is not null))
    or (coalesce(p_min_failures, 0) > 0 and ps.failed_count >= p_min_failures)
  )
  order by ps.failed_count desc, ps.updated_at desc
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;

revoke all on function public.get_failed_push_subscriptions(integer, integer) from public, anon, authenticated;
grant execute on function public.get_failed_push_subscriptions(integer, integer) to service_role;

create or replace function public.get_email_bounces(
  p_bounce_type text default null,
  p_days integer default 30,
  p_limit integer default 100
)
returns table (
  bounce_id uuid,
  email text,
  bounce_type text,
  provider text,
  reason text,
  user_id uuid,
  username text,
  bounced_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
  select
    eb.id as bounce_id,
    eb.email,
    eb.bounce_type,
    eb.provider,
    eb.reason,
    u.id as user_id,
    u.username,
    eb.created_at as bounced_at
  from public.email_bounces eb
  left join public.users u on lower(u.email) = lower(eb.email)
  where (p_bounce_type is null or eb.bounce_type = p_bounce_type)
    and eb.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365))
  order by eb.created_at desc
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;

revoke all on function public.get_email_bounces(text, integer, integer) from public, anon, authenticated;
grant execute on function public.get_email_bounces(text, integer, integer) to service_role;

create or replace function public.get_notification_health()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with push_agg as (
    select
      count(*)::bigint as total_subscriptions,
      count(*) filter (where is_active)::bigint as active_subscriptions,
      count(*) filter (where is_active and failed_count = 0 and last_error is null)::bigint as healthy_active,
      count(*) filter (where failed_count > 0 or last_error is not null)::bigint as failed_subscriptions,
      count(*) filter (where not is_active)::bigint as disabled_subscriptions,
      count(*) filter (
        where not is_active
          and internal.classify_push_error(last_error) in ('EXPIRED', 'NOT_FOUND')
      )::bigint as auto_deactivated_expired,
      count(distinct user_id) filter (where failed_count > 0 or last_error is not null)::bigint as affected_users
    from public.push_subscriptions
  ),
  email_agg as (
    select
      count(*)::bigint as total_queued,
      count(*) filter (where status = 'sent')::bigint as sent,
      count(*) filter (where status = 'failed')::bigint as failed,
      count(*) filter (where status = 'pending')::bigint as pending,
      count(*) filter (where status = 'processing')::bigint as processing,
      count(*) filter (where status = 'skipped')::bigint as skipped
    from public.email_queue
  ),
  bounce_agg as (
    select
      count(*) filter (where bounce_type = 'hard')::bigint as hard_bounces,
      count(*) filter (where bounce_type = 'soft')::bigint as soft_bounces,
      count(*) filter (where bounce_type = 'complaint')::bigint as complaints
    from public.email_bounces
  )
  select jsonb_build_object(
    'push', jsonb_build_object(
      'total_subscriptions', p.total_subscriptions,
      'active_subscriptions', p.active_subscriptions,
      'failed_subscriptions', p.failed_subscriptions,
      'disabled_subscriptions', p.disabled_subscriptions,
      'expired_subscriptions', p.auto_deactivated_expired,
      'auto_deactivated_expired', p.auto_deactivated_expired,
      'affected_users', p.affected_users,
      'delivery_rate', case
        when p.active_subscriptions > 0
        then round((p.healthy_active::numeric / p.active_subscriptions::numeric) * 100, 1)
        else null
      end
    ),
    'email', jsonb_build_object(
      'total_queued', e.total_queued,
      'sent', e.sent,
      'failed', e.failed,
      'pending', e.pending,
      'processing', e.processing,
      'skipped', e.skipped,
      'hard_bounces', b.hard_bounces,
      'soft_bounces', b.soft_bounces,
      'complaints', b.complaints,
      'delivery_rate', case
        when (e.sent + e.failed) > 0
        then round((e.sent::numeric / (e.sent + e.failed)::numeric) * 100, 1)
        else null
      end
    )
  )
  from push_agg p, email_agg e, bounce_agg b;
$$;

revoke all on function public.get_notification_health() from public, anon, authenticated;
grant execute on function public.get_notification_health() to service_role;

create or replace function public.get_push_subscription_summary()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  with base as (
    select
      ps.user_id,
      ps.is_active,
      ps.failed_count,
      ps.last_error,
      ps.last_used_at,
      internal.classify_push_platform(ps.platform, ps.push_credentials->>'endpoint') as platform
    from public.push_subscriptions ps
  ),
  agg as (
    select
      count(*)::bigint as total,
      count(*) filter (where is_active)::bigint as active,
      count(*) filter (where not is_active)::bigint as inactive,
      count(*) filter (where failed_count > 0 or last_error is not null)::bigint as failed,
      count(distinct user_id) filter (where is_active)::bigint as unique_active_users,
      count(*) filter (where is_active and last_used_at >= now() - interval '7 days')::bigint as used_7d,
      count(*) filter (where is_active and platform = 'web')::bigint as web_active,
      count(*) filter (where is_active and platform = 'ios')::bigint as ios_active,
      count(*) filter (where is_active and platform = 'android')::bigint as android_active
    from base
  )
  select jsonb_build_object(
    'total', a.total,
    'active', a.active,
    'inactive', a.inactive,
    'failed', a.failed,
    'unique_active_users', a.unique_active_users,
    'used_7d', a.used_7d,
    'by_platform', jsonb_build_object(
      'web', a.web_active,
      'ios', a.ios_active,
      'android', a.android_active
    )
  )
  from agg a;
$$;

revoke all on function public.get_push_subscription_summary() from public, anon, authenticated;
grant execute on function public.get_push_subscription_summary() to service_role;

create or replace function public.delete_inactive_push_subscriptions(
  p_subscription_ids uuid[] default null
)
returns table (
  deleted_count integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_subscription_ids is not null and array_length(p_subscription_ids, 1) > 0 then
    delete from public.push_subscriptions
    where id = any(p_subscription_ids)
      and is_active = false;
  else
    delete from public.push_subscriptions
    where is_active = false;
  end if;

  get diagnostics v_count = row_count;
  return query select v_count;
end;
$$;

revoke all on function public.delete_inactive_push_subscriptions(uuid[]) from public, anon, authenticated;
grant execute on function public.delete_inactive_push_subscriptions(uuid[]) to service_role;

-- -----------------------------------------------------------------------------
-- 8. Ghost Accounts SQL RPCs over auth.users (28)
-- -----------------------------------------------------------------------------
create or replace function public.get_ghost_summary_public()
returns table (
  total_public_users bigint,
  never_active_count bigint,
  soft_deleted_count bigint,
  active_count bigint
)
language sql
security definer
set search_path = public
stable
as $$
  select
    count(*)::bigint as total_public_users,
    count(*) filter (where online_at is null and deleted_at is null)::bigint as never_active_count,
    count(*) filter (where deleted_at is not null)::bigint as soft_deleted_count,
    count(*) filter (where online_at is not null and deleted_at is null)::bigint as active_count
  from public.users;
$$;

revoke all on function public.get_ghost_summary_public() from public, anon, authenticated;
grant execute on function public.get_ghost_summary_public() to service_role;

create or replace function public.list_ghost_accounts(
  p_min_age_days integer default 7,
  p_ghost_type text default null,
  p_include_anonymous boolean default false,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  user_id uuid,
  email text,
  username text,
  full_name text,
  ghost_type text,
  provider text,
  is_anonymous boolean,
  email_confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  created_at timestamptz,
  age_days integer,
  has_public_profile boolean,
  total_count bigint
)
language sql
security definer
set search_path = public, auth
stable
as $$
  with classified as (
    select
      au.id as user_id,
      au.email::text as email,
      pu.username,
      coalesce(pu.full_name, au.raw_user_meta_data->>'full_name', au.raw_user_meta_data->>'name') as full_name,
      coalesce(au.raw_app_meta_data->>'provider', 'email') as provider,
      (coalesce(au.is_anonymous, false) or au.raw_app_meta_data->>'provider' = 'anonymous') as is_anon,
      au.email_confirmed_at,
      au.last_sign_in_at,
      au.created_at,
      floor(extract(epoch from (now() - au.created_at)) / 86400)::integer as age_days,
      (pu.id is not null) as has_public_profile,
      case
        when (coalesce(au.is_anonymous, false) or au.raw_app_meta_data->>'provider' = 'anonymous') then
          case
            when floor(extract(epoch from (now() - au.created_at)) / 86400)::integer >= 90 then 'stale_anonymous'
            else 'anonymous_session'
          end
        when au.email_confirmed_at is null and floor(extract(epoch from (now() - au.created_at)) / 86400)::integer > 30 then 'stale_unconfirmed'
        when au.email_confirmed_at is null and coalesce(au.raw_app_meta_data->>'provider', 'email') = 'email' then 'unconfirmed_magic_link'
        when au.email_confirmed_at is null then 'unconfirmed_magic_link'
        when au.last_sign_in_at is null then 'never_signed_in'
        when pu.id is null then 'orphaned_auth'
        else null
      end as ghost_type
    from auth.users au
    left join public.users pu on pu.id = au.id
    where (pu.deleted_at is null or pu.id is null)
      and (au.banned_until is null or au.banned_until <= now())
      and not exists (select 1 from public.admin_users adm where adm.user_id = au.id)
  ),
  filtered as (
    select *
    from classified
    where ghost_type is not null
      and age_days >= greatest(coalesce(p_min_age_days, 7), 0)
      and (p_include_anonymous or not is_anon)
      and (p_ghost_type is null or trim(p_ghost_type) = '' or ghost_type = p_ghost_type)
  )
  select
    f.user_id,
    f.email,
    f.username,
    f.full_name,
    f.ghost_type,
    f.provider,
    f.is_anon as is_anonymous,
    f.email_confirmed_at,
    f.last_sign_in_at,
    f.created_at,
    f.age_days,
    f.has_public_profile,
    count(*) over ()::bigint as total_count
  from filtered f
  order by f.created_at asc, f.user_id asc
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.list_ghost_accounts(integer, text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.list_ghost_accounts(integer, text, boolean, integer, integer) to service_role;

create or replace function public.get_ghost_accounts_summary(
  p_min_age_days integer default 7
)
returns jsonb
language sql
security definer
set search_path = public, auth
stable
as $$
  with classified as (
    select
      au.id,
      (coalesce(au.is_anonymous, false) or au.raw_app_meta_data->>'provider' = 'anonymous') as is_anon,
      floor(extract(epoch from (now() - au.created_at)) / 86400)::integer as age_days,
      (pu.deleted_at is not null) as is_soft_deleted,
      case
        when (coalesce(au.is_anonymous, false) or au.raw_app_meta_data->>'provider' = 'anonymous') then
          case
            when floor(extract(epoch from (now() - au.created_at)) / 86400)::integer >= 90 then 'stale_anonymous'
            else 'anonymous_session'
          end
        when au.email_confirmed_at is null and floor(extract(epoch from (now() - au.created_at)) / 86400)::integer > 30 then 'stale_unconfirmed'
        when au.email_confirmed_at is null then 'unconfirmed_magic_link'
        when au.last_sign_in_at is null then 'never_signed_in'
        when pu.id is null then 'orphaned_auth'
        else null
      end as ghost_type
    from auth.users au
    left join public.users pu on pu.id = au.id
    where (au.banned_until is null or au.banned_until <= now())
      and not exists (select 1 from public.admin_users adm where adm.user_id = au.id)
  ),
  agg as (
    select
      count(*)::bigint as total_auth_users,
      count(*) filter (where not is_soft_deleted and not is_anon and ghost_type is not null and age_days >= greatest(coalesce(p_min_age_days, 7), 0))::bigint as total_ghosts,
      count(*) filter (where not is_soft_deleted and ghost_type = 'unconfirmed_magic_link' and age_days >= greatest(coalesce(p_min_age_days, 7), 0))::bigint as unconfirmed_magic_link,
      count(*) filter (where not is_soft_deleted and ghost_type = 'stale_unconfirmed' and age_days >= greatest(coalesce(p_min_age_days, 7), 0))::bigint as stale_unconfirmed,
      count(*) filter (where not is_soft_deleted and ghost_type = 'never_signed_in' and age_days >= greatest(coalesce(p_min_age_days, 7), 0))::bigint as never_signed_in,
      count(*) filter (where not is_soft_deleted and ghost_type = 'orphaned_auth' and age_days >= greatest(coalesce(p_min_age_days, 7), 0))::bigint as orphaned_auth,
      count(*) filter (where is_anon)::bigint as total_anonymous,
      count(*) filter (where is_anon and age_days >= 90)::bigint as stale_anonymous_90d
    from classified
  ),
  pub as (
    select * from public.get_ghost_summary_public()
  )
  select jsonb_build_object(
    'total_auth_users', a.total_auth_users,
    'total_public_users', coalesce(p.total_public_users, 0),
    'total_ghosts', a.total_ghosts,
    'unconfirmed_magic_link', a.unconfirmed_magic_link,
    'stale_unconfirmed', a.stale_unconfirmed,
    'never_signed_in', a.never_signed_in,
    'orphaned_auth', a.orphaned_auth,
    'total_anonymous', a.total_anonymous,
    'stale_anonymous_90d', a.stale_anonymous_90d,
    'never_active_public', coalesce(p.never_active_count, 0),
    'soft_deleted_public', coalesce(p.soft_deleted_count, 0)
  )
  from agg a, pub p;
$$;

revoke all on function public.get_ghost_accounts_summary(integer) from public, anon, authenticated;
grant execute on function public.get_ghost_accounts_summary(integer) to service_role;

create or replace function public.list_stale_anonymous_user_ids(
  p_min_age_days integer default 90,
  p_limit integer default 50
)
returns table (
  user_id uuid,
  total_matching bigint
)
language sql
security definer
set search_path = public, auth
stable
as $$
  with matching as (
    select au.id as user_id, au.created_at
    from auth.users au
    where (coalesce(au.is_anonymous, false) or au.raw_app_meta_data->>'provider' = 'anonymous')
      and floor(extract(epoch from (now() - au.created_at)) / 86400)::integer >= greatest(coalesce(p_min_age_days, 90), 1)
      and not exists (select 1 from public.admin_users adm where adm.user_id = au.id)
  )
  select
    m.user_id,
    count(*) over ()::bigint as total_matching
  from matching m
  order by m.created_at asc, m.user_id asc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

revoke all on function public.list_stale_anonymous_user_ids(integer, integer) from public, anon, authenticated;
grant execute on function public.list_stale_anonymous_user_ids(integer, integer) to service_role;
