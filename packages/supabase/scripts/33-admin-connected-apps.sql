-- ============================================================================
-- 33 — Admin connected apps RPC (#573)
-- ============================================================================
-- Service role only: the admin route checks the admin. Under service_role
-- auth.uid() is null, so an is_admin(auth.uid()) gate would return zero rows.
-- One jsonb value, so the PostgREST max_rows cap (1000) cannot cut the map.
-- deleted_at: GoTrue soft-deletes a client and leaves its consents live.

create or replace function public.admin_get_user_connected_apps()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if to_regclass('auth.oauth_consents') is null
     or to_regclass('auth.oauth_clients') is null then
    return null;
  end if;
  return (
    select coalesce(jsonb_object_agg(per_user.user_id, per_user.apps), '{}'::jsonb)
    from (
      select oc.user_id,
             jsonb_agg(jsonb_build_object(
               'name', cl.client_name,
               'redirectUris', cl.redirect_uris
             ) order by oc.granted_at desc) as apps
      from auth.oauth_consents as oc
      join auth.oauth_clients as cl on cl.id = oc.client_id
      where oc.revoked_at is null
        and cl.deleted_at is null
      group by oc.user_id
    ) as per_user
  );
end;
$$;

revoke execute on function public.admin_get_user_connected_apps() from public, anon, authenticated;
grant execute on function public.admin_get_user_connected_apps() to service_role;

comment on function public.admin_get_user_connected_apps() is
  'Admin Users page: live OAuth grants per user. service_role only.';
