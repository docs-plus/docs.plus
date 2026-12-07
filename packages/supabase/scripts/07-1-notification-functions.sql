/*
 * Notification Functions
 * This file contains functions related to notification management:
 * - Retrieving workspace-specific notifications
 * - Filtering by read/unread status
 * - Pagination support for notification listings
 */

/**
 * Function: get_workspace_notifications
 * Description: Retrieves notifications for the authenticated caller, optionally filtered by workspace.
 * Parameters:
 *   - p_user_id: Optional legacy caller id (ignored when null; returns 0 rows if non-null and != auth.uid())
 *   - p_workspace_id: Optional workspace/document ID filter (NULL returns across all accessible workspaces)
 *   - p_limit: Maximum number of notifications to return (default: 10)
 *   - p_offset: Number of notifications to skip for pagination (default: 0)
 *   - p_is_read: Whether to return read (true) or unread (false) notifications (default: true)
 * Returns: A set of JSON objects containing notification data with workspace/heading context and sender info
 */
drop function if exists public.get_workspace_notifications(uuid, varchar, int, int, boolean);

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

  -- Preserve prior RLS contract: passing another user's id returns 0 rows.
  if p_user_id is not null and p_user_id <> v_uid then
    return;
  end if;

  -- Return filtered notifications based on workspace, read status, and inline access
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

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.get_workspace_notifications(p_user_id uuid, p_workspace_id character varying, p_limit integer, p_offset integer, p_is_read boolean) SET search_path = public;

-- Signed-in only (#755): close public and anon.
revoke execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) from public, anon;
grant execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) to authenticated;
