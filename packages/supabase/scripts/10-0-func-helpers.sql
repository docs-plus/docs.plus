/*
 * Helper Functions
 * This file contains utility functions used throughout the application.
 */

/**
 * Function: truncate_content
 * Description: Truncates text content to a specified maximum length, adding ellipsis if needed.
 * Parameters:
 *   - input_content: The text content to truncate
 *   - max_length: Maximum length of the output text (optional, defaults to 80)
 * Returns: Truncated text with ellipsis appended if truncation occurred
 * Usage: Used for generating preview text throughout the application
 */
create or replace function truncate_content(
    input_content text,
    max_length int default null
) returns text as $$
declare
    -- Define a constant for the default max length
    default_max_length constant int := 80;
begin
    -- Use the provided max_length or the default if not provided
    if max_length is null then
        max_length := default_max_length;
    end if;

    return case
        when length(input_content) > max_length then left(input_content, max_length - 3) || '...'
        else input_content
    end;
end;
$$ language plpgsql;

comment on function truncate_content(text, int) is
'Utility function to truncate text content to a specified length with ellipsis, used for preview text generation.';

/**
 * Preview label for a message row — prefers text, then attachment metadata.
 */
create or replace function public.message_content_preview(
    p_content text,
    p_medias jsonb,
    p_type public.message_type default 'text'
) returns text
language plpgsql
set search_path = public
as $$
declare
    media_count int;
    first_name text;
    first_type text;
begin
    if coalesce(trim(p_content), '') <> '' then
        return truncate_content(p_content);
    end if;

    if p_medias is null or jsonb_typeof(p_medias) <> 'array' then
        return truncate_content('');
    end if;

    media_count := jsonb_array_length(p_medias);
    if media_count = 0 then
        return truncate_content('');
    end if;

    first_name := p_medias->0->>'name';
    first_type := coalesce(p_medias->0->>'type', p_type::text);

    if media_count > 1 then
        return truncate_content(media_count || ' attachments');
    end if;

    if first_type = 'file' and coalesce(first_name, '') <> '' then
        return truncate_content(first_name);
    end if;

    return truncate_content(case
        when first_type = 'image' then 'Photo'
        when first_type = 'video' then 'Video'
        when first_type = 'audio' and coalesce(first_name, '') like 'voice-%' then 'Voice message'
        when first_type = 'audio' then 'Audio'
        when first_type = 'file' then 'File'
        else 'Attachment'
    end);
end;
$$;

comment on function message_content_preview(text, jsonb, public.message_type) is
'Generates sidebar/reply/notification preview text from message content or attachment metadata.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.truncate_content(input_content text, max_length integer) SET search_path = public;
ALTER FUNCTION public.message_content_preview(text, jsonb, public.message_type) SET search_path = public;

-- =====================================================================
-- internal policy primitives (RLS)
-- =====================================================================
-- Defined here so later 10-x RPC scripts can call them; 13-RLS.sql owns grants.
-- A nested SECURITY DEFINER call pays a SET search_path switch per row, which
-- doubled chat read time. So the three primitives copy the can_open_document
-- predicate inline. Keep all four copies identical.

CREATE SCHEMA IF NOT EXISTS internal;

-- An Invite-only document opens only for its owner or active grantees (#396, #826);
-- a trashed (is_deleted) document opens for nobody (#856). No row means open and live.
-- An ownerless Invite-only row without grants opens for nobody, and a null user never owns or holds a grant.
CREATE OR REPLACE FUNCTION internal.can_open_document(p_document_id varchar, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.document_access da
    WHERE da.document_id = p_document_id
      AND (
        da.is_deleted
        OR (
          da.is_private
          AND coalesce(da.owner_id = p_user_id, false) = false
          AND NOT EXISTS (
            SELECT 1 FROM public.document_access_grants g
            WHERE g.document_id = da.document_id
              AND g.user_id = p_user_id
              AND (g.expires_at IS NULL OR g.expires_at > now())
          )
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.can_open_document(varchar, uuid) IS
'False when the document is soft-deleted or is Invite only and the user is neither its owner nor an active grantee. Reads public.document_access and public.document_access_grants.';

CREATE OR REPLACE FUNCTION internal.is_workspace_member(p_workspace_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE workspace_id = p_workspace_id
      AND member_id    = auth.uid()
      AND left_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.document_access da
    WHERE da.document_id = p_workspace_id
      AND (
        da.is_deleted
        OR (
          da.is_private
          AND coalesce(da.owner_id = auth.uid(), false) = false
          AND NOT EXISTS (
            SELECT 1 FROM public.document_access_grants g
            WHERE g.document_id = da.document_id
              AND g.user_id = auth.uid()
              AND (g.expires_at IS NULL OR g.expires_at > now())
          )
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.is_workspace_member(varchar) IS
'Active workspace membership predicate for RLS policies. False on a trashed document or an Invite-only document where the caller is neither owner nor active grantee.';

CREATE OR REPLACE FUNCTION internal.is_channel_member(p_channel_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.channel_members cm
    JOIN public.channels c ON c.id = cm.channel_id
    WHERE cm.channel_id = p_channel_id
      AND cm.member_id  = auth.uid()
      AND cm.left_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.document_access da
        WHERE da.document_id = c.workspace_id
          AND (
            da.is_deleted
            OR (
              da.is_private
              AND coalesce(da.owner_id = auth.uid(), false) = false
              AND NOT EXISTS (
                SELECT 1 FROM public.document_access_grants g
                WHERE g.document_id = da.document_id
                  AND g.user_id = auth.uid()
                  AND (g.expires_at IS NULL OR g.expires_at > now())
              )
            )
          )
      )
  );
$$;

COMMENT ON FUNCTION internal.is_channel_member(varchar) IS
'Active channel membership predicate for RLS policies. False on a trashed document or an Invite-only document where the caller is neither owner nor active grantee.';

CREATE OR REPLACE FUNCTION internal.can_read_channel(p_channel_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.channels c
    WHERE c.id = p_channel_id
      AND NOT EXISTS (
        SELECT 1 FROM public.document_access da
        WHERE da.document_id = c.workspace_id
          AND (
            da.is_deleted
            OR (
              da.is_private
              AND coalesce(da.owner_id = auth.uid(), false) = false
              AND NOT EXISTS (
                SELECT 1 FROM public.document_access_grants g
                WHERE g.document_id = da.document_id
                  AND g.user_id = auth.uid()
                  AND (g.expires_at IS NULL OR g.expires_at > now())
              )
            )
          )
      )
      AND (
        c.type = 'PUBLIC'
        OR EXISTS (
          SELECT 1 FROM public.channel_members cm
          WHERE cm.channel_id = c.id
            AND cm.member_id  = auth.uid()
            AND cm.left_at IS NULL
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.can_read_channel(varchar) IS
'PUBLIC bypass + active channel membership; read-eligibility predicate. False on a trashed document or an Invite-only document where the caller is neither owner nor active grantee.';

-- Four-tier chat write gates (#826). Keep all three copies of the write-gate predicate identical.
CREATE OR REPLACE FUNCTION internal.can_post_in_document(p_document_id varchar, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_document_id IS NOT NULL
    AND p_user_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.document_access da
      WHERE da.document_id = p_document_id
        AND (
          da.is_deleted
          OR (
            da.general_access NOT IN ('edit', 'comment')
            AND coalesce(da.owner_id = p_user_id, false) = false
            AND NOT EXISTS (
              SELECT 1 FROM public.document_access_grants g
              WHERE g.document_id = da.document_id
                AND g.user_id = p_user_id
                AND g.can_post = true
                AND (g.expires_at IS NULL OR g.expires_at > now())
            )
          )
        )
    );
$$;

COMMENT ON FUNCTION internal.can_post_in_document(varchar, uuid) IS
'True when the caller is non-null, the document is not soft-deleted, and the caller may post via general_access (edit/comment), ownership, or an active document_access_grants row with can_post = true.';

CREATE OR REPLACE FUNCTION internal.can_post_in_channel(p_channel_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = p_channel_id
        AND NOT EXISTS (
          SELECT 1 FROM public.document_access da
          WHERE da.document_id = c.workspace_id
            AND (
              da.is_deleted
              OR (
                da.general_access NOT IN ('edit', 'comment')
                AND coalesce(da.owner_id = auth.uid(), false) = false
                AND NOT EXISTS (
                  SELECT 1 FROM public.document_access_grants g
                  WHERE g.document_id = da.document_id
                    AND g.user_id = auth.uid()
                    AND g.can_post = true
                    AND (g.expires_at IS NULL OR g.expires_at > now())
                )
              )
            )
        )
        AND (
          c.type = 'PUBLIC'
          OR EXISTS (
            SELECT 1 FROM public.channel_members cm
            WHERE cm.channel_id = c.id
              AND cm.member_id  = auth.uid()
              AND cm.left_at IS NULL
          )
        )
    );
$$;

COMMENT ON FUNCTION internal.can_post_in_channel(varchar) IS
'Single-hop channel post-eligibility predicate: authenticated caller, readable PUBLIC or active member channel, not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

CREATE OR REPLACE FUNCTION internal.can_post_as_channel_member(p_channel_id varchar)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.channel_members cm
      JOIN public.channels c ON c.id = cm.channel_id
      WHERE cm.channel_id = p_channel_id
        AND cm.member_id  = auth.uid()
        AND cm.left_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.document_access da
          WHERE da.document_id = c.workspace_id
            AND (
              da.is_deleted
              OR (
                da.general_access NOT IN ('edit', 'comment')
                AND coalesce(da.owner_id = auth.uid(), false) = false
                AND NOT EXISTS (
                  SELECT 1 FROM public.document_access_grants g
                  WHERE g.document_id = da.document_id
                    AND g.user_id = auth.uid()
                    AND g.can_post = true
                    AND (g.expires_at IS NULL OR g.expires_at > now())
                )
              )
            )
        )
    );
$$;

COMMENT ON FUNCTION internal.can_post_as_channel_member(varchar) IS
'Single-hop active channel member + post-eligibility predicate (for chat media uploads): authenticated active channel member (left_at IS NULL), not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

-- =====================================================================
-- Shared non-hot-path notification access seams
-- =====================================================================
-- Defined after 08-channel_members.sql so SQL-language bodies and views
-- resolve public.channels, public.channel_members, public.document_access,
-- and public.document_access_grants cleanly on a fresh-volume seed.

-- Shared channel/document access gate for definer email-queue workers and the
-- BEFORE INSERT notification trigger. Keeps SECURITY INVOKER so it adds no
-- extra definer boundary; delegates document checks to internal.can_open_document.
CREATE OR REPLACE FUNCTION internal.can_access_notification_target(
  p_user_id uuid,
  p_channel_id varchar,
  p_workspace_id varchar DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_channel_id IS NULL THEN
      p_workspace_id IS NULL
      OR internal.can_open_document(p_workspace_id, p_user_id)
    ELSE
      EXISTS (
        SELECT 1
          FROM public.channels c
         WHERE c.id = p_channel_id
           AND (
             c.workspace_id IS NULL
             OR internal.can_open_document(c.workspace_id, p_user_id)
           )
           AND (
             p_workspace_id IS NULL
             OR p_workspace_id = c.workspace_id
             OR internal.can_open_document(p_workspace_id, p_user_id)
           )
           AND (
             c.type = 'PUBLIC'
             OR EXISTS (
               SELECT 1
                 FROM public.channel_members cm
                WHERE cm.channel_id = c.id
                  AND cm.member_id = p_user_id
                  AND cm.left_at IS NULL
             )
           )
      )
  END;
$$;

COMMENT ON FUNCTION internal.can_access_notification_target(uuid, varchar, varchar) IS
'Shared notification target access check for definer email-queue workers and skip_unopenable_notification. Allows account-wide rows (null channel and workspace); otherwise requires openable document(s) and PUBLIC or active channel membership.';

REVOKE ALL ON FUNCTION internal.can_access_notification_target(uuid, varchar, varchar) FROM PUBLIC, anon, authenticated;

-- Shared security_invoker view for SECURITY DEFINER notification RPCs.
-- Postgres inlines this view into outer joins/EXISTS probes without
-- materializing public.channels; fails closed when auth.uid() IS NULL.
CREATE OR REPLACE VIEW internal.accessible_channels
WITH (security_invoker = true) AS
SELECT
  c.id AS channel_id,
  c.workspace_id,
  c.heading_id
FROM public.channels AS c
LEFT JOIN public.document_access AS da
  ON da.document_id = c.workspace_id
WHERE (SELECT auth.uid()) IS NOT NULL
  AND (
    da.document_id IS NULL
    OR (
      NOT da.is_deleted
      AND (
        NOT da.is_private
        OR coalesce(da.owner_id = (SELECT auth.uid()), false)
        OR EXISTS (
          SELECT 1
          FROM public.document_access_grants AS dag
          WHERE dag.document_id = da.document_id
            AND dag.user_id = (SELECT auth.uid())
            AND (dag.expires_at IS NULL OR dag.expires_at > now())
        )
      )
    )
  )
  AND (
    c.type = 'PUBLIC'
    OR EXISTS (
      SELECT 1
      FROM public.channel_members AS cm
      WHERE cm.channel_id = c.id
        AND cm.member_id = (SELECT auth.uid())
        AND cm.left_at IS NULL
    )
  );

COMMENT ON VIEW internal.accessible_channels IS
'Channels readable by the authenticated caller (security_invoker). Used by SECURITY DEFINER notification RPCs so document_access, document_access_grants, and channel visibility live in one inlined SQL seam.';

REVOKE ALL ON internal.accessible_channels FROM PUBLIC, anon, authenticated;
