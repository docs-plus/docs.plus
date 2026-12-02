-- =============================================================================
-- Failed Notifications Audit & Delivery Health — Admin Functions
-- =============================================================================
-- Service-role RPCs for auditing push and email delivery failures.
-- Unified push error and platform helpers live in internal.* so summary and
-- detail queries never disagree.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Shared Push Error & Platform Classification Helpers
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
    else 'web'
  end;
$$;

revoke all on function internal.classify_push_platform(text, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1. Push Failure Summary (unified category + platform, includes 404/410 & transient)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 2. Email Failure Summary (from email_queue + email_bounces)
-- -----------------------------------------------------------------------------
create or replace function public.get_email_failure_summary()
returns table (
  source text,
  error_category text,
  failure_count bigint,
  affected_users bigint,
  last_failure_at timestamptz
)
language sql
security definer
stable
set search_path = public
as $$
  select
    'queue' as source,
    case
      when eq.error_message ilike '%bounce%hard%' or eq.error_message ilike '%invalid%email%' then 'HARD_BOUNCE'
      when eq.error_message ilike '%bounce%soft%' or eq.error_message ilike '%mailbox%full%' then 'SOFT_BOUNCE'
      when eq.error_message ilike '%spam%' or eq.error_message ilike '%complaint%' then 'SPAM_COMPLAINT'
      when eq.error_message ilike '%rate%' or eq.error_message ilike '%limit%' then 'RATE_LIMITED'
      when eq.error_message ilike '%timeout%' or eq.error_message ilike '%timed out%' then 'TIMEOUT'
      when eq.error_message ilike '%operator failure%' or eq.error_message ilike '%eauth%' or eq.error_message ilike '%not configured%' then 'OPERATOR'
      when eq.error_message ilike '%permanent failure%' then 'PERMANENT_FAILURE'
      when eq.error_message ilike '%transient failure%' or eq.error_message ilike '%stalled%' then 'TRANSIENT'
      else 'OTHER'
    end as error_category,
    count(*) as failure_count,
    count(distinct eq.user_id) as affected_users,
    max(eq.created_at) as last_failure_at
  from public.email_queue eq
  where eq.status = 'failed'
  group by 1, 2

  union all

  select
    'bounce' as source,
    upper(eb.bounce_type) as error_category,
    count(*) as failure_count,
    count(distinct u.id) as affected_users,
    max(eb.created_at) as last_failure_at
  from public.email_bounces eb
  left join public.users u on lower(u.email) = lower(eb.email)
  group by 1, 2

  order by failure_count desc;
$$;

-- -----------------------------------------------------------------------------
-- 3. Detailed Failed Push Subscriptions (includes 404/410 & transient last_error rows)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 4. Email Bounces List (admin-only)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 5. Combined Notification Health (3 single-pass CTEs instead of 19 table scans)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 5b. Push Subscription Summary (replaces unbounded raw table download)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 6. Bulk Disable Active Failed Push Subscriptions
-- -----------------------------------------------------------------------------
create or replace function public.disable_failed_subscriptions(
  p_min_failures integer default 5,
  p_error_pattern text default '%',
  p_subscription_ids uuid[] default null
)
returns table (
  disabled_count integer,
  subscription_ids uuid[]
)
language sql
security definer
set search_path = public
as $$
  with updated as (
    update public.push_subscriptions
    set is_active = false, updated_at = now()
    where is_active = true
      and case
        when p_subscription_ids is not null and array_length(p_subscription_ids, 1) > 0 then
          id = any(p_subscription_ids)
        else
          failed_count >= p_min_failures
          and (p_error_pattern = '%' or last_error ilike p_error_pattern)
      end
    returning id
  )
  select
    count(*)::integer as disabled_count,
    coalesce(array_agg(id), array[]::uuid[]) as subscription_ids
  from updated;
$$;

-- -----------------------------------------------------------------------------
-- 6b. Delete Auto-Deactivated Inactive Push Subscriptions
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 7. Security: lock audit functions to service_role only
-- -----------------------------------------------------------------------------
revoke all on function public.get_push_failure_summary() from public, anon, authenticated;
grant execute on function public.get_push_failure_summary() to service_role;

revoke all on function public.get_email_failure_summary() from public, anon, authenticated;
grant execute on function public.get_email_failure_summary() to service_role;

revoke all on function public.get_failed_push_subscriptions(integer, integer) from public, anon, authenticated;
grant execute on function public.get_failed_push_subscriptions(integer, integer) to service_role;

revoke all on function public.get_email_bounces(text, integer, integer) from public, anon, authenticated;
grant execute on function public.get_email_bounces(text, integer, integer) to service_role;

revoke all on function public.get_notification_health() from public, anon, authenticated;
grant execute on function public.get_notification_health() to service_role;

revoke all on function public.get_push_subscription_summary() from public, anon, authenticated;
grant execute on function public.get_push_subscription_summary() to service_role;

revoke all on function public.disable_failed_subscriptions(integer, text, uuid[]) from public, anon, authenticated;
grant execute on function public.disable_failed_subscriptions(integer, text, uuid[]) to service_role;

revoke all on function public.delete_inactive_push_subscriptions(uuid[]) from public, anon, authenticated;
grant execute on function public.delete_inactive_push_subscriptions(uuid[]) to service_role;
