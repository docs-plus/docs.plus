-- =============================================================================
-- Ghost Accounts Audit — Service-Role SQL RPCs
-- =============================================================================
-- Queries auth.users directly in SQL (replacing 50-page GoTrue HTTP loops).
-- All functions are SECURITY DEFINER and restricted to service_role only.
-- =============================================================================

drop function if exists public.get_inactive_users(integer);

-- 1. Get FK dependency impact before deleting a user
create or replace function public.get_user_deletion_impact(p_user_id uuid)
returns table (
  message_count bigint,
  channel_memberships bigint,
  push_subscriptions bigint,
  email_queue_items bigint,
  notifications_received bigint,
  has_blocking_messages boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select
    (select count(*) from public.messages where user_id = p_user_id) as message_count,
    (select count(*) from public.channel_members where member_id = p_user_id) as channel_memberships,
    (select count(*) from public.push_subscriptions where user_id = p_user_id) as push_subscriptions,
    (select count(*) from public.email_queue where user_id = p_user_id) as email_queue_items,
    (select count(*) from public.notifications where receiver_user_id = p_user_id) as notifications_received,
    exists(select 1 from public.messages where user_id = p_user_id) as has_blocking_messages;
$$;

comment on function public.get_user_deletion_impact(uuid) is
'Returns FK dependency counts for a user. has_blocking_messages=true means hard-delete will fail (messages.user_id NO ACTION).';

-- 2. Ghost accounts summary (public schema single-pass)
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

comment on function public.get_ghost_summary_public() is
'Returns single-pass summary counts from public.users: total, never active, soft-deleted, and active.';

-- 3. Unified ghost account classification & pagination directly over auth.users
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
        -- Check stale_unconfirmed (> 30d) BEFORE unconfirmed_magic_link so >30d rows are never shadowed.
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
      and (
        p_ghost_type is null
        or trim(p_ghost_type) = ''
        or (p_ghost_type = 'all_anonymous' and is_anon)
        or ghost_type = p_ghost_type
      )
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

comment on function public.list_ghost_accounts(integer, text, boolean, integer, integer) is
'Server-side paginated ghost account list directly over auth.users (replaces 50-page GoTrue HTTP scans).';

-- 4. Ghost accounts summary directly over auth.users + public.users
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

comment on function public.get_ghost_accounts_summary(integer) is
'Single-pass ghost account and anonymous session summary over auth.users and public.users.';

-- 5. Stale anonymous session IDs for batch cleanup (unified >= 90d & provider check)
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

comment on function public.list_stale_anonymous_user_ids(integer, integer) is
'Returns oldest stale anonymous user IDs matching min_age_days along with total matching count.';

-- Service role only
revoke all on function public.get_user_deletion_impact(uuid) from public, anon, authenticated;
grant execute on function public.get_user_deletion_impact(uuid) to service_role;

revoke all on function public.get_ghost_summary_public() from public, anon, authenticated;
grant execute on function public.get_ghost_summary_public() to service_role;

revoke all on function public.list_ghost_accounts(integer, text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.list_ghost_accounts(integer, text, boolean, integer, integer) to service_role;

revoke all on function public.get_ghost_accounts_summary(integer) from public, anon, authenticated;
grant execute on function public.get_ghost_accounts_summary(integer) to service_role;

revoke all on function public.list_stale_anonymous_user_ids(integer, integer) from public, anon, authenticated;
grant execute on function public.list_stale_anonymous_user_ids(integer, integer) to service_role;
