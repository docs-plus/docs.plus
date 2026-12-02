/*
 * User Management Functions
 * This file contains functions and triggers related to user account management.
 */

-- Create internal schema for private helper functions
CREATE SCHEMA IF NOT EXISTS internal;
GRANT USAGE ON SCHEMA internal TO authenticated, service_role;

/**
 * Function: handle_new_user
 * Description: Creates a new user record in public.users when a new auth user is registered.
 * Trigger: Executes after INSERT on auth.users, and after the UPDATE that turns an
 *          anonymous user into a permanent one (see on_auth_user_converted below)
 * Action: Generates a username based on name or email, sanitizes and deduplicates it,
 *         and creates the public user profile with data from auth metadata.
 * Returns: The NEW record (trigger standard)
 */

-- Create function with explicit ownership
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  raw_username TEXT;
  sanitized_username TEXT;
  final_username TEXT;
  name_suffix INT := 0;
  user_full_name TEXT;
  user_avatar_url TEXT;
BEGIN
  -- Skip profile creation for anonymous users entirely.
  -- Anonymous users (created by Supabase Anonymous Auth for document view tracking)
  -- don't need public.users entries — they have no email, no profile.
  -- The webapp's useOnAuthStateChange also skips getUserProfile for anonymous users.
  IF new.is_anonymous = true THEN
    RETURN new;
  END IF;

  -- Extract full_name from metadata (Google uses 'name', others might use 'full_name')
  user_full_name := COALESCE(
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'name',
    NULL
  );

  -- Extract avatar_url from metadata
  user_avatar_url := COALESCE(
    new.raw_user_meta_data->>'avatar_url',
    new.raw_user_meta_data->>'picture',
    NULL
  );

  -- Extract initial username from meta-data or email
  -- Note: trim() is not in pg_catalog, so we use btrim() or unqualified trim()
  IF user_full_name IS NOT NULL THEN
    raw_username := pg_catalog.lower(pg_catalog.btrim(user_full_name));
  ELSIF new.email IS NOT NULL THEN
    raw_username := pg_catalog.lower(pg_catalog.split_part(new.email, '@', 1));
  ELSE
    -- Fallback: generate username from UUID if no email/name
    raw_username := 'user_' || pg_catalog.replace(pg_catalog.substr(new.id::text, 1, 8), '-', '');
  END IF;

  -- Sanitize username: replace invalid chars with underscores
  sanitized_username := pg_catalog.regexp_replace(raw_username, '[^a-z0-9_-]', '_', 'g');

  -- Prefix usernames that do not start with a letter
  IF sanitized_username !~ '^[a-z]' THEN
    sanitized_username := 'user_' || sanitized_username;
  END IF;

  -- Apply length constraints (max 30 chars)
  sanitized_username := pg_catalog.left(sanitized_username, 30);

  -- Pad usernames shorter than 3 chars
  IF pg_catalog.char_length(sanitized_username) < 3 THEN
    sanitized_username := sanitized_username || '_usr';
  END IF;

  -- Deduplicate username against existing rows
  final_username := sanitized_username;
  WHILE EXISTS (SELECT 1 FROM public.users WHERE public.users.username = final_username) LOOP
    name_suffix := name_suffix + 1;
    final_username := pg_catalog.left(sanitized_username || '_' || name_suffix::TEXT, 30);
  END LOOP;

  -- Require non-NULL email (enforced by public.users constraint)
  IF new.email IS NULL THEN
    RAISE EXCEPTION 'Email is required for user creation';
  END IF;

  -- The conversion trigger re-enters this function for an id that may already
  -- have a profile; a raise here would abort GoTrue's transaction and break sign-up.
  -- Brand-new accounts receive R1 + R9 defaults (#863); legacy '{}' accounts remain
  -- opted out because internal.is_email_enabled() keeps its false fallback.
  INSERT INTO public.users (id, full_name, avatar_url, email, username, notification_preferences)
  VALUES (
    new.id,
    user_full_name,
    user_avatar_url,
    new.email,
    final_username,
    '{"email_enabled":true,"email_frequency":"immediate","email_mentions":true,"email_replies":true,"email_content_changes":true,"push_reactions":false}'::jsonb
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN new;
END;
$$;


-- Trigger: on_auth_user_created
-- Description: Executes handle_new_user function after a new user is created in auth.users table.
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE PROCEDURE public.handle_new_user();

-- Trigger: on_auth_user_converted
-- Description: Creates the profile an anonymous user never got once they become permanent.
-- auth.users.id survives the conversion, so this back-fills every row already attributed to
-- that id. GoTrue clears is_anonymous in its own statement, before the address lands, so the
-- address side of the guard is what completes most conversions.
DROP TRIGGER IF EXISTS on_auth_user_converted ON auth.users;
CREATE TRIGGER on_auth_user_converted
AFTER UPDATE OF is_anonymous, email ON auth.users
FOR EACH ROW
WHEN (
  new.is_anonymous = false
  AND new.email IS NOT NULL
  AND (old.is_anonymous = true OR old.email IS NULL)
)
EXECUTE PROCEDURE public.handle_new_user();

----------------------------------------------------
----------------------------------------------------

CREATE OR REPLACE FUNCTION public.update_user_online_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    -- Only an ONLINE write is activity. A sweep or tab-hide OFFLINE write keeps the last heartbeat.
    -- now() is timestamptz, which matches online_at whatever the session TimeZone.
    IF NEW.status = 'ONLINE' THEN
        NEW.online_at := now();
    END IF;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.update_user_online_at() IS 'Stamps online_at on every ONLINE write, so online_at is the last heartbeat that is_user_online and last-seen read.';

CREATE TRIGGER trigger_update_user_online_at
BEFORE UPDATE OF status ON public.users
FOR EACH ROW
EXECUTE FUNCTION public.update_user_online_at();

COMMENT ON TRIGGER trigger_update_user_online_at ON public.users IS 'Stamps online_at on every ONLINE write; OFFLINE writes keep the last heartbeat.';

----------------------------------------------------
----------------------------------------------------

/**
 * Function: is_user_online
 * The one Postgres rule for "online": status ONLINE and online_at within 2 minutes.
 * Callers: create_regular_message_notifications (bell) and enqueue_push_notification (push).
 * 07-4-push-notifications-pgmq.sql keeps a copy that this later body replaces. Edit both.
 */
CREATE OR REPLACE FUNCTION internal.is_user_online(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.users
        WHERE id = p_user_id
          AND status = 'ONLINE'
          AND online_at > now() - interval '2 minutes'
    );
$$;

COMMENT ON FUNCTION internal.is_user_online(uuid) IS
'Checks if user is actively online. Returns true if status is ONLINE and online_at is within last 2 minutes.';

-- Only definer code and the service role call it (#469).
REVOKE ALL ON FUNCTION internal.is_user_online(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.is_user_online(uuid) TO service_role;

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.update_user_online_at() SET search_path = public;
ALTER FUNCTION internal.is_user_online(p_user_id uuid) SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.update_user_online_at() SECURITY DEFINER;

----------------------------------------------------
----------------------------------------------------

/**
 * Function: update_profile
 * Saves the owner's profile. Merges only the top-level profile_data keys it is given,
 * so saving the bio never replaces links another device just wrote. An omitted
 * name or username keeps its column. Invoker rights: the column grants and users_self_update still apply.
 */
CREATE OR REPLACE FUNCTION public.update_profile(
    p_username text DEFAULT NULL,
    p_full_name text DEFAULT NULL,
    p_profile_patch jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_saved jsonb;
BEGIN
    IF (select auth.uid()) IS NULL THEN
        RAISE EXCEPTION 'unauthenticated' USING errcode = '42501';
    END IF;
    IF p_profile_patch IS NULL OR jsonb_typeof(p_profile_patch) <> 'object' THEN
        RAISE EXCEPTION 'patch_must_be_object' USING errcode = '22023';
    END IF;
    UPDATE public.users
       SET username = coalesce(p_username, username),
           full_name = coalesce(p_full_name, full_name),
           profile_data = profile_data || p_profile_patch
     WHERE id = (select auth.uid())
     RETURNING jsonb_build_object(
         'username', username,
         'full_name', full_name,
         'profile_data', profile_data
     ) INTO v_saved;
    RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.update_profile(text, text, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_profile(text, text, jsonb) TO authenticated;

----------------------------------------------------
----------------------------------------------------

/**
 * Function: broadcast_profile_change
 * Tells every open client of the owner that their profile or settings changed.
 * The payload carries no values: clients refetch through their own grants.
 */
CREATE OR REPLACE FUNCTION public.broadcast_profile_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    PERFORM realtime.send(
        jsonb_build_object('user_id', NEW.id),
        'profile_changed',
        'profile:' || NEW.id::text,
        TRUE
    );
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS users_profile_changed ON public.users;

-- The column list and the guard keep the status heartbeat and cron out.
CREATE TRIGGER users_profile_changed
AFTER UPDATE OF username, full_name, avatar_url, avatar_updated_at, profile_data, notification_preferences
ON public.users
FOR EACH ROW
WHEN (
    OLD.username IS DISTINCT FROM NEW.username
    OR OLD.full_name IS DISTINCT FROM NEW.full_name
    OR OLD.avatar_url IS DISTINCT FROM NEW.avatar_url
    OR OLD.avatar_updated_at IS DISTINCT FROM NEW.avatar_updated_at
    OR OLD.profile_data IS DISTINCT FROM NEW.profile_data
    OR OLD.notification_preferences IS DISTINCT FROM NEW.notification_preferences
)
EXECUTE FUNCTION public.broadcast_profile_change();

DROP POLICY IF EXISTS "profile_topic_access" ON realtime.messages;

CREATE POLICY "profile_topic_access"
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  realtime.messages.topic = 'profile:' || (select auth.uid())::text
);

-- A line comment, not comment on policy: postgres does not own realtime.messages.
-- profile_topic_access: a user subscribes only to profile:<auth.uid()>, the
-- private topic broadcast_profile_change() sends to.

----------------------------------------------------
----------------------------------------------------

-- Re-enable email notifications after a hard bounce/complaint (#857).
-- Strips email_bounce_info, sets email_enabled = true, and stamps email_reenabled_at
-- so internal.is_email_suppressed ignores bounces older than this re-enable.
create or replace function public.reenable_email_notifications()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_next jsonb;
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;

    update public.users
       set notification_preferences = (notification_preferences - 'email_bounce_info')
                                      || jsonb_build_object('email_enabled', true),
           email_reenabled_at = now()
     where id = v_user_id
       and deleted_at is null
     returning notification_preferences into v_next;

    return v_next;
end;
$$;

comment on function public.reenable_email_notifications() is
'Re-enables email notifications for the authenticated user, clears email_bounce_info, and stamps email_reenabled_at to lift older bounce suppression.';

revoke all on function public.reenable_email_notifications() from public, anon;
grant execute on function public.reenable_email_notifications() to authenticated;

-- Sync auth.users email changes into public.users (#857).
create or replace function public.sync_auth_user_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.users
       set email = new.email
     where id = new.id
       and email is distinct from new.email;
    return new;
end;
$$;

revoke all on function public.sync_auth_user_email() from public, anon, authenticated;

drop trigger if exists on_auth_user_email_updated on auth.users;
create trigger on_auth_user_email_updated
    after update of email on auth.users
    for each row
    when (
        old.email is not null
        and new.email is not null
        and old.email is distinct from new.email
    )
    execute function public.sync_auth_user_email();

-- Changing a live user's email address lifts prior bounce suppression and clears email_bounce_info (#857).
create or replace function public.handle_user_email_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    new.email_reenabled_at := now();
    if new.notification_preferences ? 'email_bounce_info' then
        new.notification_preferences := new.notification_preferences - 'email_bounce_info';
    end if;
    return new;
end;
$$;

revoke all on function public.handle_user_email_changed() from public, anon, authenticated;

drop trigger if exists on_user_email_changed on public.users;
create trigger on_user_email_changed
    before update of email on public.users
    for each row
    when (
        old.email is distinct from new.email
        and new.deleted_at is null
    )
    execute function public.handle_user_email_changed();
