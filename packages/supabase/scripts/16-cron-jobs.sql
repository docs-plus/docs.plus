-- Scheduled tasks for database maintenance and system operations

-- Automatically update user status to offline when inactive
-- This cron job runs every 2 minutes and updates user status to 'OFFLINE'
-- for users who haven't been active (based on online_at timestamp) for more than 2 minutes.
-- The 2-minute interval matches the is_user_online() helper function
-- used by push notifications so online/offline checks stay consistent.
select cron.schedule(
    'update-user-status',
    '*/2 * * * *',
    $$
    update public.users
    set status = 'OFFLINE'
    where online_at < now() - interval '2 minutes' and status = 'ONLINE';
    $$
);

-- Drains failed/expired push subscriptions so they do not accumulate
-- forever; function body is defined in 07-4 (push pipeline).
select cron.schedule(
    'cleanup-push-subscriptions',
    '0 4 * * *',
    $$ select internal.cleanup_push_subscriptions(); $$
);

-- Reclaims orphaned chat media: bucket objects with no live messages.medias
-- reference, older than 24h. Function body lives in 10-3-func-message.sql.
select cron.schedule(
    'cleanup-orphan-chat-media',
    '30 3 * * *',
    $$ select internal.cleanup_orphan_chat_media(interval '24 hours'); $$
);

-- cron.job_run_details grows unbounded (one row per run; the 2-minute jobs
-- alone add ~720 rows/day). Keep a rolling week for health checks.

-- The newest success of every job survives the window: a plain 7-day delete made
-- get_cron_job_health report NULL for any job whose period exceeds 7 days, so the
-- monthly partition job read as "never succeeded" and paged. Non-success rows still
-- expire, so a permanently failing job cannot grow the table without bound.
select cron.schedule(
    'cleanup-cron-job-run-details',
    '15 4 * * *',
    $$
    delete from cron.job_run_details d
    where d.end_time < now() - interval '7 days'
      and (
        d.status is distinct from 'succeeded'
        or exists (
          select 1 from cron.job_run_details n
          where n.jobid = d.jobid
            and n.status = 'succeeded'
            and n.end_time > d.end_time
        )
      );
    $$
);

-- Per-job health for the observability exporter: latest run status plus the
-- end time of the most recent successful run. Single pass over
-- cron.job_run_details — the per-job correlated subqueries it replaces
-- seq-scanned the table twice per job on every worker scrape.
create or replace function public.get_cron_job_health()
returns table (
    jobname text,
    last_run_status text,
    last_success_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
    select
        j.jobname::text,
        (array_agg(d.status order by d.start_time desc))[1] as last_run_status,
        max(d.end_time) filter (where d.status = 'succeeded') as last_success_at
    from cron.job j
    left join cron.job_run_details d using (jobid)
    group by j.jobid, j.jobname;
$$;

comment on function public.get_cron_job_health() is
'Returns each pg_cron job with its latest run status and last successful run time.';

-- Scheduler internals are not user data. Admin gating happens at the
-- Hocuspocus controller (service_role key); revoke the default public grant
-- so the explicit service_role grant is exclusive.
revoke execute on function public.get_cron_job_health() from public, anon, authenticated;
grant  execute on function public.get_cron_job_health() to service_role;

-- =============================================================================
-- Batched daily bloat prunes (#859)
-- =============================================================================
-- pg_cron executes these as postgres; revoke from every API role (including
-- service_role) so internal.* service_role allowlists stay locked.

create or replace function internal.prune_read_notifications()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_prev_suppress text;
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    v_prev_suppress := current_setting('app.suppress_notification_broadcast', true);
    perform set_config('app.suppress_notification_broadcast', 'on', true);

    loop
        with doomed as (
            select id
              from public.notifications
             where readed_at is not null
               and created_at < now() - interval '90 days'
             limit 5000
        )
        delete from public.notifications n
         using doomed d
         where n.id = d.id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    perform set_config('app.suppress_notification_broadcast', coalesce(v_prev_suppress, ''), true);
    return v_total;
end;
$$;

comment on function internal.prune_read_notifications() is
'Prunes read notifications older than 90 days in bounded batches while suppressing realtime broadcasts. Run daily via pg_cron.';

revoke all on function internal.prune_read_notifications() from public, anon, authenticated, service_role;

create or replace function internal.prune_email_bounces()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    loop
        with doomed as (
            select id
              from public.email_bounces
             where (bounce_type = 'soft' and created_at < now() - interval '90 days')
                or (bounce_type in ('hard', 'complaint') and created_at < now() - interval '365 days')
             limit 5000
        )
        delete from public.email_bounces eb
         using doomed d
         where eb.id = d.id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    return v_total;
end;
$$;

comment on function internal.prune_email_bounces() is
'Prunes email_bounces in bounded batches (90 days for soft bounces, 365 days for hard bounces and complaints). Run daily via pg_cron.';

revoke all on function internal.prune_email_bounces() from public, anon, authenticated, service_role;

create or replace function internal.prune_stale_push_subscriptions()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    loop
        with doomed as (
            select id
              from public.push_subscriptions
             where is_active = true
               and coalesce(last_used_at, updated_at, created_at) < now() - interval '180 days'
             limit 5000
        )
        delete from public.push_subscriptions ps
         using doomed d
         where ps.id = d.id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    return v_total;
end;
$$;

comment on function internal.prune_stale_push_subscriptions() is
'Prunes stale active push_subscriptions unused and unrefreshed for more than 180 days in bounded batches. Run daily via pg_cron.';

revoke all on function internal.prune_stale_push_subscriptions() from public, anon, authenticated, service_role;

create or replace function internal.prune_document_views_archive()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_total integer := 0;
    v_loops integer := 0;
begin
    if to_regclass('pgmq.a_document_views') is null then
        return 0;
    end if;

    loop
        with doomed as (
            select msg_id
              from pgmq.a_document_views
             where archived_at < now() - interval '30 days'
             limit 5000
        )
        delete from pgmq.a_document_views a
         using doomed d
         where a.msg_id = d.msg_id;

        get diagnostics v_batch = row_count;
        v_total := v_total + v_batch;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;

    return v_total;
end;
$$;

comment on function internal.prune_document_views_archive() is
'Prunes pgmq.a_document_views archive rows older than 30 days in bounded batches. Run daily via pg_cron.';

revoke all on function internal.prune_document_views_archive() from public, anon, authenticated, service_role;

select cron.schedule(
    'prune-read-notifications',
    '10 4 * * *',
    $$ select internal.prune_read_notifications(); $$
);

select cron.schedule(
    'prune-email-bounces',
    '20 4 * * *',
    $$ select internal.prune_email_bounces(); $$
);

select cron.schedule(
    'prune-stale-push-subscriptions',
    '25 4 * * *',
    $$ select internal.prune_stale_push_subscriptions(); $$
);

select cron.schedule(
    'prune-document-views-archive',
    '30 4 * * *',
    $$ select internal.prune_document_views_archive(); $$
);
