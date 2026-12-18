-- Purpose: Fix admin user list outer sort order and LIKE wildcard escaping in
-- public.list_admin_users(), and add 'all_anonymous' filtering to
-- public.list_ghost_accounts() so 30/60-day anonymous session previews include
-- 90d+ sessions (#894).
-- Affected objects:
--   - public.list_admin_users(text, text, text, text, text, text, integer, integer)
--   - public.list_ghost_accounts(integer, text, boolean, integer, integer)
-- Safety: Idempotent (safe to re-apply). Preserves security definer, search_path,
-- stable volatility, and explicit service_role-only revoke/grant clauses.
-- Paired with scripts/22-user-retention.sql and scripts/28-ghost-accounts-audit.sql.

begin;

set local lock_timeout = '5s';

-- 1. Paginated Admin User Directory: deterministic outer ORDER BY, LIKE escaping, lower-bound bounce check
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

revoke all on function public.list_admin_users(text, text, text, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_admin_users(text, text, text, text, text, text, integer, integer) to service_role;

-- 2. Ghost Accounts Audit: support 'all_anonymous' filter covering both anonymous_session and stale_anonymous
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

revoke all on function public.list_ghost_accounts(integer, text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.list_ghost_accounts(integer, text, boolean, integer, integer) to service_role;

commit;
