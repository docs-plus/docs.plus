-- =============================================================================
-- Document View Analytics System (v2 - pgmq + Anonymous Auth)
-- =============================================================================
-- High-performance, queue-based document view tracking with anonymous user support.
--
-- ARCHITECTURE:
--   1. Hocuspocus calls `enqueue_document_view()` → fast pgmq.send()
--   2. pg_cron worker processes queue batch every 10 minutes
--   3. Worker deduplicates and inserts views
--   4. Hocuspocus calls `update_view_duration()` on disconnect
--   5. Aggregation runs every 5 minutes
--
-- USER TRACKING:
--   - Authenticated: Real user_id from Supabase Auth
--   - Anonymous: Temporary user_id from Supabase Anonymous Auth (linkable)
--   - Guest: Session-based only (no user_id)
--
-- WHY pgmq?
--   - Handles 100+ concurrent views on same document without contention
--   - Decouples write path from processing
--   - Batched deduplication is more efficient
--   - Consistent pattern with message_counter
--
-- DEPLOYMENT CHECKLIST:
--   1. Enable Anonymous Auth in Supabase dashboard
--   2. Run this migration
--   3. Restart Hocuspocus server
--   4. Verify pg_cron jobs are scheduled
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Raw Document Views Table (Partitioned by Month)
-- -----------------------------------------------------------------------------
-- Stores every view event. Partitioned for efficient data management.
-- Old partitions can be dropped without affecting performance.

create table if not exists public.document_views (
    id              uuid not null,  -- Generated upfront for duration updates
    document_slug   text not null,
    -- auth.users, not public.users: anonymous visitors never get a profile row,
    -- so a public.users FK silently rejected every logged-out view.
    user_id         uuid references auth.users(id) on delete set null,
    session_id      text not null,
    viewed_at       timestamp with time zone default now() not null,
    view_date       date not null default current_date,  -- For immutable dedup index
    duration_ms     integer default 0,
    is_bounce       boolean default true,  -- True until duration > 3s
    is_anonymous    boolean not null default false,  -- Supabase Anonymous Auth user
    is_authenticated boolean not null default false, -- Logged in with real account
    device_type     text check (device_type in ('desktop', 'mobile', 'tablet')),

    primary key (id, viewed_at)
) partition by range (viewed_at);

comment on table public.document_views is
'Raw document view events. Partitioned by month.
User types:
  - is_authenticated=true: Real logged-in user
  - is_anonymous=true: Supabase Anonymous Auth (can be linked later)
  - Both false: Guest with session_id only';

comment on table public.document_views is
'Raw document view events. Partitioned by month for efficient data lifecycle management.';

-- Create partitions for current and next 3 months
do $$
declare
    start_date date;
    end_date date;
    partition_name text;
begin
    for i in 0..3 loop
        start_date := date_trunc('month', current_date + (i || ' months')::interval);
        end_date := start_date + interval '1 month';
        partition_name := 'document_views_' || to_char(start_date, 'YYYY_MM');

        -- Check if partition exists
        if not exists (
            select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where c.relname = partition_name and n.nspname = 'public'
        ) then
            execute format(
                'create table public.%I partition of public.document_views
                 for values from (%L) to (%L)',
                partition_name, start_date, end_date
            );

            -- Create indexes on partition
            execute format(
                'create index %I on public.%I (document_slug, viewed_at)',
                partition_name || '_slug_idx', partition_name
            );
            -- Unique index for ON CONFLICT dedup (session + document + date)
            execute format(
                'create unique index %I on public.%I (session_id, document_slug, view_date)',
                partition_name || '_dedup_idx', partition_name
            );
            -- A partition checks its own RLS and grants, not the parent's.
            execute format('alter table public.%I enable row level security', partition_name);
            execute format('revoke all on public.%I from public, anon, authenticated', partition_name);
        end if;
    end loop;
end;
$$;

-- Function to auto-create future partitions (run monthly via pg_cron)
create or replace function public.create_document_views_partitions()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    start_date date;
    end_date date;
    partition_name text;
begin
    -- Create partitions for next 3 months
    for i in 1..3 loop
        start_date := date_trunc('month', current_date + (i || ' months')::interval);
        end_date := start_date + interval '1 month';
        partition_name := 'document_views_' || to_char(start_date, 'YYYY_MM');

        if not exists (
            select 1 from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            where c.relname = partition_name and n.nspname = 'public'
        ) then
            execute format(
                'create table public.%I partition of public.document_views
                 for values from (%L) to (%L)',
                partition_name, start_date, end_date
            );
            execute format(
                'create index %I on public.%I (document_slug, viewed_at)',
                partition_name || '_slug_idx', partition_name
            );
            -- Unique index for ON CONFLICT dedup
            execute format(
                'create unique index %I on public.%I (session_id, document_slug, view_date)',
                partition_name || '_dedup_idx', partition_name
            );
            -- A partition checks its own RLS and grants, not the parent's. Prod's
            -- default ACL grants anon ALL on a new table, so revoke it here.
            execute format(
                'alter table public.%I enable row level security',
                partition_name
            );
            execute format(
                'revoke all on public.%I from public, anon, authenticated',
                partition_name
            );
        end if;
    end loop;
end;
$$;

comment on function public.create_document_views_partitions() is
'Creates future partitions for document_views table with RLS enabled and no browser-role grants. Run monthly via pg_cron.';


-- -----------------------------------------------------------------------------
-- 2. Pre-computed Document View Statistics
-- -----------------------------------------------------------------------------
-- Aggregated stats per document. Updated every 5 minutes by pg_cron.
-- This is what the admin dashboard queries for fast reads.

create table if not exists public.document_view_stats (
    document_slug       text primary key,

    -- Lifetime stats
    total_views         bigint not null default 0,
    unique_sessions     bigint not null default 0,
    unique_users        bigint not null default 0,

    -- User type breakdown
    authenticated_views bigint not null default 0,  -- Logged in users
    anonymous_views     bigint not null default 0,  -- Supabase Anonymous Auth
    guest_views         bigint not null default 0,  -- No auth at all

    -- Device breakdown
    views_desktop       bigint not null default 0,
    views_mobile        bigint not null default 0,
    views_tablet        bigint not null default 0,

    -- Engagement
    total_duration_ms   bigint not null default 0,
    avg_duration_ms     integer not null default 0,
    bounce_count        bigint not null default 0,
    bounce_rate         numeric(5,2) not null default 0,

    -- Time-windowed stats
    views_today         integer not null default 0,
    views_7d            integer not null default 0,
    views_30d           integer not null default 0,
    unique_users_7d     integer not null default 0,
    unique_users_30d    integer not null default 0,

    -- Metadata
    first_viewed_at     timestamp with time zone,
    last_viewed_at      timestamp with time zone,
    stats_updated_at    timestamp with time zone default now()
);

comment on table public.document_view_stats is
'Pre-computed view stats per document.
User types:
  - authenticated_views: Real logged-in users
  - anonymous_views: Supabase Anonymous Auth users
  - guest_views: No auth (session-based only)';

create index if not exists idx_document_view_stats_views
    on public.document_view_stats (views_7d desc);
create index if not exists idx_document_view_stats_updated
    on public.document_view_stats (stats_updated_at);

comment on table public.document_view_stats is
'Pre-computed document view statistics. Updated every 5 minutes by pg_cron for fast dashboard queries.';


-- -----------------------------------------------------------------------------
-- 3. Daily View Summary (for trend charts)
-- -----------------------------------------------------------------------------
-- One row per document per day. Used for trend visualization.

create table if not exists public.document_views_daily (
    document_slug        text not null,
    view_date            date not null,
    views                integer not null default 0,
    unique_sessions      integer not null default 0,
    unique_users         integer not null default 0,
    total_duration_ms    bigint not null default 0,
    duration_views_count integer not null default 0,
    avg_duration_ms      integer not null default 0,
    bounce_count         integer not null default 0,

    primary key (document_slug, view_date)
);

create index if not exists idx_document_views_daily_date
    on public.document_views_daily (view_date desc);

create index if not exists idx_document_views_daily_date_cover
    on public.document_views_daily (view_date desc)
    include (document_slug, views, unique_users, total_duration_ms, duration_views_count, bounce_count);

comment on table public.document_views_daily is
'Daily aggregated view counts per document. Used for trend charts and rolling view totals in admin dashboard.';

create table if not exists internal.document_views_rollup_state (
    id                boolean primary key default true check (id),
    last_processed_at timestamp with time zone not null default now()
);

-- -----------------------------------------------------------------------------
-- 4. Create pgmq Queue for Document Views
-- -----------------------------------------------------------------------------

select from pgmq.create('document_views');

create index if not exists idx_q_document_views_view_id
    on pgmq.q_document_views ((message->>'view_id'));

-- Enable RLS on the queue table (for consistency with other queues)
alter table pgmq.q_document_views enable row level security;

-- Policy for service_role (Hocuspocus writes). pgmq schema persists across
-- `DROP SCHEMA public CASCADE`, so the policy survives — guard the create.
drop policy if exists "service_role_all" on pgmq.q_document_views;
create policy "service_role_all" on pgmq.q_document_views
  for all
  to service_role
  using (true)
  with check (true);

-- Note: pg_cron runs as postgres superuser, bypasses RLS automatically


-- -----------------------------------------------------------------------------
-- 5. Enqueue Document View (Fast - Called by Hocuspocus)
-- -----------------------------------------------------------------------------
-- Generates view_id upfront, enqueues to pgmq, returns immediately.
-- ~1ms latency, no contention even with 100+ concurrent views.

create or replace function public.enqueue_document_view(
    p_document_slug text,
    p_session_id text,
    p_user_id uuid default null,
    p_is_anonymous boolean default false,
    p_device_type text default 'desktop'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_view_id uuid := gen_random_uuid();
    v_device text;
begin
    -- Input validation
    if p_document_slug is null or length(trim(p_document_slug)) = 0 then
        return jsonb_build_object('success', false, 'error', 'document_slug required');
    end if;

    if p_session_id is null or length(trim(p_session_id)) < 10 then
        return jsonb_build_object('success', false, 'error', 'valid session_id required');
    end if;

    -- Validate device type
    v_device := lower(coalesce(p_device_type, 'desktop'));
    if v_device not in ('desktop', 'mobile', 'tablet') then
        v_device := 'desktop';
    end if;

    -- Enqueue view event (fast, ~1ms)
    perform pgmq.send('document_views', jsonb_build_object(
        'view_id', v_view_id,
        'document_slug', lower(trim(p_document_slug)),
        'session_id', trim(p_session_id),
        'user_id', p_user_id,
        'is_anonymous', coalesce(p_is_anonymous, false),
        'is_authenticated', p_user_id is not null and not coalesce(p_is_anonymous, false),
        'device_type', v_device,
        'viewed_at', now()
    ));

    -- Return view_id so Hocuspocus can update duration later
    return jsonb_build_object(
        'success', true,
        'view_id', v_view_id
    );

exception when others then
    raise warning 'enqueue_document_view error: %', sqlerrm;
    return jsonb_build_object('success', false, 'error', 'internal_error');
end;
$$;

comment on function public.enqueue_document_view(text, text, uuid, boolean, text) is
'Enqueues a document view for batch processing.
Fast (~1ms), no contention.
p_is_anonymous: true if user is using Supabase Anonymous Auth.
Returns view_id for duration updates.';

-- Server-side only: Hocuspocus enqueues views with the service_role key.
-- anon/authenticated are excluded so a browser/bot can't call this directly
-- and inflate view counts. Hardening sweep (29 §5) keeps them revoked.
revoke all on function public.enqueue_document_view(text, text, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.enqueue_document_view(text, text, uuid, boolean, text)
    to service_role;


-- -----------------------------------------------------------------------------
-- 6. Document Views Queue Worker (pg_cron - every 10 minutes)
-- -----------------------------------------------------------------------------
-- Processes queued views in batches, handles deduplication.

create or replace function public.process_document_views_queue()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    rec pgmq.message_record;
    v_processed integer := 0;
    v_duplicates integer := 0;
    v_errors integer := 0;
    max_loops integer := 10;
    loop_count integer := 0;
    batch_size integer := 100;
    row_count integer;
begin
    loop
        loop_count := loop_count + 1;
        row_count := 0;

        if loop_count > max_loops then
            exit;
        end if;

        -- Read batch from queue
        for rec in
            select * from pgmq.read(
                queue_name => 'document_views',
                vt => 30,
                qty => batch_size
            )
        loop
            row_count := row_count + 1;

            declare
                v_view_id uuid := (rec.message->>'view_id')::uuid;
                v_document_slug text := rec.message->>'document_slug';
                v_session_id text := rec.message->>'session_id';
                v_user_id uuid := (rec.message->>'user_id')::uuid;
                v_is_anonymous boolean := (rec.message->>'is_anonymous')::boolean;
                v_is_authenticated boolean := (rec.message->>'is_authenticated')::boolean;
                v_device_type text := rec.message->>'device_type';
                v_viewed_at timestamptz := (rec.message->>'viewed_at')::timestamptz;
                v_view_date date := (v_viewed_at at time zone 'UTC')::date;  -- Use UTC for consistency
            begin
                -- Check for duplicate (same session + document + day)
                if exists (
                    select 1 from public.document_views
                    where session_id = v_session_id
                      and document_slug = v_document_slug
                      and view_date = v_view_date
                    limit 1
                ) then
                    v_duplicates := v_duplicates + 1;
                else
                    -- duration_ms is set when the visit closed before this drain (#603).
                    insert into public.document_views (
                        id, document_slug, user_id, session_id, viewed_at, view_date,
                        is_anonymous, is_authenticated, device_type,
                        duration_ms, is_bounce
                    ) values (
                        v_view_id, v_document_slug, v_user_id, v_session_id, v_viewed_at, v_view_date,
                        v_is_anonymous, v_is_authenticated, v_device_type,
                        coalesce((rec.message->>'duration_ms')::integer, 0),
                        coalesce((rec.message->>'duration_ms')::integer < 3000, true)
                    );
                    v_processed := v_processed + 1;
                end if;

                -- Delete from queue
                perform pgmq.delete('document_views', rec.msg_id);

            exception when others then
                v_errors := v_errors + 1;
                -- Archive rather than delete: a dropped view is otherwise
                -- invisible. The payload stays queryable in
                -- pgmq.a_document_views (same pattern as push_notifications).
                raise warning 'document_views worker: archiving msg % (%: %)',
                    rec.msg_id, sqlstate, sqlerrm;
                perform pgmq.archive('document_views', rec.msg_id);
            end;
        end loop;

        -- Exit if queue is empty
        if row_count = 0 then
            exit;
        end if;
    end loop;

    return jsonb_build_object(
        'success', true,
        'processed', v_processed,
        'duplicates', v_duplicates,
        'errors', v_errors
    );
end;
$$;

comment on function public.process_document_views_queue() is
'Batch processes document views from pgmq queue.
Handles deduplication and inserts valid views.
Unprocessable messages are archived to pgmq.a_document_views, never dropped.
Run every 10 minutes via pg_cron.';


-- -----------------------------------------------------------------------------
-- 7. Update View Duration (By view_id)
-- -----------------------------------------------------------------------------
-- Called by Hocuspocus on disconnect with the view_id from enqueue response.

create or replace function public.update_view_duration(
    p_view_id uuid,
    p_duration_ms integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_queued boolean;
begin
    if p_view_id is null or p_duration_ms is null then
        return false;
    end if;

    -- Cap duration at 30 minutes
    p_duration_ms := least(greatest(p_duration_ms, 0), 1800000);

    -- Queue first, then the table (#603). If a drain holds this message,
    -- this update waits for it and then matches 0 rows. The table update
    -- below takes a new snapshot, so it sees the drained row.
    update pgmq.q_document_views
    set message = message || jsonb_build_object('duration_ms', p_duration_ms)
    where message->>'view_id' = p_view_id::text;
    v_queued := found;

    -- Update by view_id (works across partitions)
    update public.document_views
    set
        duration_ms = p_duration_ms,
        is_bounce = p_duration_ms < 3000
    where id = p_view_id
      and viewed_at > now() - interval '24 hours';

    return v_queued or found;
end;
$$;

comment on function public.update_view_duration(uuid, integer) is
'Updates duration for a view by view_id, in the queued message and in the table. Called by Hocuspocus on disconnect.';

revoke all on function public.update_view_duration(uuid, integer) from public, anon, authenticated;
grant execute on function public.update_view_duration(uuid, integer)
    to service_role;


-- -----------------------------------------------------------------------------
-- 8. Aggregate Stats Worker (pg_cron job)
-- -----------------------------------------------------------------------------
-- Batch processes raw views into pre-computed stats.
-- Runs every 5 minutes for near-real-time dashboard updates.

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

comment on function public.aggregate_document_view_stats() is
'Aggregates views into daily and per-document stats from a stored watermark and decays quiet rolling windows.';


-- -----------------------------------------------------------------------------
-- 9. Cleanup Old Data (pg_cron job)
-- -----------------------------------------------------------------------------
-- Drops old partitions and cleans up daily stats older than 1 year.

create or replace function public.cleanup_old_document_views()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_partition_name text;
    v_partitions_dropped integer := 0;
    v_daily_deleted integer := 0;
begin
    -- Drop partitions older than 6 months
    for v_partition_name in
        select c.relname
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname like 'document_views_%'
          and c.relkind = 'r'
          and c.relname < 'document_views_' || to_char(current_date - interval '6 months', 'YYYY_MM')
    loop
        execute format('drop table if exists public.%I', v_partition_name);
        v_partitions_dropped := v_partitions_dropped + 1;
    end loop;

    -- Delete daily stats older than 1 year
    delete from public.document_views_daily
    where view_date < current_date - interval '1 year';

    get diagnostics v_daily_deleted = row_count;

    return jsonb_build_object(
        'success', true,
        'partitions_dropped', v_partitions_dropped,
        'daily_records_deleted', v_daily_deleted
    );
end;
$$;

comment on function public.cleanup_old_document_views() is
'Cleans up old view data. Drops partitions older than 6 months, daily stats older than 1 year.';


-- -----------------------------------------------------------------------------
-- 10. Admin Query Functions (for Dashboard)
-- -----------------------------------------------------------------------------

-- Get overall view statistics (rolling views from daily rollup, exact visitors from partitions)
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

comment on function public.get_document_views_summary() is
'Returns overall document view statistics with accurate rolling windows and exact distinct visitor counts.';


-- Get top viewed documents (supports 7, 30, 90 days, or null for all-time)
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

comment on function public.get_top_viewed_documents(integer, integer) is
'Returns top viewed documents for 7/30/90 days (or null for all-time) with exact distinct visitors.';


-- Get view trend for a document or all documents (exact daily distinct visitors)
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

comment on function public.get_document_views_trend(text, integer) is
'Returns daily view counts and exact daily distinct visitors for trend charts.';

-- Batch read of per-document rolling view stats (replaces chunked PostgREST GET loops)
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

comment on function public.get_document_view_stats_batch(text[]) is
'Batch lookup of per-document rolling view stats by lower(documentId) array.';


-- Get views for specific document
create or replace function public.get_document_view_stats(p_document_slug text)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
    select coalesce(
        (
            select jsonb_build_object(
                'document_slug', document_slug,
                'total_views', total_views,
                'unique_visitors', unique_users,
                'views_7d', views_7d,
                'views_30d', views_30d,
                'avg_duration_ms', avg_duration_ms,
                'bounce_rate', bounce_rate,
                'first_viewed_at', first_viewed_at,
                'last_viewed_at', last_viewed_at
            )
            from public.document_view_stats
            where document_slug = lower(trim(p_document_slug))
        ),
        jsonb_build_object('document_slug', p_document_slug, 'total_views', 0)
    );
$$;

comment on function public.get_document_view_stats(text) is
'Returns view statistics for a specific document.';


-- -----------------------------------------------------------------------------
-- 11. RLS Policies
-- -----------------------------------------------------------------------------

alter table public.document_views enable row level security;
alter table public.document_view_stats enable row level security;
alter table public.document_views_daily enable row level security;

-- document_views: Only service role can read (admin queries use functions)
-- No direct table access needed

-- document_view_stats: Admins can read
create policy "Admins can read document_view_stats"
    on public.document_view_stats for select
    using ((select public.is_admin((select auth.uid()))));

-- document_views_daily: Admins can read
create policy "Admins can read document_views_daily"
    on public.document_views_daily for select
    using ((select public.is_admin((select auth.uid()))));


-- -----------------------------------------------------------------------------
-- 12. pg_cron Scheduling
-- -----------------------------------------------------------------------------

-- Process document views queue every minute so queue scans stay small and
-- new documents show views before aggregation runs.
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

-- Aggregate stats every 5 minutes
do $$
begin
    perform cron.schedule(
        'aggregate_document_view_stats',
        '*/5 * * * *',
        'select public.aggregate_document_view_stats();'
    );
exception when others then
    raise notice 'pg_cron not available for aggregate_document_view_stats';
end;
$$;

-- Create partitions monthly (1st of each month at 00:05)
do $$
begin
    perform cron.schedule(
        'create_document_views_partitions',
        '5 0 1 * *',
        'select public.create_document_views_partitions();'
    );
exception when others then
    raise notice 'pg_cron not available for create_document_views_partitions';
end;
$$;

-- Cleanup old data weekly (Sunday at 03:00)
do $$
begin
    perform cron.schedule(
        'cleanup_old_document_views',
        '0 3 * * 0',
        'select public.cleanup_old_document_views();'
    );
exception when others then
    raise notice 'pg_cron not available for cleanup_old_document_views';
end;
$$;


-- -----------------------------------------------------------------------------
-- 13. Grant Permissions for Admin Functions
-- -----------------------------------------------------------------------------

-- Only the service_role admin API calls these. Mirrors migration 20260609092031.
revoke execute on function public.get_document_views_summary() from public, anon, authenticated;
revoke execute on function public.get_top_viewed_documents(integer, integer) from public, anon, authenticated;
revoke execute on function public.get_document_views_trend(text, integer) from public, anon, authenticated;
revoke execute on function public.get_document_view_stats(text) from public, anon, authenticated;
revoke execute on function public.get_document_view_stats_batch(text[]) from public, anon, authenticated;
grant execute on function public.get_document_views_summary() to service_role;
grant execute on function public.get_top_viewed_documents(integer, integer) to service_role;
grant execute on function public.get_document_views_trend(text, integer) to service_role;
grant execute on function public.get_document_view_stats(text) to service_role;
grant execute on function public.get_document_view_stats_batch(text[]) to service_role;

-- pg_cron runs these as the owner. No browser path calls them.
revoke all on function public.create_document_views_partitions() from public, anon, authenticated;
revoke all on function public.process_document_views_queue() from public, anon, authenticated;
revoke all on function public.aggregate_document_view_stats() from public, anon, authenticated;
revoke all on function public.cleanup_old_document_views() from public, anon, authenticated;
grant execute on function public.create_document_views_partitions() to service_role;
grant execute on function public.process_document_views_queue() to service_role;
grant execute on function public.aggregate_document_view_stats() to service_role;
grant execute on function public.cleanup_old_document_views() to service_role;

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.create_document_views_partitions() SET search_path = public;
ALTER FUNCTION public.enqueue_document_view(p_document_slug text, p_session_id text, p_user_id uuid, p_is_anonymous boolean, p_device_type text) SET search_path = public;
ALTER FUNCTION public.process_document_views_queue() SET search_path = public;
ALTER FUNCTION public.update_view_duration(p_view_id uuid, p_duration_ms integer) SET search_path = public;
ALTER FUNCTION public.aggregate_document_view_stats() SET search_path = public;
ALTER FUNCTION public.cleanup_old_document_views() SET search_path = public;
ALTER FUNCTION public.get_document_views_summary() SET search_path = public;
ALTER FUNCTION public.get_top_viewed_documents(p_limit integer, p_days integer) SET search_path = public;
ALTER FUNCTION public.get_document_views_trend(p_document_slug text, p_days integer) SET search_path = public;
ALTER FUNCTION public.get_document_view_stats(p_document_slug text) SET search_path = public;

-- ============================================================
-- Document footprint purge (reaper GC after soft-delete retention)
-- ============================================================
-- Erases a soft-deleted document's cross-store footprint. Ordering is
-- load-bearing: capture channel ids and delete storage BEFORE the workspace
-- cascade removes the channels those media paths are keyed by.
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
    -- storage.protect_delete blocks raw DELETEs unless this GUC is set (the same
    -- flag the Storage API uses); scope it to this transaction.
    perform set_config('storage.allow_delete_query', 'true', true);

    -- Capture channel ids before the cascade drops them; media object paths are
    -- '<uploaderId>/<channelId>/<file>', so segment 2 is the channel id.
    select array_agg(id) into v_channel_ids
    from public.channels
    where workspace_id = p_document_id;

    delete from storage.objects
    where bucket_id = 'media'
      and split_part(name, '/', 2) = any(v_channel_ids);

    -- View rows are keyed by lower(documentId): enqueue_document_view stores
    -- lower(trim(<WS room name>)) and the room name IS the documentId, so a
    -- slug-only match deletes nothing. p_slug stays as belt-and-braces.
    delete from public.document_views
    where document_slug in (lower(p_document_id), lower(p_slug));
    delete from public.document_view_stats
    where document_slug in (lower(p_document_id), lower(p_slug));
    delete from public.document_views_daily
    where document_slug in (lower(p_document_id), lower(p_slug));

    -- The access mirror, grant, and chat-ban rows store the documentId verbatim, so match without lower() (#396, #826, #832).
    delete from public.document_chat_bans where document_id = p_document_id;
    delete from public.document_access_grants where document_id = p_document_id;
    delete from public.document_access where document_id = p_document_id;

    -- Cascades every chat table (channels, messages, members, bookmarks, …).
    delete from public.workspaces where id = p_document_id;
end;
$$;

comment on function public.purge_document_footprint(varchar, text) is
'Service-role GC for a soft-deleted document: storage objects first, analytics and Private mirror rows, workspace cascade last.';

revoke all on function public.purge_document_footprint(varchar, text) from public, anon, authenticated;
grant execute on function public.purge_document_footprint(varchar, text) to service_role;
