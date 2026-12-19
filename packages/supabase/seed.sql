-- ============================================================================
-- AUTO-GENERATED SEED FILE
-- DO NOT EDIT MANUALLY - This file is generated from scripts/*.sql
-- Run: bun generate-seed.ts
-- ============================================================================

-- ============================================================================
-- File: 01-enum.sql
-- ============================================================================

-- Custom types

-- Define various permissions for app functionality.
-- This includes creating, deleting, and editing channels and messages,
-- as well as viewing, editing, and deleting users, and creating, editing, and deleting roles.
create type public.app_permission as enum (
  'channels.create', 'channels.delete', 'channels.edit',
  'messages.create', 'messages.delete', 'messages.edit',
  'users.view', 'users.edit', 'users.delete',
  'roles.create', 'roles.edit', 'roles.delete'
);

-- Define roles within the app.
-- 'admin' has the highest level of access,
-- 'moderator' has limited administrative capabilities,
-- 'member' is a standard user role,
-- 'guest' has restricted access, usually for temporary or limited users.
create type public.app_role as enum ('admin', 'moderator', 'member', 'guest');

-- Define the status of the users.
-- 'ONLINE' indicates the user is actively using the app,
-- 'OFFLINE' indicates the user is not currently using the app,
-- 'AWAY' signifies the user is temporarily away,
-- 'BUSY' shows the user is occupied and might not respond promptly,
-- 'INVISIBLE' allows users to use the app without appearing online.
create type public.user_status as enum ('ONLINE', 'OFFLINE', 'AWAY', 'BUSY', 'INVISIBLE', 'TYPING');

-- Define the types of messages that can be sent.
-- 'text' is a standard text message,
-- 'image' is a message with an image attachment,
-- 'video' is a message with a video attachment,
-- 'audio' is a message with an audio attachment.
create type public.message_type as enum ('text', 'image', 'video', 'audio', 'link', 'giphy', 'file', 'notification', 'comment');


-- NOTE: The following types are not currently used in the schema.
-- Define the types of notifications that can be sent.
create type public.notification_type as enum (
  'message', 'channel_invite', 'mention', 'reply',
  'channel_update', 'member_join', 'member_leave', 'user_activity',
  'task_assignment', 'event_reminder', 'system_update', 'security_alert',
  'like_reaction', 'feedback_request', 'performance_insight'
);

-- Type: public.channel_type
-- Description: Enumeration of different types of channels supported in the application.
-- Each type defines the purpose and accessibility of the channel.

create type public.channel_type as enum (
    'PUBLIC',     -- PUBLIC: Open for all users. Any user of the application can join and participate.
    'BROADCAST',  -- BROADCAST: One-way communication channel where selected users can post, but all users can view.
    'ARCHIVE',    -- ARCHIVE: Read-only channel for historical/reference purposes. No new messages can be posted.
    'DIRECT',     -- DIRECT: One-on-one private conversation between two users.
    'GROUP'       -- GROUP: For a specific set of users, typically used for group discussions or team collaborations.
);

comment on type public.channel_type is 'Defines the types of channels available in the application, each with specific accessibility and interaction rules.';

-- Type: public.channel_member_role
-- Description: Enumeration of different roles that a member can have within a channel.
create type public.channel_member_role as enum (
    'MEMBER',    -- Regular member with standard privileges.
    'ADMIN',     -- Administrator with elevated privileges like managing channel settings and members.
    'MODERATOR', -- Moderator with privileges like moderating content and managing user interactions.
    'GUEST'      -- Guest with limited privileges, typically read-only access.
);

comment on type public.channel_member_role is 'Defines the roles of channel members, determining their privileges and access within the channel.';

-- Create the enumeration type for notification categories
create type notification_category as enum (
    'mention',
    'message',
    'reply',
    'reaction',
    'channel_event',
    'direct_message',
    'invitation',
    'system_alert',
    'content_change',
    'access_request'
);

-- COMMENT ON TYPE notification_category IS 'Enumeration of different types of notifications in the application, categorizing the context and purpose of each notification.';

-- COMMENT ON ENUM LABEL notification_category.'mention' IS 'Triggered when a user is mentioned in a message, indicated with "@" followed by the username.';
-- COMMENT ON ENUM LABEL notification_category.'message' IS 'Sent for new messages in a conversation or channel where the user is a participant.';
-- COMMENT ON ENUM LABEL notification_category.'reaction' IS 'Occurs when someone reacts to a user''s message, such as using an emoji.';
-- COMMENT ON ENUM LABEL notification_category.'channel_event' IS 'Covers notifications related to significant events within a channel, like new members joining or settings changes.';
-- COMMENT ON ENUM LABEL notification_category.'direct_message' IS 'For new direct messages received from other users, distinguishing these from general channel communications.';
-- COMMENT ON ENUM LABEL notification_category.'invitation' IS 'Sent when a user receives an invitation to join a channel, group, or event.';
-- COMMENT ON ENUM LABEL notification_category.'system_alert' IS 'Related to system-wide updates or changes, such as maintenance notices, security alerts, or policy updates.';
-- COMMENT ON ENUM LABEL notification_category.'content_change' IS 'Tells a document follower that the document content changed. It carries no message row, and no sender when the actor has no public.users row.';

-- Define the notification preferences for channels
create type public.channel_notification_state as enum (
    'MENTIONS',  -- Only receive notifications for @mentions
    'ALL',      -- Receive all notifications from the channel
    'MUTED'     -- Receive no notifications from the channel
);

comment on type public.channel_notification_state is 'Defines the notification preferences for a user in a channel';


-- ============================================================================
-- File: 02-users.sql
-- ============================================================================

-- -----------------------------------------------------------------------------
-- Table: public.users
-- -----------------------------------------------------------------------------
-- Description: Core user profile table that maintains essential user information,
-- authentication linkage, and profile data. This table serves as the central
-- reference for user management within the application.
-- -----------------------------------------------------------------------------

create table public.users (
    -- Core Identity Fields
    id              uuid not null primary key
                    references auth.users(id) on delete cascade,
    username        text not null unique
                    check (
                        username ~ '^[a-z][a-z0-9_-]{2,29}$' and  -- Format validation
                        username = lower(username)                 -- Enforce lowercase
                    ),
    email           text unique not null,                         -- Required email address

    -- Profile Information
    full_name       text,
    display_name    text generated always as (coalesce(full_name, username)) stored, -- Virtual column
    avatar_url      text check (
                        avatar_url is null or
                        avatar_url ~ '^(https?://\S+|http://localhost(:[0-9]+)?/\S+)$'  -- Validate URL format including localhost
                    ),
    avatar_updated_at timestamp with time zone,                 -- New field for avatar updates
    profile_data    jsonb default '{}'::jsonb not null,         -- Public profile data
    notification_preferences jsonb default '{}'::jsonb not null, -- Private; no client SELECT grant
    email_reenabled_at timestamp with time zone,                -- Private; lifts older bounces/complaints (#857)

    -- Status Management
    status          user_status not null
                    default 'OFFLINE'::public.user_status,
    online_at       timestamp with time zone,
    deleted_at      timestamp with time zone,                    -- Soft delete timestamp

    -- Audit Timestamps
    created_at      timestamp with time zone not null
                    default timezone('utc', now()),
    updated_at      timestamp with time zone not null
                    default timezone('utc', now()),

    -- Constraints
    constraint username_length
        check (char_length(username) >= 3),
    constraint valid_profile_data
        check (jsonb_typeof(profile_data) = 'object'),
    -- profile_data is readable by every visitor; private settings must not return there.
    constraint profile_data_has_no_notification_preferences
        check (not profile_data ? 'notification_preferences'),
    constraint valid_notification_preferences
        check (jsonb_typeof(notification_preferences) = 'object'),
    constraint valid_deletion
        check (
            (deleted_at is null) or
            (deleted_at > created_at)
        )
);

-- Table Comments
comment on table public.users is 'Core user profiles table linking authentication with application user data';

-- Column Comments
comment on column public.users.id is 'Primary key linked to auth.users for authentication system integration';
comment on column public.users.username is 'Unique username (3-30 chars, lowercase alphanumeric with underscore/hyphen, must start with letter)';
comment on column public.users.email is 'User''s verified email address';
comment on column public.users.full_name is 'User''s full display name';
comment on column public.users.display_name is 'Virtual column that returns full_name or falls back to username';
comment on column public.users.avatar_url is 'URL to user''s profile picture (must be valid HTTP/HTTPS URL)';
comment on column public.users.avatar_updated_at is 'Timestamp of when the user''s avatar was last updated';
comment on column public.users.status is 'Current user online status (ONLINE/OFFLINE/AWAY/DND)';
comment on column public.users.online_at is 'Timestamp of user''s last online presence';
comment on column public.users.deleted_at is 'Soft deletion timestamp - null indicates active user';
comment on column public.users.created_at is 'Account creation timestamp (UTC)';
comment on column public.users.updated_at is 'Last profile update timestamp (UTC)';

comment on column public.users.profile_data is E'Public profile data, readable by every visitor:\n{
  "bio": string?,
  "linkTree": [{ "url": string, "type": string, "metadata": object? }]
}';
comment on column public.users.notification_preferences is 'Private notification settings. No anon or authenticated SELECT grant: the owner reads it through get_notification_preferences() and writes it through update_notification_preferences().';
comment on column public.users.email_reenabled_at is 'Timestamp when the user re-enabled email notifications or changed email. No anon or authenticated SELECT/UPDATE grant; lifts prior bounce suppression (#857).';

-- The cron sweep reads this index. online_at stays out of the key,
-- so a heartbeat is a HOT update.
create index if not exists idx_users_online_status
    on public.users (id)
    where status = 'ONLINE';


-- ============================================================================
-- File: 02-z-admin-users.sql
-- ============================================================================

-- -----------------------------------------------------------------------------
-- Table: public.admin_users
-- -----------------------------------------------------------------------------
-- Description: Tracks users who have admin dashboard access. This table is
-- separate from the main users table to avoid confusion with channel/document
-- roles and to provide clear separation of concerns.
-- -----------------------------------------------------------------------------

create table public.admin_users (
    -- Primary Key (references users table)
    user_id         uuid not null primary key
                    references public.users(id) on delete cascade,

    -- Audit Fields
    created_at      timestamp with time zone not null
                    default timezone('utc', now()),
    created_by      uuid references public.users(id)
                    on delete set null                           -- Who granted admin access
);

-- Table Comments
comment on table public.admin_users is 'Tracks users with admin dashboard access, separate from app/channel roles';
comment on column public.admin_users.user_id is 'Reference to the user who has admin access';
comment on column public.admin_users.created_at is 'When admin access was granted';
comment on column public.admin_users.created_by is 'Who granted the admin access (null if system/migration)';

-- Index for quick lookups
create index if not exists idx_admin_users_created_at
    on public.admin_users (created_at desc);

-- -----------------------------------------------------------------------------
-- Function: public.is_admin
-- -----------------------------------------------------------------------------
-- Security definer function to check admin status without RLS recursion
-- -----------------------------------------------------------------------------
-- Self-check only: the parameter is kept for backward compatibility with
-- callers that pass `auth.uid()` explicitly, but `is_admin(other_uuid)`
-- now always returns false. Prevents authenticated users from probing
-- which platform users hold admin status.
create or replace function public.is_admin(check_user_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select check_user_id = auth.uid()
     and exists (select 1 from admin_users where user_id = auth.uid());
$$;

comment on function public.is_admin(uuid) is 'Check if a user has admin dashboard access';

-- The admin_users policies call it for signed-in users. Guests never need it.
revoke all on function public.is_admin(uuid) from public, anon;
grant execute on function public.is_admin(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- RLS Policies
-- -----------------------------------------------------------------------------
alter table public.admin_users enable row level security;

-- Users can check their own admin status (for auth check)
create policy "Users can check own admin status"
    on public.admin_users for select
    using (user_id = (select auth.uid()));

-- Admins can view all admin users
create policy "Admins can view all"
    on public.admin_users for select
    using ((select public.is_admin((select auth.uid()))));

-- Admins can add new admins
create policy "Admins can insert"
    on public.admin_users for insert
    with check ((select public.is_admin((select auth.uid()))));

-- Admins can remove other admins (not themselves to prevent lockout)
create policy "Admins can delete others"
    on public.admin_users for delete
    using (
        user_id != (select auth.uid()) and
        (select public.is_admin((select auth.uid())))
    );

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.is_admin(check_user_id uuid) SET search_path = public;

-- Count and delete under one table lock, so two admins who revoke each other at
-- the same moment cannot leave zero admins (#412). Returns false when the user
-- holds no admin row. Raises 'last_admin' and deletes nothing for the last one.
create or replace function public.admin_revoke_admin(p_user_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  lock table public.admin_users in share row exclusive mode;

  if not exists (select 1 from public.admin_users where user_id = p_user_id) then
    return false;
  end if;

  if (select count(*) from public.admin_users) <= 1 then
    raise exception 'last_admin' using errcode = 'P0001';
  end if;

  delete from public.admin_users where user_id = p_user_id;
  return true;
end;
$$;

comment on function public.admin_revoke_admin(uuid) is 'Revoke admin access atomically; refuses to remove the last admin';

-- Only the admin REST API calls it, with the service role.
revoke all on function public.admin_revoke_admin(uuid) from public, anon, authenticated;
grant execute on function public.admin_revoke_admin(uuid) to service_role;


-- ============================================================================
-- File: 03-0-workspaces.sql
-- ============================================================================

-- Table: public.workspaces
-- Description: Represents various workspaces. Each workspace can contain multiple channels.
create table public.workspaces (
    id                varchar(36) default uuid_generate_v4() not null primary key,
    name              text not null check (length(name) <= 100), -- Workspace name, limited to 100 characters.
    slug              text not null unique check (length(slug) <= 100), -- Unique slug for the workspace, used for user-friendly URLs, limited to 100 characters.
    description       text check (length(description) <= 1000), -- Optional description of the workspace, limited to 1000 characters.
    metadata          jsonb default '{}'::jsonb, -- Optional metadata about the workspace in JSONB format.
    created_by        uuid references public.users(id) on delete set null, -- The first signed-in visitor to open the document, not its owner. See the column comment below.
    created_at        timestamp with time zone default timezone('utc', now()) not null, -- The timestamp when the workspace was created, set to the current UTC time.
    updated_at        timestamp with time zone default timezone('utc', now()), -- The timestamp when the workspace was last updated, set to the current UTC time.
    deleted_at        timestamp with time zone -- The timestamp when the workspace was soft deleted, NULL if not deleted.
);

-- Constraint: check_slug_format
alter table public.workspaces add constraint check_slug_format check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$');

comment on table public.workspaces is 'This table contains information about various workspaces, which are collections of channels for group discussions and messaging. Workspaces provide a higher-level organization structure within the application, allowing for segregation and grouping of channels.';

comment on column public.workspaces.created_by is
'First signed-in visitor to open the document: join_workspace() auto-bootstraps the workspace row and stamps auth.uid() of whoever got there first. NOT ownership — that is Prisma DocumentMetadata.ownerId. Nothing reads this column.';


-- ============================================================================
-- File: 03-1-workspace_members.sql
-- ============================================================================

-- Table: public.workspace_members
-- Description: Manages the membership of users within workspaces. This table tracks when users joined or left a workspace,
-- enabling the application to maintain workspace membership records.
create table public.workspace_members (
    id                uuid default uuid_generate_v4() not null primary key, -- Unique ID for the workspace member record.
    workspace_id      varchar(36) not null references public.workspaces(id) on delete cascade, -- The ID of the workspace. If the workspace is deleted, associated member records are also deleted.
    member_id         uuid not null references public.users(id) on delete cascade, -- The ID of the workspace member (user). If the user is deleted, their membership records are also deleted.
    left_at           timestamp with time zone, -- Timestamp when the user left the workspace.
    follow_state      text not null default 'none'
                      constraint workspace_members_follow_state_check
                      check (follow_state in ('none', 'following', 'muted')), -- Participation-based follow state ('none' | 'following' | 'muted').
    content_email_muted_at timestamp with time zone, -- Rollout mirror of follow_state = 'muted' (non-null when muted, null otherwise).
    last_connection_closed_at timestamp with time zone, -- Timestamp when this member's last live session on this document closed. Ends one session, not the membership.
    created_at        timestamp with time zone default timezone('utc', now()) not null, -- Timestamp when the membership record was created.
    updated_at        timestamp with time zone default timezone('utc', now()) -- Timestamp when the membership record was last updated.
);

comment on table public.workspace_members is 'Tracks user membership in workspaces, including when users joined or left specific workspaces. The created_at and updated_at columns help monitor the history and changes in user-workspace relationships.';

-- Column comments for better documentation
comment on column public.workspace_members.id is 'Unique identifier for this workspace membership record';
comment on column public.workspace_members.workspace_id is 'Reference to the workspace this membership belongs to';
comment on column public.workspace_members.member_id is 'Reference to the user who is a member of the workspace';
comment on column public.workspace_members.left_at is 'Timestamp when the user left this workspace, null if still active';
comment on column public.workspace_members.follow_state is 'Participation-based content-change follow state for this document: ''none'' (passive visit, not following), ''following'' (active participant or explicit Follow), or ''muted'' (sticky opt-out; automatic activity never re-enables). Orthogonal to access and left_at — never trust for privacy or write left_at when muting Follow.';
comment on column public.workspace_members.content_email_muted_at is 'Rollout mirror of follow_state = ''muted'': non-null when the member explicitly muted content-change notifications for this document, null for ''following'' and ''none''. Never trust this column for privacy: it is a delivery preference, not an access control, and it grants and removes no read rights.';
comment on column public.workspace_members.last_connection_closed_at is 'Timestamp when this member''s last live session on this document closed. It ends one session while the membership continues, so it is not left_at, which ends the membership. It is not updated_at either: join_workspace writes updated_at when the member arrives, and the roster renders that as "Last seen". Written only by public.mark_document_connection_closed.';
comment on column public.workspace_members.created_at is 'Timestamp when this membership record was created';
comment on column public.workspace_members.updated_at is 'Timestamp when this membership record was last updated';

-- Create a unique constraint to prevent duplicate memberships
alter table public.workspace_members add constraint workspace_members_workspace_id_member_id_key unique (workspace_id, member_id);


-- ============================================================================
-- File: 03-2-document_access.sql
-- ============================================================================

-- Table: public.document_access
-- Four-tier access mirror copied from Prisma by Hocuspocus with the service role (#396, #826).
-- internal.can_open_document and internal.can_post_in_document read it.
create table if not exists public.document_access (
    document_id    varchar(36) primary key, -- The documentId verbatim, the same value as channels.workspace_id.
    is_private     boolean not null,
    general_access text not null default 'edit',
    owner_id       uuid, -- No foreign key: Prisma owns the owner fact.
    is_deleted     boolean not null default false, -- True while the document is soft-deleted in Trash (#856).
    updated_at     timestamp with time zone not null default now(),
    constraint document_access_general_access_check check (general_access in ('edit', 'comment', 'view', 'invite')),
    constraint document_access_private_lockstep_check check ((general_access = 'invite') = is_private)
);

comment on table public.document_access is
'Four-tier access and soft-delete mirror copied from Prisma by Hocuspocus with the service role. A missing row means open (edit) and live. Clients have no access.';

-- RLS with no policy, and no client grant. Hosted Supabase grants a new public
-- table to anon and authenticated, so the revoke is load-bearing.
alter table public.document_access enable row level security;
revoke all on public.document_access from anon, authenticated;
grant all on public.document_access to service_role;


-- ============================================================================
-- File: 03-3-document_access_grants.sql
-- ============================================================================

-- Table: public.document_access_grants
-- Active collaborator grants mirrored from Prisma DocumentGrant by Hocuspocus (#826).
-- Read by internal.can_open_document, internal.can_post_in_document, and notification RPCs.
create table if not exists public.document_access_grants (
    document_id varchar(36) not null,
    user_id     uuid not null references auth.users(id) on delete cascade,
    role        text not null check (role in ('full', 'edit', 'comment', 'view')),
    can_post    boolean generated always as (role <> 'view') stored,
    expires_at  timestamp with time zone,
    created_at  timestamp with time zone not null default now(),
    primary key (document_id, user_id)
);

create index if not exists idx_document_access_grants_user
    on public.document_access_grants (user_id);

create index if not exists idx_document_access_grants_expires
    on public.document_access_grants (expires_at)
    where expires_at is not null;

comment on table public.document_access_grants is
'Per-user document access grants mirrored from Prisma by Hocuspocus with the service role. Clients have no direct access.';

-- RLS with zero browser policies and explicit revokes. Hosted Supabase grants
-- new public tables to anon and authenticated, so the revoke is load-bearing.
alter table public.document_access_grants enable row level security;
revoke all on table public.document_access_grants from public, anon, authenticated;
grant all on table public.document_access_grants to service_role;


-- ============================================================================
-- File: 03-4-document_chat_bans.sql
-- ============================================================================

-- Table: public.document_chat_bans
-- Public-document chat bans managed by Owner / Full access via Hocuspocus REST (#832).
-- Checked first in all three internal.can_post_* write-gate helpers and public.join_workspace.
create table if not exists public.document_chat_bans (
    document_id varchar(36) not null,
    user_id     uuid not null references auth.users(id) on delete cascade,
    banned_by   uuid not null,
    created_at  timestamp with time zone not null default now(),
    primary key (document_id, user_id)
);

create index if not exists idx_document_chat_bans_user
    on public.document_chat_bans (user_id);

comment on table public.document_chat_bans is
'Per-document chat bans for public documents managed via service_role. Checked before general_access in chat write gates and join_workspace; clients have no direct access.';

comment on column public.document_chat_bans.document_id is
'Document ID (matches workspaces.id and document_access.document_id verbatim).';

comment on column public.document_chat_bans.user_id is
'Banned user ID; cascades on auth.users hard delete.';

comment on column public.document_chat_bans.banned_by is
'Moderator user ID (Owner or Full access) who issued the ban.';

-- RLS with zero browser policies and explicit revokes. Hosted Supabase grants
-- new public tables to anon and authenticated, so the revoke is load-bearing.
alter table public.document_chat_bans enable row level security;
revoke all on table public.document_chat_bans from public, anon, authenticated;
grant all on table public.document_chat_bans to service_role;


-- ============================================================================
-- File: 04-channels.sql
-- ============================================================================

-- Table: public.channels
-- Description: Represents various channels in the application, similar to chat rooms or discussion groups.
-- Channels have attributes like privacy settings, member limits, activity timestamps, and user interaction settings.
create table public.channels (
    id                              varchar(36) default uuid_generate_v4() not null primary key,
    workspace_id                    varchar(36) not null references public.workspaces(id) on delete cascade,
    -- fill_channel_heading_id copies id when an insert leaves it out (#402).
    heading_id                      varchar(36) not null,
    created_at                      timestamp with time zone default timezone('utc', now()) not null,
    updated_at                      timestamp with time zone default timezone('utc', now()) not null,
    slug                            text not null,
    name                            text not null check (length(name) <= 100),
    created_by                      uuid references public.users(id) on delete set null,
    description                     text check (length(description) <= 1000),
    member_limit                    int,
    last_activity_at                timestamp with time zone default timezone('utc', now()) not null,
    last_message_preview            text,
    is_avatar_set                   boolean default false,
    allow_emoji_reactions           boolean default true, -- Indicates if emoji reactions are allowed in the channel.
    mute_in_app_notifications       boolean default false, -- Indicates if notifications are muted for the channel.
    type                            channel_type default 'PUBLIC'::public.channel_type,
    metadata                        jsonb default '{}'::jsonb,
    member_count                    int default 0 not null, -- The number of members in the channel.
    last_everyone_at                timestamp with time zone, -- Last @everyone ping timestamp (15-min cooldown, #858).
    deleted_at                      timestamp with time zone -- Tracks when the channel was soft deleted
);

-- Constraint: check_slug_format
alter table public.channels add constraint check_slug_format check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$');

-- A heading chat is keyed per document, never by a global id (#402). A duplicate keeps
-- its source's toc-ids and slugs, so neither key may be global.
alter table public.channels
    add constraint channels_workspace_heading_key unique (workspace_id, heading_id);
alter table public.channels
    add constraint channels_workspace_slug_key unique (workspace_id, slug);

comment on table public.channels is 'This table contains information about various channels used for group discussions and messaging in the application, including settings for user interactions and notifications.';

-- Column comments for better documentation
comment on column public.channels.id is 'Unique identifier for the channel';
comment on column public.channels.workspace_id is 'Reference to the workspace this channel belongs to';
comment on column public.channels.heading_id is 'Heading toc-id of this chat, or the documentId for the workspace channel. Unique per workspace.';
comment on column public.channels.slug is 'URL-friendly identifier for the channel';
comment on column public.channels.name is 'Display name of the channel, limited to 100 characters';
comment on column public.channels.created_by is 'Reference to the user who created this channel';
comment on column public.channels.description is 'Description of the channel purpose, limited to 1000 characters';
comment on column public.channels.member_limit is 'Maximum number of users allowed in this channel, null means unlimited';
comment on column public.channels.last_activity_at is 'Timestamp of the most recent activity in this channel';
comment on column public.channels.last_message_preview is 'Preview text of the most recent message';
comment on column public.channels.is_avatar_set is 'Whether a custom avatar has been set for this channel';
comment on column public.channels.allow_emoji_reactions is 'Whether emoji reactions are enabled for messages in this channel';
comment on column public.channels.mute_in_app_notifications is 'Whether in-app notifications are muted for this channel';
comment on column public.channels.type is 'The type of channel determining visibility and access rules';
comment on column public.channels.metadata is 'Additional configurable properties for the channel';
comment on column public.channels.member_count is 'The current number of members in this channel';
comment on column public.channels.last_everyone_at is 'Timestamp of the last @everyone ping in this channel; enforces a 15-minute cooldown.';
comment on column public.channels.deleted_at is 'Timestamp when this channel was soft-deleted, null if active';


-- ============================================================================
-- File: 05-0-message.sql
-- ============================================================================

-- Table: public.messages
-- Description: Stores all messages exchanged in the application. This includes various types of messages like text, image, video, or audio.
-- The table also tracks message status (edited, deleted) and associations (user, channel, replies).

-- Live sequence for messages.seq starts at 1_000_000_000; backfill sequence in the
-- paired migration is bounded below it so historical rows sort before any live insert.
create sequence if not exists public.messages_seq_seq start with 1000000000;

create table public.messages (
    id                     uuid default uuid_generate_v4() not null primary key,
    seq                    bigint not null default nextval('public.messages_seq_seq'), -- Global monotonic ordering cursor for v2 paging and realtime gap detection.
    client_id              text, -- Idempotency token from utils/clientMessageId.ts for optimistic-send dedupe.
    created_at             timestamp with time zone default now() not null, -- Creation timestamp of the message.
    updated_at             timestamp with time zone default timezone('utc', now()) not null, -- Last update timestamp of the message.
    deleted_at             timestamp with time zone, -- Timestamp for when the message was marked as deleted.
    edited_at              timestamp with time zone, -- Timestamp for when the message was edited.
    content                text check (length(content) <= 3000),  -- The actual text content of the message.
    html                   text check (length(html) <= 3000), -- The actual HTML content of the message.
    medias                 jsonb, -- Stores URLs to media (images, videos, etc.) associated with the message.
    user_id                uuid not null references public.users(id), -- The ID of the user who sent the message.
    channel_id             varchar(36) not null references public.channels(id) on delete cascade, -- The ID of the channel where the message was sent.
    reactions              jsonb, -- JSONB field storing user reactions to the message.
    type                   message_type default 'text', -- Enumerated type of the message (text, image, video, etc.).
    metadata               jsonb, -- Additional metadata about the message in JSONB format.
    reply_to_message_id    uuid references public.messages(id) on delete set null, -- The ID of the message this message is replying to, if any.
    replied_message_preview text, -- Preview text of the message being replied to.
    readed_at              timestamp with time zone -- Timestamp for when the message was read by a user.
);

alter sequence public.messages_seq_seq owned by public.messages.seq;
alter table public.messages add constraint messages_seq_key unique (seq);
create unique index if not exists idx_messages_client_id
  on public.messages (client_id)
  where client_id is not null;

-- Cap authenticated message inserts at 20 per minute across all channels (#856).
-- WHEN checks current_user in caller context so service_role, postgres, and definer
-- inserts skip the trigger without entering SECURITY DEFINER.
create or replace function public.check_message_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if new.type = 'notification'
       or coalesce(nullif(current_setting('role', true), 'none'), session_user) <> 'authenticated'
    then
        return new;
    end if;

    if exists (
        select 1
          from public.messages
         where user_id = new.user_id
           and type is distinct from 'notification'
           and created_at > now() - interval '1 minute'
         order by created_at desc
         offset 19
         limit 1
    ) then
        raise exception 'rate_limit_exceeded' using errcode = '22023';
    end if;

    return new;
end;
$$;

revoke all on function public.check_message_rate_limit() from public, anon, authenticated;

drop trigger if exists check_message_rate_limit on public.messages;
create trigger check_message_rate_limit
    before insert on public.messages
    for each row
    when (new.type is distinct from 'notification' and current_user = 'authenticated')
    execute function public.check_message_rate_limit();

comment on table public.messages is 'Contains individual messages sent by users, including their content, type, and associated metadata.';

-- Column comments for better documentation
comment on column public.messages.id is 'Unique identifier for the message';
comment on column public.messages.created_at is 'Timestamp when the message was created';
comment on column public.messages.updated_at is 'Timestamp when the message was last updated';
comment on column public.messages.deleted_at is 'Timestamp when the message was soft-deleted, null if active';
comment on column public.messages.edited_at is 'Timestamp when the message content was last edited';
comment on column public.messages.content is 'Text content of the message, limited to 3000 characters';
comment on column public.messages.html is 'HTML formatted content of the message, limited to 3000 characters';
comment on column public.messages.medias is 'JSON array of media attachments with URLs and metadata';
comment on column public.messages.user_id is 'Reference to the user who sent this message';
comment on column public.messages.channel_id is 'Reference to the channel where this message was posted';
comment on column public.messages.reactions is 'JSON object mapping emoji reactions to arrays of user IDs';
comment on column public.messages.type is 'The type of message (text, image, video, etc.)';
comment on column public.messages.metadata is 'Additional configurable properties for the message';
comment on column public.messages.reply_to_message_id is 'Reference to the message being replied to, if any';
comment on column public.messages.replied_message_preview is 'Preview text of the message being replied to';
comment on column public.messages.readed_at is 'Timestamp when the message was last read';

-- TODO: partition by channel_id and created_at

-- Example JSON structures for reference:

-- Metadata example
-- {
--   "replied": [
--     "68d37413-e405-40e8-aec6-4a741be8982b"
--   ],
--   "is_important": true
-- }

-- Media example
-- [
--   {
--     "url": "https://www.youtube.com/watch?v=9bZkp7q19f0",
--     "type": "video",
--     "description": "Gangnam Style"
--   },
--   {
--     "url": "https://www.youtube.com/watch?v=9bZkp7q19f0",
--     "type": "video",
--     "description": "Gangnam Style"
--   }
-- ]

-- Reactions example
-- {
--   "👍": [
--     {
--       "user_id": "35477c6b-f9a0-4bad-af0b-545c99b33fae",
--       "created_at": "2023-11-29T18:38:50.60264+00:00"
--     }
--   ],
--   "😄": [
--     {
--       "user_id": "c2e3e9e7-d0e8-4960-9b05-d263deb2722f",
--       "created_at": "2023-11-29T18:38:50.60264+00:00"
--     }
--   ]
-- }


-- ============================================================================
-- File: 05-1-message_agent_provenance.sql
-- ============================================================================

-- Table: public.message_agent_provenance
-- Non-Realtime server-only brand provenance for MCP-posted chat messages (#899).
-- Intentionally excluded from the supabase_realtime publication so Realtime
-- postgres_changes never broadcasts raw brand names past sender masking.
-- Writes go through service_role (MCP server); browser reads are RLS-gated
-- via internal.can_read_message_agent_provenance(message_id).
create table if not exists public.message_agent_provenance (
    message_id  uuid primary key references public.messages(id) on delete cascade,
    app_brand   text not null check (app_brand in ('Claude', 'ChatGPT', 'AI')),
    created_at  timestamp with time zone not null default now()
);

comment on table public.message_agent_provenance is
'Non-Realtime server-only brand provenance for MCP-posted chat messages. RLS hides branded rows from non-authors when the sender enables mask_ai_app_name.';

comment on column public.message_agent_provenance.message_id is
'FK to public.messages(id); cascades on message hard delete.';

comment on column public.message_agent_provenance.app_brand is
'Allowlisted AI brand label: Claude, ChatGPT, or AI (loopback/unknown/local clients).';

comment on column public.message_agent_provenance.created_at is
'Timestamp when provenance was recorded.';

-- RLS with explicit revokes. Browser SELECT grants and policies live in 13-RLS.sql
-- and 29-lint-hardening.sql §3; clients never write directly to this table.
alter table public.message_agent_provenance enable row level security;
revoke all on table public.message_agent_provenance from public, anon, authenticated;
grant all on table public.message_agent_provenance to service_role;


-- ============================================================================
-- File: 06-message-bookmarks.sql
-- ============================================================================

-- Table: public.message_bookmarks
-- Description: Stores user bookmarks for messages. Allows users to save messages for later reference and organize them.
create table public.message_bookmarks (
    id bigint generated always as identity primary key,
    user_id uuid not null references public.users(id) on delete cascade,
    message_id uuid not null references public.messages(id) on delete cascade,
    created_at timestamp with time zone default timezone('utc', now()) not null,
    updated_at timestamp with time zone default timezone('utc', now()) not null,
    archived_at timestamp with time zone, -- When the bookmark was archived by the user
    marked_at timestamp with time zone, -- When the bookmark was marked as read by the user
    metadata jsonb default '{}'::jsonb, -- For future features like folders, tags, priority levels, etc.
    unique(user_id, message_id) -- Prevent users from bookmarking the same message multiple times
);

comment on table public.message_bookmarks is 'Stores user bookmarks for messages, allowing users to save and organize messages for later reference with archive and read status tracking.';

-- Column comments for better documentation
comment on column public.message_bookmarks.id is 'Unique identifier for the bookmark';
comment on column public.message_bookmarks.user_id is 'Reference to the user who created this bookmark';
comment on column public.message_bookmarks.message_id is 'Reference to the bookmarked message';
comment on column public.message_bookmarks.created_at is 'Timestamp when the message was bookmarked';
comment on column public.message_bookmarks.updated_at is 'Timestamp when the bookmark was last updated';
comment on column public.message_bookmarks.archived_at is 'Timestamp when the bookmark was archived, null if active';
comment on column public.message_bookmarks.marked_at is 'Timestamp when the bookmark was marked as read, null if unread';
comment on column public.message_bookmarks.metadata is 'Additional configurable properties for organizing bookmarks (folders, tags, etc.)';

-- Indexes for performance
create index message_bookmarks_user_id_idx on public.message_bookmarks (user_id);
create index message_bookmarks_message_id_idx on public.message_bookmarks (message_id);
create index message_bookmarks_created_at_idx on public.message_bookmarks (created_at desc);
create index message_bookmarks_archived_at_idx on public.message_bookmarks (archived_at) where archived_at is not null;
create index message_bookmarks_marked_at_idx on public.message_bookmarks (marked_at) where marked_at is not null;

-- Trigger to automatically update updated_at timestamp
create or replace function update_message_bookmarks_updated_at()
returns trigger as $$
begin
    new.updated_at = timezone('utc', now());
    return new;
end;
$$ language plpgsql;

create trigger update_message_bookmarks_updated_at
    before update on public.message_bookmarks
    for each row
    execute function update_message_bookmarks_updated_at();

-- Enable Row Level Security
alter table public.message_bookmarks enable row level security;

-- RLS Policies
create policy "Users can view their own bookmarks"
    on public.message_bookmarks
    for select
    using ((select auth.uid()) = user_id);

create policy "Users can create their own bookmarks"
    on public.message_bookmarks
    for insert
    with check ((select auth.uid()) = user_id);

create policy "Users can update their own bookmarks"
    on public.message_bookmarks
    for update
    using ((select auth.uid()) = user_id)
    with check ((select auth.uid()) = user_id);

create policy "Users can delete their own bookmarks"
    on public.message_bookmarks
    for delete
    using ((select auth.uid()) = user_id);

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.update_message_bookmarks_updated_at() SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.update_message_bookmarks_updated_at() SECURITY DEFINER;


-- ============================================================================
-- File: 06-pinned_message.sql
-- ============================================================================

-- Table: public.pinned_messages
-- Description: Maintains a record of messages that are pinned in various channels. Pinned messages are typically important or frequently referenced.
create table public.pinned_messages (
    id            uuid default uuid_generate_v4() not null primary key,
    channel_id    varchar(36) not null references public.channels(id) on delete cascade, -- The ID of the channel in which the message is pinned.
    message_id    uuid not null references public.messages(id) on delete cascade, -- The ID of the message that is pinned.
    pinned_at     timestamp with time zone default timezone('utc', now()) not null, -- Timestamp when the message was pinned.
    pinned_by     uuid references public.users(id) on delete set null, -- The ID of the user who pinned the message.
    content       text not null, -- The content of the message that is pinned.
    unique (channel_id, message_id)
);

comment on table public.pinned_messages is 'Tracks messages that are pinned in each channel for easy access and reference.';

-- Column comments for better documentation
comment on column public.pinned_messages.id is 'Unique identifier for the pinned message record';
comment on column public.pinned_messages.channel_id is 'Reference to the channel where the message is pinned';
comment on column public.pinned_messages.message_id is 'Reference to the message that is pinned';
comment on column public.pinned_messages.pinned_at is 'Timestamp when the message was pinned';
comment on column public.pinned_messages.pinned_by is 'Reference to the user who pinned the message';
comment on column public.pinned_messages.content is 'Cached content of the pinned message for quick access';

-- NOTE: write more about the purpose of each column.


-- ============================================================================
-- File: 07-0-notifications.sql
-- ============================================================================

-- Notification pipeline:
--   07-0  this file — notifications table & enums
--   07-1  notification read RPCs (used by FE)
--   07-3  in-app realtime broadcast (private topic per user)
--   07-4  web-push PGMQ producer (consumer in hocuspocus.server)
--   07-5  email PGMQ producer (consumer in hocuspocus.server)
-- Fan-out triggers live in 10-func-notifications.sql.

create table public.notifications (
    id                  uuid default uuid_generate_v4() not null primary key,
    type                notification_category not null, -- Type of the notification (e.g., message, invite, mention).
    sender_user_id      uuid references public.users(id) on delete set null, -- ID of the user who sent the notification (if applicable).
    receiver_user_id    uuid not null references public.users(id) on delete cascade, -- The ID of the user who will receive the notification.
    message_id          uuid references public.messages(id) on delete cascade,  -- ID of the associated message, if the notification is message-related.
    channel_id          varchar(36) references public.channels(id) on delete cascade, -- ID of the associated channel, if the notification is channel-related.
    message_preview     text, -- Preview of the content related to the notification (if applicable).
    created_at          timestamp with time zone default timezone('utc', now()) not null, -- Timestamp when the notification was created.
    readed_at           timestamp with time zone, -- Timestamp when the notification was marked as read by the user.
    action_url          text, -- URL or deep link to direct the user to a specific page or action in the application.
    baseline_at         timestamp with time zone -- Immutable comparison baseline (member's last_connection_closed_at at fan-out time) for content_change notifications.
);

comment on table public.notifications is 'Table to store and manage notifications for various user interactions and activities within the application.';

-- Column comments for better documentation
comment on column public.notifications.id is 'Unique identifier for the notification';
comment on column public.notifications.type is 'Category of notification based on its purpose and context';
comment on column public.notifications.sender_user_id is 'Reference to the user who triggered the notification, if applicable';
comment on column public.notifications.receiver_user_id is 'Reference to the user who should receive this notification';
comment on column public.notifications.message_id is 'Reference to the associated message, if this notification is message-related';
comment on column public.notifications.channel_id is 'Reference to the associated channel, if this notification is channel-related';
comment on column public.notifications.message_preview is 'Short preview of the relevant content for display in notifications';
comment on column public.notifications.created_at is 'Timestamp when this notification was created';
comment on column public.notifications.readed_at is 'Timestamp when the user viewed/read this notification, null if unread';
comment on column public.notifications.action_url is 'Link to navigate to the relevant content when the notification is clicked';
comment on column public.notifications.baseline_at is 'Immutable comparison baseline frozen from workspace_members.last_connection_closed_at when a content_change notification is inserted; null for other notification types or when the recipient had no prior Last left timestamp';

-- update_notification_preferences — partial JSONB merge into
-- public.users.notification_preferences. Collapses per-toggle PATCHes into
-- one debounced RPC. `||` is last-write-wins across tabs and devices; the
-- users_profile_changed trigger then tells the owner's other clients.

create or replace function public.update_notification_preferences(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_clean_patch jsonb := p_patch;
    v_next jsonb;
    v_key text;
    v_value jsonb;
    v_ok boolean;
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
        raise exception 'patch_must_be_object' using errcode = '22023';
    end if;
    if octet_length(p_patch::text) > 4096 then
        raise exception 'patch_too_large' using errcode = '22023';
    end if;
    for v_key, v_value in select key, value from jsonb_each(p_patch) loop
        -- Legacy rolling-deploy shim: older webapp sends {"email_bounce_info": null}
        -- on Re-enable before #857's reenable_email_notifications() ships. Strip it
        -- silently instead of mutating email_bounce_info; reject any non-null value.
        if v_key = 'email_bounce_info' then
            if jsonb_typeof(v_value) = 'null' then
                v_clean_patch := v_clean_patch - 'email_bounce_info';
                continue;
            end if;
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
        if v_key not in (
            'push_enabled', 'push_mentions', 'push_replies', 'push_reactions', 'push_content_changes',
            'quiet_hours_enabled',
            'email_enabled', 'email_mentions', 'email_replies', 'email_reactions', 'email_content_changes',
            'email_frequency',
            'quiet_hours_start', 'quiet_hours_end', 'timezone',
            'show_ai_labels', 'mask_ai_app_name'
        ) then
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
        -- Null clears an allowed key; the readers coalesce it.
        continue when jsonb_typeof(v_value) = 'null';
        v_ok := case
            when v_key in (
                'push_enabled', 'push_mentions', 'push_replies', 'push_reactions', 'push_content_changes',
                'quiet_hours_enabled',
                'email_enabled', 'email_mentions', 'email_replies', 'email_reactions', 'email_content_changes',
                'show_ai_labels', 'mask_ai_app_name'
            ) then jsonb_typeof(v_value) = 'boolean'
            when v_key = 'email_frequency' then
                jsonb_typeof(v_value) = 'string'
                and v_value #>> '{}' in ('immediate', 'daily', 'weekly', 'never')
            when v_key in ('quiet_hours_start', 'quiet_hours_end', 'timezone') then jsonb_typeof(v_value) = 'string'
            else false
        end;
        -- Run the same cast the readers run, so we accept exactly what will not crash them.
        if v_ok and v_key in ('quiet_hours_start', 'quiet_hours_end', 'timezone') then
            begin
                if v_key = 'timezone' then
                    perform now() at time zone (v_value #>> '{}');
                else
                    perform (v_value #>> '{}')::time;
                end if;
            exception when data_exception then
                v_ok := false;
            end;
        end if;
        if not v_ok then
            raise exception 'invalid_preference_value' using errcode = '22023', detail = v_key;
        end if;
    end loop;
    update public.users
       set notification_preferences = notification_preferences || v_clean_patch
     where id = v_user_id
       and deleted_at is null  -- definer skips RLS; an erased account writes nothing (#579)
     returning notification_preferences into v_next;
    return v_next;
end;
$$;

revoke all on function public.update_notification_preferences(jsonb) from public, anon;
grant execute on function public.update_notification_preferences(jsonb) to authenticated;

-- get_notification_preferences — the owner's only read path. The column has
-- no client SELECT grant, because users_select lets anyone read any row.

create or replace function public.get_notification_preferences()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    return (select notification_preferences from public.users where id = v_user_id);
end;
$$;

revoke all on function public.get_notification_preferences() from public, anon;
grant execute on function public.get_notification_preferences() to authenticated;


-- ============================================================================
-- File: 07-1-notification-functions.sql
-- ============================================================================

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

  -- Return filtered notifications based on workspace, read status, and channel access.
  -- Gated UNION ALL arms with per-branch ORDER BY preserve MergeAppend + One-Time Filter
  -- so unread reads hit partial idx_notifications_receiver_unread_cover in generic plans too.
  return query
  select json_build_object(
    'id', n.id,
    'type', n.type,
    'sender_user_id', n.sender_user_id,
    'receiver_user_id', n.receiver_user_id,
    'message_id', n.message_id,
    'channel_id', n.channel_id,
    'workspace_id', ac.workspace_id,
    'heading_id', ac.heading_id,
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
  from (
    (
      select n_read.*
      from public.notifications as n_read
      where p_is_read is true
        and n_read.receiver_user_id = v_uid
        and n_read.readed_at is not null
      order by n_read.created_at desc
    )
    union all
    (
      select n_unread.*
      from public.notifications as n_unread
      where p_is_read is not true
        and n_unread.receiver_user_id = v_uid
        and n_unread.readed_at is null
      order by n_unread.created_at desc
    )
  ) as n
  left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
  left join public.users as u on n.sender_user_id = u.id
  where (n.channel_id is null or ac.channel_id is not null)
    and (
      p_workspace_id is null
      or n.channel_id is null
      or ac.workspace_id = p_workspace_id
    )
  order by n.created_at desc
  limit v_limit offset v_offset;
end;
$$;

comment on function public.get_workspace_notifications(uuid, varchar, int, int, boolean) is
'Returns notifications for the authenticated caller, optionally filtered by workspace, with workspace/heading context, pagination, read/unread filtering, and channel/document access checks via internal.accessible_channels.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.get_workspace_notifications(p_user_id uuid, p_workspace_id character varying, p_limit integer, p_offset integer, p_is_read boolean) SET search_path = public;

-- Signed-in only (#755): close public and anon.
revoke execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) from public, anon;
grant execute on function public.get_workspace_notifications(uuid, character varying, integer, integer, boolean) to authenticated;


-- ============================================================================
-- File: 07-3-notification-broadcast.sql
-- ============================================================================

-- -----------------------------------------------------------------------------
-- Notification Broadcast Trigger
-- -----------------------------------------------------------------------------
-- Description: Broadcasts notification changes to user-specific topics for
-- efficient realtime updates with workspace context.
--
-- Architecture Choice: User-Specific Broadcast (Option C)
--
-- Why this approach:
--   1. O(1) routing per event - no server-side filtering overhead
--   2. Events go ONLY to the intended user's topic
--   3. Includes workspace_id so client can filter by workspace if needed
--   4. More efficient than postgres_changes at scale
--
-- Trade-off: Uses separate channel from workspace channel, but this is
-- the most efficient approach for user-specific notifications.
--
-- Reference: https://supabase.com/blog/realtime-broadcast-from-database
-- -----------------------------------------------------------------------------

-- Trigger function to broadcast notification changes to user-specific topics
CREATE OR REPLACE FUNCTION public.broadcast_notification_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  topic TEXT;
  user_id UUID;
  workspace_id_val VARCHAR(36);
  payload JSONB;
BEGIN
  -- Coalesced bulk mark-as-read (advance_read_cursor / mark_workspace_notifications_as_read)
  -- emits one BULK_READ event; skip per-row broadcasts and channel lookups (#858).
  -- Deleting an already-read notification does not change unread counts either.
  IF current_setting('app.suppress_notification_broadcast', true) = 'on'
     OR (TG_OP = 'DELETE' AND OLD.readed_at IS NOT NULL)
  THEN
    RETURN NULL;
  END IF;

  -- Determine the user ID based on the operation
  IF TG_OP = 'DELETE' THEN
    user_id := OLD.receiver_user_id;
  ELSE
    user_id := NEW.receiver_user_id;
  END IF;

  -- Get workspace_id from the channel (for workspace context)
  IF TG_OP = 'DELETE' THEN
    SELECT c.workspace_id INTO workspace_id_val
    FROM public.channels c
    WHERE c.id = OLD.channel_id;
  ELSE
    SELECT c.workspace_id INTO workspace_id_val
    FROM public.channels c
    WHERE c.id = NEW.channel_id;
  END IF;

  -- Build the topic for this user's notifications
  topic := 'notifications:' || user_id::TEXT;

  -- Build payload with workspace context
  payload := jsonb_build_object(
    'event', TG_OP,
    'workspace_id', workspace_id_val,
    'record', CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END,
    'old_record', CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END
  );

  -- Private broadcast: subscribers are authorized via the
  -- `notifications_topic_access` policy on realtime.messages below.
  -- Without `private := TRUE`, anyone who learns a user UUID (logs,
  -- attribution headers, public profile, invite links) can subscribe
  -- to `notifications:<uid>` and receive that user's notifications.
  PERFORM realtime.send(
    payload,
    TG_OP,      -- event name: INSERT, UPDATE, DELETE
    topic,      -- topic: notifications:{user_id}
    TRUE        -- private: true (auth-gated by RLS on realtime.messages)
  );

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.broadcast_notification_changes() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.broadcast_notification_changes() IS
'Broadcasts notification changes to private user-specific topics with workspace context.
Benefits:
- O(1) routing per event (no server-side filtering)
- Includes workspace_id for client-side filtering if needed
- Direct delivery to intended recipient only
- Subscribers authorized by realtime.messages RLS (notifications_topic_access).';

-- Create the trigger on notifications table
DROP TRIGGER IF EXISTS broadcast_notification_changes_trigger ON public.notifications;

CREATE TRIGGER broadcast_notification_changes_trigger
AFTER INSERT OR UPDATE OR DELETE
ON public.notifications
FOR EACH ROW
EXECUTE FUNCTION public.broadcast_notification_changes();

COMMENT ON TRIGGER broadcast_notification_changes_trigger ON public.notifications IS
'Triggers broadcast of notification changes to the receiver user topic with workspace context.';

-- -----------------------------------------------------------------------------
-- Authorization for private notification topic subscriptions
-- -----------------------------------------------------------------------------
-- When `realtime.send(..., private := TRUE)` writes to a topic, Supabase
-- Realtime gates subscriptions through RLS on `realtime.messages`. Without
-- a policy, all private subscriptions for `notifications:*` are denied.
--
-- Rule: an authenticated user may subscribe ONLY to their own per-user
-- topic, i.e. `notifications:<auth.uid()>`. No cross-user leakage.

-- Conditional because `realtime.messages` is owned by `supabase_realtime_admin`,
-- and the seed runs as `postgres`, which is not a member of that role. Current
-- images already ship RLS enabled here, so an unconditional ALTER aborts the
-- whole reset with `42501 must be owner of table messages`.
DO $$
BEGIN
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'realtime.messages'::regclass) THEN
        EXECUTE 'ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY';
    END IF;
END $$;

DROP POLICY IF EXISTS "notifications_topic_access" ON realtime.messages;

CREATE POLICY "notifications_topic_access"
ON realtime.messages
FOR SELECT
TO authenticated
USING (
  realtime.messages.topic = 'notifications:' || (select auth.uid())::text
);

-- A line comment, not comment on policy: that statement needs ownership of
-- realtime.messages and the seeding postgres role does not have it.
--
-- notifications_topic_access: allows authenticated users to subscribe to their
-- own per-user notification topic (notifications:<auth.uid()>). Pairs with
-- broadcast_notification_changes() which sends with private := TRUE.

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.broadcast_notification_changes() SET search_path = public;


-- ============================================================================
-- File: 07-4-push-notifications-pgmq.sql
-- ============================================================================

-- -----------------------------------------------------------------------------
-- Push Notifications Schema (pgmq Consumer Architecture)
-- -----------------------------------------------------------------------------
-- Production-ready push notification system using pgmq for reliability.
--
-- ARCHITECTURE (v2 - pgmq Consumer):
--   Database Trigger → pgmq queue → Backend Consumer → BullMQ → Web Push API
--
-- WHY pgmq INSTEAD OF pg_net?
--   ✅ Never lose messages (queue persists even if backend is down)
--   ✅ No exposed HTTP endpoint (security improvement)
--   ✅ Auto-retry built into queue semantics
--   ✅ Same pattern as document_views and message_counter (consistency)
--   ✅ $0 cost at any scale
--   ⚠️ 2-5 second delay (acceptable for push notifications)
--
-- MIGRATION FROM v1 (pg_net):
--   - Old trigger replaced with enqueue_push_notification
--   - Backend consumer polls queue every 2 seconds
--   - HTTP endpoint (/api/push/send) has been removed
--
-- DEPLOYMENT CHECKLIST:
--   1. Run this migration
--   2. Deploy backend with pgmq consumer
--   3. Verify queue is being consumed (check queue depth)
--   4. Remove pg_net dependency after 1 week of stable operation
--
-- @see docs/PUSH_NOTIFICATION_PGMQ.md for detailed architecture
-- -----------------------------------------------------------------------------

-- =============================================================================
-- 1. Create pgmq Queue for Push Notifications
-- =============================================================================
-- Queue stores notification events until backend consumes them

select from pgmq.create('push_notifications');

comment on table pgmq.q_push_notifications is
'Queue for push notification events. Consumed by hocuspocus.server backend.
Events are processed in order and archived after successful processing.';

-- =============================================================================
-- 2. Push Subscriptions Table
-- =============================================================================
-- Stores browser/device push subscription credentials per user

create table if not exists public.push_subscriptions (
    id uuid default gen_random_uuid() primary key,
    user_id uuid not null references public.users(id) on delete cascade,
    device_id text not null,
    device_name text,
    platform text check (platform in ('web', 'ios', 'android', 'desktop')),
    push_credentials jsonb not null,
    is_active boolean default true not null,
    failed_count int default 0 not null,
    last_error text,
    last_used_at timestamptz,
    created_at timestamptz default now() not null,
    updated_at timestamptz default now() not null,

    constraint unique_user_device unique (user_id, device_id),
    constraint push_subscriptions_endpoint_https check (coalesce(push_credentials->>'endpoint', '') ~ '^https://')
);

create index if not exists idx_push_subscriptions_user_active
    on public.push_subscriptions(user_id)
    where is_active = true;

create index if not exists idx_push_subscriptions_cleanup
    on public.push_subscriptions(is_active, failed_count)
    where is_active = false or failed_count > 3;

alter table public.push_subscriptions enable row level security;

-- FOR ALL with no WITH CHECK reuses USING for INSERT, so an erased account
-- (users.deleted_at set) can neither read nor write a row with its live token (#579).
drop policy if exists "Users can manage own subscriptions" on public.push_subscriptions;
create policy "Users can manage own subscriptions" on public.push_subscriptions
    for all using (
        (select auth.uid()) = user_id
        and exists (
            select 1
              from public.users u
             where u.id = (select auth.uid())
               and u.deleted_at is null
        )
    );

comment on table public.push_subscriptions is
'Browser/device push notification subscriptions per user';

-- Updated_at trigger
create or replace function update_push_subscriptions_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

drop trigger if exists trigger_push_subscriptions_updated_at on public.push_subscriptions;
create trigger trigger_push_subscriptions_updated_at
    before update on public.push_subscriptions
    for each row execute function update_push_subscriptions_updated_at();


-- =============================================================================
-- 3. Helper Functions
-- =============================================================================

-- Check if user has push notifications enabled
create or replace function internal.is_push_enabled(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select coalesce(
        (notification_preferences->>'push_enabled')::boolean,
        true  -- Default to enabled
    )
    from public.users
    where id = p_user_id;
$$;

-- Get user's notification preferences
create or replace function internal.get_push_preferences(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
    select notification_preferences
    from public.users
    where id = p_user_id;
$$;

-- Shared half-open [start, end) quiet-hours evaluator (empty when start = end).
-- Returns the timestamptz when the active quiet window ends, or null outside quiet hours.
create or replace function internal.quiet_hours_end_at(
    p_prefs jsonb,
    p_at timestamptz default now()
)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
    v_quiet_enabled boolean := false;
    v_tz text;
    v_local timestamp;
    v_time time;
    v_start time;
    v_end time;
begin
    if p_prefs is null then
        return null;
    end if;

    begin
        v_quiet_enabled := coalesce((p_prefs->>'quiet_hours_enabled')::boolean, false);
    exception when data_exception then
        return null;
    end;

    if not v_quiet_enabled then
        return null;
    end if;

    v_tz := coalesce(nullif(p_prefs->>'timezone', ''), 'UTC');
    begin
        v_local := p_at at time zone v_tz;
    exception when data_exception then
        v_tz := 'UTC';
        v_local := p_at at time zone 'UTC';
    end;

    begin
        v_start := coalesce(nullif(p_prefs->>'quiet_hours_start', ''), '22:00')::time;
    exception when data_exception then
        v_start := '22:00'::time;
    end;

    begin
        v_end := coalesce(nullif(p_prefs->>'quiet_hours_end', ''), '08:00')::time;
    exception when data_exception then
        v_end := '08:00'::time;
    end;

    v_time := v_local::time;
    if (v_start < v_end and v_time >= v_start and v_time < v_end)
       or (v_start > v_end and (v_time >= v_start or v_time < v_end))
    then
        return (
            date_trunc('day', v_local) + v_end
            + case
                  when date_trunc('day', v_local) + v_end <= v_local
                  then interval '1 day'
                  else interval '0'
              end
        ) at time zone v_tz;
    end if;

    return null;
end;
$$;

-- Check if current time is within user's quiet hours (delegates to shared half-open helper).
create or replace function internal.is_quiet_hours(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select coalesce(
        (select internal.quiet_hours_end_at(u.notification_preferences, now()) is not null
           from public.users u
          where u.id = p_user_id),
        false
    );
$$;

-- Same rule as internal.is_user_online in 10-1-func-users.sql. Seed runs 10-1 later, so its body wins. Edit both.
create or replace function internal.is_user_online(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select exists (
        select 1
        from public.users
        where id = p_user_id
        and status = 'ONLINE'
        and online_at > now() - interval '2 minutes'
    );
$$;

-- Only definer code and the service role call these helpers (#469).
revoke all on function internal.is_push_enabled(uuid) from public, anon, authenticated;
revoke all on function internal.get_push_preferences(uuid) from public, anon, authenticated;
revoke all on function internal.quiet_hours_end_at(jsonb, timestamptz) from public, anon, authenticated;
revoke all on function internal.is_quiet_hours(uuid) from public, anon, authenticated;
revoke all on function internal.is_user_online(uuid) from public, anon, authenticated;


-- =============================================================================
-- 4. Enqueue Push Notification (replaces pg_net HTTP call)
-- =============================================================================
-- Trigger function that enqueues notification to pgmq instead of HTTP

create or replace function public.enqueue_push_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_receiver_id uuid;
    v_sender_name text;
    v_sender_avatar text;
    v_prefs jsonb;
    v_status public.user_status;
    v_online_at timestamptz;
    v_deleted_at timestamptz;
    v_notify_type text;
    v_has_subscriptions boolean;
    v_action_url text;
begin
    v_receiver_id := new.receiver_user_id;

    -- Don't notify self
    if v_receiver_id = new.sender_user_id then
        return new;
    end if;

    -- Single receiver lookup: erasure, push_enabled, online lease, quiet hours, per-type prefs.
    select u.notification_preferences, u.status, u.online_at, u.deleted_at
      into v_prefs, v_status, v_online_at, v_deleted_at
      from public.users u
     where u.id = v_receiver_id;

    if not found or v_deleted_at is not null then
        return new;
    end if;

    -- Check if user has push enabled (default true)
    if not coalesce((v_prefs->>'push_enabled')::boolean, true) then
        return new;
    end if;

    -- Same online lease as internal.is_user_online: ONLINE and heartbeat < 2 minutes old.
    if v_status = 'ONLINE' and v_online_at is not null and v_online_at > now() - interval '2 minutes' then
        return new;
    end if;

    -- Half-open [start, end) quiet hours shared with email rollover.
    if internal.quiet_hours_end_at(v_prefs, now()) is not null then
        return new;
    end if;

    v_notify_type := new.type::text;

    -- Explicit allowlist: ungated notification categories do not push by accident.
    case v_notify_type
        when 'mention', 'channel_event' then
            if not coalesce((v_prefs->>'push_mentions')::boolean, true) then
                return new;
            end if;
        when 'reply' then
            if not coalesce((v_prefs->>'push_replies')::boolean, true) then
                return new;
            end if;
        when 'reaction' then
            if not coalesce((v_prefs->>'push_reactions')::boolean, false) then
                return new;
            end if;
        when 'content_change' then
            if not coalesce((v_prefs->>'push_content_changes')::boolean, false) then
                return new;
            end if;
        when 'message', 'system_alert' then
            null;
        else
            return new;
    end case;

    -- Check if user has any active push subscriptions
    select exists(
        select 1 from public.push_subscriptions
        where user_id = v_receiver_id and is_active = true
    ) into v_has_subscriptions;

    if not v_has_subscriptions then
        return new;
    end if;

    -- Get sender info (system / REST notifications have null sender_user_id)
    if new.sender_user_id is not null then
        select
            coalesce(full_name, username, 'Someone'),
            avatar_url
        into v_sender_name, v_sender_avatar
        from public.users
        where id = new.sender_user_id;
    end if;

    v_sender_name := coalesce(v_sender_name, 'docs.plus');

    -- Build action URL
    v_action_url := coalesce(new.action_url, '');

    -- =========================================================================
    -- ENQUEUE TO pgmq (instead of pg_net HTTP call)
    -- Backend consumer will process this and send via Web Push API
    -- =========================================================================

    perform pgmq.send(
        queue_name := 'push_notifications',
        msg := jsonb_build_object(
            'notification_id', new.id,
            'message_id', new.message_id,
            'user_id', v_receiver_id,
            'type', v_notify_type,
            'sender_name', v_sender_name,
            'sender_avatar', v_sender_avatar,
            'message_preview', coalesce(new.message_preview, ''),
            'action_url', v_action_url,
            'channel_id', new.channel_id,
            'enqueued_at', now()
        )
    );

    return new;
end;
$$;

revoke all on function public.enqueue_push_notification() from public, anon, authenticated;

comment on function public.enqueue_push_notification() is
'Enqueues push notification to pgmq queue for backend consumption.
Replaces pg_net HTTP approach for better reliability and security.';

-- Drop old trigger and create new one
drop trigger if exists trigger_send_push_notification on public.notifications;
drop trigger if exists trigger_enqueue_push_notification on public.notifications;
create trigger trigger_enqueue_push_notification
    after insert on public.notifications
    for each row execute function public.enqueue_push_notification();


-- =============================================================================
-- 5. Consumer RPC Functions (called by backend)
-- =============================================================================
-- Backend calls this RPC to read and process queue messages

drop function if exists public.consume_push_queue(int, int);

create or replace function public.consume_push_queue(
    p_batch_size int default 50,
    p_visibility_timeout int default 30
)
returns table (
    msg_id bigint,
    read_ct integer,
    payload jsonb,
    enqueued_at timestamptz
)
language sql
security definer
set search_path = public
as $$
    select
        m.msg_id,
        m.read_ct,
        m.message as payload,
        m.enqueued_at
    from pgmq.read(
        queue_name := 'push_notifications',
        vt := p_visibility_timeout,
        qty := p_batch_size
    ) m;
$$;

comment on function public.consume_push_queue(int, int) is
'Reads push notification messages from pgmq queue including read_ct for poison-message caps.
Called by backend consumer service. Returns batch of messages with visibility timeout.';

-- Service role only (the backend uses the service key).
revoke all on function public.consume_push_queue(int, int) from public, anon, authenticated;
grant execute on function public.consume_push_queue(int, int) to service_role;


-- Acknowledge processed message (delete from queue so archive does not grow unbounded)
create or replace function public.ack_push_message(p_msg_id bigint)
returns boolean
language sql
security definer
set search_path = public
as $$
    select pgmq.delete('push_notifications', p_msg_id);
$$;

comment on function public.ack_push_message(bigint) is
'Acknowledges a push notification message was processed successfully and deletes it from the queue.';

revoke all on function public.ack_push_message(bigint) from public, anon, authenticated;
grant execute on function public.ack_push_message(bigint) to service_role;


-- Atomic strike counter for push delivery failures (#859).
-- Increments failed_count, saves truncated last_error, and flips is_active = false at >= 5
-- in one locked UPDATE so concurrent sends cannot race lost increments or double-count metrics.
create or replace function public.record_push_subscription_failure(
    p_subscription_id uuid,
    p_error text
)
returns table (
    failed_count int,
    is_active boolean,
    deactivated boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_was_active boolean;
    v_failed_count int;
    v_is_active boolean;
begin
    select ps.is_active
      into v_was_active
      from public.push_subscriptions ps
     where ps.id = p_subscription_id
       for update;

    if not found then
        return;
    end if;

    update public.push_subscriptions ps
       set failed_count = ps.failed_count + 1,
           last_error = left(coalesce(p_error, ''), 500),
           is_active = case when ps.failed_count + 1 >= 5 then false else ps.is_active end,
           updated_at = now()
     where ps.id = p_subscription_id
    returning ps.failed_count, ps.is_active
         into v_failed_count, v_is_active;

    return query select v_failed_count, v_is_active, (v_was_active and not v_is_active);
end;
$$;

comment on function public.record_push_subscription_failure(uuid, text) is
'Atomically increments failed_count, stores truncated last_error, and deactivates a push subscription at >= 5 failures. Service role only.';

revoke all on function public.record_push_subscription_failure(uuid, text) from public, anon, authenticated;
grant execute on function public.record_push_subscription_failure(uuid, text) to service_role;


-- =============================================================================
-- 6. Subscription Management Functions
-- =============================================================================

create or replace function public.register_push_subscription(
    p_device_id text,
    p_device_name text,
    p_platform text,
    p_push_credentials jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
    v_subscription_id uuid;
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;

    -- Definer skips the policy, so refuse an erased account first (#579).
    if exists (
        select 1
          from public.users u
         where u.id = v_user_id
           and u.deleted_at is not null
    ) then
        return null;
    end if;

    if coalesce(p_push_credentials->>'endpoint', '') !~ '^https://' then
        raise exception 'invalid_push_endpoint' using errcode = '22023';
    end if;

    insert into public.push_subscriptions (
        user_id, device_id, device_name, platform, push_credentials, is_active
    ) values (
        v_user_id, p_device_id, p_device_name, p_platform, p_push_credentials, true
    )
    on conflict (user_id, device_id) do update set
        device_name = excluded.device_name,
        platform = excluded.platform,
        push_credentials = excluded.push_credentials,
        is_active = true,
        failed_count = 0,
        last_error = null,
        updated_at = now()
    returning id into v_subscription_id;

    -- Cap active push devices at 20 per user; deactivate oldest beyond 20 (#856).
    update public.push_subscriptions
       set is_active = false,
           updated_at = now()
     where id in (
         select id
           from public.push_subscriptions
          where user_id = v_user_id
            and is_active = true
            and id <> v_subscription_id
          order by coalesce(last_used_at, updated_at, created_at) desc, created_at desc, id desc
          offset 19
     );

    return v_subscription_id;
end;
$$;

comment on function public.register_push_subscription(text, text, text, jsonb) is
'Registers or updates a push subscription for the current user.';


create or replace function public.unregister_push_subscription(p_device_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.push_subscriptions
    set is_active = false, updated_at = now()
    where user_id = auth.uid() and device_id = p_device_id;

    return found;
end;
$$;

comment on function public.unregister_push_subscription(text) is
'Deactivates a push subscription for the current user.';

revoke all on function public.register_push_subscription(text, text, text, jsonb) from public, anon;
revoke all on function public.unregister_push_subscription(text) from public, anon;
grant execute on function public.register_push_subscription(text, text, text, jsonb) to authenticated, service_role;
grant execute on function public.unregister_push_subscription(text) to authenticated, service_role;


-- =============================================================================
-- 7. Admin/Monitoring Functions
-- =============================================================================

-- 7a. Push queue stats (pipeline health via pgmq.metrics — no archive table scan)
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

comment on function public.get_push_queue_stats() is
'Returns push notification system health including queue status, archive stats, and subscription stats.';

-- Admin-only: queue depth + global subscription stats are not for any
-- authenticated user. Admin gating happens at the Hocuspocus controller
-- (service_role key); revoke the default public grant so the explicit
-- service_role grant is exclusive.
revoke execute on function public.get_push_queue_stats() from public, anon, authenticated;
grant  execute on function public.get_push_queue_stats() to service_role;


-- 7c. Admin: recent push activity across all users (bypasses RLS)
create or replace function public.admin_get_recent_push_activity(p_limit int default 10)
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
    where ps.is_active = true
    order by ps.last_used_at desc nulls last
    limit p_limit;
end;
$$;

comment on function public.admin_get_recent_push_activity(int) is
'Returns recent push subscription activity across all users. Admin-only, bypasses RLS.';

revoke execute on function public.admin_get_recent_push_activity(int) from public, anon;
grant execute on function public.admin_get_recent_push_activity(int) to authenticated;


-- 7d. Admin: failed push subscriptions across all users (bypasses RLS)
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

comment on function public.admin_get_failed_push_subs(int) is
'Returns failed push subscriptions across all users. Admin-only, bypasses RLS.';

revoke execute on function public.admin_get_failed_push_subs(int) from public, anon;
grant execute on function public.admin_get_failed_push_subs(int) to authenticated;


-- 7e. All-queue pgmq metrics (push + email) for the observability exporter
create or replace function public.get_pgmq_queue_metrics()
returns table (
    queue_name text,
    queue_length bigint,
    oldest_msg_age_sec integer,
    total_messages bigint
)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
    return query
    select
        m.queue_name,
        m.queue_length,
        m.oldest_msg_age_sec,
        m.total_messages
    from pgmq.metrics_all() m;
end;
$$;

comment on function public.get_pgmq_queue_metrics() is
'Returns per-queue pgmq depth, oldest message age, and lifetime message count for monitoring.';

-- Queue depth is infrastructure state, not user data. Admin gating happens at
-- the Hocuspocus controller (service_role key); revoke the default public
-- grant so the explicit service_role grant is exclusive.
revoke execute on function public.get_pgmq_queue_metrics() from public, anon, authenticated;
grant  execute on function public.get_pgmq_queue_metrics() to service_role;


-- =============================================================================
-- 8. Cleanup Stale Subscriptions (pg_cron job)
-- =============================================================================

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

comment on function internal.cleanup_push_subscriptions() is
'Cleans up stale push subscriptions. Run via pg_cron daily.';

revoke all on function internal.cleanup_push_subscriptions() from public, anon, authenticated;
grant execute on function internal.cleanup_push_subscriptions() to service_role;


-- =============================================================================
-- 9. Drop Deprecated Functions (from pg_net architecture)
-- =============================================================================
-- These functions are no longer needed with pgmq Consumer architecture

drop function if exists public.send_push_notification() cascade;
drop function if exists internal.get_push_config() cascade;
drop function if exists public.set_push_config(text, text) cascade;

-- Prod-only leftovers that no repo file creates (#320). Schema public only:
-- internal.cleanup_push_subscriptions() runs the live cron job and must stay.
-- No CASCADE: a dependent object must stop this, not vanish with it.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array['cleanup_push_subscriptions',
        'get_push_notification_stats','get_push_subscriptions',
        'reset_workspace_unread_counts'])
  loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;

drop table if exists public."PushSentLog";


-- =============================================================================
-- 10. Enable Realtime for Notification Tables
-- =============================================================================
-- NOTE: `notifications` is delivered to clients via the per-user broadcast
-- trigger in 07-3-notification-broadcast.sql (`realtime.send` -> topic
-- `notifications:<user_id>`). Do not also add it to `supabase_realtime`;
-- that double-fans every notification through both postgres_changes and
-- broadcast. Drop it defensively here in case an earlier run added it.

do $$
begin
    if exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and tablename = 'notifications'
    ) then
        alter publication supabase_realtime drop table notifications;
    end if;

    -- No client subscribes to push_subscriptions over Realtime.
    if exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and tablename = 'push_subscriptions'
    ) then
        alter publication supabase_realtime drop table push_subscriptions;
    end if;
end $$;

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run). supabase_admin-owned functions
-- (enqueue_push_notification, consume_push_queue) are pinned by
-- 29-lint-hardening.sql under the appropriate role context.
-- ============================================================
ALTER FUNCTION public.update_push_subscriptions_updated_at() SET search_path = public;
ALTER FUNCTION public.ack_push_message(p_msg_id bigint) SET search_path = public;
ALTER FUNCTION public.register_push_subscription(p_device_id text, p_device_name text, p_platform text, p_push_credentials jsonb) SET search_path = public;
ALTER FUNCTION public.unregister_push_subscription(p_device_id text) SET search_path = public;
ALTER FUNCTION public.get_push_queue_stats() SET search_path = public;
ALTER FUNCTION public.admin_get_recent_push_activity(p_limit integer) SET search_path = public;
ALTER FUNCTION public.admin_get_failed_push_subs(p_limit integer) SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.update_push_subscriptions_updated_at() SECURITY DEFINER;


-- ============================================================================
-- File: 07-5-email-notifications-pgmq.sql
-- ============================================================================

-- =============================================================================
-- Email Notifications Schema (pgmq Architecture)
-- =============================================================================
--
-- ARCHITECTURE:
--   Notification Insert → email_queue table → pgmq queue → Backend Consumer → SMTP
--
-- WHY pgmq INSTEAD OF pg_net?
--   ✅ Never lose messages (queue persists even if backend is down)
--   ✅ No exposed HTTP endpoint (security improvement)
--   ✅ Auto-retry built into queue semantics
--   ✅ Same pattern as push notifications (consistency)
--   ✅ $0 cost at any scale
--
-- REQUIRES:
--   - 14-realtime-replica.sql (pgmq extension)
--
-- @see docs/NOTIFICATION_ARCHITECTURE_COMPARISON.md
-- =============================================================================


-- =============================================================================
-- 1. Email Queue Table (source of truth for scheduled emails)
-- =============================================================================

create table if not exists public.email_queue (
    id uuid default gen_random_uuid() primary key,
    notification_id uuid references public.notifications(id) on delete cascade,
    user_id uuid not null references public.users(id) on delete cascade,
    workspace_id varchar(36),
    email_type text not null check (email_type in ('immediate', 'digest', 'fallback')),
    status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed', 'skipped')),
    scheduled_for timestamptz not null default now(),
    attempts int default 0 not null,
    sent_at timestamptz,
    error_message text,
    created_at timestamptz default now() not null
);

create index if not exists idx_email_queue_notification_id
    on public.email_queue(notification_id);

create index if not exists idx_email_queue_pending_type_sched
    on public.email_queue(email_type, scheduled_for)
    where status = 'pending';

create index if not exists idx_email_queue_status_created
    on public.email_queue(status, created_at);

create index if not exists idx_email_queue_user
    on public.email_queue(user_id, status);

create index if not exists idx_email_queue_user_sent_immediate
    on public.email_queue(user_id, sent_at desc)
    where status = 'sent' and email_type = 'immediate';

create index if not exists idx_email_queue_workspace_sent_immediate
    on public.email_queue(workspace_id, sent_at desc)
    where status = 'sent' and email_type = 'immediate';

alter table public.email_queue enable row level security;

drop policy if exists "Users can view own email queue" on public.email_queue;
create policy "Users can view own email queue" on public.email_queue
    for select using ((select auth.uid()) = user_id);

comment on table public.email_queue is 'Queue for email notifications with scheduling support';


-- =============================================================================
-- 1b. Email Bounces Table (deliverability tracking)
-- =============================================================================
-- Tracks hard/soft bounces and complaints from email providers.
-- Hard bounces auto-suppress future sends to that address.

create table if not exists public.email_bounces (
    id uuid default gen_random_uuid() primary key,
    email text not null,
    bounce_type text not null check (bounce_type in ('hard', 'soft', 'complaint')),
    provider text,
    reason text,
    created_at timestamptz default now() not null
);

create index if not exists idx_email_bounces_email
    on public.email_bounces(email, created_at desc)
    where bounce_type in ('hard', 'complaint');

alter table public.email_bounces enable row level security;

comment on table public.email_bounces is 'Tracks email bounces and complaints for deliverability management';


-- =============================================================================
-- 2. Create pgmq Queue for Email
-- =============================================================================

select pgmq.create_non_partitioned('email_notifications_queue');

comment on table pgmq.q_email_notifications_queue is
'pgmq queue for email notification delivery. Consumed by hocuspocus-worker.';


-- =============================================================================
-- 3. Helper Functions
-- =============================================================================

create or replace function internal.is_email_enabled(p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
    select coalesce(
        (notification_preferences->>'email_enabled')::boolean,
        false
    )
    from public.users
    where id = p_user_id;
$$;

create or replace function internal.get_email_preferences(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
    select notification_preferences
    from public.users
    where id = p_user_id;
$$;

-- Email category allowlist shared by queue trigger, immediate worker, and digest compiler.
-- Excludes message, system_alert, and unallowlisted types (#857).
create or replace function internal.is_email_category_enabled(
    p_prefs jsonb,
    p_type public.notification_category
)
returns boolean
language sql
immutable
set search_path = public
as $$
    select case
        when p_type::text in ('mention', 'channel_event') then coalesce((p_prefs->>'email_mentions')::boolean, true)
        when p_type::text = 'reply' then coalesce((p_prefs->>'email_replies')::boolean, true)
        when p_type::text = 'reaction' then coalesce((p_prefs->>'email_reactions')::boolean, false)
        when p_type::text = 'content_change' then coalesce((p_prefs->>'email_content_changes')::boolean, true)
        else false
    end;
$$;

comment on function internal.is_email_category_enabled(jsonb, public.notification_category) is
'Explicit email category allowlist and preference default resolver shared by queue_email_notification, process_email_queue, and compile_digest_emails.';


-- Check if an email address is suppressed due to hard bounces or complaints
-- (last 90 days, ignoring bounces older than the user's latest email_reenabled_at).
create or replace function internal.is_email_suppressed(p_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists(
        select 1 from public.email_bounces
        where email = lower(p_email)
          and bounce_type in ('hard', 'complaint')
          and created_at > greatest(
              now() - interval '90 days',
              coalesce(
                  (select max(u.email_reenabled_at)
                     from public.users u
                    where lower(u.email) = lower(p_email)),
                  '-infinity'::timestamptz
              )
          )
    );
$$;


-- Per-user and per-document daily email rate limit check
create or replace function internal.check_email_rate_limit(
    p_user_id uuid,
    p_max_per_day int default 50,
    p_workspace_id varchar default null,
    p_max_per_doc_per_day int default 200
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    -- Counts immediate rows only. One digest marks one row per notification
    -- 'sent', so counting every row made a 60-notification digest read as 60
    -- emails. Enforces both per-user (50/day) and per-document (200/day) caps.
    select coalesce(
        (select count(*) < p_max_per_day
         from public.email_queue
         where user_id = p_user_id
           and status = 'sent'
           and email_type = 'immediate'
           and sent_at > now() - interval '24 hours'),
        true
    )
    and (
        p_workspace_id is null
        or coalesce(
            (select count(*) < p_max_per_doc_per_day
             from public.email_queue
             where workspace_id = p_workspace_id
               and status = 'sent'
               and email_type = 'immediate'
               and sent_at > now() - interval '24 hours'),
            true
        )
    );
$$;


-- Mask an email address for display: john.doe@example.com → j***@example.com
create or replace function internal.mask_email(p_email text)
returns text
language sql
immutable
as $$
    select
        case
            when p_email is null or p_email = '' then ''
            when position('@' in p_email) = 0 then '***'
            else left(split_part(p_email, '@', 1), 1) || '***@' || split_part(p_email, '@', 2)
        end;
$$;

comment on function internal.mask_email(text) is
'Masks an email address for display, showing only first char and domain.';


-- Clear bounce info from a user's notification preferences
create or replace function internal.clear_email_bounce_info(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.users
    set notification_preferences = notification_preferences - 'email_bounce_info'
    where id = p_user_id
      and notification_preferences ? 'email_bounce_info';
end;
$$;

comment on function internal.clear_email_bounce_info(uuid) is
'Removes email_bounce_info from user notification preferences after re-enable or email update.';

-- Only definer code and the service role call these helpers (#469).
revoke all on function internal.is_email_enabled(uuid) from public, anon, authenticated;
revoke all on function internal.get_email_preferences(uuid) from public, anon, authenticated;
revoke all on function internal.is_email_category_enabled(jsonb, public.notification_category) from public, anon, authenticated;
revoke all on function internal.mask_email(text) from public, anon, authenticated;
revoke all on function internal.is_email_suppressed(text) from public, anon, authenticated;
revoke all on function internal.check_email_rate_limit(uuid, int, varchar, int) from public, anon, authenticated;
revoke all on function internal.clear_email_bounce_info(uuid) from public, anon, authenticated;
grant execute on function internal.is_email_category_enabled(jsonb, public.notification_category) to service_role;
grant execute on function internal.is_email_suppressed(text) to service_role;
grant execute on function internal.check_email_rate_limit(uuid, int, varchar, int) to service_role;
grant execute on function internal.clear_email_bounce_info(uuid) to service_role;


-- Record a bounce event and auto-suppress on hard bounce
create or replace function public.record_email_bounce(
    p_email text,
    p_bounce_type text,
    p_provider text default null,
    p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_id uuid;
    v_user_id uuid;
    v_masked_email text;
begin
    if p_bounce_type not in ('hard', 'soft', 'complaint') then
        raise exception 'Invalid bounce_type: %. Must be hard, soft, or complaint.', p_bounce_type;
    end if;

    insert into public.email_bounces (email, bounce_type, provider, reason)
    values (lower(p_email), p_bounce_type, p_provider, p_reason)
    returning id into v_id;

    -- Auto-disable email notifications and notify user on hard bounce / complaint
    if p_bounce_type in ('hard', 'complaint') then
        -- Find the user
        select id into v_user_id
        from public.users
        where lower(email) = lower(p_email);

        if v_user_id is not null then
            v_masked_email := internal.mask_email(p_email);

            -- Disable email + store bounce info in preferences
            update public.users
            set notification_preferences = notification_preferences || jsonb_build_object(
                'email_enabled', false,
                'email_bounce_info', jsonb_build_object(
                    'email', v_masked_email,
                    'reason', coalesce(p_reason, 'Email delivery failed'),
                    'bounced_at', now()::text
                )
            )
            where id = v_user_id;

            -- Insert system_alert notification so user sees it in-app.
            -- There is no /settings route: a path would open a pad named
            -- "settings". The hash opens the Settings panel, like the email footer.
            insert into public.notifications (
                receiver_user_id,
                sender_user_id,
                type,
                message_preview,
                action_url,
                created_at
            ) values (
                v_user_id,
                null,
                'system_alert',
                'Email delivery to ' || v_masked_email || ' failed. Your email notifications have been paused. Tap to review.',
                '/#settings?tab=notifications',
                now()
            );
        end if;
    end if;

    return v_id;
end;
$$;

comment on function public.record_email_bounce(text, text, text, text) is
'Records an email bounce/complaint. Hard bounces auto-disable email, store bounce info, and notify user.';


-- =============================================================================
-- 4. Queue Email on Notification Insert
-- =============================================================================

create or replace function public.queue_email_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    prefs jsonb;
    email_frequency text;
    queue_type text;
    schedule_time timestamptz;
    user_tz text;
    v_now_local timestamp;
    v_sched_local timestamp;
    v_quiet_end_at timestamptz;
    v_workspace_id varchar(36);
begin
    if tg_op != 'INSERT' then
        return new;
    end if;

    prefs := internal.get_email_preferences(new.receiver_user_id);

    if not coalesce((prefs->>'email_enabled')::boolean, false) then
        return new;
    end if;

    if not internal.is_email_category_enabled(prefs, new.type) then
        return new;
    end if;

    email_frequency := coalesce(prefs->>'email_frequency', 'daily');
    user_tz := coalesce(nullif(prefs->>'timezone', ''), 'UTC');

    -- Compute local wall-clock timestamp before AT TIME ZONE so DST shifts never move 9:00 AM.
    begin
        v_now_local := now() at time zone user_tz;
    exception when data_exception then
        user_tz := 'UTC';
        v_now_local := now() at time zone 'UTC';
    end;

    if email_frequency = 'weekly' then
        queue_type := 'digest';
        v_sched_local := date_trunc('week', v_now_local) + interval '9 hours';
        if v_sched_local <= v_now_local then
            v_sched_local := v_sched_local + interval '7 days';
        end if;
        schedule_time := v_sched_local at time zone user_tz;
    elsif email_frequency = 'daily'
       or (email_frequency = 'immediate' and new.type::text = 'content_change')
    then
        -- content_change is pinned to digest (preserving weekly above when chosen).
        queue_type := 'digest';
        v_sched_local := date_trunc('day', v_now_local) + interval '9 hours';
        if v_sched_local <= v_now_local then
            v_sched_local := v_sched_local + interval '1 day';
        end if;
        schedule_time := v_sched_local at time zone user_tz;
    elsif email_frequency = 'immediate' then
        queue_type := 'immediate';
        schedule_time := now() + interval '15 minutes';
    else
        return new;
    end if;

    -- Enforce at least a 2-hour gap between sent or processing content_change digests
    -- for the same reader and document (#451, maintainer ruling 2026-10-07).
    -- Protects delayed sends and any future cadence change; greatest() ignores null.
    if new.type::text = 'content_change' then
        schedule_time := greatest(schedule_time, (
            select max(coalesce(eq.sent_at, now())) + interval '2 hours'
              from public.email_queue eq
              join public.notifications n on n.id = eq.notification_id
             where eq.user_id = new.receiver_user_id
               and eq.status in ('processing', 'sent')
               and n.type = 'content_change'
               and n.channel_id = new.channel_id
        ));
    end if;

    -- Quiet Hours for immediate emails: evaluate against scheduled local time and roll
    -- hits into a digest scheduled at the next local quiet_end instead of dropping (#857).
    if queue_type = 'immediate' then
        v_quiet_end_at := internal.quiet_hours_end_at(prefs, schedule_time);
        if v_quiet_end_at is not null then
            queue_type := 'digest';
            schedule_time := v_quiet_end_at;
        end if;
    end if;

    if new.channel_id is not null then
        select c.workspace_id
          into v_workspace_id
          from public.channels c
         where c.id = new.channel_id;
    end if;

    insert into public.email_queue (
        notification_id,
        user_id,
        workspace_id,
        email_type,
        scheduled_for
    ) values (
        new.id,
        new.receiver_user_id,
        v_workspace_id,
        queue_type,
        schedule_time
    );

    return new;
end;
$$;

revoke all on function public.queue_email_notification() from public, anon, authenticated;

drop trigger if exists trigger_queue_email_notification on public.notifications;
create trigger trigger_queue_email_notification
    after insert on public.notifications
    for each row execute function public.queue_email_notification();


-- =============================================================================
-- 5. Process Email Queue → Enqueue to pgmq (pg_cron)
-- =============================================================================
-- This function moves due emails from email_queue to pgmq for backend processing

create or replace function public.process_email_queue()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    pending_email record;
    enqueued int := 0;
    skipped int := 0;
    doc_workspace_id varchar(36);
begin
    for pending_email in
        select
            eq.id as queue_id,
            eq.notification_id,
            eq.user_id,
            eq.workspace_id as eq_workspace_id,
            eq.email_type,
            n.type as notification_type,
            n.message_preview,
            n.channel_id,
            n.message_id,
            n.sender_user_id,
            n.readed_at,
            c.workspace_id as channel_workspace_id,
            m.deleted_at as message_deleted_at,
            u.email as recipient_email,
            u.id as recipient_id,
            u.display_name as recipient_name,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            s.display_name as sender_name,
            s.id as sender_id,
            s.avatar_url as sender_avatar_url,
            s.avatar_updated_at as sender_avatar_updated_at
        from public.email_queue eq
        join public.notifications n on n.id = eq.notification_id
        join public.users u on u.id = eq.user_id
        left join public.channels c on c.id = n.channel_id
        left join public.messages m on m.id = n.message_id
        left join public.users s on s.id = n.sender_user_id
        where eq.status = 'pending'
          and eq.email_type = 'immediate'
          and eq.scheduled_for <= now()
        order by eq.scheduled_for
        limit 100
        for update of eq skip locked
    loop
        -- Skip erased recipients inside the loop so rows never stay stuck pending.
        if pending_email.recipient_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Recipient account deleted'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if user disabled email after queuing.
        if not coalesce((pending_email.recipient_prefs->>'email_enabled')::boolean, false) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email disabled by user'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if user disabled this notification category after queuing.
        if not internal.is_email_category_enabled(pending_email.recipient_prefs, pending_email.notification_type) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Notification type disabled by user'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if the underlying message was soft-deleted.
        if pending_email.message_id is not null and pending_email.message_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Message deleted'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if already read: in the bell, or in the channel (the read cursor passed the message)
        -- A reaction row points at the receiver's own message, so the cursor test would always hit.
        if pending_email.readed_at is not null
           or (pending_email.notification_type <> 'reaction' and exists (
               select 1
                 from public.channel_members cm
                 join public.messages m on m.id = pending_email.message_id
                where cm.channel_id = pending_email.channel_id
                  and cm.member_id = pending_email.user_id
                  and cm.last_read_seq >= m.seq
           )) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Notification already read'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if email address is suppressed (hard bounce or complaint)
        if internal.is_email_suppressed(pending_email.recipient_email) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email address suppressed (hard bounce)'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Resolve documentId (channels.workspace_id, exact case) BEFORE access and rate-limit checks.
        doc_workspace_id := coalesce(pending_email.eq_workspace_id, pending_email.channel_workspace_id);

        -- Skip if recipient lost access to the document (revoked/expired grant, Invite only, or trashed)
        -- or is no longer an active member of a non-PUBLIC channel (#826).
        if not internal.can_access_notification_target(
            pending_email.user_id,
            pending_email.channel_id,
            doc_workspace_id
        ) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Access revoked'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Skip if user (50/day) or document (200/day) exceeded daily immediate rate limit.
        if not internal.check_email_rate_limit(pending_email.user_id, 50, doc_workspace_id, 200) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Daily email rate limit exceeded'
            where id = pending_email.queue_id;
            skipped := skipped + 1;
            continue;
        end if;

        -- Mark as processing
        update public.email_queue
        set status = 'processing',
            attempts = attempts + 1
        where id = pending_email.queue_id;

        -- Enqueue to pgmq for backend consumption
        perform pgmq.send(
            'email_notifications_queue',
            jsonb_build_object(
                'queue_id', pending_email.queue_id::text,
                'to', pending_email.recipient_email,
                'recipient_name', coalesce(pending_email.recipient_name, ''),
                'recipient_id', pending_email.recipient_id::text,
                'sender_name', coalesce(pending_email.sender_name, 'Someone'),
                'sender_id', pending_email.sender_id::text,
                'sender_avatar_url', pending_email.sender_avatar_url,
                'sender_avatar_updated_at', pending_email.sender_avatar_updated_at,
                'notification_type', pending_email.notification_type,
                'message_preview', coalesce(pending_email.message_preview, ''),
                'channel_id', pending_email.channel_id,
                'workspace_id', doc_workspace_id,
                'message_id', pending_email.message_id::text,
                'enqueued_at', now()::text
            )
        );

        enqueued := enqueued + 1;
    end loop;

    return jsonb_build_object(
        'enqueued', enqueued,
        'skipped', skipped,
        'timestamp', now()
    );
end;
$$;

comment on function public.process_email_queue() is
'Moves due immediate emails from email_queue to pgmq for backend consumption. Run via pg_cron.';


-- =============================================================================
-- 5b. Compile Digest Emails → Enqueue to pgmq (pg_cron)
-- =============================================================================
-- Groups pending digest items per user into a single pgmq message.
-- Backend consumer transforms the flat list into Document→Channel→Notification hierarchy.

create or replace function public.compile_digest_emails()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user record;
    v_compiled int := 0;
    v_skipped int := 0;
    v_prepass_batch int := 0;
    v_prepass_loops int := 0;
    v_notifications jsonb;
    v_queue_ids uuid[];
    v_compiled_queue_ids uuid[];
begin
    -- Batched pre-pass: mark due digest items whose notification is already read
    -- or whose message was soft-deleted as skipped without taking one giant write lock.
    loop
        with to_skip as (
            select
                eq.id,
                case
                    when n.message_id is not null and exists (
                        select 1 from public.messages m
                         where m.id = n.message_id and m.deleted_at is not null
                    ) then 'Message deleted'
                    else 'Notification already read'
                end as skip_reason
            from public.email_queue eq
            join public.notifications n on n.id = eq.notification_id
            where eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
              and (
                  n.readed_at is not null
                  or (n.message_id is not null and exists (
                      select 1 from public.messages m
                       where m.id = n.message_id and m.deleted_at is not null
                  ))
                  or (n.type <> 'reaction' and exists (
                      select 1
                        from public.channel_members cm
                        join public.messages m on m.id = n.message_id
                       where cm.channel_id = n.channel_id
                         and cm.member_id = eq.user_id
                         and cm.last_read_seq >= m.seq
                  ))
              )
            order by eq.scheduled_for
            limit 1000
            for update of eq skip locked
        )
        update public.email_queue eq
           set status = 'skipped',
               error_message = ts.skip_reason
          from to_skip ts
         where eq.id = ts.id;

        get diagnostics v_prepass_batch = row_count;
        v_prepass_loops := v_prepass_loops + 1;
        exit when v_prepass_batch < 1000 or v_prepass_loops >= 5;
    end loop;

    -- Process up to 500 users per run (earliest due first) so 9:00 AM spikes stay bounded.
    for v_user in
        with due_users as (
            select
                eq.user_id,
                min(eq.scheduled_for) as earliest_scheduled_for
            from public.email_queue eq
            where eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
            group by eq.user_id
            order by earliest_scheduled_for asc
            limit 500
        )
        select
            du.user_id,
            u.email as recipient_email,
            u.display_name as recipient_name,
            u.avatar_url as recipient_avatar_url,
            u.avatar_updated_at as recipient_avatar_updated_at,
            u.deleted_at as recipient_deleted_at,
            u.notification_preferences as recipient_prefs,
            coalesce(
                u.notification_preferences->>'email_frequency',
                'daily'
            ) as frequency
        from due_users du
        join public.users u on u.id = du.user_id
        order by du.earliest_scheduled_for asc
    loop
        -- Skip erased recipients inside the loop so rows never stay stuck pending.
        if v_user.recipient_deleted_at is not null then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Recipient account deleted'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Skip if user disabled email or still has legacy email_frequency = 'never'.
        if not coalesce((v_user.recipient_prefs->>'email_enabled')::boolean, false)
           or v_user.frequency = 'never'
        then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email disabled by user'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Skip if email suppressed (hard bounce or complaint)
        if internal.is_email_suppressed(v_user.recipient_email) then
            update public.email_queue
            set status = 'skipped',
                error_message = 'Email address suppressed (hard bounce)'
            where user_id = v_user.user_id
              and status = 'pending'
              and email_type = 'digest'
              and scheduled_for <= now();
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Lock and collect queue item IDs
        select array_agg(id)
        into v_queue_ids
        from (
            select eq.id
            from public.email_queue eq
            where eq.user_id = v_user.user_id
              and eq.status = 'pending'
              and eq.email_type = 'digest'
              and eq.scheduled_for <= now()
            for update of eq skip locked
        ) locked_items;

        if v_queue_ids is null or array_length(v_queue_ids, 1) = 0 then
            continue;
        end if;

        -- Evaluate each locked row once, mark skipped rows via UPDATE ... FROM,
        -- and aggregate surviving items for pgmq delivery.
        with evaluated as (
            select
                eq.id as queue_id,
                n.type as notification_type,
                n.sender_user_id,
                n.message_preview,
                n.channel_id,
                n.created_at,
                n.baseline_at,
                c.heading_id,
                c.name as channel_name,
                c.workspace_id as channel_workspace_id,
                c.slug as channel_slug,
                case
                    when n.id is null then 'Notification already read'
                    when not internal.can_access_notification_target(
                        eq.user_id,
                        n.channel_id,
                        eq.workspace_id
                    ) then 'Access revoked'
                    when n.message_id is not null and m.deleted_at is not null then 'Message deleted'
                    when exists (
                        select 1
                          from public.workspace_members wm
                         where wm.workspace_id = coalesce(eq.workspace_id, c.workspace_id)
                           and wm.member_id = eq.user_id
                           and wm.left_at is null
                           and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null)
                    ) then 'Document unfollowed'
                    when not internal.is_email_category_enabled(v_user.recipient_prefs, n.type) then 'Notification type disabled by user'
                    when n.readed_at is not null
                      or (
                          n.type <> 'reaction'
                          and n.message_id is not null
                          and exists (
                              select 1
                                from public.channel_members cm
                               where cm.channel_id = n.channel_id
                                 and cm.member_id = eq.user_id
                                 and cm.last_read_seq >= m.seq
                          )
                      ) then 'Notification already read'
                    else null
                end as skip_reason
            from public.email_queue eq
            left join public.notifications n on n.id = eq.notification_id
            left join public.messages m on m.id = n.message_id
            left join public.channels c on c.id = n.channel_id
            where eq.id = any(v_queue_ids)
        ),
        mark_skipped as (
            update public.email_queue eq
               set status = 'skipped',
                   error_message = e.skip_reason
              from evaluated e
             where eq.id = e.queue_id
               and e.skip_reason is not null
        )
        select
            array_agg(e.queue_id order by e.created_at),
            jsonb_agg(
                jsonb_build_object(
                    -- The server settles each mail's own rows by this, not the whole list.
                    'queue_id', e.queue_id,
                    'notification_type', e.notification_type,
                    'sender_name', coalesce(s.display_name, 'Someone'),
                    'sender_id', e.sender_user_id::text,
                    'sender_avatar_url', s.avatar_url,
                    'sender_avatar_updated_at', s.avatar_updated_at,
                    'message_preview', coalesce(e.message_preview, ''),
                    'channel_id', e.channel_id,
                    -- The digest places a heading chat by this, not by channel_id (#402).
                    'heading_id', e.heading_id,
                    'channel_name', coalesce(e.channel_name, 'General'),
                    'workspace_id', e.channel_workspace_id,
                    'workspace_name', coalesce(w.name, e.channel_slug),
                    'workspace_slug', coalesce(w.slug, e.channel_slug),
                    'created_at', e.created_at,
                    'baseline_at', e.baseline_at
                )
                order by e.created_at
            )
        into v_compiled_queue_ids, v_notifications
        from evaluated e
        left join public.users s on s.id = e.sender_user_id
        left join public.workspaces w on w.id = e.channel_workspace_id
        where e.skip_reason is null;

        -- Skip if nothing to compile
        if v_notifications is null or jsonb_array_length(v_notifications) = 0 then
            v_skipped := v_skipped + 1;
            continue;
        end if;

        -- Mark compiled items as processing
        update public.email_queue
        set status = 'processing',
            attempts = attempts + 1
        where id = any(v_compiled_queue_ids);

        -- Send compiled digest to pgmq as a single message
        perform pgmq.send(
            'email_notifications_queue',
            jsonb_build_object(
                'type', 'digest',
                'recipient_email', v_user.recipient_email,
                'recipient_name', coalesce(v_user.recipient_name, ''),
                'recipient_avatar_url', v_user.recipient_avatar_url,
                'recipient_avatar_updated_at', v_user.recipient_avatar_updated_at,
                'recipient_id', v_user.user_id::text,
                'frequency', v_user.frequency,
                'queue_ids', to_jsonb(v_compiled_queue_ids),
                'notifications', v_notifications,
                'enqueued_at', now()::text
            )
        );

        v_compiled := v_compiled + 1;
    end loop;

    return jsonb_build_object(
        'compiled', v_compiled,
        'skipped', v_skipped,
        'timestamp', now()
    );
end;
$$;

comment on function public.compile_digest_emails() is
'Compiles pending digest notifications per user (up to 500 users per 5-min run, with batched already-read pre-pass and muted-doc/category opt-out filtering) into a single pgmq message. Run via pg_cron.';


-- =============================================================================
-- 6. Consumer Helper: Read Email Queue
-- =============================================================================

drop function if exists public.consume_email_queue(int, int);

create or replace function public.consume_email_queue(
    p_batch_size int default 50,
    p_visibility_timeout int default 60
)
returns table (
    msg_id bigint,
    read_ct integer,
    payload jsonb,
    enqueued_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
    return query
    select
        m.msg_id,
        m.read_ct,
        m.message as payload,
        m.enqueued_at
    from pgmq.read('email_notifications_queue', p_visibility_timeout, p_batch_size) m;
end;
$$;

comment on function public.consume_email_queue(int, int) is
'Reads email messages from pgmq queue including read_ct for poison-message caps. Called by backend consumer.';


-- =============================================================================
-- 7. Consumer Helper: Acknowledge Message
-- =============================================================================

create or replace function public.ack_email_message(p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    return pgmq.delete('email_notifications_queue', p_msg_id);
end;
$$;

comment on function public.ack_email_message(bigint) is
'Acknowledges (deletes) a processed email message from pgmq.';


-- =============================================================================
-- 8. Update Email Queue Status (called by backend after sending)
-- =============================================================================

create or replace function public.update_email_status(
    p_queue_id uuid,
    p_status text,
    p_error_message text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.email_queue
    set status = p_status,
        sent_at = case when p_status = 'sent' then now() else sent_at end,
        error_message = p_error_message
    where id = p_queue_id;

    return found;
end;
$$;

comment on function public.update_email_status(uuid, text, text) is
'Updates email queue status after processing. Called by backend.';


-- =============================================================================
-- 9. Schedule Email Queue Processing (pg_cron)
-- =============================================================================

-- No unschedule before schedule: cron.schedule() upserts on (jobname, username)
-- and keeps the existing jobid. Unscheduling first mints a new jobid, and
-- cron.job_run_details has no FK to cron.job, so the run history that
-- get_cron_job_health joins on goes orphaned and reports last_success_at NULL.
do $$
begin
    perform cron.schedule(
        'process_email_queue',
        '*/2 * * * *',  -- Every 2 minutes (immediate emails only)
        'select public.process_email_queue();'
    );
exception when others then
    raise notice 'pg_cron not available, skipping email queue scheduling';
end;
$$;

-- Schedule digest compilation (every 5 minutes; 500-user batches drain timezone 9am spikes)
do $$
begin
    perform cron.schedule(
        'compile_digest_emails',
        '*/5 * * * *',
        'select public.compile_digest_emails();'
    );
exception when others then
    raise notice 'pg_cron not available, skipping digest compilation scheduling';
end;
$$;


-- =============================================================================
-- 10. Cleanup Functions
-- =============================================================================

create or replace function public.cleanup_email_queue()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_batch integer;
    v_loops integer := 0;
begin
    -- Expire rows stuck in processing > 24h past both creation and scheduled time
    -- (guarding scheduled_for avoids expiring freshly-compiled weekly digests).
    update public.email_queue
    set status = 'failed',
        error_message = coalesce(nullif(error_message, ''), 'Processing timed out after 24 hours')
    where status = 'processing'
      and created_at < now() - interval '24 hours'
      and scheduled_for < now() - interval '24 hours';

    -- Prune terminal rows (sent, skipped, failed) older than 30 days in bounded batches.
    loop
        with doomed as (
            select id
              from public.email_queue
             where status in ('sent', 'skipped', 'failed')
               and created_at < now() - interval '30 days'
             limit 5000
        )
        delete from public.email_queue eq
         using doomed d
         where eq.id = d.id;

        get diagnostics v_batch = row_count;
        v_loops := v_loops + 1;
        exit when v_batch < 5000 or v_loops >= 20;
    end loop;
end;
$$;

do $$
begin
    perform cron.schedule(
        'cleanup_email_queue',
        '0 3 * * *',
        'select public.cleanup_email_queue();'
    );
exception when others then
    raise notice 'pg_cron not available, skipping email cleanup scheduling';
end;
$$;


-- =============================================================================
-- 11. Stats Function (removed — unused)
-- =============================================================================

drop function if exists public.get_email_notification_stats();


-- =============================================================================
-- 12. Unsubscribe
-- =============================================================================
-- Token signing and verification moved to the Node worker
-- (`apps/hocuspocus.server/src/lib/unsubscribeToken.ts`). A hosted Supabase
-- project's `postgres` role cannot set a custom parameter with ALTER DATABASE
-- or ALTER ROLE — both raise 42501 — so `app.unsubscribe_secret` could never be
-- provisioned, and every footer link shipped without a token. Postgres also
-- wraps `encode(…, 'base64')` at 76 characters, which the old signer never
-- stripped, so a long payload carried an embedded newline.
--
-- What remains here is the write. The caller has already proved identity.

drop function if exists public.apply_unsubscribe(uuid, text);

create or replace function public.apply_unsubscribe(
    p_user_id uuid,
    p_action text,
    p_document_id varchar default null,
    p_prev jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_email text;
    prefs jsonb;
    new_prefs jsonb;
    v_frequency text;
    v_prev jsonb := null;
    v_prev_follow_state text;
    v_prev_muted_at timestamptz;
    v_restore_follow_state text;
    v_restore_muted_at timestamptz;
    v_key text;
    v_val jsonb;
    action_description text;
    v_message text;
begin
    select email, coalesce(notification_preferences, '{}'::jsonb)
    into v_user_email, prefs
    from public.users
    where id = p_user_id;

    if v_user_email is null then
        return jsonb_build_object(
            'success', false,
            'error', 'user_not_found',
            'message', 'User account not found.'
        );
    end if;

    if p_action = 'unfollow_doc' then
        if p_document_id is null or trim(p_document_id) = '' then
            return jsonb_build_object(
                'success', false,
                'error', 'missing_document_id',
                'message', 'Missing document identifier.'
            );
        end if;

        select wm.follow_state, wm.content_email_muted_at
          into v_prev_follow_state, v_prev_muted_at
          from public.workspace_members wm
         where wm.workspace_id = p_document_id
           and wm.member_id = p_user_id
           and wm.left_at is null;

        v_prev := jsonb_build_object(
            'follow_state', to_jsonb(coalesce(v_prev_follow_state, 'none')),
            'content_email_muted_at', to_jsonb(v_prev_muted_at)
        );

        -- UPDATE-only, never writes left_at (R4), and never touches updated_at (roster "Last seen").
        update public.workspace_members
           set follow_state = 'muted',
               content_email_muted_at = now()
         where workspace_id = p_document_id
           and member_id = p_user_id
           and left_at is null;

        -- Cancel already-queued pending digest rows for this document immediately.
        update public.email_queue eq
           set status = 'skipped',
               error_message = 'Unfollowed document'
         where eq.user_id = p_user_id
           and eq.status = 'pending'
           and eq.email_type = 'digest'
           and (
               eq.workspace_id = p_document_id
               or (
                   eq.workspace_id is null
                   and exists (
                       select 1
                         from public.notifications n
                         join public.channels c on c.id = n.channel_id
                        where n.id = eq.notification_id
                          and c.workspace_id = p_document_id
                   )
               )
           );

        action_description := 'updates for this document';
        v_message := 'You have unfollowed updates for this document.';

        return jsonb_build_object(
            'success', true,
            'action', p_action,
            'action_description', action_description,
            'email', internal.mask_email(v_user_email),
            'message', v_message,
            'user_id', p_user_id,
            'prev', v_prev
        );
    end if;

    if p_action = 'undo' then
        if p_prev is null or jsonb_typeof(p_prev) <> 'object' or p_prev = '{}'::jsonb then
            return jsonb_build_object(
                'success', false,
                'error', 'invalid_prev',
                'message', 'Nothing to undo.'
            );
        end if;

        if p_prev ? 'content_email_muted_at' or p_prev ? 'follow_state' then
            if p_document_id is null or trim(p_document_id) = '' then
                return jsonb_build_object(
                    'success', false,
                    'error', 'missing_document_id',
                    'message', 'Missing document identifier.'
                );
            end if;

            if exists (
                select 1
                  from jsonb_object_keys(p_prev) as k
                 where k not in ('follow_state', 'content_email_muted_at')
            ) then
                return jsonb_build_object(
                    'success', false,
                    'error', 'invalid_prev',
                    'message', 'Invalid undo payload.'
                );
            end if;

            if p_prev ? 'content_email_muted_at' then
                if jsonb_typeof(p_prev->'content_email_muted_at') = 'null' then
                    v_restore_muted_at := null;
                elsif jsonb_typeof(p_prev->'content_email_muted_at') = 'string' then
                    begin
                        v_restore_muted_at := (p_prev->>'content_email_muted_at')::timestamptz;
                    exception when data_exception then
                        return jsonb_build_object(
                            'success', false,
                            'error', 'invalid_prev',
                            'message', 'Invalid undo payload.'
                        );
                    end;
                else
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
            else
                v_restore_muted_at := null;
            end if;

            if p_prev ? 'follow_state' then
                if jsonb_typeof(p_prev->'follow_state') <> 'string'
                   or (p_prev->>'follow_state') not in ('none', 'following', 'muted')
                then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
                v_restore_follow_state := p_prev->>'follow_state';
            else
                -- Backwards compatibility for 15-minute undo tokens minted before follow_state existed:
                -- null muted_at meant following; non-null muted_at meant muted.
                v_restore_follow_state := case when v_restore_muted_at is null then 'following' else 'muted' end;
            end if;

            -- Keep rollout mirror consistent with restored follow_state.
            if v_restore_follow_state = 'muted' and v_restore_muted_at is null then
                v_restore_muted_at := now();
            elsif v_restore_follow_state <> 'muted' then
                v_restore_muted_at := null;
            end if;

            update public.workspace_members
               set follow_state = v_restore_follow_state,
                   content_email_muted_at = v_restore_muted_at
             where workspace_id = p_document_id
               and member_id = p_user_id
               and left_at is null;

            return jsonb_build_object(
                'success', true,
                'action', p_action,
                'action_description', 'document update preferences',
                'email', internal.mask_email(v_user_email),
                'message', 'Your document update settings have been restored.',
                'user_id', p_user_id,
                'prev', null
            );
        end if;

        new_prefs := prefs;
        for v_key, v_val in select key, value from jsonb_each(p_prev) loop
            if v_key not in (
                'email_enabled',
                'email_mentions',
                'email_replies',
                'email_reactions',
                'email_content_changes',
                'email_frequency'
            ) then
                return jsonb_build_object(
                    'success', false,
                    'error', 'invalid_prev',
                    'message', 'Invalid undo payload.'
                );
            end if;

            if jsonb_typeof(v_val) = 'null' then
                new_prefs := new_prefs - v_key;
            elsif v_key = 'email_frequency' then
                if jsonb_typeof(v_val) <> 'string'
                   or (v_val #>> '{}') not in ('immediate', 'daily', 'weekly')
                then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
                new_prefs := jsonb_set(new_prefs, array[v_key], v_val, true);
            else
                if jsonb_typeof(v_val) <> 'boolean' then
                    return jsonb_build_object(
                        'success', false,
                        'error', 'invalid_prev',
                        'message', 'Invalid undo payload.'
                    );
                end if;
                new_prefs := jsonb_set(new_prefs, array[v_key], v_val, true);
            end if;
        end loop;

        update public.users
           set notification_preferences = new_prefs
         where id = p_user_id;

        return jsonb_build_object(
            'success', true,
            'action', p_action,
            'action_description', 'email notification preferences',
            'email', internal.mask_email(v_user_email),
            'message', 'Your email notification preferences have been restored.',
            'user_id', p_user_id,
            'prev', null
        );
    end if;

    case p_action
        when 'mentions' then
            v_prev := jsonb_build_object('email_mentions', prefs->'email_mentions');
            new_prefs := jsonb_set(prefs, '{email_mentions}', 'false'::jsonb, true);
            action_description := 'mention emails';
            v_message := 'You have been unsubscribed from mention emails.';
        when 'replies' then
            v_prev := jsonb_build_object('email_replies', prefs->'email_replies');
            new_prefs := jsonb_set(prefs, '{email_replies}', 'false'::jsonb, true);
            action_description := 'reply emails';
            v_message := 'You have been unsubscribed from reply emails.';
        when 'reactions' then
            v_prev := jsonb_build_object('email_reactions', prefs->'email_reactions');
            new_prefs := jsonb_set(prefs, '{email_reactions}', 'false'::jsonb, true);
            action_description := 'reaction emails';
            v_message := 'You have been unsubscribed from reaction emails.';
        when 'digest' then
            v_frequency := coalesce(prefs->>'email_frequency', 'daily');
            if v_frequency = 'immediate' then
                -- Keep immediate chat emails enabled; turn off document change digests only.
                v_prev := jsonb_build_object('email_content_changes', prefs->'email_content_changes');
                new_prefs := jsonb_set(prefs, '{email_content_changes}', 'false'::jsonb, true);
            else
                -- Daily/weekly users turn off email_enabled (never write legacy 'never').
                v_prev := jsonb_build_object('email_enabled', prefs->'email_enabled');
                new_prefs := jsonb_set(prefs, '{email_enabled}', 'false'::jsonb, true);
            end if;
            action_description := 'digest emails';
            v_message := 'You have been unsubscribed from digest emails.';
        when 'weekly' then
            v_prev := jsonb_build_object('email_frequency', prefs->'email_frequency');
            new_prefs := jsonb_set(prefs, '{email_frequency}', '"weekly"'::jsonb, true);
            action_description := 'weekly digest emails';
            v_message := 'You have been switched to weekly digest emails.';
        when 'all' then
            v_prev := jsonb_build_object('email_enabled', prefs->'email_enabled');
            new_prefs := jsonb_set(prefs, '{email_enabled}', 'false'::jsonb, true);
            action_description := 'all email notifications';
            v_message := 'You have been unsubscribed from all email notifications.';
        else
            return jsonb_build_object(
                'success', false,
                'error', 'invalid_action',
                'message', 'Invalid unsubscribe action.'
            );
    end case;

    update public.users
    set notification_preferences = new_prefs
    where id = p_user_id;

    if p_action = 'digest' then
        update public.email_queue
           set status = 'skipped',
               error_message = 'Unsubscribed from digest emails'
         where user_id = p_user_id
           and status = 'pending'
           and email_type = 'digest';
    elsif p_action = 'all' then
        update public.email_queue
           set status = 'skipped',
               error_message = 'Unsubscribed from all emails'
         where user_id = p_user_id
           and status = 'pending';
    end if;

    return jsonb_build_object(
        'success', true,
        'action', p_action,
        'action_description', action_description,
        'email', internal.mask_email(v_user_email),
        'message', v_message,
        'user_id', p_user_id,
        'prev', v_prev
    );
end;
$$;


-- =============================================================================
-- 13. Drop Deprecated Functions
-- =============================================================================

drop function if exists internal.get_email_gateway_config() cascade;
drop function if exists internal.http_post_signed(text, jsonb, jsonb, text) cascade;

-- Token signing moved to Node. See section 12.
drop function if exists public.process_unsubscribe(text) cascade;
drop function if exists public.get_email_footer_links(uuid, text) cascade;
drop function if exists public.get_unsubscribe_url(uuid, text, text) cascade;
drop function if exists public.generate_unsubscribe_token(uuid, text) cascade;
drop function if exists internal.verify_unsubscribe_token(text) cascade;
drop function if exists internal.get_unsubscribe_secret() cascade;


-- =============================================================================
-- 14. Security: lock email/queue/admin functions to service_role
-- =============================================================================
-- This file shipped with no explicit GRANT/REVOKE lines, which means every
-- SECURITY DEFINER function below is callable by `public` (Postgres default).
-- That includes the bounce-recording RPC, the queue consumer/ack RPCs, the
-- digest compiler, and the admin stats RPC. Lock them all to service_role; the Hocuspocus worker
-- and admin controller invoke them with the service_role key.
--
-- `apply_unsubscribe(uuid, text)` needs this lock more than the function it
-- replaced. That one took a signed token and checked it, so the token was the
-- credential. This one takes a user id and turns email off for whoever it names,
-- with no proof of identity. The proof happens in Node, in
-- `unsubscribeToken.ts`, before the call. Granting this to anon or authenticated
-- would let anyone unsubscribe anyone.

-- Bounce ingestion (called by email worker)
revoke execute on function public.record_email_bounce(text, text, text, text) from public, anon, authenticated;
grant  execute on function public.record_email_bounce(text, text, text, text) to service_role;

-- pgmq queue producer (cron)
revoke execute on function public.process_email_queue() from public, anon, authenticated;
grant  execute on function public.process_email_queue() to service_role;

-- Digest compiler (cron)
revoke execute on function public.compile_digest_emails() from public, anon, authenticated;
grant  execute on function public.compile_digest_emails() to service_role;

-- Queue consumer + ack (worker)
revoke execute on function public.consume_email_queue(integer, integer) from public, anon, authenticated;
grant  execute on function public.consume_email_queue(integer, integer) to service_role;

revoke execute on function public.ack_email_message(bigint) from public, anon, authenticated;
grant  execute on function public.ack_email_message(bigint) to service_role;

-- Worker callbacks (status writeback)
revoke execute on function public.update_email_status(uuid, text, text) from public, anon, authenticated;
grant  execute on function public.update_email_status(uuid, text, text) to service_role;

-- Cleanup (cron)
revoke execute on function public.cleanup_email_queue() from public, anon, authenticated;
grant  execute on function public.cleanup_email_queue() to service_role;

-- Unsubscribe write. Called from the /unsubscribe route with service_role,
-- after Node has verified the token.
revoke execute on function public.apply_unsubscribe(uuid, text, varchar, jsonb) from public, anon, authenticated;
grant  execute on function public.apply_unsubscribe(uuid, text, varchar, jsonb) to service_role;
comment on function public.apply_unsubscribe(uuid, text, varchar, jsonb) is
    'Applies an unsubscribe, weekly downgrade, unfollow_doc, or undo action for the named user '
    'and returns prev for lossless short-lived undo tokens. Performs NO identity check: '
    'the caller must verify the signed token first (see unsubscribeToken.ts). '
    'Granted to service_role only.';



-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run). supabase_admin-owned functions
-- (mask_email, is_email_suppressed, check_email_rate_limit,
-- clear_email_bounce_info, ack_email_message, compile_digest_emails,
-- consume_email_queue, record_email_bounce) are pinned by
-- 29-lint-hardening.sql under the appropriate role context.
-- ============================================================
ALTER FUNCTION internal.is_email_enabled(p_user_id uuid) SET search_path = public;
ALTER FUNCTION internal.get_email_preferences(p_user_id uuid) SET search_path = public;
ALTER FUNCTION public.queue_email_notification() SET search_path = public;
ALTER FUNCTION public.process_email_queue() SET search_path = public;
ALTER FUNCTION public.cleanup_email_queue() SET search_path = public;
ALTER FUNCTION public.apply_unsubscribe(p_user_id uuid, p_action text, p_document_id varchar, p_prev jsonb) SET search_path = public;


-- ============================================================================
-- File: 07-bookmark-functions.sql
-- ============================================================================

-- Function: toggle_message_bookmark
-- Description: Toggles a bookmark for a message. If bookmark exists, removes it. If not, creates it.
create or replace function public.toggle_message_bookmark(
    p_message_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
    v_bookmark_id bigint;
    v_action text;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    -- Check if bookmark already exists
    select id into v_bookmark_id
    from message_bookmarks
    where user_id = v_user_id and message_id = p_message_id;

    if v_bookmark_id is not null then
        -- Unbookmark path: do NOT gate on visibility. Users must be able
        -- to clean up bookmarks pointing at messages that have since been
        -- soft-deleted or whose channel they've left.
        delete from message_bookmarks
        where id = v_bookmark_id;
        v_action := 'removed';
    else
        -- Bookmark path: gate on read access, which includes the Private
        -- gate (#396), and on a live message. Closes the message-id
        -- existence probe via FK-error-vs-success.
        if not exists (
            select 1
            from public.messages m
            where m.id = p_message_id
              and m.deleted_at is null
              and internal.can_read_channel(m.channel_id)
        ) then
            raise exception 'Access denied: message % is not visible to this user.', p_message_id;
        end if;

        insert into message_bookmarks (user_id, message_id)
        values (v_user_id, p_message_id)
        returning id into v_bookmark_id;
        v_action := 'added';
    end if;

    return jsonb_build_object(
        'action', v_action,
        'bookmark_id', v_bookmark_id,
        'message_id', p_message_id
    );
end;
$$;

comment on function public.toggle_message_bookmark is 'Toggles a bookmark for a message. Returns the action taken (added/removed) and relevant IDs.';

-- Function: get_user_bookmarks
-- Description: Gets all bookmarked messages for the current user with message details
drop function if exists public.get_user_bookmarks(varchar, boolean, int, int);

create or replace function public.get_user_bookmarks(
    p_workspace_id varchar(36) default null,
    p_archived boolean default false,
    p_limit int default 50,
    p_offset int default 0,
    p_marked_as_read boolean default null
)
returns table (
    bookmark_id bigint,
    bookmark_created_at timestamptz,
    bookmark_updated_at timestamptz,
    bookmark_archived_at timestamptz,
    bookmark_marked_at timestamptz,
    bookmark_metadata jsonb,
    message_id uuid,
    message_content text,
    message_html text,
    message_created_at timestamptz,
    message_user_id uuid,
    message_channel_id varchar,
    message_type message_type,
    user_details jsonb,
    channel_name text,
    channel_slug text,
    workspace_id varchar,
    workspace_name text,
    workspace_slug text
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    return query
    select
        mb.id as bookmark_id,
        mb.created_at as bookmark_created_at,
        mb.updated_at as bookmark_updated_at,
        mb.archived_at as bookmark_archived_at,
        mb.marked_at as bookmark_marked_at,
        mb.metadata as bookmark_metadata,
        m.id as message_id,
        message_content_preview(m.content, m.medias, m.type) as message_content,
        m.html as message_html,
        m.created_at as message_created_at,
        m.user_id as message_user_id,
        m.channel_id as message_channel_id,
        m.type as message_type,
        jsonb_build_object(
            'id', u.id,
            'username', u.username,
            'fullname', u.full_name,
            'avatar_url', u.avatar_url,
            'avatar_updated_at', u.avatar_updated_at
        ) as user_details,
        c.name as channel_name,
        c.slug as channel_slug,
        w.id as workspace_id,
        w.name as workspace_name,
        w.slug as workspace_slug
    from message_bookmarks mb
    join messages m on mb.message_id = m.id
    join users u on m.user_id = u.id
    join channels c on m.channel_id = c.id
    join workspaces w on c.workspace_id = w.id
    where mb.user_id = v_user_id
        and m.deleted_at is null
        and c.deleted_at is null
        and w.deleted_at is null
        and internal.can_read_channel(m.channel_id)
        and (p_workspace_id is null or w.id = p_workspace_id)
        and (
            (p_archived = true and mb.archived_at is not null)
            or (p_archived = false and mb.archived_at is null)
        )
        and (
            p_marked_as_read is null
            or (p_marked_as_read = true and mb.marked_at is not null)
            or (p_marked_as_read = false and mb.marked_at is null)
        )
    order by mb.created_at desc
    limit p_limit
    offset p_offset;
end;
$$;

comment on function public.get_user_bookmarks is 'Bookmark panel lists: archive tab (p_archived true), in progress (false + marked false), read (false + marked true).';

-- Function: archive_bookmark
-- Description: Archives or unarchives a bookmark
create or replace function public.archive_bookmark(
    p_bookmark_id bigint,
    p_archive boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
    v_updated_count int;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    -- Update the bookmark archive status
    update message_bookmarks
    set archived_at = case
        when p_archive then timezone('utc', now())
        else null
    end
    where id = p_bookmark_id
        and user_id = v_user_id;

    get diagnostics v_updated_count = row_count;

    return v_updated_count > 0;
end;
$$;

comment on function public.archive_bookmark is 'Archives or unarchives a bookmark. Returns true if successful, false if bookmark not found or not owned by user.';

-- Function: mark_bookmark_as_read
-- Description: Marks or unmarks a bookmark as read
create or replace function public.mark_bookmark_as_read(
    p_bookmark_id bigint,
    p_mark_as_read boolean default true
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
    v_updated_count int;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    -- Update the bookmark read status
    update message_bookmarks
    set marked_at = case
        when p_mark_as_read then timezone('utc', now())
        else null
    end
    where id = p_bookmark_id
        and user_id = v_user_id;

    get diagnostics v_updated_count = row_count;

    return v_updated_count > 0;
end;
$$;

comment on function public.mark_bookmark_as_read is 'Marks or unmarks a bookmark as read. Returns true if successful, false if bookmark not found or not owned by user.';

-- Function: get_bookmark_stats
-- Description: Gets bookmark statistics for the current user
create or replace function public.get_bookmark_stats(
    p_workspace_id varchar(36) default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid;
    v_total int := 0;
    v_archived int := 0;
    v_unread int := 0;
    v_read int := 0;
begin
    -- Get the current user ID
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'User not authenticated';
    end if;

    -- Tab buckets mirror the bookmark panel: in progress (active + unmarked),
    -- archive (archived_at set), read (active + marked_at set).
    select
        count(*)::int,
        count(case when mb.archived_at is not null then 1 end)::int,
        count(case when mb.archived_at is null and mb.marked_at is null then 1 end)::int,
        count(case when mb.archived_at is null and mb.marked_at is not null then 1 end)::int
    into v_total, v_archived, v_unread, v_read
    from message_bookmarks mb
    join messages m on mb.message_id = m.id
    join channels c on m.channel_id = c.id
    join workspaces w on c.workspace_id = w.id
    where mb.user_id = v_user_id
        and m.deleted_at is null
        and c.deleted_at is null
        and w.deleted_at is null
        and internal.can_read_channel(m.channel_id)
        and (p_workspace_id is null or w.id = p_workspace_id);

    return jsonb_build_object(
        'total', v_total,
        'archived', v_archived,
        'active', v_total - v_archived,
        'unread', v_unread,
        'read', v_read
    );
end;
$$;

comment on function public.get_bookmark_stats is 'Bookmark panel tab counts: unread = in progress (non-archived, unmarked), archived, read = non-archived marked.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.toggle_message_bookmark(p_message_id uuid) SET search_path = public;
ALTER FUNCTION public.get_user_bookmarks(p_workspace_id character varying, p_archived boolean, p_limit integer, p_offset integer, p_marked_as_read boolean) SET search_path = public;
ALTER FUNCTION public.archive_bookmark(p_bookmark_id bigint, p_archive boolean) SET search_path = public;
ALTER FUNCTION public.mark_bookmark_as_read(p_bookmark_id bigint, p_mark_as_read boolean) SET search_path = public;
ALTER FUNCTION public.get_bookmark_stats(p_workspace_id character varying) SET search_path = public;

-- Each body refuses a guest, so close the grant too (#318).
REVOKE ALL ON FUNCTION public.toggle_message_bookmark(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_user_bookmarks(character varying, boolean, integer, integer, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_bookmark(bigint, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_bookmark_as_read(bigint, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_bookmark_stats(character varying) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_message_bookmark(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_bookmarks(character varying, boolean, integer, integer, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.archive_bookmark(bigint, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_bookmark_as_read(bigint, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_bookmark_stats(character varying) TO authenticated, service_role;


-- ============================================================================
-- File: 08-channel_members.sql
-- ============================================================================

-- Table: public.channel_members
-- Description: Manages the membership of users within channels. This table tracks which messages each user has read in a channel,
-- enabling the application to maintain an up-to-date read status. This is crucial for message-based applications where read receipts are important.
create table public.channel_members (
    id                    uuid default uuid_generate_v4() not null primary key, -- Unique ID for the channel member record.
    channel_id            varchar(36) not null references public.channels(id) on delete cascade, -- The ID of the channel. If the channel is deleted, associated member records are also deleted.
    member_id             uuid not null references public.users(id) on delete cascade, -- The ID of the channel member (user). If the user is deleted, their membership records are also deleted.
    last_read_message_id  uuid references public.messages(id) on delete set null, -- The ID of the last message read by the user in the channel. Helps in tracking read status.
    last_read_update_at   timestamp with time zone default timezone('utc', now()), -- Timestamp when the user's last read status was updated.
    joined_at             timestamp with time zone default timezone('utc', now()) not null, -- Timestamp when the user joined the channel.
    left_at               timestamp with time zone, -- Timestamp when the user left the channel.
    mute_in_app_notifications boolean default false, -- Indicates if notifications are muted for the channel.
    notif_state           channel_notification_state default 'MENTIONS'::public.channel_notification_state, -- User's notification preference for this channel
    channel_member_role   channel_member_role default 'MEMBER'::public.channel_member_role, -- The role of the user in the channel (e.g., admin, moderator, member).
    unread_message_count  int default 0, -- The number of unread messages for the user in the channel.
    last_read_seq         bigint not null default 0, -- v2 read cursor; replaces last_read_message_id in deploy 4 cleanup.
    created_at            timestamp with time zone default timezone('utc', now()) not null, -- Timestamp when the membership record was created.
    updated_at            timestamp with time zone default timezone('utc', now()) -- Timestamp when the membership record was last updated.
);

comment on table public.channel_members is 'Tracks user membership in channels, including the status of the last message read by each user in a specific channel. The created_at and updated_at columns help monitor the history and changes in user-channel relationships.';

-- Column comments for better documentation
comment on column public.channel_members.id is 'Unique identifier for this membership record';
comment on column public.channel_members.channel_id is 'Reference to the channel this membership belongs to';
comment on column public.channel_members.member_id is 'Reference to the user who is a member of the channel';
comment on column public.channel_members.last_read_message_id is 'Reference to the last message the user has read in this channel';
comment on column public.channel_members.last_read_update_at is 'Timestamp when the user last updated their read status';
comment on column public.channel_members.joined_at is 'Timestamp when the user joined this channel';
comment on column public.channel_members.left_at is 'Timestamp when the user left this channel, null if still active';
comment on column public.channel_members.mute_in_app_notifications is 'Whether the user has muted notifications for this channel';
comment on column public.channel_members.notif_state is 'User preference for notification delivery (ALL, MENTIONS, MUTED)';
comment on column public.channel_members.channel_member_role is 'Role of the user in this channel (ADMIN, MODERATOR, MEMBER, GUEST)';
comment on column public.channel_members.unread_message_count is 'Counter of unread messages for this user in this channel';
comment on column public.channel_members.created_at is 'Timestamp when this membership record was created';
comment on column public.channel_members.updated_at is 'Timestamp when this membership record was last updated';


-- ============================================================================
-- File: 09-document-views.sql
-- ============================================================================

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


-- ============================================================================
-- File: 09-message_counter.sql
-- ============================================================================

/****************************************************************************
 * Document Title: Channel Message Counting with pgmq and pg_cron
 *
 * Overview:
 *   This SQL file implements a strategy to keep track of message counts
 *   across channels using:
 *     - A "message_counter" queue (from pgmq)
 *     - Trigger-based event enqueueing on the messages table
 *     - A batch worker function scheduled by pg_cron
 *
 * Why this Strategy?
 *   1. Decoupled Inserts:
 *      - The main INSERT path (when new messages are created) only enqueues
 *        a small event. This avoids expensive updates in real-time.
 *   2. Batched Updates:
 *      - The worker function processes multiple queued events in a loop,
 *        updating channel counts in batches. This reduces row-level
 *        contention.
 *   3. Near-Real-Time:
 *      - The pg_cron job runs every minute (`* * * * *`, portable 5-field),
 *        so the aggregate counter can trail realtime by up to ~60s; messages
 *        still arrive live via Supabase Realtime.
 *   4. Simpler Maintenance:
 *      - All logic is contained in the database. You do not need an external
 *        worker service.
 *
 * Schema and Steps:
 *   1. channel_message_counts Table
 *      - Stores the cumulative message count per channel (tied to a workspace).
 *   2. pgmq Queue ("message_counter")
 *      - Holds small JSON events whenever a message is inserted or deleted.
 *   3. Triggers (on_message_insert_queue / on_message_delete_queue)
 *      - Enqueue "increment" or "decrement" events on the queue.
 *   4. message_counter_batch_worker()
 *      - Reads events in batches from the queue (via pgmq.read).
 *      - Updates channel_message_counts accordingly.
 *      - Deletes processed messages from the queue.
 *   5. pg_cron Schedule
 *      - Runs message_counter_batch_worker() on the schedule defined at the
 *        bottom of this file (today: every minute). Sub-minute 6-field cron
 *        requires `cron.use_background_workers = on` and a Postgres restart;
 *        see the comment block above `cron.schedule` in this file.
 *
 * Maintenance Notes:
 *   - Tune read_limit / max_loops in the worker before shortening the cron.
 *   - Ensure you have granted privileges on the pgmq schema and the
 *     underlying queue table (pgmq.q_message_counter) to the role executing
 *     these operations.
 ****************************************************************************/


-- 1. Table to store message counts per channel
--    We add 'workspace_id' for grouping or filtering by workspace.
--    'channel_id' is the primary key, referencing public.channels(id).
--    'workspace_id' references public.workspaces(id).
CREATE TABLE IF NOT EXISTS public.channel_message_counts (
  channel_id    TEXT PRIMARY KEY REFERENCES public.channels(id) ON DELETE CASCADE,
  workspace_id  TEXT NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  message_count BIGINT NOT NULL DEFAULT 0
);

-- 1a. Index on workspace_id for fast queries by workspace
CREATE INDEX IF NOT EXISTS idx_channel_msg_counts_workspace_id
  ON public.channel_message_counts (workspace_id);


-- 2. Create or ensure the pgmq extension is enabled (uncomment if needed)
-- CREATE EXTENSION IF NOT EXISTS pgmq;

-- 3. Create the queue
SELECT FROM pgmq.create('message_counter');

-- 4-5. Insert increment moved into public.handle_message_insert_side_effects()
--      in 10-func-notifications.sql (#858).

-- 6. Trigger function to enqueue a decrement event on message delete.
CREATE OR REPLACE FUNCTION public.on_message_delete_queue()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_workspace_id text;
BEGIN
    IF OLD.type = 'notification' THEN
        RETURN OLD;
    END IF;

    SELECT workspace_id INTO v_workspace_id
    FROM public.channels WHERE id = OLD.channel_id;

    PERFORM pgmq.send(
      'message_counter',
      jsonb_build_object(
        'channel_id',   OLD.channel_id,
        'workspace_id', v_workspace_id,
        'op',           'decrement'
      )
    );
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.on_message_delete_queue() FROM PUBLIC, anon, authenticated;

-- 7. Apply the delete trigger to the messages table
DROP TRIGGER IF EXISTS trigger_on_message_delete ON public.messages;
CREATE TRIGGER trigger_on_message_delete
AFTER DELETE ON public.messages
FOR EACH ROW
WHEN (OLD.type IS DISTINCT FROM 'notification')
EXECUTE FUNCTION public.on_message_delete_queue();

-- 7a. Soft-delete decrement.
-- The product path is `UPDATE deleted_at`, not hard DELETE. Without this,
-- channel_message_counts.message_count drifts upward forever. Fires only on
-- the NULL -> NOT NULL transition so repeated UPDATEs don't double-count.
CREATE OR REPLACE FUNCTION public.on_message_soft_delete_queue()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_workspace_id text;
BEGIN
    IF OLD.type = 'notification' THEN
        RETURN NEW;
    END IF;

    SELECT workspace_id INTO v_workspace_id
    FROM public.channels WHERE id = OLD.channel_id;

    PERFORM pgmq.send(
      'message_counter',
      jsonb_build_object(
        'channel_id',   OLD.channel_id,
        'workspace_id', v_workspace_id,
        'op',           'decrement'
      )
    );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.on_message_soft_delete_queue() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_on_message_soft_delete ON public.messages;
CREATE TRIGGER trigger_on_message_soft_delete
AFTER UPDATE OF deleted_at ON public.messages
FOR EACH ROW
WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL AND OLD.type IS DISTINCT FROM 'notification')
EXECUTE FUNCTION public.on_message_soft_delete_queue();

-- 8. Batch worker function to process queued events
-- SECURITY DEFINER so service_role (seed/admin) and pg_cron can drain pgmq.q_message_counter
-- while revoking Postgres's default PUBLIC execute grant (#876).
CREATE OR REPLACE FUNCTION public.message_counter_batch_worker()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rec             pgmq.message_record;   -- Each row from the queue
  max_loops       INT := 10;            -- Safeguard to prevent infinite loops
  loop_count      INT := 0;
  read_limit      INT := 100;           -- Batch size for each read
  row_count       INT;
BEGIN
  LOOP
    loop_count := loop_count + 1;
    row_count  := 0;

    IF loop_count > max_loops THEN
      EXIT;
    END IF;

    -- Read events from the queue in a batch
    FOR rec IN
      SELECT *
      FROM pgmq.read(
        queue_name => 'message_counter',
        vt         => 30,
        qty        => read_limit
      )
    LOOP
      row_count := row_count + 1;

      -- The live channel row decides, never the payload workspace_id. A
      -- payload outlives a channel delete, and its counter INSERT then fails
      -- the channel_id FK. One raise rolls back the whole run, so that event
      -- would block every later run.
      DECLARE
        v_channel_id   TEXT := rec.message->>'channel_id';
        v_op           TEXT := rec.message->>'op';
        v_workspace_id TEXT;
      BEGIN
        SELECT workspace_id INTO v_workspace_id
        FROM public.channels WHERE id = v_channel_id;

        -- Channel is gone. FK CASCADE already removed its counter row, so
        -- the event is a no-op; drop it from the queue and move on.
        IF NOT FOUND THEN
          PERFORM pgmq.delete('message_counter', rec.msg_id);
          CONTINUE;
        END IF;

        IF v_op = 'increment' THEN
          INSERT INTO public.channel_message_counts (channel_id, workspace_id, message_count)
          VALUES (v_channel_id, v_workspace_id, 1)
          ON CONFLICT (channel_id)
          DO UPDATE
            SET message_count = public.channel_message_counts.message_count + 1,
                workspace_id  = EXCLUDED.workspace_id;

        ELSIF v_op = 'decrement' THEN
          INSERT INTO public.channel_message_counts (channel_id, workspace_id, message_count)
          VALUES (v_channel_id, v_workspace_id, 0)
          ON CONFLICT (channel_id)
          DO UPDATE
            SET message_count = GREATEST(public.channel_message_counts.message_count - 1, 0),
                workspace_id  = EXCLUDED.workspace_id;
        END IF;
      END;

      -- Delete processed message so it doesn't appear again
      PERFORM pgmq.delete('message_counter', rec.msg_id);
    END LOOP;

    -- If no rows were read, the queue is empty; exit early
    IF row_count = 0 THEN
      EXIT;
    END IF;
  END LOOP;
END;
$$;

-- 9. Schedule the worker. Default = every minute (portable 5-field cron).
--
-- pg_cron only honors sub-minute schedules ("*/10 * * * * *", 6-field
-- form including seconds) when `cron.use_background_workers = on` in
-- postgresql.conf — that setting requires a server restart since
-- pg_cron is in shared_preload_libraries. With the launcher-only mode
-- (the default on local Supabase Docker), a 6-field schedule gets
-- silently truncated to 5 fields and "*/10 * * * * *" is interpreted as
-- "*/10 * * * *" = every 10 minutes, which is way too laggy for the
-- unread badge UX.
--
-- A 1-minute cadence covers chat unread display fine: messages still
-- propagate live via realtime; only the aggregate counter trails by up
-- to 60s. To upgrade to ~10s on a host that supports it:
--   ALTER SYSTEM SET cron.use_background_workers = 'on';
--   -- then restart Postgres and reschedule with '*/10 * * * * *'
SELECT cron.schedule(
            'message_counter_batch_job',      -- A job name for reference
            '* * * * *',                      -- Every minute (portable)
    $$
            SELECT public.message_counter_batch_worker();
    $$
        );

-- ============================================================
-- Hardening: lock execution to service_role and pg_cron (#876)
-- ============================================================
REVOKE ALL ON FUNCTION public.message_counter_batch_worker() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.message_counter_batch_worker() TO service_role;


-- ============================================================================
-- File: 10-0-func-helpers.sql
-- ============================================================================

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

-- Four-tier chat write gates (#826, #832). Keep all three copies of the write-gate predicate identical.
-- Check public.document_chat_bans first so banned users on public documents are blocked before general_access.
CREATE OR REPLACE FUNCTION internal.can_post_in_document(p_document_id varchar, p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_document_id IS NOT NULL
    AND p_user_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.document_chat_bans b
      WHERE b.document_id = p_document_id
        AND b.user_id = p_user_id
    )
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
'True when the caller is non-null, not chat-banned on the document, the document is not soft-deleted, and the caller may post via general_access (edit/comment), ownership, or an active document_access_grants row with can_post = true.';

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
          SELECT 1 FROM public.document_chat_bans b
          WHERE b.document_id = c.workspace_id
            AND b.user_id = auth.uid()
        )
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
'Single-hop channel post-eligibility predicate: authenticated caller, not chat-banned on the document, readable PUBLIC or active member channel, not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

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
          SELECT 1 FROM public.document_chat_bans b
          WHERE b.document_id = c.workspace_id
            AND b.user_id = auth.uid()
        )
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
'Single-hop active channel member + post-eligibility predicate (for chat media uploads): authenticated active channel member (left_at IS NULL), not chat-banned on the document, not soft-deleted, and post access via general_access (edit/comment), ownership, or an active can_post grant.';

-- Zero-oracle message-scoped AI provenance read gate (#899).
-- Never expose a user-ID-keyed mask check to anon/authenticated (that would create a
-- preference privacy oracle). Evaluating on message_id requires an existing live
-- provenance row in a channel the caller can read, and hides both masked branded rows
-- and unbranded 'AI' rows from non-authors so masked brands are indistinguishable from
-- local/unknown AI clients.
CREATE OR REPLACE FUNCTION internal.can_read_message_agent_provenance(p_message_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.message_agent_provenance mp
    JOIN public.messages m ON m.id = mp.message_id
    JOIN public.channels c ON c.id = m.channel_id
    JOIN public.users u ON u.id = m.user_id
    WHERE mp.message_id = p_message_id
      AND m.deleted_at IS NULL
      AND c.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.document_access da
        WHERE da.document_id = c.workspace_id
          AND (
            da.is_deleted
            OR (
              da.is_private
              AND coalesce(da.owner_id = (SELECT auth.uid()), false) = false
              AND NOT EXISTS (
                SELECT 1 FROM public.document_access_grants g
                WHERE g.document_id = da.document_id
                  AND g.user_id = (SELECT auth.uid())
                  AND (g.expires_at IS NULL OR g.expires_at > now())
              )
            )
          )
      )
      AND (
        c.type = 'PUBLIC'
        OR (
          (SELECT auth.uid()) IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.channel_members cm
            WHERE cm.channel_id = c.id
              AND cm.member_id  = (SELECT auth.uid())
              AND cm.left_at IS NULL
          )
        )
      )
      AND (
        ((SELECT auth.uid()) IS NOT NULL AND m.user_id = (SELECT auth.uid()))
        OR (
          mp.app_brand <> 'AI'
          AND NOT coalesce(u.notification_preferences -> 'mask_ai_app_name' = 'true'::jsonb, false)
        )
      )
  );
$$;

COMMENT ON FUNCTION internal.can_read_message_agent_provenance(uuid) IS
'Message-scoped zero-oracle RLS predicate for public.message_agent_provenance. Grants read only on live provenance rows in readable channels; authors always see their own brand, while non-authors and anon only see unmasked non-AI brands.';

-- Shared non-hot-path notification access seams. Defined after 08-channel_members.sql
-- so SQL bodies and views resolve channels, channel_members, and document_access on fresh seeds.

-- Shared target access gate for definer email workers and skip_unopenable_notification.
-- SECURITY INVOKER avoids an extra definer boundary and delegates document checks to can_open_document.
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

-- Inlined security_invoker view for SECURITY DEFINER notification RPCs.
-- Fails closed when auth.uid() is null and avoids materializing public.channels.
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

-- Shared message-hydration view for SECURITY INVOKER chat read RPCs.
-- Evaluates RLS on messages, users, message_bookmarks, and message_agent_provenance
-- as the calling role (anon / authenticated / service_role).
-- Note: PostgreSQL expands `m.*` at CREATE VIEW time; any future `ALTER TABLE public.messages
-- ADD COLUMN` that chat read RPCs must return needs a `CREATE OR REPLACE VIEW internal.hydrated_messages`
-- (one view instead of nine query blocks).
-- `replied_message_details` stays out of this view because only get_channel_aggregate_data projects it.
CREATE OR REPLACE VIEW internal.hydrated_messages
WITH (security_invoker = true) AS
SELECT
  m.*,
  json_build_object(
    'id', u.id,
    'username', u.username,
    'fullname', u.full_name,
    'avatar_url', u.avatar_url,
    'avatar_updated_at', u.avatar_updated_at
  ) AS user_details,
  (mb.id IS NOT NULL AND mb.archived_at IS NULL AND mb.marked_at IS NULL) AS is_bookmarked,
  mb.id AS bookmark_id,
  CASE
    WHEN mp.app_brand IS NOT NULL THEN mp.app_brand
    WHEN m.metadata -> 'via_agent' = 'true'::jsonb THEN 'AI'
    ELSE NULL
  END AS app_brand
FROM public.messages AS m
LEFT JOIN public.users AS u
  ON u.id = m.user_id
LEFT JOIN public.message_bookmarks AS mb
  ON mb.message_id = m.id
 AND mb.user_id = (SELECT auth.uid())
LEFT JOIN public.message_agent_provenance AS mp
  ON mp.message_id = m.id;

COMMENT ON VIEW internal.hydrated_messages IS
'Message rows hydrated with public user_details, caller bookmark state, and zero-oracle app_brand (security_invoker). Used by all 5 SECURITY INVOKER chat read RPCs so hydration joins live in one inlined SQL seam.';

REVOKE ALL ON internal.hydrated_messages FROM PUBLIC;
GRANT SELECT ON internal.hydrated_messages TO anon, authenticated, service_role;

-- Single source of truth for direct-vs-passive unread bell salience (#862, #830, #834).
-- Deliberately returns NULL on unknown categories (no ELSE fallback) so pgTAP fails
-- loudly if a new public.notification_category value is added without classification.
CREATE OR REPLACE FUNCTION internal.notification_salience(
  p_type public.notification_category
)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE p_type
    WHEN 'mention'::public.notification_category THEN 'direct'
    WHEN 'reply'::public.notification_category THEN 'direct'
    WHEN 'channel_event'::public.notification_category THEN 'direct'
    WHEN 'system_alert'::public.notification_category THEN 'direct'
    WHEN 'direct_message'::public.notification_category THEN 'direct'
    WHEN 'invitation'::public.notification_category THEN 'direct'
    WHEN 'access_request'::public.notification_category THEN 'direct'
    WHEN 'content_change'::public.notification_category THEN 'passive'
    WHEN 'reaction'::public.notification_category THEN 'passive'
    WHEN 'message'::public.notification_category THEN 'passive'
    ELSE NULL
  END;
$$;

COMMENT ON FUNCTION internal.notification_salience(public.notification_category) IS
'Maps each public.notification_category value to ''direct'' or ''passive'' unread salience (NULL if unclassified so pgTAP catches enum drift).';

REVOKE ALL ON FUNCTION internal.notification_salience(public.notification_category) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.notification_salience(public.notification_category) TO service_role;


-- ============================================================================
-- File: 10-1-func-users.sql
-- ============================================================================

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


-- ============================================================================
-- File: 10-2-func-channels.sql
-- ============================================================================

/*
 * Channel Management Functions
 * This file contains functions and triggers related to channel operations:
 * - Channel creation and membership
 * - Channel notifications
 * - Member counts and activity tracking
 */

/**
 * Function: add_channel_creator_as_admin
 * Description: Adds the creator of a new channel as an admin member
 * Trigger: Executes after INSERT on public.channels
 * Action: Inserts a record into channel_members with ADMIN role for the creator
 * Returns: The NEW record (trigger standard)
 */
create or replace function add_channel_creator_as_admin()
returns trigger as $$
begin
    -- Insert the channel creator as an admin member
    insert into public.channel_members (
        channel_id,
        member_id,
        channel_member_role,
        joined_at
    )
    values (
        new.id,
        new.created_by,
        'ADMIN',
        now()
    );

    return new;
end;
$$ language plpgsql;

comment on function add_channel_creator_as_admin() is
'Adds the creator of a new channel as an admin member in the channel_members table.';

-- Trigger: channel_creator_as_admin
create trigger channel_creator_as_admin
after insert on public.channels
for each row
execute function add_channel_creator_as_admin();

comment on trigger channel_creator_as_admin on public.channels is
'Automatically adds the channel creator as an admin member when a new channel is created.';

/**
 * The workspace-join writer, the DIRECT RPC and an old webapp insert no heading_id.
 * Their id is already the key they mean, so copy it (#402).
 */
create or replace function public.fill_channel_heading_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    new.heading_id := coalesce(new.heading_id, new.id);
    return new;
end;
$$;

drop trigger if exists fill_channel_heading_id on public.channels;
create trigger fill_channel_heading_id
before insert on public.channels
for each row
execute function public.fill_channel_heading_id();
--INFO: Disable this trigger for now
/**
 * Function: create_channel_notification
 * Description: Creates a system notification message when a new channel is created
 * Trigger: Executes after INSERT on public.channels
 * Action: Creates a notification message in the new channel
 * Returns: The NEW record (trigger standard)
 */
-- create or replace function create_channel_notification()
-- returns trigger as $$
-- begin
--     insert into public.messages (
--         channel_id,
--         type,
--         user_id,
--         content,
--         metadata
--     )
--     values (
--         new.id,
--         'notification',
--         '992bb85e-78f8-4747-981a-fd63d9317ff1', -- System user ID
--         'Channel created',
--         jsonb_build_object(
--             'type', 'channel_created'
--         )
--     );

--     return new;
-- end;
-- $$ language plpgsql;

-- comment on function create_channel_notification() is
-- 'Creates a system notification message when a new channel is created.';

-- Trigger: notify_channel_creation
-- create trigger notify_channel_creation
-- after insert on public.channels
-- for each row
-- execute function create_channel_notification();

-- comment on trigger notify_channel_creation on public.channels is
-- 'Creates a notification message when a new channel is created.';

/* Legacy code - kept for reference but commented out
create or replace function update_last_read_time()
returns trigger as $$
begin
    -- Update the last_read_update_at if there's a change in last_read_message_id
    if old.last_read_message_id is distinct from new.last_read_message_id then
        new.last_read_update_at := timezone('utc', now());
    end if;
    return new;
end;
$$ language plpgsql;

create trigger trigger_update_last_read_time
before update on public.channel_members
for each row
execute function update_last_read_time();
*/

/**
 * Function: notify_channel_name_change
 * Description: Creates a system notification when a channel's name is changed
 * Trigger: Executes after UPDATE of name on public.channels
 * Action: Creates a notification message with the new channel name
 * Returns: The NEW record (trigger standard)
 */
--INFO: Disable this trigger for now
-- create or replace function notify_channel_name_change()
-- returns trigger as $$
-- begin
--     if old.name is distinct from new.name then
--         insert into public.messages (
--             channel_id,
--             type,
--             user_id,
--             content,
--             metadata
--         )
--         values (
--             new.id,
--             'notification',
--             '992bb85e-78f8-4747-981a-fd63d9317ff1', -- System user ID
--             'Channel renamed to "' || new.name || '"',
--             jsonb_build_object(
--                 'type', 'channel_name_changed',
--                 'name', new.name
--             )
--         );
--     end if;

--     return new;
-- end;
-- $$ language plpgsql;

-- comment on function notify_channel_name_change() is
-- 'Creates a system notification message when a channel name is changed.';

-- Trigger: notify_on_channel_name_change
-- create trigger notify_on_channel_name_change
-- after update of name on public.channels
-- for each row
-- when (old.name is distinct from new.name)
-- execute function notify_channel_name_change();

-- comment on trigger notify_on_channel_name_change on public.channels is
-- 'Creates a notification when a channel name is changed.';

/**
 * Function: notify_user_join_channel
 * Description: Creates a notification message when a user joins a channel
 * Trigger: Executes after INSERT on public.channel_members
 * Action: Creates a notification message showing who joined
 * Returns: The NEW record (trigger standard)
 */
--INFO: Disable this trigger for now
-- create or replace function notify_user_join_channel()
-- returns trigger as $$
-- declare
--     joining_username text;
--     channel_workspace_id varchar(36);
-- begin
--     -- Skip if this is a workspace channel
--     select workspace_id into channel_workspace_id
--     from public.channels
--     where id = new.channel_id;

--     if channel_workspace_id = new.channel_id then
--         return new;
--     end if;

--     -- Get the username of the joining member
--     select username into joining_username
--     from public.users
--     where id = new.member_id;

--     -- Create the notification message
--     insert into public.messages (
--         user_id,
--         channel_id,
--         type,
--         content,
--         metadata
--     )
--     values (
--         new.member_id,
--         new.channel_id,
--         'notification',
--         joining_username || ' joined the channel',
--         jsonb_build_object(
--             'type', 'user_join_channel',
--             'user_name', joining_username
--         )
--     );

--     return new;
-- end;
-- $$ language plpgsql;

-- comment on function notify_user_join_channel() is
-- 'Creates a notification message when a user joins a channel.';

-- Trigger: notify_on_user_join
-- create trigger notify_on_user_join
-- after insert on public.channel_members
-- for each row
-- execute function notify_user_join_channel();

-- comment on trigger notify_on_user_join on public.channel_members is
-- 'Creates a notification when a user joins a channel.';

/**
 * Function: notify_user_leave_channel
 * Description: Creates a notification message when a user leaves a channel
 * Trigger: Executes after DELETE on public.channel_members
 * Action: Creates a notification message showing who left
 * Returns: The OLD record (trigger standard)
 */
--INFO: Disable this trigger for now
-- create or replace function notify_user_leave_channel()
-- returns trigger as $$
-- declare
--     leaving_username text;
-- begin
--     -- Get the username of the leaving member
--     select username into leaving_username
--     from public.users
--     where id = old.member_id;

--     -- Check if the channel still exists before creating notification
--     if exists (select 1 from public.channels where id = old.channel_id) then
--         insert into public.messages (
--             user_id,
--             channel_id,
--             type,
--             content,
--             metadata
--         )
--         values (
--             old.member_id,
--             old.channel_id,
--             'notification',
--             leaving_username || ' left the channel',
--             jsonb_build_object(
--                 'type', 'user_leave_channel',
--                 'user_name', leaving_username
--             )
--         );
--     end if;

--     return old;
-- end;
-- $$ language plpgsql;

-- comment on function notify_user_leave_channel() is
-- 'Creates a notification message when a user leaves a channel.';

-- -- Trigger: notify_on_user_leave
-- create trigger notify_on_user_leave
-- after delete on public.channel_members
-- for each row
-- execute function notify_user_leave_channel();

-- comment on trigger notify_on_user_leave on public.channel_members is
-- 'Creates a notification when a user leaves a channel.';

/**
 * Function: increment_channel_member_count
 * Description: Increments the member_count of a channel when a new member is added
 * Trigger: Executes after INSERT on public.channel_members
 * Action: Updates the member_count in channels table by adding 1
 * Returns: The NEW record (trigger standard)
 * Note: Will be rolled back automatically if the transaction is rolled back
 */
create or replace function increment_channel_member_count()
returns trigger as $$
begin
    update public.channels
    set member_count = member_count + 1
    where id = new.channel_id;

    return new;
end;
$$ language plpgsql;

comment on function increment_channel_member_count() is
'Increments the member count of a channel when a new member is added.';

-- Trigger: increment_member_count
create trigger increment_member_count
after insert on public.channel_members
for each row
execute function increment_channel_member_count();

comment on trigger increment_member_count on public.channel_members is
'Automatically increments the member count when a new member is added to a channel.';

/**
 * Function: decrement_channel_member_count
 * Description: Decrements the member_count of a channel when a member is removed
 * Trigger: Executes after DELETE on public.channel_members
 * Action: Updates the member_count in channels table by subtracting 1
 * Returns: The OLD record (trigger standard)
 * Note: Will handle member removal from both explicit leave and cascade delete when a user is deleted
 */
create or replace function decrement_channel_member_count()
returns trigger as $$
begin
    update public.channels
    set member_count = member_count - 1
    where id = old.channel_id;

    return old;
end;
$$ language plpgsql;

comment on function decrement_channel_member_count() is
'Decrements the member count of a channel when a member is removed.';

-- Trigger: decrement_member_count
create trigger decrement_member_count
after delete on public.channel_members
for each row
execute function decrement_channel_member_count();

comment on trigger decrement_member_count on public.channel_members is
'Automatically decrements the member count when a member is removed from a channel.';

-- check_duplicate_member / prevent_duplicate_channel_member retired (#858);
-- idx_channel_members_channel_id_member_id enforces uniqueness natively so
-- ON CONFLICT (channel_id, member_id) DO NOTHING works without raising.

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.add_channel_creator_as_admin() SET search_path = public;
ALTER FUNCTION public.increment_channel_member_count() SET search_path = public;
ALTER FUNCTION public.decrement_channel_member_count() SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.add_channel_creator_as_admin() SECURITY DEFINER;
ALTER FUNCTION public.increment_channel_member_count() SECURITY DEFINER;
ALTER FUNCTION public.decrement_channel_member_count() SECURITY DEFINER;


-- ============================================================================
-- File: 10-3-func-message.sql
-- ============================================================================

/*
 * Message Management Functions
 * This file contains functions and triggers related to message operations:
 * - Message soft deletion
 * - Message editing and content updates
 * - Message preview generation
 */

/**
 * Function: handle_message_soft_delete
 * Description: Performs cleanup operations when a message is soft-deleted
 * Trigger: Executes after UPDATE of deleted_at on public.messages
 * Action:
 *   - Deletes related pinned messages
 *   - Decrements unread_message_count for users with unread notifications
 *   - Deletes related notifications
 *   - Updates related reply references
 *   - Updates channel last_message_preview if needed
 * Returns: The NEW record (trigger standard)
 */
CREATE OR REPLACE FUNCTION public.handle_message_soft_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_channel_id VARCHAR(36);
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- Strict lock order matching handle_message_insert_side_effects():
        -- lock channels(id) first, then channel_members ordered by member_id ASC (#858).
        IF OLD.channel_id IS NOT NULL THEN
            SELECT id
              INTO v_channel_id
              FROM public.channels
             WHERE id = OLD.channel_id
               FOR NO KEY UPDATE;
        END IF;

        -- Delete pinned message
        DELETE FROM public.pinned_messages WHERE message_id = OLD.id;

        -- Decrement unread_message_count for active members whose cursor is behind OLD.seq.
        -- Symmetric inverse of handle_message_insert_side_effects() (skip notice rows).
        IF v_channel_id IS NOT NULL AND OLD.type IS DISTINCT FROM 'notification'::public.message_type THEN
            WITH locked AS (
                SELECT cm.id
                  FROM public.channel_members cm
                 WHERE cm.channel_id = OLD.channel_id
                   AND cm.member_id <> OLD.user_id
                   AND cm.left_at IS NULL
                   AND cm.last_read_seq < OLD.seq
                   AND COALESCE(cm.unread_message_count, 0) > 0
                 ORDER BY cm.member_id ASC
                   FOR UPDATE
            )
            UPDATE public.channel_members cm
               SET unread_message_count = GREATEST(0, COALESCE(cm.unread_message_count, 0) - 1)
              FROM locked
             WHERE cm.id = locked.id;
        END IF;

        -- Delete associated notifications
        DELETE FROM public.notifications WHERE message_id = OLD.id;

        -- Update reply previews
        UPDATE public.messages
           SET replied_message_preview = 'The message has been deleted'
         WHERE reply_to_message_id = OLD.id;

        -- Refresh the channel preview to the next-newest non-deleted message.
        IF v_channel_id IS NOT NULL THEN
            UPDATE public.channels
               SET last_message_preview = (
                       SELECT public.message_content_preview(m.content, m.medias, m.type)
                         FROM public.messages m
                        WHERE m.channel_id = OLD.channel_id
                          AND m.deleted_at IS NULL
                          AND m.id <> OLD.id
                        ORDER BY m.created_at DESC, m.id DESC
                        LIMIT 1
                   ),
                   last_activity_at = now()
             WHERE id = v_channel_id;
        END IF;

        -- Atomically remove the deleted reply ID from the parent's metadata.replied array.
        IF NEW.reply_to_message_id IS NOT NULL THEN
            UPDATE public.messages
               SET metadata = jsonb_set(
                       metadata,
                       '{replied}',
                       (metadata->'replied') - NEW.id::text,
                       FALSE
                   )
             WHERE id = NEW.reply_to_message_id
               AND jsonb_typeof(metadata) = 'object'
               AND jsonb_typeof(metadata->'replied') = 'array';
        END IF;

        -- Anon viewers can't observe soft-deletes via postgres_changes — the
        -- anon SELECT policy (messages_public_anon_select) filters
        -- `deleted_at IS NULL`, so the realtime layer drops the UPDATE event
        -- whose NEW row fails the policy. Emit a broadcast on the NULL → NOT
        -- NULL transition so subscribers prune locally. Payload is id +
        -- channel only; no content leak.
        IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
            PERFORM internal.delete_chat_media_paths(OLD.medias);
            PERFORM realtime.send(
                jsonb_build_object('id', NEW.id, 'channel_id', NEW.channel_id),
                'message:deleted',
                'chatroom:' || NEW.channel_id,
                FALSE
            );
        END IF;

        RETURN NEW;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_message_soft_delete() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION handle_message_soft_delete() IS 'Performs cleanup operations when a message is soft-deleted including updating previews and removing references.';

-- Guard on the NULL -> NOT NULL transition (matches the sibling counter
-- trigger in 09-message_counter.sql). Without it the cleanup body — notification
-- purge, unread decrement, preview rewrites, media GC, delete broadcast — runs on
-- ANY deleted_at write, so a PATCH {deleted_at:null} on the caller's own live
-- message fires the whole DEFINER body while the message stays visible.
CREATE TRIGGER message_soft_delete
AFTER UPDATE OF deleted_at ON public.messages
FOR EACH ROW
WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
EXECUTE FUNCTION handle_message_soft_delete();

COMMENT ON TRIGGER message_soft_delete ON public.messages IS 'Handles additional actions when a message is soft-deleted.';

-- A delete must not leave readable text (#435). The AFTER trigger above cannot change NEW,
-- and it still reads OLD.medias for media cleanup. The WHEN clause leaves out OLD, so a
-- `deleted_at = deleted_at` write clears rows that are already deleted.
CREATE OR REPLACE FUNCTION public.clear_deleted_message_text()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.content := NULL;
    NEW.html := NULL;
    NEW.medias := NULL;
    -- The jsonb minus operator raises on a scalar, and metadata has no type check.
    NEW.metadata := CASE WHEN jsonb_typeof(NEW.metadata) = 'object' THEN NEW.metadata - 'comment' ELSE NEW.metadata END;
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.clear_deleted_message_text() IS 'Clears the text, files and comment quote of a soft-deleted message.';

DROP TRIGGER IF EXISTS clear_deleted_message_text ON public.messages;
CREATE TRIGGER clear_deleted_message_text
BEFORE UPDATE OF deleted_at ON public.messages
FOR EACH ROW
WHEN (NEW.deleted_at IS NOT NULL)
EXECUTE FUNCTION public.clear_deleted_message_text();

/**
 * Function: update_message_preview_on_edit
 * Description: Updates message previews across the system when a message is edited
 * Trigger: Executes after UPDATE of content on public.messages
 * Action: Updates previews in notifications, replies, and channel
 * Returns: The NEW record (trigger standard)
 */
CREATE OR REPLACE FUNCTION public.update_message_preview_on_edit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    truncated_content TEXT;
BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
        RETURN NEW;
    END IF;

    truncated_content := public.message_content_preview(NEW.content, NEW.medias, NEW.type);

    -- Update unread notification preview
    UPDATE public.notifications
       SET message_preview = truncated_content
     WHERE message_id = NEW.id AND readed_at IS NULL;

    -- Update previews for messages that are replies to the edited message
    UPDATE public.messages
       SET replied_message_preview = truncated_content
     WHERE reply_to_message_id = NEW.id;

    -- Update channel last_message_preview only if this live message is the latest in the channel (#858).
    IF NEW.channel_id IS NOT NULL THEN
        UPDATE public.channels
           SET last_message_preview = truncated_content
         WHERE id = NEW.channel_id
           AND NOT EXISTS (
               SELECT 1
                 FROM public.messages m
                WHERE m.channel_id = NEW.channel_id
                  AND m.deleted_at IS NULL
                  AND m.seq > NEW.seq
           );
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.update_message_preview_on_edit() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION update_message_preview_on_edit() IS 'Updates message previews in various tables when a message is edited.';

CREATE TRIGGER update_message_previews
AFTER UPDATE OF content, medias, type ON public.messages
FOR EACH ROW
WHEN (
    OLD.content IS DISTINCT FROM NEW.content
    OR OLD.medias IS DISTINCT FROM NEW.medias
    OR OLD.type IS DISTINCT FROM NEW.type
)
EXECUTE FUNCTION update_message_preview_on_edit();

COMMENT ON TRIGGER update_message_previews ON public.messages IS 'Updates message previews throughout the system when message content changes.';

/**
 * Function: update_message_edited_at
 * Description: Sets the edited_at timestamp when message content or HTML is modified
 * Trigger: Executes before UPDATE of content or html on public.messages
 * Action: Sets the edited_at timestamp to the current time
 * Returns: The modified NEW record
 */
CREATE OR REPLACE FUNCTION update_message_edited_at() RETURNS TRIGGER AS $$
BEGIN
    IF OLD.content IS DISTINCT FROM NEW.content
        OR OLD.html IS DISTINCT FROM NEW.html
        OR OLD.medias IS DISTINCT FROM NEW.medias THEN
        NEW.edited_at := NOW();
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION update_message_edited_at() IS 'Sets the edited_at timestamp when a message is edited.';

CREATE TRIGGER set_message_edited_at
BEFORE UPDATE OF content, html, medias ON public.messages
FOR EACH ROW
EXECUTE FUNCTION update_message_edited_at();

COMMENT ON TRIGGER set_message_edited_at ON public.messages IS 'Sets the edited_at timestamp when message content or HTML is updated.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.handle_message_soft_delete() SET search_path = public;
ALTER FUNCTION public.update_message_preview_on_edit() SET search_path = public;
ALTER FUNCTION public.update_message_edited_at() SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.handle_message_soft_delete() SECURITY DEFINER;
ALTER FUNCTION public.update_message_preview_on_edit() SECURITY DEFINER;
ALTER FUNCTION public.update_message_edited_at() SECURITY DEFINER;

-- ============================================================
-- v2 reactions RPCs. Direct messages.update from the FE is removed;
-- reactions go through these. SELECT ... FOR UPDATE prevents lost
-- updates on concurrent toggles. The persisted shape is the v1 object
-- { [emoji]: [{user_id, created_at}, …] } so ReactionList /
-- AddReactionButton readers stay untouched.
-- ============================================================

create or replace function public.add_reaction(
  p_message_id uuid,
  p_emoji      text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_channel_id varchar(36);
  v_reactions jsonb;
  v_users jsonb;
  v_already_reacted boolean;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if length(p_emoji) = 0 or length(p_emoji) > 16 then
    raise exception 'invalid emoji' using errcode = '22023';
  end if;

  select channel_id into v_channel_id
  from public.messages
  where id = p_message_id and deleted_at is null;
  if v_channel_id is null then
    raise exception 'message not found' using errcode = '42501';
  end if;
  if not internal.can_post_in_channel(v_channel_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(reactions, '{}'::jsonb) into v_reactions
  from public.messages where id = p_message_id for update;

  v_users := coalesce(v_reactions -> p_emoji, '[]'::jsonb);
  v_already_reacted := exists (
    select 1 from jsonb_array_elements(v_users) elt
    where elt->>'user_id' = v_uid::text
  );

  if not v_already_reacted then
    v_users := v_users || jsonb_build_array(
      jsonb_build_object(
        'user_id', v_uid::text,
        'created_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
    );
    v_reactions := v_reactions || jsonb_build_object(p_emoji, v_users);
    update public.messages set reactions = v_reactions where id = p_message_id;
  end if;

  return v_reactions;
end;
$$;

grant execute on function public.add_reaction(uuid, text) to authenticated;
revoke execute on function public.add_reaction(uuid, text) from anon, public;

create or replace function public.remove_reaction(
  p_message_id uuid,
  p_emoji      text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_channel_id varchar(36);
  v_reactions jsonb;
  v_users jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select channel_id into v_channel_id
  from public.messages
  where id = p_message_id and deleted_at is null;
  if v_channel_id is null then
    raise exception 'message not found' using errcode = '42501';
  end if;
  if not internal.can_post_in_channel(v_channel_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(reactions, '{}'::jsonb) into v_reactions
  from public.messages where id = p_message_id for update;

  v_users := coalesce(v_reactions -> p_emoji, '[]'::jsonb);
  v_users := coalesce((
    select jsonb_agg(elt)
    from jsonb_array_elements(v_users) elt
    where elt->>'user_id' <> v_uid::text
  ), '[]'::jsonb);

  if jsonb_array_length(v_users) = 0 then
    v_reactions := v_reactions - p_emoji;
  else
    v_reactions := v_reactions || jsonb_build_object(p_emoji, v_users);
  end if;

  update public.messages set reactions = v_reactions where id = p_message_id;

  delete from public.notifications
   where message_id = p_message_id
     and sender_user_id = v_uid
     and type = 'reaction'::public.notification_category
     and readed_at is null
     and (message_preview = p_emoji or message_preview like p_emoji || ' %');

  return v_reactions;
end;
$$;

grant execute on function public.remove_reaction(uuid, text) to authenticated;
revoke execute on function public.remove_reaction(uuid, text) from anon, public;

-- Chat host moderation (#832): Owner and active Full access collaborators can
-- permanently soft-delete non-owner, non-notification messages. Stamps deleted_at
-- only so clear_deleted_message_text and handle_message_soft_delete run identically.
create or replace function public.moderator_hide_message(
  p_message_id uuid
) returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg_user_id uuid;
  v_msg_type public.message_type;
  v_msg_deleted_at timestamp with time zone;
  v_workspace_id varchar(36);
  v_owner_id uuid;
  v_is_deleted boolean;
  v_is_moderator boolean := false;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.users u
     where u.id = v_uid
       and u.deleted_at is null
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select
    m.user_id,
    m.type,
    m.deleted_at,
    c.workspace_id,
    da.owner_id,
    coalesce(da.is_deleted, false)
  into
    v_msg_user_id,
    v_msg_type,
    v_msg_deleted_at,
    v_workspace_id,
    v_owner_id,
    v_is_deleted
  from public.messages m
  join public.channels c on c.id = m.channel_id
  left join public.document_access da on da.document_id = c.workspace_id
  where m.id = p_message_id
    and c.deleted_at is null;

  if not found or v_owner_id is null or v_is_deleted then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_is_moderator := (
    v_owner_id = v_uid
    or exists (
      select 1
        from public.document_access_grants g
       where g.document_id = v_workspace_id
         and g.user_id = v_uid
         and g.role = 'full'
         and (g.expires_at is null or g.expires_at > now())
    )
  );

  if not v_is_moderator then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_msg_type = 'notification'::public.message_type then
    raise exception 'cannot moderate notification message' using errcode = '42501';
  end if;

  if v_msg_user_id = v_owner_id then
    raise exception 'cannot moderate owner message' using errcode = '42501';
  end if;

  if v_msg_deleted_at is not null then
    return false;
  end if;

  update public.messages
     set deleted_at = now()
   where id = p_message_id
     and deleted_at is null;

  return found;
end;
$$;

comment on function public.moderator_hide_message(uuid) is
'Soft-deletes a non-owner, non-notification chat message when the caller is the document Owner or holds an active Full access grant. Fires existing clear_deleted_message_text and message_soft_delete cleanup triggers.';

revoke all on function public.moderator_hide_message(uuid) from public, anon;
grant execute on function public.moderator_hide_message(uuid) to authenticated, service_role;

create or replace function internal.normalize_chat_media_path(p_raw text)
returns text
language sql
immutable
set search_path = public
as $$
    select case
        when p_raw like 'http%' then
            regexp_replace(p_raw, '^.+/storage/v1/object/(sign/)?public/media/', '')
        else p_raw
    end;
$$;

comment on function internal.normalize_chat_media_path(text) is
'Strips signed/public storage URL prefixes to a bucket object path.';

-- validate_message_medias is SECURITY INVOKER and calls it, so authenticated keeps EXECUTE (#469).
revoke all on function internal.normalize_chat_media_path(text) from public, anon, authenticated;
grant execute on function internal.normalize_chat_media_path(text) to authenticated, service_role;

create or replace function internal.delete_chat_media_paths(p_medias jsonb)
returns void
language plpgsql
security definer
set search_path = public, storage
as $$
declare
    elem jsonb;
    media_path text;
begin
    if p_medias is null or jsonb_typeof(p_medias) <> 'array' then
        return;
    end if;

    -- storage.protect_delete blocks raw DELETEs unless this GUC is set (the same
    -- flag the Storage API uses); scope it to this transaction for the GC below.
    perform set_config('storage.allow_delete_query', 'true', true);

    for elem in select value from jsonb_array_elements(p_medias) as t(value)
    loop
        media_path := internal.normalize_chat_media_path(
            coalesce(nullif(elem->>'path', ''), nullif(elem->>'url', ''))
        );
        if media_path is null or media_path = '' then
            continue;
        end if;

        delete from storage.objects
        where bucket_id = 'media'
          and name = media_path;
    end loop;
end;
$$;

comment on function internal.delete_chat_media_paths(jsonb) is
'Deletes chat media storage objects referenced by a messages.medias array.';

revoke all on function internal.delete_chat_media_paths(jsonb) from public, anon, authenticated;
grant execute on function internal.delete_chat_media_paths(jsonb) to service_role;

create or replace function internal.cleanup_orphan_chat_media(p_older_than interval default interval '24 hours')
returns integer
language plpgsql
security definer
set search_path = public, storage
as $$
declare
    deleted_count integer := 0;
begin
    -- storage.protect_delete blocks raw DELETEs unless this GUC is set (the same
    -- flag the Storage API uses); scope it to this transaction for the GC below.
    perform set_config('storage.allow_delete_query', 'true', true);

    with orphan_objects as (
        select o.name
        from storage.objects o
        where o.bucket_id = 'media'
          and o.created_at < now() - p_older_than
          and not exists (
              select 1
                from public.messages m
                cross join lateral jsonb_array_elements(coalesce(m.medias, '[]'::jsonb)) elem
               where m.deleted_at is null
                 and internal.normalize_chat_media_path(
                       coalesce(nullif(elem->>'path', ''), nullif(elem->>'url', ''))
                     ) = o.name
          )
    )
    delete from storage.objects o
    using orphan_objects orphan
    where o.bucket_id = 'media'
      and o.name = orphan.name;

    get diagnostics deleted_count = row_count;
    return deleted_count;
end;
$$;

comment on function internal.cleanup_orphan_chat_media(interval) is
'Removes chat media bucket objects older than p_older_than with no live message reference.';

revoke all on function internal.cleanup_orphan_chat_media(interval) from public, anon, authenticated;
grant execute on function internal.cleanup_orphan_chat_media(interval) to service_role;

create or replace function validate_message_medias()
returns trigger as $$
declare
    elem jsonb;
    media_path text;
    expected_prefix text;
    file_ext text;
    blocked_exts text[] := array['exe','bat','cmd','com','msi','dll','scr','vbs','js','sh','app','dmg','jar','apk','svg'];
    allowed_exts text[] := array[
        'jpg','jpeg','png','gif','webp','bmp','heic','heif',
        'mp4','webm','mov','m4v','mkv','ogv',
        'mp3','wav','ogg','m4a','aac','flac','opus',
        'pdf','txt','csv','md','markdown','json',
        'doc','docx','xls','xlsx','ppt','pptx','zip'
    ];
begin
    if new.medias is null then
        return new;
    end if;

    if jsonb_typeof(new.medias) <> 'array' then
        raise exception 'medias must be a JSON array';
    end if;

    if jsonb_array_length(new.medias) > 10 then
        raise exception 'too many media attachments (max 10)';
    end if;

    expected_prefix := new.user_id::text || '/' || new.channel_id || '/';

    for elem in select value from jsonb_array_elements(new.medias) as t(value)
    loop
        media_path := internal.normalize_chat_media_path(
            coalesce(nullif(elem->>'path', ''), nullif(elem->>'url', ''))
        );
        if media_path is null or media_path = '' then
            raise exception 'media item requires path or url';
        end if;

        if media_path not like expected_prefix || '%' then
            raise exception 'invalid media path for message channel';
        end if;

        file_ext := lower(regexp_replace(media_path, '^.*\.([^.]+)$', '\1'));
        if file_ext = media_path then
            file_ext := '';
        end if;

        if file_ext = '' or not (file_ext = any (allowed_exts)) then
            raise exception 'media file type is not allowed';
        end if;

        if file_ext = any (blocked_exts) then
            raise exception 'media file type is not allowed';
        end if;

        if not exists (
            select 1
              from storage.objects o
             where o.bucket_id = 'media'
               and o.name = media_path
        ) then
            raise exception 'media object not found in storage';
        end if;
    end loop;

    return new;
end;
$$ language plpgsql;

comment on function validate_message_medias() is
'Ensures messages.medias paths belong to the sender/channel, pass allowlist, exist in storage, and cap at 10.';

drop trigger if exists validate_message_medias on public.messages;
create trigger validate_message_medias
before insert or update of medias on public.messages
for each row
execute function validate_message_medias();

alter function public.validate_message_medias() set search_path = public, storage;


-- ============================================================================
-- File: 10-4-func-chat-media-features.sql
-- ============================================================================

-- Chat media features (mirror migration 20260623120000_chat_media_attachments.sql).

create or replace function public.fetch_media_message_window(
  p_channel_id varchar,
  p_before_seq bigint default null,
  p_limit int default 40
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_rows jsonb;
  v_min_seq bigint;
  v_has_more_before boolean;
begin
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
    into v_rows
    from (
      select hm.*
      from internal.hydrated_messages hm
      where hm.channel_id = p_channel_id
        and hm.deleted_at is null
        and hm.medias is not null
        and jsonb_typeof(hm.medias) = 'array'
        and jsonb_array_length(hm.medias) > 0
        and (p_before_seq is null or hm.seq < p_before_seq)
      order by hm.seq desc
      limit greatest(p_limit, 1)
    ) t;

  if v_rows = '[]'::jsonb then
    return jsonb_build_object(
      'rows', '[]'::jsonb,
      'anchor_seq', null,
      'has_more_before', false,
      'has_more_after', false
    );
  end if;

  select min((elem->>'seq')::bigint)
    into v_min_seq
    from jsonb_array_elements(v_rows) elem;

  v_has_more_before := exists (
    select 1
    from public.messages m
    where m.channel_id = p_channel_id
      and m.deleted_at is null
      and m.medias is not null
      and jsonb_typeof(m.medias) = 'array'
      and jsonb_array_length(m.medias) > 0
      and m.seq < v_min_seq
  );

  return jsonb_build_object(
    'rows', v_rows,
    'anchor_seq', null,
    'has_more_before', v_has_more_before,
    'has_more_after', false
  );
end;
$$;

comment on function public.fetch_media_message_window(varchar, bigint, int) is
  'Returns a descending-fetched, ascending-ordered page of messages that have attachments.';

grant execute on function public.fetch_media_message_window(varchar, bigint, int) to authenticated, anon;

create or replace function public.fetch_media_messages_since(
  p_channel_id varchar(36),
  p_since_seq bigint,
  p_limit int default 100
) returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  from (
    select hm.*
    from internal.hydrated_messages hm
    where hm.channel_id = p_channel_id
      and hm.seq > p_since_seq
      and hm.deleted_at is null
      and hm.medias is not null
      and jsonb_typeof(hm.medias) = 'array'
      and jsonb_array_length(hm.medias) > 0
    order by hm.seq asc
    limit p_limit
  ) t;
$$;

comment on function public.fetch_media_messages_since(varchar, bigint, int) is
  'Catchup refetch for media-only feed: messages with attachments and seq > p_since_seq.';

grant execute on function public.fetch_media_messages_since(varchar, bigint, int) to authenticated, anon;

-- Chat media object paths: {userId}/{channelId}/{uuid}.ext — workspace via segment 2 = channel_id.

create or replace function internal.media_workspace_quota_bytes()
returns bigint
language sql
immutable
parallel safe
set search_path = ''
as $$
  select 10737418240::bigint;
$$;

comment on function internal.media_workspace_quota_bytes() is
  'Per-workspace chat media quota (10 GiB). Stats RPCs and enforce_media_workspace_quota read this.';

revoke all on function internal.media_workspace_quota_bytes() from public, anon, authenticated;

create table if not exists internal.workspace_media_usage (
  workspace_id varchar(36) primary key references public.workspaces(id) on delete cascade,
  total_bytes bigint not null default 0,
  object_count bigint not null default 0,
  updated_at timestamptz not null default now()
);

create index if not exists idx_workspace_media_usage_bytes
  on internal.workspace_media_usage (total_bytes desc);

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

comment on function internal.media_workspace_usage_rows() is
  'Reads per-workspace chat media usage from the trigger-maintained internal.workspace_media_usage rollup.';

revoke all on function internal.media_workspace_usage_rows() from public, anon, authenticated;

drop function if exists public.get_workspace_media_storage_stats(uuid);
drop function if exists public.get_all_workspace_media_storage_stats();
drop function if exists public.get_workspace_media_storage_summary();

create or replace function public.get_workspace_media_storage_stats(p_workspace_id varchar(36))
returns jsonb
language sql
stable
security definer
set search_path = public, storage
as $$
  with quota as (
    select internal.media_workspace_quota_bytes() as q
  )
  select jsonb_build_object(
    'workspace_id', w.id,
    'slug', w.slug,
    'name', w.name,
    'total_bytes', coalesce(u.total_bytes, 0),
    'object_count', coalesce(u.object_count, 0),
    'quota_bytes', quota.q,
    'usage_percent', case
      when quota.q > 0
      then round((coalesce(u.total_bytes, 0)::numeric / quota.q) * 100)::int
      else 0
    end
  )
  from public.workspaces w
  cross join quota
  left join internal.media_workspace_usage_rows() u on u.workspace_id = w.id
  where w.id = p_workspace_id;
$$;

comment on function public.get_workspace_media_storage_stats(varchar) is
  'Per-workspace chat media usage row (same shape as fleet RPC rows).';

revoke all on function public.get_workspace_media_storage_stats(varchar) from public, anon, authenticated;
grant execute on function public.get_workspace_media_storage_stats(varchar) to service_role;

create or replace function public.get_all_workspace_media_storage_stats()
returns table(
  workspace_id varchar(36),
  slug text,
  name text,
  total_bytes bigint,
  object_count bigint,
  quota_bytes bigint,
  usage_percent int
)
language sql
stable
security definer
set search_path = public, storage
as $$
  with quota as (
    select internal.media_workspace_quota_bytes() as q
  )
  select
    u.workspace_id,
    w.slug,
    w.name,
    u.total_bytes,
    u.object_count,
    quota.q as quota_bytes,
    case
      when quota.q > 0
      then round((u.total_bytes::numeric / quota.q) * 100)::int
      else 0
    end as usage_percent
  from internal.media_workspace_usage_rows() u
  left join public.workspaces w on w.id = u.workspace_id
  cross join quota
  order by u.total_bytes desc;
$$;

comment on function public.get_all_workspace_media_storage_stats() is
  'Fleet list of workspaces with chat media (admin service reads once, paginates in TS).';

revoke all on function public.get_all_workspace_media_storage_stats() from public, anon, authenticated;
grant execute on function public.get_all_workspace_media_storage_stats() to service_role;

create or replace function public.get_workspace_media_storage_summary()
returns jsonb
language sql
stable
security definer
set search_path = public, storage
as $$
  with usage as (
    select * from internal.media_workspace_usage_rows()
  ),
  quota as (
    select internal.media_workspace_quota_bytes() as q
  )
  select jsonb_build_object(
    'total_bytes', coalesce((select sum(total_bytes) from usage), 0),
    'total_objects', coalesce((select sum(object_count) from usage), 0),
    'workspace_count', coalesce((select count(*)::int from usage), 0),
    'over_quota_count', coalesce((
      select count(*)::int
      from usage u
      cross join quota q
      where q.q > 0
        and round((u.total_bytes::numeric / q.q) * 100)::int >= 100
    ), 0),
    'quota_bytes', (select q from quota)
  );
$$;

comment on function public.get_workspace_media_storage_summary() is
  'Fleet rollup for admin media storage StatCards.';

revoke all on function public.get_workspace_media_storage_summary() from public, anon, authenticated;
grant execute on function public.get_workspace_media_storage_summary() to service_role;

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

comment on function public.list_workspace_media_storage(text, text, text, integer, integer) is
  'Paginated fleet list of workspace chat media usage backed by internal.workspace_media_usage.';

revoke all on function public.list_workspace_media_storage(text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_workspace_media_storage(text, text, text, integer, integer) to service_role;

alter function public.fetch_media_message_window(varchar, bigint, int) set search_path = public;
alter function public.fetch_media_messages_since(varchar, bigint, int) set search_path = public;
alter function public.get_workspace_media_storage_stats(varchar) set search_path = public, storage;

-- Rejects uploads that would push a workspace past internal.media_workspace_quota_bytes().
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

comment on function internal.enforce_media_workspace_quota() is
'Rejects media uploads that would push a workspace past the 10 GiB storage quota.';

revoke all on function internal.enforce_media_workspace_quota() from public, anon, authenticated;

drop trigger if exists enforce_media_workspace_quota on storage.objects;
create trigger enforce_media_workspace_quota
before insert on storage.objects
for each row
when (new.bucket_id = 'media')
execute function internal.enforce_media_workspace_quota();


-- ============================================================================
-- File: 10-5-func-replied_msg.sql
-- ============================================================================

-- Reply-aware row hook: snapshot the parent preview before insert.
-- Reply metadata tracking and channel preview updates moved into
-- handle_message_insert_side_effects() in 10-func-notifications.sql (#858).

-- Stamps the parent's truncated content onto the reply row before insert
-- so the UI can render the quoted preview without an extra join.
CREATE OR REPLACE FUNCTION public.set_replied_message_preview()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    parent_channel_id public.messages.channel_id%TYPE;
    original_message_content TEXT;
    original_medias JSONB;
    original_type public.message_type;
    truncated_content TEXT;
BEGIN
    -- Only proceed if this message is a reply
    IF NEW.reply_to_message_id IS NOT NULL THEN
        -- A reply must stay in its parent's channel.
        SELECT channel_id
          INTO parent_channel_id
          FROM public.messages
         WHERE id = NEW.reply_to_message_id;

        IF FOUND AND parent_channel_id IS DISTINCT FROM NEW.channel_id THEN
            RAISE EXCEPTION 'Reply parent % is in another channel.', NEW.reply_to_message_id
                USING ERRCODE = '22023';
        END IF;

        -- Retrieve the content of the original message, only if not deleted
        SELECT content, medias, type
          INTO original_message_content, original_medias, original_type
          FROM public.messages
         WHERE id = NEW.reply_to_message_id AND deleted_at IS NULL;

        IF FOUND THEN
            truncated_content := message_content_preview(
                original_message_content,
                original_medias,
                original_type
            );
            NEW.replied_message_preview := truncated_content;
        ELSE
            -- Original message does not exist or has been deleted
            NEW.replied_message_preview := 'The original message is not available.';
        END IF;
    END IF;

    -- Proceed with the insert operation
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.set_replied_message_preview() IS 'Sets the preview content for replied messages by truncating the original message content.';

REVOKE ALL ON FUNCTION public.set_replied_message_preview() FROM PUBLIC, anon, authenticated;

-- Trigger: set_reply_message_preview
DROP TRIGGER IF EXISTS set_reply_message_preview ON public.messages;
CREATE TRIGGER set_reply_message_preview
BEFORE INSERT ON public.messages
FOR EACH ROW
WHEN (NEW.reply_to_message_id IS NOT NULL)
EXECUTE FUNCTION public.set_replied_message_preview();

COMMENT ON TRIGGER set_reply_message_preview ON public.messages IS 'Sets the replied_message_preview field when a new reply message is created.';


-- ============================================================================
-- File: 10-7-func-pinned.sql
-- ============================================================================

/*
 * Pinned Message Functions
 * This file contains functions and triggers related to pinned messages:
 * - Message pinning and unpinning
 * - Message metadata updates for pinned status
 * - Channel activity tracking for pin actions
 */

/**
 * Function: update_message_on_pin
 * Description: Updates message metadata when a message is pinned
 * Trigger: Executes before INSERT on public.pinned_messages
 * Action: Sets pinned=true in message metadata and truncates content for pin record
 * Returns: The modified NEW record
 */
create or replace function update_message_on_pin()
returns trigger as $$
declare
    current_metadata jsonb;
    message_content text;
begin
    -- Retrieve current metadata and content from the messages table for the given message_id
    select metadata, content into current_metadata, message_content
    from public.messages
    where id = new.message_id and deleted_at is null;

    -- Check if the message exists and is not deleted
    if not found then
        raise exception 'Cannot pin message: Message with id % does not exist or has been deleted.', new.message_id;
    end if;

    -- Initialize metadata if null
    if current_metadata is null then
        current_metadata := '{}'::jsonb;
    end if;

    -- Set pinned status to true in metadata
    current_metadata := jsonb_set(current_metadata, '{pinned}', 'true');

    -- Update the message metadata
    update public.messages
    set metadata = current_metadata
    where id = new.message_id;

    -- Set the truncated content in the pinned message record
    new.content := truncate_content(message_content);

    return new;
end;
$$ language plpgsql;

comment on function update_message_on_pin() is
'Updates message metadata when a message is pinned and creates a truncated content preview.';

-- Trigger: set_message_pinned_status
create trigger set_message_pinned_status
before insert on public.pinned_messages
for each row
execute function update_message_on_pin();

comment on trigger set_message_pinned_status on public.pinned_messages is
'Sets pinned status and prepares content preview when a message is pinned.';

/**
 * Function: update_message_on_unpin
 * Description: Updates message metadata when a pinned message is unpinned
 * Trigger: Executes after DELETE on public.pinned_messages
 * Action: Sets pinned=false in message metadata
 * Returns: The OLD record
 */
create or replace function update_message_on_unpin()
returns trigger as $$
declare
    current_metadata jsonb;
begin
    -- Retrieve current metadata from the messages table for the given message_id
    select metadata into current_metadata
    from public.messages
    where id = old.message_id;

    -- Check if the message exists
    if not found then
        -- Message does not exist; nothing to update
        return old;
    end if;

    -- Initialize metadata if null
    if current_metadata is null then
        current_metadata := '{}'::jsonb;
    end if;

    -- Set pinned status to false in metadata
    current_metadata := jsonb_set(current_metadata, '{pinned}', 'false');

    -- Update the message metadata
    update public.messages
    set metadata = current_metadata
    where id = old.message_id;

    return old;
end;
$$ language plpgsql;

comment on function update_message_on_unpin() is
'Updates message metadata when a pinned message is unpinned by setting pinned=false.';

-- Trigger: clear_message_pinned_status
create trigger clear_message_pinned_status
after delete on public.pinned_messages
for each row
execute function update_message_on_unpin();

comment on trigger clear_message_pinned_status on public.pinned_messages is
'Clears pinned status in message metadata when a message is unpinned.';

/**
 * Function: update_channel_activity_on_pin
 * Description: Updates channel last_activity_at when a message is pinned
 * Trigger: Executes after INSERT on public.pinned_messages
 * Action: Updates the channel's last_activity_at timestamp
 * Returns: The NEW record
 */
create or replace function update_channel_activity_on_pin()
returns trigger as $$
begin
    -- Update the last_activity_at timestamp of the channel where the message is pinned
    if exists (select 1 from public.channels where id = new.channel_id) then
        update public.channels
        set last_activity_at = timezone('utc', now())
        where id = new.channel_id;
    end if;

    return new;
end;
$$ language plpgsql;

comment on function update_channel_activity_on_pin() is
'Updates the channel last activity timestamp when a message is pinned.';

-- Trigger: track_channel_activity_on_pin
create trigger track_channel_activity_on_pin
after insert on public.pinned_messages
for each row
execute function update_channel_activity_on_pin();

comment on trigger track_channel_activity_on_pin on public.pinned_messages is
'Tracks channel activity by updating last_activity_at when a message is pinned.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.update_message_on_pin() SET search_path = public;
ALTER FUNCTION public.update_message_on_unpin() SET search_path = public;
ALTER FUNCTION public.update_channel_activity_on_pin() SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.update_message_on_pin() SECURITY DEFINER;
ALTER FUNCTION public.update_message_on_unpin() SECURITY DEFINER;
ALTER FUNCTION public.update_channel_activity_on_pin() SECURITY DEFINER;


-- ============================================================================
-- File: 10-8-func-workspace_members.sql
-- ============================================================================

-- Posts a synthetic notification message into the workspace's channel
-- when a new member joins, so the chat shows a "joined" line.
create or replace function notify_user_join_workspace()
returns trigger as $$
declare
    joining_username text;
    workspace_name text;
    workspace_channel_id varchar(36);
begin
    -- Get the username of the joining member
    select username into joining_username
    from public.users
    where id = new.member_id;

    -- Get the workspace name
    select name into workspace_name
    from public.workspaces
    where id = new.workspace_id;

    -- Check if channel exists for this workspace
    select id into workspace_channel_id
    from public.channels
    where id = new.workspace_id
    limit 1;

    -- If no channel exists, create one
    if workspace_channel_id is null then
        insert into public.channels (
            id,
            workspace_id,
            slug,
            name,
            created_by,
            description,
            type
        ) values (
            new.workspace_id,
            new.workspace_id,
            'c' || regexp_replace(lower(new.workspace_id), '[^a-z0-9]', '', 'g'),
            regexp_replace(lower(new.workspace_id), '[^a-z0-9]', '', 'g'),
            '992bb85e-78f8-4747-981a-fd63d9317ff1', -- System user ID
            'Main workspace channel',
            'PUBLIC'
        ) returning id into workspace_channel_id;
    end if;

    -- Create the notification message
    insert into public.messages (
        user_id,
        channel_id,
        type,
        content,
        metadata
    )
    values (
        new.member_id,
        workspace_channel_id,
        'notification',
        '@' || joining_username || ' joined the workspace ',
        jsonb_build_object(
            'type', 'user_join_workspace',
            'user_name', joining_username,
            'user_id', new.member_id,
            'workspace_name', workspace_name
        )
    );

    return new;
end;
$$ language plpgsql;

comment on function notify_user_join_workspace() is
'Creates a notification message when a user joins a workspace.';

-- Trigger: notify_on_workspace_join
drop trigger if exists notify_on_workspace_join on public.workspace_members;
create trigger notify_on_workspace_join
after insert on public.workspace_members
for each row
execute function notify_user_join_workspace();

comment on trigger notify_on_workspace_join on public.workspace_members is
'Creates a notification when a user joins a workspace.';


-- =============================================================================
-- Admin: document member counts (used by admin dashboard)
-- =============================================================================

-- Returns workspace member counts for a batch of documentIds.
-- SECURITY DEFINER bypasses RLS. Callable by service_role only: the admin
-- API calls it with the service key (adminStats.service.ts).
-- Keyed on workspaces.id: workspaces made before 2026-08-09 hold the human slug (#574).
drop function if exists public.admin_get_document_member_counts(text[]);
create function public.admin_get_document_member_counts(p_document_ids text[])
returns table (
    document_id text,
    member_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
    select
        w.id::text as document_id,
        count(wm.id) as member_count
    from public.workspaces w
    left join public.workspace_members wm
        on wm.workspace_id = w.id
        and wm.left_at is null
    where w.id = any(p_document_ids)
    group by w.id;
$$;

comment on function public.admin_get_document_member_counts(text[]) is
'Returns workspace member counts per documentId (workspaces.id, exact case). Service role only; bypasses RLS.';

revoke all on function public.admin_get_document_member_counts(text[]) from public, anon, authenticated;
grant execute on function public.admin_get_document_member_counts(text[]) to service_role;

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.notify_user_join_workspace() SET search_path = public;

-- Trigger functions run as postgres (DEFINER) so internal side effects
-- (counters, previews, notifications) bypass RLS on side-effect tables.
-- search_path is already pinned above; flipping security mode is safe.
ALTER FUNCTION public.notify_user_join_workspace() SECURITY DEFINER;


-- =============================================================================
-- Owner document member roster (Settings → My documents)
-- =============================================================================
-- Membership = "opened a document while signed in". No roles, no anonymous
-- viewers, no realtime presence. The gate is active document ownership in
-- public.document_access (not soft-deleted), so any non-owner or trashed
-- document gets 0 rows (never an error).
-- Both functions take the documentId verbatim and match workspaces.id. Never
-- match workspaces.slug: workspaces made before 2026-08-09 hold the human slug (#574).
-- Distinct from admin_get_document_member_counts, which is service-role only.

-- Batched avatar-cluster previews for the visible document list. Returns the
-- true member_count plus up to 4 earliest-joined members per document as jsonb.
create or replace function public.get_document_member_previews(p_document_ids text[])
returns table (
    document_id text,
    member_count bigint,
    previews jsonb
)
language sql
stable
security definer
set search_path = public
as $$
    with ranked as (
        select
            w.id::text as ws_id,
            wm.member_id,
            u.display_name,
            u.avatar_url,
            u.avatar_updated_at,
            row_number() over (partition by w.id order by wm.created_at asc) as rn
        from public.workspaces w
        join public.workspace_members wm
            on wm.workspace_id = w.id
            and wm.left_at is null
        join public.users u
            on u.id = wm.member_id
        where w.id = any(p_document_ids)
          and w.deleted_at is null
          and exists (
              select 1
                from public.document_access da
               where da.document_id = w.id
                 and da.owner_id = (select auth.uid())
                 and not da.is_deleted
          )
    )
    select
        ws_id as document_id,
        count(*)::bigint as member_count,
        jsonb_agg(
            jsonb_build_object(
                'member_id', member_id,
                'display_name', display_name,
                'avatar_url', avatar_url,
                'avatar_updated_at', avatar_updated_at
            ) order by rn
        ) filter (where rn <= 4) as previews
    from ranked
    group by ws_id;
$$;

comment on function public.get_document_member_previews(text[]) is
'Owner-gated avatar-cluster previews (member_count + up to 4 earliest members) per documentId (workspaces.id, exact case). Caller must be the active document owner in public.document_access (not soft-deleted); any other document returns no row.';

revoke execute on function public.get_document_member_previews(text[]) from public, anon;
grant execute on function public.get_document_member_previews(text[]) to authenticated, service_role;

-- Full roster for one document when the cluster popover opens. Caller sorts
-- first, then by join order. last_visit_at falls back to join time.
create or replace function public.get_document_members(p_document_id text)
returns table (
    member_id uuid,
    username text,
    display_name text,
    full_name text,
    avatar_url text,
    avatar_updated_at timestamptz,
    joined_at timestamptz,
    last_visit_at timestamptz,
    is_caller boolean
)
language sql
stable
security definer
set search_path = public
as $$
    select
        wm.member_id,
        u.username,
        u.display_name,
        u.full_name,
        u.avatar_url,
        u.avatar_updated_at,
        wm.created_at as joined_at,
        coalesce(wm.updated_at, wm.created_at) as last_visit_at,
        (wm.member_id = (select auth.uid())) as is_caller
    from public.workspaces w
    join public.workspace_members wm
        on wm.workspace_id = w.id
        and wm.left_at is null
    join public.users u
        on u.id = wm.member_id
    where w.id = p_document_id
      and w.deleted_at is null
      and exists (
          select 1
            from public.document_access da
           where da.document_id = w.id
             and da.owner_id = (select auth.uid())
             and not da.is_deleted
      )
    order by (wm.member_id = (select auth.uid())) desc, wm.created_at asc;
$$;

comment on function public.get_document_members(text) is
'Owner-gated full member roster for one documentId (workspaces.id, exact case), caller first, then join order. Caller must be the active document owner in public.document_access (not soft-deleted); any other caller returns no rows.';

revoke execute on function public.get_document_members(text) from public, anon;
grant execute on function public.get_document_members(text) to authenticated, service_role;

-- Content-change follow lives on workspace_members.follow_state ('none' | 'following' | 'muted').
-- content_email_muted_at stays synced during rollout ('muted' sets a timestamp, others clear null).

-- Explicitly follows or mutes content-change notifications for the caller on one document.
-- UPDATE-only: an upsert fires notify_on_workspace_join, which posts a
-- "joined" chat message. Never writes left_at (R4) or updated_at (roster "Last seen").
create or replace function public.set_document_follow(
    p_document_id varchar(36),
    p_follow boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception 'unauthenticated' using errcode = '42501';
    end if;
    -- An explicit null would fall to the else arm and mute. Fail loudly
    -- instead of stopping someone's mail without them asking.
    if p_follow is null then
        raise exception 'follow_must_be_boolean' using errcode = '22004';
    end if;

    update public.workspace_members
       set follow_state = case when p_follow then 'following' else 'muted' end,
           content_email_muted_at = case when p_follow then null else timezone('utc', now()) end
     where workspace_id = p_document_id
       and member_id = v_user_id
       and left_at is null;

    return found;
end;
$$;

comment on function public.set_document_follow(varchar, boolean) is
'Sets the caller''s content-change follow state for one document (''following'' when true, sticky ''muted'' when false) and keeps content_email_muted_at synced. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id and workspaces.id, never workspaces.slug. UPDATE-only; never writes left_at or updated_at. Returns true when an active membership row matched, false otherwise.';

-- Reads the same state back. Passive 'none' and sticky 'muted' both read false;
-- null means the caller has no active membership row.
create or replace function public.get_document_follow_state(p_document_id varchar(36))
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select wm.follow_state = 'following'
    from public.workspace_members wm
    where wm.workspace_id = p_document_id
      and wm.member_id = auth.uid()
      and wm.left_at is null;
$$;

comment on function public.get_document_follow_state(varchar) is
'Returns the caller''s content-change follow state for one document: true when follow_state = ''following'', false when ''none'' (passive) or ''muted'', null when the caller has no active membership. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id, never workspaces.slug.';

-- Stated here like every other browser-facing function in this file. §5 of
-- 29-lint-hardening sweeps it away on a local seed and §6 restores it, but the
-- migration path never runs that sweep, so remote needs the grant written down.
revoke execute on function public.set_document_follow(varchar, boolean) from public, anon;
grant execute on function public.set_document_follow(varchar, boolean) to authenticated;
revoke execute on function public.get_document_follow_state(varchar) from public, anon;
grant execute on function public.get_document_follow_state(varchar) to authenticated;

-- Stamps the instant one live document session ended, for the worker only.
-- UPDATE-only: an upsert fires notify_on_workspace_join, which posts a "joined"
-- chat message. updated_at is join_workspace's arrival stamp and the roster
-- renders it as "Last seen", so this never names that column.
create or replace function public.mark_document_connection_closed(
    p_document_id varchar(36),
    p_user_id uuid,
    p_closed_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_closed_at timestamptz;
begin
    -- least() ignores a null, so an unclamped null argument would stamp now().
    -- Stamping now() at disconnect is the behaviour this column replaces.
    if p_closed_at is null then
        raise exception 'closed_at_required' using errcode = '22004';
    end if;

    -- greatest() below can never be undone, so a client clock ahead of the
    -- server would freeze the column at a future instant. now() is timestamptz,
    -- so this bound does not shift with the session TimeZone.
    v_closed_at := least(p_closed_at, now());

    update public.workspace_members
       set last_connection_closed_at = greatest(coalesce(last_connection_closed_at, v_closed_at), v_closed_at)
     where workspace_id = p_document_id
       and member_id = p_user_id
       and left_at is null;

    return found;
end;
$$;

comment on function public.mark_document_connection_closed(varchar, uuid, timestamptz) is
'Stamps the instant one live document session ended for one member. p_document_id is the documentId verbatim, the value held in workspace_members.workspace_id and workspaces.id, never workspaces.slug. UPDATE-only, so it never mints a membership row, and it never writes updated_at. The write is monotone, so a p_closed_at older than the stored value leaves the value alone. A p_closed_at after now() is clamped to now(). Returns true when an active membership row matched, which does not say the stamp advanced.';

-- The worker holds the service-role key and is the only caller. No browser path
-- exists, so this stays out of the 29-lint-hardening §6 authenticated list.
revoke execute on function public.mark_document_connection_closed(varchar, uuid, timestamptz) from public, anon, authenticated;
grant  execute on function public.mark_document_connection_closed(varchar, uuid, timestamptz) to service_role;


-- ============================================================================
-- File: 10-func-notifications.sql
-- ============================================================================

-- Fan-out triggers for message-driven notifications (mentions, @everyone,
-- replies, reactions, regular sends) and unread-count maintenance.

-- One receiver gate for every notification row (#396, #856). It drops a row for an erased
-- (soft-deleted) receiver, one who cannot open the channel's document, or one without an
-- active channel_members row on a non-PUBLIC channel. So the bell, push and email (all
-- AFTER INSERT) never fire. A row with no channel skips the channel/document check only.
create or replace function internal.skip_unopenable_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    if exists (
        select 1
          from public.users u
         where u.id = new.receiver_user_id
           and u.deleted_at is not null
    ) then
        return null;
    end if;
    if new.channel_id is not null
       and not internal.can_access_notification_target(new.receiver_user_id, new.channel_id)
    then
        return null;
    end if;
    return new;
end;
$$;

revoke all on function internal.skip_unopenable_notification() from public, anon, authenticated;

drop trigger if exists skip_unopenable_notification on public.notifications;
create trigger skip_unopenable_notification
    before insert on public.notifications
    for each row
    execute function internal.skip_unopenable_notification();

-- A picked mention node names its user by data-id, so a rename keeps it (#415). A typed token
-- is @ plus the longest run of [A-Za-z0-9_-], at the start or after a character outside that set.
-- It names the exact username holder, unless it equals a node's data-label in the same message.
-- A junk or 'everyone' id drops out. Capped at 20 distinct users (#856).
create or replace function internal.mentioned_user_ids(p_content text, p_html text)
returns setof uuid
language sql
stable
set search_path = ''
as $$
    with nodes as (
        select substring(tag[1] from '\sdata-id="([^"]*)"') as id,
               substring(tag[1] from '\sdata-label="([^"]*)"') as label
          from regexp_matches(coalesce(p_html, ''), '<span\s[^>]*>', 'g') as tag
         where tag[1] ~ '\sdata-type="mention"'
    )
    select id
      from (
          select n.id::uuid as id
            from nodes n
           where n.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          union
          select u.id
            from regexp_matches(coalesce(p_content, ''), '(?:^|[^A-Za-z0-9_-])@([A-Za-z0-9_-]+)', 'g') as token
            join public.users u on u.username = token[1]
           where token[1] <> 'everyone'
             and not exists (select 1 from nodes n where n.label = token[1])
      ) mentioned
     limit 20;
$$;

revoke all on function internal.mentioned_user_ids(text, text) from public, anon, authenticated;

-- Single ordered AFTER INSERT trigger on public.messages (#858).
-- Replaces create_mention_notifications, create_reply_notification,
-- create_everyone_notifications, create_regular_message_notifications,
-- increment_unread_count_on_new_message, update_channel_preview_on_new_message,
-- update_original_message_metadata, and on_message_insert_queue.
-- Strict lock order: channels (FOR NO KEY UPDATE) -> channel_members (ORDER BY member_id ASC FOR UPDATE).
CREATE OR REPLACE FUNCTION public.handle_message_insert_side_effects()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_workspace_id    VARCHAR(36);
    v_channel_type    public.channel_type;
    v_channel_muted   BOOLEAN;
    v_last_everyone_at TIMESTAMPTZ;
    v_preview         TEXT;
    v_has_everyone    BOOLEAN := FALSE;
    v_allow_everyone  BOOLEAN := FALSE;
    v_mentioned_ids   UUID[] := '{}'::uuid[];
    v_reply_author_id UUID;
BEGIN
    -- 1. Lock channel row first and update preview / activity timestamp.
    SELECT c.workspace_id, c.type, COALESCE(c.mute_in_app_notifications, FALSE), c.last_everyone_at
      INTO v_workspace_id, v_channel_type, v_channel_muted, v_last_everyone_at
      FROM public.channels c
     WHERE c.id = NEW.channel_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    v_preview := public.message_content_preview(NEW.content, NEW.medias, NEW.type);

    UPDATE public.channels
       SET last_message_preview = v_preview,
           last_activity_at = now()
     WHERE id = NEW.channel_id;

    -- 2. Notice rows (type = 'notification') update channel preview only.
    IF NEW.type = 'notification' THEN
        RETURN NEW;
    END IF;

    -- 2b. Promote acting chatter from passive 'none' to 'following' (#863).
    --     AND follow_state = 'none' avoids row locks on already-following members
    --     and preserves sticky 'muted'. Never touches updated_at (roster "Last seen").
    IF v_workspace_id IS NOT NULL AND NEW.user_id IS NOT NULL THEN
        UPDATE public.workspace_members
           SET follow_state = 'following',
               content_email_muted_at = NULL
         WHERE workspace_id = v_workspace_id
           AND member_id = NEW.user_id
           AND left_at IS NULL
           AND follow_state = 'none';
    END IF;

    -- 3. @everyone eligibility (document owner OR <= 50 active members) and 15-min cooldown.
    v_has_everyone := COALESCE(NEW.content, '') ~ '(^|[^A-Za-z0-9_-])@everyone($|[^A-Za-z0-9_-])';
    IF v_has_everyone
       AND (v_last_everyone_at IS NULL OR v_last_everyone_at <= now() - interval '15 minutes')
       AND (
           EXISTS (
               SELECT 1
                 FROM public.document_access da
                WHERE da.document_id = v_workspace_id
                  AND da.owner_id = NEW.user_id
           )
           OR (
               SELECT count(*)
                 FROM (
                     SELECT 1
                       FROM public.channel_members cm
                      WHERE cm.channel_id = NEW.channel_id
                        AND cm.left_at IS NULL
                      LIMIT 51
                 ) active_cap
           ) <= 50
       )
    THEN
        v_allow_everyone := TRUE;
        UPDATE public.channels
           SET last_everyone_at = now()
         WHERE id = NEW.channel_id;
    END IF;

    -- 4. Compute mentioned users. On PUBLIC channels only, enrol sender and eligible
    --    @mentioned active workspace members (no bulk passive enrolment, #330).
    IF COALESCE(NEW.content, '') LIKE '%@%'
       OR COALESCE(NEW.html, '') LIKE '%data-type="mention"%'
    THEN
        SELECT COALESCE(array_agg(m.id), '{}'::uuid[])
          INTO v_mentioned_ids
          FROM internal.mentioned_user_ids(NEW.content, NEW.html) AS m(id);
    END IF;

    IF v_channel_type = 'PUBLIC' AND v_workspace_id IS NOT NULL THEN
        INSERT INTO public.channel_members (
            channel_id,
            member_id,
            unread_message_count,
            last_read_seq,
            last_read_update_at
        )
        SELECT
            NEW.channel_id,
            candidates.member_id,
            0,
            CASE WHEN candidates.member_id = NEW.user_id THEN NEW.seq ELSE 0 END,
            CASE WHEN candidates.member_id = NEW.user_id THEN now() ELSE now() - interval '1 second' END
          FROM (
              SELECT u.id AS member_id
                FROM public.users u
               WHERE u.id = NEW.user_id
                 AND u.deleted_at IS NULL
                 AND internal.can_open_document(v_workspace_id, u.id)
              UNION
              SELECT wm.member_id
                FROM public.workspace_members wm
                JOIN public.users u ON u.id = wm.member_id
               WHERE wm.workspace_id = v_workspace_id
                 AND wm.left_at IS NULL
                 AND u.deleted_at IS NULL
                 AND wm.member_id = ANY(v_mentioned_ids)
                 AND internal.can_open_document(v_workspace_id, wm.member_id)
          ) candidates
         ORDER BY candidates.member_id ASC
        ON CONFLICT (channel_id, member_id) DO NOTHING;
    END IF;

    -- 5. Lock channel_members in strict member_id ASC order and increment unread counts.
    IF v_workspace_id IS NOT NULL THEN
        WITH locked AS (
            SELECT cm.id
              FROM public.channel_members cm
              JOIN public.workspace_members wm
                ON wm.workspace_id = v_workspace_id
               AND wm.member_id = cm.member_id
               AND wm.left_at IS NULL
             WHERE cm.channel_id = NEW.channel_id
               AND cm.member_id <> NEW.user_id
               AND cm.left_at IS NULL
               AND cm.last_read_seq < NEW.seq
               AND internal.can_open_document(v_workspace_id, cm.member_id)
             ORDER BY cm.member_id ASC
               FOR UPDATE OF cm
        )
        UPDATE public.channel_members cm
           SET unread_message_count = COALESCE(cm.unread_message_count, 0) + 1
          FROM locked
         WHERE cm.id = locked.id;
    END IF;

    -- 6. Atomically append reply id into parent messages.metadata->'replied'.
    IF NEW.reply_to_message_id IS NOT NULL THEN
        UPDATE public.messages
           SET metadata = CASE
                   WHEN metadata IS NULL THEN jsonb_build_object('replied', jsonb_build_array(NEW.id::text))
                   WHEN jsonb_typeof(metadata) = 'object' THEN jsonb_set(
                       metadata,
                       '{replied}',
                       (CASE
                           WHEN jsonb_typeof(metadata->'replied') = 'array' THEN metadata->'replied'
                           ELSE '[]'::jsonb
                        END) || to_jsonb(NEW.id::text),
                       TRUE
                   )
                   ELSE metadata
               END
         WHERE id = NEW.reply_to_message_id
           AND deleted_at IS NULL
        RETURNING user_id INTO v_reply_author_id;
    END IF;

    -- 7. Single-CTE notification fan-out: at most one row per (message_id, receiver_user_id)
    --    with strict priority mention > reply > channel_event > message.
    IF NOT v_channel_muted
       AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = NEW.user_id AND u.deleted_at IS NULL)
    THEN
        WITH ranked AS (
            SELECT
                cm.member_id AS receiver_user_id,
                CASE
                    WHEN cm.member_id = ANY(v_mentioned_ids) THEN 'mention'::public.notification_category
                    WHEN v_reply_author_id IS NOT NULL AND cm.member_id = v_reply_author_id THEN 'reply'::public.notification_category
                    WHEN v_allow_everyone THEN 'channel_event'::public.notification_category
                    WHEN cm.notif_state = 'ALL'::public.channel_notification_state
                         AND (
                             u.status IS DISTINCT FROM 'ONLINE'::public.user_status
                             OR u.online_at IS NULL
                             OR u.online_at <= now() - interval '2 minutes'
                         ) THEN 'message'::public.notification_category
                    ELSE NULL
                END AS notif_type
              FROM public.channel_members cm
              JOIN public.users u ON u.id = cm.member_id
             WHERE cm.channel_id = NEW.channel_id
               AND cm.member_id <> NEW.user_id
               AND cm.left_at IS NULL
               AND u.deleted_at IS NULL
               AND cm.notif_state IS DISTINCT FROM 'MUTED'::public.channel_notification_state
               AND COALESCE(cm.mute_in_app_notifications, FALSE) = FALSE
        )
        INSERT INTO public.notifications (
            receiver_user_id,
            sender_user_id,
            type,
            message_id,
            channel_id,
            message_preview,
            created_at
        )
        SELECT
            r.receiver_user_id,
            NEW.user_id,
            r.notif_type,
            NEW.id,
            NEW.channel_id,
            v_preview,
            now()
          FROM ranked r
         WHERE r.notif_type IS NOT NULL;
    END IF;

    -- 8. Enqueue message_counter increment.
    PERFORM pgmq.send(
        'message_counter',
        jsonb_build_object(
            'channel_id',   NEW.channel_id,
            'workspace_id', v_workspace_id,
            'op',           'increment'
        )
    );

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.handle_message_insert_side_effects() IS
'Consolidated ordered AFTER INSERT trigger on public.messages: locks channels then channel_members (member_id ASC), updates preview, enforces @everyone cooldown/eligibility, enrols sender and @mentioned members on PUBLIC channels only, increments unread counts, updates reply metadata, fans out at most one notification per receiver (mention > reply > channel_event > message), and enqueues message_counter increment.';

REVOKE ALL ON FUNCTION public.handle_message_insert_side_effects() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS handle_message_insert_side_effects ON public.messages;
CREATE TRIGGER handle_message_insert_side_effects
AFTER INSERT ON public.messages
FOR EACH ROW
EXECUTE FUNCTION public.handle_message_insert_side_effects();

COMMENT ON TRIGGER handle_message_insert_side_effects ON public.messages IS
'Consolidated ordered side-effect trigger for message inserts (#858).';

-- Reactions are high-signal: promote acting reactor from passive 'none' to
-- 'following' (#863) and notify active, non-muted message owners per new
-- reaction entry, deduped over 5 minutes to curb toggle spam (#858).
CREATE OR REPLACE FUNCTION public.create_reaction_notifications()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    old_reactions     JSONB;
    new_reactions     JSONB;
    reaction_key      TEXT;
    new_reaction      JSONB;
    v_sender_user_id  UUID;
    v_workspace_id    VARCHAR(36);
    is_channel_muted  BOOLEAN;
    v_is_muted        BOOLEAN;
    v_can_notify      BOOLEAN := FALSE;
BEGIN
    -- 1) Fetch channel workspace and global mute state
    SELECT c.workspace_id, COALESCE(c.mute_in_app_notifications, FALSE)
      INTO v_workspace_id, is_channel_muted
      FROM public.channels c
     WHERE c.id = NEW.channel_id;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    -- 2) Determine whether the message owner is eligible for a reaction notification
    IF NOT is_channel_muted
       AND EXISTS (
           SELECT 1
             FROM public.users u
            WHERE u.id = OLD.user_id
              AND u.deleted_at IS NULL
       )
    THEN
        SELECT (
            cm.notif_state = 'MUTED'::public.channel_notification_state
            OR COALESCE(cm.mute_in_app_notifications, FALSE)
        )
          INTO v_is_muted
          FROM public.channel_members cm
         WHERE cm.channel_id = NEW.channel_id
           AND cm.member_id = OLD.user_id
           AND cm.left_at IS NULL;

        IF FOUND AND NOT COALESCE(v_is_muted, FALSE) THEN
            v_can_notify := TRUE;
        END IF;
    END IF;

    -- 3) Compare old and new reactions
    old_reactions := COALESCE(OLD.reactions, '{}'::jsonb);
    new_reactions := COALESCE(NEW.reactions, '{}'::jsonb);

    -- 4) Loop through each reaction type
    FOR reaction_key IN
        SELECT jsonb_object_keys(new_reactions)
    LOOP
        FOR new_reaction IN
            SELECT jsonb_array_elements(new_reactions -> reaction_key)
        LOOP
            -- Skip if reaction already existed (covers remove_reaction and unchanged keys)
            IF (old_reactions ? reaction_key)
               AND (old_reactions -> reaction_key) @> jsonb_build_array(new_reaction)
            THEN
                CONTINUE;
            END IF;

            v_sender_user_id := (new_reaction ->> 'user_id')::UUID;

            -- Promote acting reactor from passive 'none' to 'following' (#863).
            -- AND follow_state = 'none' avoids row locks on already-following members
            -- and preserves sticky 'muted'. Never touches updated_at (roster "Last seen").
            IF v_workspace_id IS NOT NULL AND v_sender_user_id IS NOT NULL THEN
                UPDATE public.workspace_members
                   SET follow_state = 'following',
                       content_email_muted_at = NULL
                 WHERE workspace_id = v_workspace_id
                   AND member_id = v_sender_user_id
                   AND left_at IS NULL
                   AND follow_state = 'none';
            END IF;

            -- Skip notification when owner cannot be notified or reactor reacted to own message
            IF NOT v_can_notify OR v_sender_user_id = OLD.user_id THEN
                CONTINUE;
            END IF;

            -- Verify live sender and dedupe toggle spam over 5 minutes
            IF EXISTS (
                   SELECT 1
                     FROM public.users u
                    WHERE u.id = v_sender_user_id
                      AND u.deleted_at IS NULL
               )
               AND NOT EXISTS (
                   SELECT 1
                     FROM public.notifications n
                    WHERE n.message_id = NEW.id
                      AND n.sender_user_id = v_sender_user_id
                      AND n.type = 'reaction'::public.notification_category
                      AND (n.message_preview = reaction_key OR n.message_preview LIKE reaction_key || ' %')
                      AND n.created_at > now() - interval '5 minutes'
               )
            THEN
                INSERT INTO public.notifications (
                    receiver_user_id,
                    sender_user_id,
                    type,
                    message_id,
                    channel_id,
                    message_preview,
                    created_at
                ) VALUES (
                    OLD.user_id,
                    v_sender_user_id,
                    'reaction'::public.notification_category,
                    NEW.id,
                    NEW.channel_id,
                    reaction_key || ' ' || left(coalesce(nullif(trim(NEW.content), ''), 'media'), 80),
                    now()
                );
            END IF;
        END LOOP;
    END LOOP;

    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.create_reaction_notifications() IS
'Promotes acting reactors from passive follow_state ''none'' to ''following'' and creates reaction notifications for active non-muted message owners with 5-minute deduplication.';

REVOKE ALL ON FUNCTION public.create_reaction_notifications() FROM PUBLIC, anon, authenticated;

-- Trigger: create_reaction_notifications
DROP TRIGGER IF EXISTS create_reaction_notifications ON public.messages;
CREATE TRIGGER create_reaction_notifications
AFTER UPDATE OF reactions ON public.messages
FOR EACH ROW
WHEN (OLD.reactions IS DISTINCT FROM NEW.reactions)
EXECUTE FUNCTION public.create_reaction_notifications();

COMMENT ON TRIGGER create_reaction_notifications ON public.messages IS 'Creates notifications when a message receives new reactions.';

-- Drop deprecated functions/triggers if present on older databases.
DROP TRIGGER IF EXISTS update_unread_count_on_soft_delete ON public.messages;
DROP TRIGGER IF EXISTS update_unread_count_on_hard_delete ON public.messages;
DROP FUNCTION IF EXISTS update_unread_count_on_message_delete();


-- Service-role fan-out for document content changes. It writes one
-- content_change carrier per follower into public.notifications. The digest
-- computes the real diff at send time, so extra carriers add no information.
drop function if exists public.notify_document_content_change(varchar, uuid[], uuid, uuid, text);

create or replace function public.notify_document_content_change(
    p_document_id varchar(36),
    p_editor_ids uuid[] default '{}',
    p_only_user uuid default null,
    p_actor_id uuid default null,
    p_action_url text default null,
    p_occupant_ids uuid[] default '{}'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    -- A null inside the array makes `= any(...)` yield null, which rejects every
    -- candidate and fans out to nobody. Every REST write path sends [null].
    v_editor_ids uuid[] := array_remove(coalesce(p_editor_ids, '{}'::uuid[]), null::uuid);
    v_occupant_ids uuid[] := array_remove(coalesce(p_occupant_ids, '{}'::uuid[]), null::uuid);
    v_suppressed_ids uuid[] := v_editor_ids || v_occupant_ids;
    v_sender_user_id uuid;
    v_count integer := 0;
begin
    -- Ruled: a document no signed-in person has ever opened has no workspaces
    -- row, notifies nobody, and this read path must not create that row.
    if not exists (
        select 1
          from public.workspaces
         where id = p_document_id
           and deleted_at is null
    ) then
        return 0;
    end if;

    -- Same rule as the workspace guard above: this read path creates nothing.
    -- A workspaces row implies a channels row, because join_workspace is the
    -- only writer of workspaces and always follows it with a member insert,
    -- whose trigger mints the channel. A null here means a broken document.
    if not exists (select 1 from public.channels where id = p_document_id) then
        return 0;
    end if;

    -- Promote confirmed editors from passive 'none' to 'following' (#863).
    -- Never promote p_occupant_ids (passive open-tab readers), never override
    -- sticky 'muted', and never touch updated_at (roster "Last seen").
    if cardinality(v_editor_ids) > 0 then
        update public.workspace_members
           set follow_state = 'following',
               content_email_muted_at = null
         where workspace_id = p_document_id
           and member_id = any (v_editor_ids)
           and left_at is null
           and follow_state = 'none';
    end if;

    -- Insert a null sender, do not skip the row and do not abort the call.
    -- A REST write has no acting person, and the FK would fail the insert.
    v_sender_user_id := (select u.id from public.users u where u.id = p_actor_id);

    with recipients as (
        select
            wm.member_id as receiver_user_id,
            wm.last_connection_closed_at as baseline_at
          from public.workspace_members wm
         where p_only_user is null
           and wm.workspace_id = p_document_id
           and wm.left_at is null
           and wm.follow_state = 'following'
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union
        -- When a legacy or owner-pinned caller passes p_only_user on an Invite-only
        -- document, active granted followers still receive content_change carriers (#826).
        select
            wm.member_id as receiver_user_id,
            wm.last_connection_closed_at as baseline_at
          from public.workspace_members wm
          join public.document_access_grants g
            on g.document_id = wm.workspace_id
           and g.user_id = wm.member_id
           and (g.expires_at is null or g.expires_at > now())
         where p_only_user is not null
           and wm.workspace_id = p_document_id
           and wm.member_id <> p_only_user
           and wm.left_at is null
           and wm.follow_state = 'following'
           and exists (
               select 1
                 from public.users u
                where u.id = wm.member_id
                  and u.deleted_at is null
           )
        union
        -- Membership is not required on this branch. An owner who opened the
        -- document but never joined the workspace (or sits in passive 'none')
        -- must still be reached. A member who explicitly muted it, or who left
        -- it, is not.
        select
            p_only_user as receiver_user_id,
            (
                select wm.last_connection_closed_at
                  from public.workspace_members wm
                 where wm.workspace_id = p_document_id
                   and wm.member_id = p_only_user
                   and wm.left_at is null
                 limit 1
            ) as baseline_at
         where p_only_user is not null
           and exists (
               select 1
                 from public.users u
                where u.id = p_only_user
                  and u.deleted_at is null
           )
           and not exists (
               select 1
                 from public.workspace_members wm
                where wm.workspace_id = p_document_id
                  and wm.member_id = p_only_user
                  and (wm.follow_state = 'muted' or wm.content_email_muted_at is not null or wm.left_at is not null)
           )
        union
        -- When p_only_user is null on an Invite-only document (for example when
        -- active grants trigger full fan-out), still reach an eligible owner who
        -- has no workspace_members row or sits in passive 'none', without
        -- duplicating an already-following owner from the first branch (#826).
        select
            da.owner_id as receiver_user_id,
            (
                select wm.last_connection_closed_at
                  from public.workspace_members wm
                 where wm.workspace_id = p_document_id
                   and wm.member_id = da.owner_id
                   and wm.left_at is null
                 limit 1
            ) as baseline_at
          from public.document_access da
         where p_only_user is null
           and da.document_id = p_document_id
           and da.is_private
           and not da.is_deleted
           and da.owner_id is not null
           and exists (
               select 1
                 from public.users u
                where u.id = da.owner_id
                  and u.deleted_at is null
           )
           and not exists (
               select 1
                 from public.workspace_members wm
                where wm.workspace_id = p_document_id
                  and wm.member_id = da.owner_id
                  and (
                      wm.follow_state in ('following', 'muted')
                      or wm.content_email_muted_at is not null
                      or wm.left_at is not null
                  )
           )
    )
    insert into public.notifications (
        receiver_user_id,
        sender_user_id,
        type,
        message_id,
        channel_id,
        message_preview,
        action_url,
        baseline_at,
        created_at
    )
    -- The window keys on an unread carrier whose email_queue row has not left
    -- 'pending' (or has no queue row when email is off), so reading it or
    -- settling/starting its digest re-arms fan-out inside the same day (#451).
    select
        r.receiver_user_id,
        v_sender_user_id,
        'content_change'::notification_category,
        null::uuid,
        p_document_id,
        'Document content updated',
        p_action_url,
        r.baseline_at,
        timezone('utc', now())
      from recipients r
     -- One home for self-suppression: skips both editors and live passive occupants,
     -- and gates every candidate on internal.can_open_document (#826).
     where not (r.receiver_user_id = any (v_suppressed_ids))
       and internal.can_open_document(p_document_id, r.receiver_user_id)
       and not exists (
         select 1
           from public.notifications n
          where n.receiver_user_id = r.receiver_user_id
            and n.type = 'content_change'
            and n.channel_id = p_document_id
            and n.readed_at is null
            and n.created_at > now() - interval '24 hours'
            and not exists (
              select 1
                from public.email_queue eq
               where eq.notification_id = n.id
                 and eq.status <> 'pending'
            )
     );

    get diagnostics v_count = row_count;
    return v_count;
end;
$$;

comment on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[]) is
'Service-role only fan-out of document content changes. Promotes confirmed p_editor_ids from follow_state ''none'' to ''following'' (never p_occupant_ids, never sticky ''muted''), inserts one content_change notification per eligible follower (preserving Last left as baseline_at) and returns the row count. Suppresses self-alerts for both p_editor_ids and p_occupant_ids, and skips anyone already holding an unread carrier from the last 24 hours whose email_queue row is still pending (or absent when email is off). Returns 0 when the document has no workspaces row or no channels row.';

-- Server-side only: the hocuspocus worker fans out with the service_role key.
-- The webapp must never call it, so the browser roles stay revoked here too.
-- §5 of 29-lint-hardening revokes from public, anon and authenticated only,
-- so the service_role grant below survives that sweep.
revoke execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    from public, anon, authenticated;
grant execute on function public.notify_document_content_change(varchar, uuid[], uuid, uuid, text, uuid[])
    to service_role;


-- Service-role writer for a Pad title rename. Inserts one workspace-chat
-- notice. History reads the latest live row; it does not mint a version.
create or replace function public.notify_document_title_change(
    p_document_id varchar(36),
    p_actor_id uuid,
    p_title_from text,
    p_title_to text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_username text;
begin
    select u.username
      into v_username
      from public.users u
     where u.id = p_actor_id;

    if v_username is null then
        return 0;
    end if;

    -- A document nobody has joined has no workspaces row. Do not mint one.
    if not exists (
        select 1
          from public.workspaces w
         where w.id = p_document_id
           and w.deleted_at is null
    ) then
        return 0;
    end if;

    -- A workspaces row implies a channels row. A miss is a broken document.
    -- Return 0 rather than insert the channel or raise on the messages FK.
    if not exists (
        select 1
          from public.channels c
         where c.id = p_document_id
    ) then
        return 0;
    end if;

    insert into public.messages (
        user_id,
        channel_id,
        type,
        content,
        metadata
    )
    values (
        p_actor_id,
        p_document_id,
        'notification',
        'Document renamed',
        jsonb_build_object(
            'type', 'title_changed',
            'title_from', p_title_from,
            'title_to', p_title_to,
            'user_id', p_actor_id,
            'user_name', v_username
        )
    );

    return 1;
end;
$$;

comment on function public.notify_document_title_change(varchar, uuid, text, text) is
'Service-role only. Inserts one workspace-chat notice after a Pad title rename. Returns 1 when a row was inserted, or 0 when the actor is not in public.users, the document has no live workspaces row, or it has no channels row. Creates neither a workspace nor a channel. content is a short fallback with no @ token and no titles.';

-- Server-side only: REST posts the notice with the service-role key.
-- The webapp must never call it, so the browser roles stay revoked here too.
-- §5 of 29-lint-hardening revokes from public, anon and authenticated only,
-- so the service_role grant below survives that sweep.
revoke execute on function public.notify_document_title_change(varchar, uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.notify_document_title_change(varchar, uuid, text, text)
    to service_role;


-- ============================================================================
-- File: 10-functions.sql
-- ============================================================================

-- Test
-- SELECT * FROM get_channel_aggregate_data('99634205-5238-4ffc-90ec-c64be3ad25cf');

-- Drop the existing function first to allow changing the return type
DROP FUNCTION IF EXISTS get_channel_aggregate_data(VARCHAR(36), INT, UUID);

CREATE OR REPLACE FUNCTION get_channel_aggregate_data(
    input_channel_id VARCHAR(36),
    message_limit INT DEFAULT 20,
    anchor_message_id UUID DEFAULT NULL
)
RETURNS TABLE(
    channel_info JSONB,
    last_messages JSONB,
    pinned_messages JSONB,
    is_user_channel_member BOOLEAN,
    channel_member_info JSONB,
    total_messages_since_last_read INT,
    unread_message BOOLEAN,
    last_read_message_id UUID,
    last_read_message_timestamp TIMESTAMP WITH TIME ZONE,
    last_read_seq BIGINT,
    anchor_message_timestamp TIMESTAMP WITH TIME ZONE,
    older_cursor TIMESTAMP WITH TIME ZONE,
    newer_cursor TIMESTAMP WITH TIME ZONE,
    has_more_older BOOLEAN,
    has_more_newer BOOLEAN,
    peer_max_read_seq BIGINT
)
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
    channel_result JSONB;
    messages_result JSONB;
    pinned_result JSONB;
    is_member_result BOOLEAN;
    channel_member_info_result JSONB;
    total_messages_since_last_read INT;
    last_read_message_id UUID;
    last_read_message_timestamp TIMESTAMP WITH TIME ZONE;
    last_read_seq_result BIGINT;
    unread_message BOOLEAN := FALSE;
    anchor_message_timestamp TIMESTAMP WITH TIME ZONE;
    resolved_anchor_id UUID;
    before_n INT;
    after_n INT;
    older_cursor_result TIMESTAMP WITH TIME ZONE;
    newer_cursor_result TIMESTAMP WITH TIME ZONE;
    has_more_older_result BOOLEAN := FALSE;
    has_more_newer_result BOOLEAN := FALSE;
    peer_max_read_seq_result BIGINT;
BEGIN
    -- Check if the channel exists and is not deleted
    SELECT json_build_object(
               'id', c.id,
               'slug', c.slug,
               'name', c.name,
               'created_by', c.created_by,
               'description', c.description,
               'member_limit', c.member_limit,
               'is_avatar_set', c.is_avatar_set,
               'allow_emoji_reactions', c.allow_emoji_reactions,
               'mute_in_app_notifications', c.mute_in_app_notifications,
               'type', c.type,
               'member_count', c.member_count,
               'metadata', c.metadata
           ) INTO channel_result
    FROM public.channels c
    WHERE c.id = input_channel_id AND c.deleted_at IS NULL;

    -- Empty-room signal: a chatroom is heading-keyed and is created
    -- lazily by the first authenticated chatter. Anonymous visitors and
    -- authenticated visitors who land before any author has chatted in
    -- this heading hit the missing-channel case. Treat it as a normal
    -- empty state, not an error: return one row with channel_info NULL
    -- so the FE wrapper's `.single()` succeeds and the caller can render
    -- the "no messages yet" view instead of the failure badge.
    IF channel_result IS NULL THEN
        RETURN QUERY SELECT
            NULL::JSONB                       AS channel_info,
            '[]'::JSONB                       AS last_messages,
            '[]'::JSONB                       AS pinned_messages,
            FALSE                             AS is_user_channel_member,
            NULL::JSONB                       AS channel_member_info,
            0                                 AS total_messages_since_last_read,
            FALSE                             AS unread_message,
            NULL::UUID                        AS last_read_message_id,
            NULL::TIMESTAMP WITH TIME ZONE    AS last_read_message_timestamp,
            NULL::BIGINT                      AS last_read_seq,
            NULL::TIMESTAMP WITH TIME ZONE    AS anchor_message_timestamp,
            NULL::TIMESTAMP WITH TIME ZONE    AS older_cursor,
            NULL::TIMESTAMP WITH TIME ZONE    AS newer_cursor,
            FALSE                             AS has_more_older,
            FALSE                             AS has_more_newer,
            NULL::BIGINT                      AS peer_max_read_seq;
        RETURN;
    END IF;

    -- Authorization: PUBLIC channels are readable by anyone; everything
    -- else requires explicit channel membership. Without this gate, the
    -- function streams full message history + sender PII to anyone who
    -- learns a channel id (the schema currently has no live RLS on
    -- `messages` / `channel_members`).
    IF (channel_result->>'type') <> 'PUBLIC'
       AND NOT EXISTS (
           SELECT 1
           FROM public.channel_members cm
           WHERE cm.channel_id = input_channel_id
             AND cm.member_id  = auth.uid()
             AND cm.left_at IS NULL
       )
    THEN
        RAISE EXCEPTION 'Access denied: caller is not a member of channel %.', input_channel_id;
    END IF;

    -- Attempt to get channel member details. v2: include last_read_seq as the
    -- new cursor source; last_read_message_id is kept for deploy-4 cleanup.
    SELECT json_build_object(
            'last_read_message_id', cm.last_read_message_id,
            'last_read_seq', cm.last_read_seq,
            'last_read_update_at', cm.last_read_update_at,
            'joined_at', cm.joined_at,
            'left_at', cm.left_at,
            'mute_in_app_notifications', cm.mute_in_app_notifications,
            'notif_state', cm.notif_state,
            'channel_member_role', cm.channel_member_role,
            'unread_message_count', cm.unread_message_count
        )
    INTO channel_member_info_result
    FROM public.channel_members cm
    WHERE cm.channel_id = input_channel_id AND cm.member_id = auth.uid();

    -- Set is_member_result based on whether channel_member_info_result is null
    is_member_result := (channel_member_info_result IS NOT NULL);

    -- Bootstrap seed for the sender-side check-mark; later advances
    -- arrive via the `read:advanced` broadcast in advance_read_cursor.
    -- Members only: leaks peer activity (online-status recon) otherwise.
    IF is_member_result THEN
      SELECT MAX(cm.last_read_seq) INTO peer_max_read_seq_result
      FROM public.channel_members cm
      WHERE cm.channel_id = input_channel_id
        AND cm.member_id <> auth.uid()
        AND cm.left_at IS NULL;
    END IF;

    -- Get the last_read_message_id, last_read_seq, and timestamp for the current
    -- user in the channel. last_read_seq is the v2 cursor used by useReadCursor.
    IF is_member_result THEN
        SELECT cm.last_read_message_id, cm.last_read_seq
          INTO last_read_message_id, last_read_seq_result
        FROM public.channel_members cm
        WHERE cm.channel_id = input_channel_id AND cm.member_id = auth.uid();

        -- Get the timestamp of the last read message
        IF last_read_message_id IS NOT NULL THEN
            SELECT created_at INTO last_read_message_timestamp
            FROM public.messages
            WHERE id = last_read_message_id AND deleted_at IS NULL;
        END IF;
    END IF;

    -- Count messages strictly after the last-read cursor (TOC badge / unread line).
    SELECT COUNT(*) INTO total_messages_since_last_read
    FROM public.messages
    WHERE channel_id = input_channel_id
        AND deleted_at IS NULL
        AND created_at > COALESCE(last_read_message_timestamp, 'epoch'::timestamp);

    unread_message := (total_messages_since_last_read > 0);

    -- Initial window anchor: explicit msg_id deep-link, else member last-read row (bounded window — never inflate LIMIT to full unread count).
    resolved_anchor_id := NULL;
    anchor_message_timestamp := NULL;

    IF anchor_message_id IS NOT NULL THEN
        SELECT created_at INTO anchor_message_timestamp
        FROM public.messages
        WHERE id = anchor_message_id AND channel_id = input_channel_id AND deleted_at IS NULL;

        IF anchor_message_timestamp IS NULL THEN
            RAISE EXCEPTION 'Anchor message % does not exist or has been deleted.', anchor_message_id;
        END IF;
        resolved_anchor_id := anchor_message_id;
    ELSIF last_read_message_id IS NOT NULL THEN
        SELECT created_at INTO anchor_message_timestamp
        FROM public.messages
        WHERE id = last_read_message_id AND channel_id = input_channel_id AND deleted_at IS NULL;

        IF anchor_message_timestamp IS NOT NULL THEN
            resolved_anchor_id := last_read_message_id;
        END IF;
    END IF;

    IF resolved_anchor_id IS NULL THEN
        -- Newest tail: anon, non-member PUBLIC read, no last-read row, or deleted last-read message.
        SELECT COALESCE(json_agg(t), '[]'::json) INTO messages_result
        FROM (
            SELECT hm.*,
                CASE
                    WHEN hm.reply_to_message_id IS NOT NULL THEN
                        (SELECT json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         FROM public.messages rm
                         LEFT JOIN public.users ru ON rm.user_id = ru.id
                         WHERE rm.id = hm.reply_to_message_id AND rm.deleted_at IS NULL)
                    ELSE NULL
                END AS replied_message_details
            FROM internal.hydrated_messages hm
            WHERE hm.channel_id = input_channel_id
                AND hm.deleted_at IS NULL
                AND NOT (hm.type = 'notification' AND hm.metadata->>'type' IN ('user_join_channel', 'channel_created'))
            ORDER BY hm.created_at DESC, hm.id DESC
            LIMIT message_limit
        ) t;
    ELSE
        -- Implicit last-read (large unread): bias toward newer rows so newer_cursor/has_more_newer match pagination.
        IF anchor_message_id IS NULL AND total_messages_since_last_read > message_limit / 2 THEN
            before_n := GREATEST(message_limit / 5, 1);
            after_n := message_limit - before_n;
        ELSE
            before_n := GREATEST(message_limit / 2, 1);
            after_n := message_limit - before_n;
        END IF;

        WITH messages_before AS (
            -- Get messages before or at the anchor
            SELECT hm.*,
                CASE
                    WHEN hm.reply_to_message_id IS NOT NULL THEN
                        (SELECT json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         FROM public.messages rm
                         LEFT JOIN public.users ru ON rm.user_id = ru.id
                         WHERE rm.id = hm.reply_to_message_id AND rm.deleted_at IS NULL)
                    ELSE NULL
                END AS replied_message_details
            FROM internal.hydrated_messages hm
            WHERE hm.channel_id = input_channel_id
                AND hm.deleted_at IS NULL
                AND NOT (hm.type = 'notification' AND hm.metadata->>'type' IN ('user_join_channel', 'channel_created'))
                AND hm.created_at <= anchor_message_timestamp
            ORDER BY hm.created_at DESC, hm.id DESC
            LIMIT before_n
        ),
        messages_after AS (
            -- Get messages after the anchor
            SELECT hm.*,
                CASE
                    WHEN hm.reply_to_message_id IS NOT NULL THEN
                        (SELECT json_build_object(
                                'message', json_build_object(
                                    'id', rm.id,
                                    'created_at', rm.created_at
                                ),
                                'user', json_build_object(
                                    'id', ru.id,
                                    'username', ru.username,
                                    'fullname', ru.full_name,
                                    'avatar_url', ru.avatar_url,
                                    'avatar_updated_at', ru.avatar_updated_at
                                )
                            )
                         FROM public.messages rm
                         LEFT JOIN public.users ru ON rm.user_id = ru.id
                         WHERE rm.id = hm.reply_to_message_id AND rm.deleted_at IS NULL)
                    ELSE NULL
                END AS replied_message_details
            FROM internal.hydrated_messages hm
            WHERE hm.channel_id = input_channel_id
                AND hm.deleted_at IS NULL
                AND NOT (hm.type = 'notification' AND hm.metadata->>'type' IN ('user_join_channel', 'channel_created'))
                AND hm.created_at > anchor_message_timestamp
            ORDER BY hm.created_at ASC, hm.id ASC
            LIMIT after_n
        ),
        combined_messages AS (
            -- Combine the before and after messages
            SELECT * FROM messages_before
            UNION ALL
            SELECT * FROM (SELECT * FROM messages_after ORDER BY created_at DESC) as sorted_after
        )
        SELECT COALESCE(json_agg(cm), '[]'::json) INTO messages_result
        FROM (
            SELECT * FROM combined_messages
            ORDER BY created_at DESC, id DESC
            LIMIT message_limit
        ) cm;
    END IF;

    -- Derive pagination cursors from the materialized messages_result
    SELECT
        MIN((m->>'created_at')::TIMESTAMPTZ),
        MAX((m->>'created_at')::TIMESTAMPTZ)
    INTO older_cursor_result, newer_cursor_result
    FROM jsonb_array_elements(messages_result) AS m;

    IF older_cursor_result IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.messages
            WHERE channel_id = input_channel_id
              AND deleted_at IS NULL
              AND NOT (type = 'notification' AND metadata->>'type' IN ('user_join_channel', 'channel_created'))
              AND created_at < older_cursor_result
        ) INTO has_more_older_result;
    END IF;

    IF newer_cursor_result IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.messages
            WHERE channel_id = input_channel_id
              AND deleted_at IS NULL
              AND NOT (type = 'notification' AND metadata->>'type' IN ('user_join_channel', 'channel_created'))
              AND created_at > newer_cursor_result
        ) INTO has_more_newer_result;
    END IF;

    -- Query for the pinned messages
    SELECT COALESCE(json_agg(pm), '[]'::json) INTO pinned_result
    FROM public.pinned_messages pm
    JOIN public.messages m ON pm.message_id = m.id
    WHERE pm.channel_id = input_channel_id
      AND m.deleted_at IS NULL;

    -- Return the results including the user data
    RETURN QUERY SELECT
        channel_result,
        messages_result,
        pinned_result,
        is_member_result,
        channel_member_info_result,
        COALESCE(total_messages_since_last_read, 0),
        unread_message,
        last_read_message_id,
        last_read_message_timestamp,
        last_read_seq_result,
        anchor_message_timestamp,
        older_cursor_result,
        newer_cursor_result,
        has_more_older_result,
        has_more_newer_result,
        peer_max_read_seq_result;
END;
$$;
-------------------------------
-------------------------------
-- Dropped (#319): no caller, and its access check let any user add any user to a DM.
drop function if exists public.create_direct_message_channel(varchar, uuid);


---------------------
create or replace function public.notifications_summary(
    _workspace_id varchar(36) default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid                   uuid   := auth.uid();
    v_unread_count          bigint := 0;
    v_unread_mention_count  bigint := 0;
    v_last_unread           jsonb  := '[]'::jsonb;
    v_last_unread_mention   jsonb  := '[]'::jsonb;
begin
    if v_uid is null then
        return jsonb_build_object(
            'unread_count',         0,
            'unread_mention_count', 0,
            'last_unread',          '[]'::jsonb,
            'last_unread_mention',  '[]'::jsonb
        );
    end if;

    /*
       If _workspace_id is not NULL, filter notifications by channels in that workspace.
       Otherwise, no workspace filter. A row with no channel (a system alert) is
       account-wide, so it passes in every workspace.
    */

    -- 1) Single COUNT(*) FILTER pass over the partial unread index, grouped by channel_id
    --    before joining internal.accessible_channels so access checks run once per channel.
    with grouped as (
        select
            n.channel_id,
            count(*) as unread_count,
            count(*) filter (
                where n.type = 'mention'::public.notification_category
            ) as unread_mention_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.unread_count), 0)::bigint,
        coalesce(sum(g.unread_mention_count), 0)::bigint
    into v_unread_count, v_unread_mention_count
    from grouped as g
    left join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where (
            g.channel_id is null
            or ac.channel_id is not null
          )
      and (
            _workspace_id is null
            or g.channel_id is null
            or ac.workspace_id = _workspace_id
          );

    -- 2) Last 10 unread notifications (with workspace/heading context and embedded sender data)
    if v_unread_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                ac.workspace_id,
                ac.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              and (
                  n.channel_id is null
                  or ac.channel_id is not null
              )
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or ac.workspace_id = _workspace_id
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    -- 3) Last 10 unread "mention" notifications (with workspace/heading context and embedded sender data)
    if v_unread_mention_count > 0 then
        select coalesce(
            jsonb_agg(to_jsonb(sub.*) order by sub.created_at desc, sub.id desc),
            '[]'::jsonb
        )
        into v_last_unread_mention
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                ac.workspace_id,
                ac.heading_id,
                n.action_url,
                n.message_preview,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.type = 'mention'::public.notification_category
              and n.readed_at is null
              and (
                  n.channel_id is null
                  or ac.channel_id is not null
              )
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or ac.workspace_id = _workspace_id
              )
            order by n.created_at desc
            limit 10
        ) as sub;
    end if;

    return jsonb_build_object(
        'unread_count',         v_unread_count,
        'unread_mention_count', v_unread_mention_count,
        'last_unread',          v_last_unread,
        'last_unread_mention',  v_last_unread_mention
    );
end;
$$;

comment on function public.notifications_summary(varchar) is
'Returns unread counts (via a single channel-grouped COUNT(*) FILTER pass) and the latest 10 unread / mention notifications with workspace/heading context for auth.uid(), enforcing channel/document access via internal.accessible_channels.';
-----------------------------------

create or replace function public.get_unread_notifications_paginated(
    _workspace_id varchar(36) default null,
    _type         text        default null,
    _page         int         default 1,
    _page_size    int         default 10
)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_limit  int  := greatest(coalesce(_page_size, 10), 0);
    v_offset int  := greatest(coalesce(_page, 1) - 1, 0) * v_limit;
begin
    if v_uid is null or v_limit = 0 then
        return;
    end if;

    return query
        select to_jsonb(sub.*)
        from (
            select
                n.id,
                n.type,
                n.message_id,
                n.channel_id,
                ac.workspace_id,
                ac.heading_id,
                n.message_preview,
                n.action_url,
                n.created_at,
                n.readed_at,
                n.baseline_at,
                json_build_object(
                    'id',                u.id,
                    'username',          u.username,
                    'full_name',         u.full_name,
                    'avatar_url',        u.avatar_url,
                    'display_name',      u.display_name,
                    'avatar_updated_at', u.avatar_updated_at
                ) as sender
            from public.notifications as n
            left join internal.accessible_channels as ac on ac.channel_id = n.channel_id
            left join public.users as u on u.id = n.sender_user_id
            where n.receiver_user_id = v_uid
              and n.readed_at is null
              -- If _type is NULL, allow any type. Otherwise, match it.
              and (
                  _type is null
                  or n.type::text = _type
              )
              and (
                  n.channel_id is null
                  or ac.channel_id is not null
              )
              -- If _workspace_id is NULL, no workspace filter; otherwise match.
              -- System notifications (no channel) are always included.
              and (
                  _workspace_id is null
                  or n.channel_id is null
                  or ac.workspace_id = _workspace_id
              )
            order by n.created_at desc
            limit v_limit
            offset v_offset
        ) as sub;
end;
$$;

comment on function public.get_unread_notifications_paginated(varchar, text, int, int) is
'Returns paginated unread notifications with workspace/heading context for auth.uid(), enforcing channel/document access via internal.accessible_channels.';

-------------------------

CREATE OR REPLACE FUNCTION public.fetch_mentioned_users(
  _workspace_id VARCHAR,
  _username TEXT
)
RETURNS TABLE (
  id UUID,
  username TEXT,
  full_name TEXT,
  display_name TEXT,
  avatar_url TEXT,
  avatar_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Authorization: workspace mention lists must not enumerate users across workspaces.
  -- Caller must be an active workspace member on an openable document (#858).
  IF auth.uid() IS NULL
     OR NOT internal.can_open_document(_workspace_id, auth.uid())
     OR NOT EXISTS (
       SELECT 1 FROM public.workspace_members wm
       WHERE wm.workspace_id = _workspace_id
         AND wm.member_id    = auth.uid()
         AND wm.left_at IS NULL
     )
  THEN
    RAISE EXCEPTION 'Access denied: caller is not a member of workspace %.', _workspace_id;
  END IF;

  IF _username IS NULL OR _username = '' THEN
    -- If no username is provided, return the 6 most recent active workspace members
    RETURN QUERY
      SELECT
             u.id,
             u.username,
             u.full_name,
             u.display_name,
             u.avatar_url,
             u.avatar_updated_at,
             u.created_at
        FROM public.workspace_members wm
        JOIN public.users u ON u.id = wm.member_id
       WHERE wm.workspace_id = _workspace_id
         AND wm.left_at IS NULL
         AND u.deleted_at IS NULL
         AND u.username <> 'system'
       ORDER BY u.created_at DESC
       LIMIT 6;

  ELSE
    -- If a username is provided, perform a partial match across active workspace members
    RETURN QUERY
      SELECT
             u.id,
             u.username,
             u.full_name,
             u.display_name,
             u.avatar_url,
             u.avatar_updated_at,
             u.created_at
        FROM public.workspace_members wm
        JOIN public.users u ON u.id = wm.member_id
       WHERE wm.workspace_id = _workspace_id
         AND wm.left_at IS NULL
         AND u.deleted_at IS NULL
         AND u.username <> 'system'
         AND u.username ILIKE '%' || _username || '%'
       ORDER BY u.username
       LIMIT 10;
  END IF;
END;
$$;


-----------------------------------
CREATE OR REPLACE FUNCTION public.get_unread_notif_count(
    _workspace_id VARCHAR(36) DEFAULT NULL
)
RETURNS BIGINT
LANGUAGE plpgsql
AS $$
DECLARE
    v_unread_count BIGINT;
BEGIN
    SELECT COUNT(*)
    INTO v_unread_count
    FROM public.notifications AS n
    LEFT JOIN public.channels AS c ON c.id = n.channel_id
    WHERE n.receiver_user_id = auth.uid()
      AND n.readed_at IS NULL
      AND (
          _workspace_id IS NULL
          OR n.channel_id IS NULL
          OR c.workspace_id = _workspace_id
      );

    RETURN v_unread_count;
END;
$$;

-- ALTER FUNCTION public.get_unread_notif_count(VARCHAR(36))
-- SET parallel_safe = true;

-----------------------------------
-- Calm interrupt-vs-passive unread bell counts (#862, R10 Part B).
-- Keeps scalar public.get_unread_notif_count intact above for rolling deploys.
create or replace function public.get_unread_notif_counts(
    p_workspace_id varchar default null
)
returns table (
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null then
        return query select 0::bigint, 0::bigint;
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where internal.notification_salience(n.type) = 'direct'
            ) as direct_count,
            count(*) filter (
                where internal.notification_salience(n.type) = 'passive'
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
        group by n.channel_id
    )
    select
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    left join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where (
            g.channel_id is null
            or ac.channel_id is not null
          )
      and (
            p_workspace_id is null
            or g.channel_id is null
            or ac.workspace_id = p_workspace_id
          );
end;
$$;

comment on function public.get_unread_notif_counts(varchar) is
'Returns direct and passive unread notification counts (classified by internal.notification_salience) for auth.uid(), grouped by channel_id before filtering via internal.accessible_channels. Includes channel_id IS NULL account-wide rows in every workspace.';

-----------------------------------
-- Per-workspace direct/passive unread counts for Home & Settings document rows (#862).
create or replace function public.get_unread_counts_by_workspace(
    p_workspace_ids text[]
)
returns table (
    workspace_id varchar,
    direct_unread_count bigint,
    passive_unread_count bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
begin
    if v_uid is null
       or p_workspace_ids is null
       or coalesce(array_length(p_workspace_ids, 1), 0) = 0
    then
        return;
    end if;

    return query
    with grouped as (
        select
            n.channel_id,
            count(*) filter (
                where internal.notification_salience(n.type) = 'direct'
            ) as direct_count,
            count(*) filter (
                where internal.notification_salience(n.type) = 'passive'
            ) as passive_count
        from public.notifications as n
        where n.receiver_user_id = v_uid
          and n.readed_at is null
          and n.channel_id is not null
        group by n.channel_id
    )
    select
        ac.workspace_id,
        coalesce(sum(g.direct_count), 0)::bigint as direct_unread_count,
        coalesce(sum(g.passive_count), 0)::bigint as passive_unread_count
    from grouped as g
    join internal.accessible_channels as ac on ac.channel_id = g.channel_id
    where ac.workspace_id = any(p_workspace_ids)
    group by ac.workspace_id
    having coalesce(sum(g.direct_count), 0) + coalesce(sum(g.passive_count), 0) > 0;
end;
$$;

comment on function public.get_unread_counts_by_workspace(text[]) is
'Returns per-workspace direct and passive unread notification counts (classified by internal.notification_salience) for auth.uid() across the requested workspace IDs, grouped by channel_id before filtering via internal.accessible_channels.';

-----------------------------------
CREATE OR REPLACE FUNCTION public.get_channel_notif_state(
  _channel_id VARCHAR(36)
)
RETURNS public.channel_notification_state
LANGUAGE plpgsql
AS $$
DECLARE
    v_notif_state public.channel_notification_state;
BEGIN
    SELECT notif_state
    INTO v_notif_state
    FROM public.channel_members cm
   WHERE cm.channel_id = _channel_id
     AND cm.member_id = auth.uid()
   LIMIT 1;

    RETURN v_notif_state;
END;
$$;

-----------------------------------
-- Function to add the current user to a workspace.
--
-- Product invariant: docs.plus workspaces are document slugs. Opening any doc
-- auto-bootstraps the workspace and joins the caller. Membership is self-service
-- on a public document. An Invite-only document admits only its owner and
-- active grantees (#396, #826); trashed documents refuse everyone (#856).
CREATE OR REPLACE FUNCTION public.join_workspace(
    _workspace_id VARCHAR(36)
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID;
    v_was_left BOOLEAN;
BEGIN
    -- Get the current user ID
    v_user_id := auth.uid();

    -- Check if the user ID is valid
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required. User ID is NULL.';
    END IF;

    -- Refuse before the lazy workspace row, the joined notice and the channel enrolment.
    IF NOT internal.can_open_document(_workspace_id, v_user_id) THEN
        RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
    END IF;

    -- Refuse chat-banned users before creating workspace rows or clearing left_at (#832).
    IF EXISTS (
        SELECT 1 FROM public.document_chat_bans b
        WHERE b.document_id = _workspace_id
          AND b.user_id = v_user_id
    ) THEN
        RAISE EXCEPTION 'Removed from chat' USING ERRCODE = '42501';
    END IF;

    -- Check if the workspace exists and is not deleted, create if it doesn't exist
    IF NOT EXISTS (
        SELECT 1 FROM public.workspaces
        WHERE id = _workspace_id AND deleted_at IS NULL
    ) THEN
        -- Create the workspace with the given ID
        INSERT INTO public.workspaces (id, name, slug, created_by)
        VALUES (_workspace_id, _workspace_id, lower(_workspace_id), v_user_id);
    END IF;

    -- Check if user is already a member of this workspace
    SELECT (wm.left_at IS NOT NULL)
    INTO v_was_left
    FROM public.workspace_members wm
    WHERE wm.workspace_id = _workspace_id AND wm.member_id = v_user_id;

    IF FOUND THEN
        -- Refresh "last visit" so the member roster shows a real last-seen time.
        -- A passive re-join after leaving (left_at IS NOT NULL) restores active
        -- membership in passive 'none' state without inheriting stale follow/mute flags (#863).
        UPDATE public.workspace_members
        SET updated_at = timezone('utc', now()),
            left_at = NULL,
            follow_state = CASE WHEN left_at IS NOT NULL THEN 'none' ELSE follow_state END,
            content_email_muted_at = CASE WHEN left_at IS NOT NULL THEN NULL ELSE content_email_muted_at END
        WHERE workspace_id = _workspace_id AND member_id = v_user_id;

        IF v_was_left THEN
            UPDATE public.channel_members cm
            SET left_at = NULL,
                updated_at = timezone('utc', now())
            FROM public.channels c
            WHERE cm.channel_id = c.id
              AND c.workspace_id = _workspace_id
              AND c.deleted_at IS NULL
              AND c.type = 'PUBLIC'
              AND cm.member_id = v_user_id
              AND cm.left_at IS NOT NULL;
        END IF;

        -- Return true if the user is already a member
        RETURN TRUE;
    END IF;

    -- Insert new workspace member record in passive 'none' follow state (#863)
    INSERT INTO public.workspace_members (workspace_id, member_id, follow_state)
    VALUES (_workspace_id, v_user_id, 'none');

        -- For new workspace members, create channel_members entries for all channels in this workspace
    -- Use a single INSERT with CTEs for optimal performance
    INSERT INTO public.channel_members (
        channel_id,
        member_id,
        unread_message_count,
        last_read_message_id,
        last_read_update_at
    )
    WITH channel_data AS (
        SELECT
            cmc.channel_id,
            cmc.message_count,
            c.created_at as channel_created_at
        FROM public.channel_message_counts cmc
        JOIN public.channels c ON c.id = cmc.channel_id
        WHERE cmc.workspace_id = _workspace_id
          AND c.deleted_at IS NULL
          AND c.type = 'PUBLIC'
    ),
    first_messages AS (
        SELECT DISTINCT ON (m.channel_id)
            m.channel_id,
            m.id as first_message_id
        FROM public.messages m
        WHERE m.channel_id IN (SELECT channel_id FROM channel_data)
          AND m.deleted_at IS NULL
        ORDER BY m.channel_id, m.created_at ASC
    )
    SELECT
        cd.channel_id,
        v_user_id,
        cd.message_count,
        fm.first_message_id,
        cd.channel_created_at
    FROM channel_data cd
    LEFT JOIN first_messages fm ON fm.channel_id = cd.channel_id
    ON CONFLICT (channel_id, member_id) DO NOTHING;

    RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.join_workspace(VARCHAR(36)) IS
'Adds the currently authenticated user to the specified workspace.
Returns TRUE if successful or if user is already a member.
Raises 42501 when the document is trashed, Invite-only without access, or the caller is chat-banned on the document.';

REVOKE ALL ON FUNCTION public.join_workspace(VARCHAR(36)) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_workspace(VARCHAR(36)) TO authenticated, service_role;

-----------------------------------
-- Function to get channel members by last read update timestamp
CREATE OR REPLACE FUNCTION public.get_channel_members_by_last_read_update(
    _channel_id VARCHAR(36),
    _timestamp TIMESTAMP WITH TIME ZONE
)
RETURNS TABLE (
    avatar_updated_at TIMESTAMP WITH TIME ZONE,
    avatar_url TEXT,
    display_name TEXT,
    full_name TEXT,
    last_read_update_at TIMESTAMP WITH TIME ZONE,
    username TEXT,
    user_id UUID
)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    -- Validate input parameters
    IF _channel_id IS NULL THEN
        RAISE EXCEPTION 'channel_id cannot be NULL';
    END IF;

    IF _timestamp IS NULL THEN
        RAISE EXCEPTION 'timestamp cannot be NULL';
    END IF;

    -- Check if channel exists and is not deleted
    IF NOT EXISTS (
        SELECT 1 FROM public.channels
        WHERE id = _channel_id AND deleted_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Channel % does not exist or has been deleted', _channel_id;
    END IF;

    -- Authorization: read-receipts are not public-readable, even on
    -- PUBLIC channels. Members only.
    IF NOT EXISTS (
        SELECT 1 FROM public.channel_members cm
        WHERE cm.channel_id = _channel_id
          AND cm.member_id  = auth.uid()
          AND cm.left_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Access denied: caller is not a member of channel %.', _channel_id;
    END IF;

    RETURN QUERY
    SELECT
        u.avatar_updated_at,
        u.avatar_url,
        u.display_name,
        u.full_name,
        cm.last_read_update_at,
        u.username,
        u.id
    FROM public.channel_members cm
    JOIN public.users u ON u.id = cm.member_id
    WHERE cm.channel_id = _channel_id
      AND cm.last_read_update_at >= _timestamp
      AND u.deleted_at IS NULL
      AND cm.left_at IS NULL  -- Only active members
    ORDER BY cm.last_read_update_at DESC, u.username ASC;
END;
$$;

COMMENT ON FUNCTION public.get_channel_members_by_last_read_update(VARCHAR(36), TIMESTAMP WITH TIME ZONE) IS
'Returns channel members whose last_read_update_at is equal to or greater than the specified timestamp.
Only returns active members (not left) and non-deleted users.';

-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION public.get_channel_aggregate_data(input_channel_id character varying, message_limit integer, anchor_message_id uuid) SET search_path = public;
ALTER FUNCTION public.notifications_summary(_workspace_id character varying) SET search_path = public;
ALTER FUNCTION public.get_unread_notifications_paginated(_workspace_id character varying, _type text, _page integer, _page_size integer) SET search_path = public;
ALTER FUNCTION public.fetch_mentioned_users(_workspace_id character varying, _username text) SET search_path = public;
ALTER FUNCTION public.get_unread_notif_count(_workspace_id character varying) SET search_path = public;
ALTER FUNCTION public.get_channel_notif_state(_channel_id character varying) SET search_path = public;
ALTER FUNCTION public.join_workspace(_workspace_id character varying) SET search_path = public;
ALTER FUNCTION public.get_channel_members_by_last_read_update(_channel_id character varying, _timestamp timestamp with time zone) SET search_path = public;

-- Invoker RPCs the browser calls, guests included. Name the grants, so access
-- does not rest on default privileges (#316).
grant execute on function public.get_channel_aggregate_data(character varying, integer, uuid) to anon, authenticated, service_role;

-- Signed-in only: close public and anon.
revoke execute on function public.get_channel_members_by_last_read_update(character varying, timestamp with time zone) from public, anon;
grant execute on function public.get_channel_members_by_last_read_update(character varying, timestamp with time zone) to authenticated, service_role;
revoke execute on function public.get_unread_notif_count(character varying) from public, anon;
grant execute on function public.get_unread_notif_count(character varying) to authenticated, service_role;
revoke execute on function public.fetch_mentioned_users(character varying, text) from public, anon;
grant execute on function public.fetch_mentioned_users(character varying, text) to authenticated, service_role;

-- Signed-in only (#755, #861, #862): close public and anon.
revoke all on function public.notifications_summary(character varying) from public, anon;
grant execute on function public.notifications_summary(character varying) to authenticated;
revoke execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) from public, anon;
grant execute on function public.get_unread_notifications_paginated(character varying, text, integer, integer) to authenticated;
revoke all on function public.get_unread_notif_counts(character varying) from public, anon;
grant execute on function public.get_unread_notif_counts(character varying) to authenticated;
revoke all on function public.get_unread_counts_by_workspace(text[]) from public, anon;
grant execute on function public.get_unread_counts_by_workspace(text[]) to authenticated;
revoke execute on function public.get_channel_notif_state(character varying) from public, anon;
grant execute on function public.get_channel_notif_state(character varying) to authenticated;

-- ============================================================
-- v2 chatroom RPCs (paired with migrations 20260513140500..20260513142000).
-- ============================================================

-- fetch_message_window: anchor-aware window. Four anchor kinds:
--   'tail', 'first_unread', 'message_id' (raises 42501 if forbidden),
--   'before_seq' (loadOlder cursor). Returns
--   { rows, anchor_seq, has_more_before, has_more_after }.
create or replace function public.fetch_message_window(
  p_channel_id   varchar(36),
  p_anchor_kind  text,
  p_anchor_value text default null,
  p_before_limit int default 40,
  p_after_limit  int default 40
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_anchor_seq bigint;
  -- v_anchor_seq drives the local before/after window query; v_response_anchor
  -- is what the FE sees. They diverge for 'first_unread' when no real unread
  -- exists (anon viewers, or authed users caught up to tail) — we still need
  -- a seq to center the window on (tail), but the FE must NOT render the
  -- "Unread messages" sentinel since there's nothing to flag.
  v_response_anchor bigint;
  v_rows jsonb;
  v_has_more_before boolean;
  v_has_more_after boolean;
  v_target_msg_id uuid;
  v_target_channel varchar(36);
begin
  if p_anchor_kind = 'tail' then
    select coalesce(max(seq), 0) into v_anchor_seq
    from public.messages
    where channel_id = p_channel_id and deleted_at is null;
    v_response_anchor := v_anchor_seq;

  elsif p_anchor_kind = 'first_unread' then
    if v_uid is null then
      -- Anon has no per-user read cursor; window around tail but null out
      -- the response anchor so the FE skips the sentinel.
      select coalesce(max(seq), 0) into v_anchor_seq
      from public.messages
      where channel_id = p_channel_id and deleted_at is null;
      v_response_anchor := null;
    else
      select min(m.seq) into v_anchor_seq
      from public.messages m
      join public.channel_members cm on cm.channel_id = m.channel_id
      where m.channel_id = p_channel_id
        and m.deleted_at is null
        and cm.member_id = v_uid
        and m.seq > cm.last_read_seq;
      if v_anchor_seq is null then
        -- Authed user is caught up; same treatment as anon.
        select coalesce(max(seq), 0) into v_anchor_seq
        from public.messages
        where channel_id = p_channel_id and deleted_at is null;
        v_response_anchor := null;
      else
        v_response_anchor := v_anchor_seq;
      end if;
    end if;

  elsif p_anchor_kind = 'message_id' then
    v_target_msg_id := p_anchor_value::uuid;
    select channel_id, seq into v_target_channel, v_anchor_seq
    from public.messages
    where id = v_target_msg_id and deleted_at is null;
    if v_target_channel is null or v_target_channel <> p_channel_id then
      raise exception 'message not found or not in channel' using errcode = '42501';
    end if;
    v_response_anchor := v_anchor_seq;

  elsif p_anchor_kind = 'before_seq' then
    v_anchor_seq := (p_anchor_value::bigint) - 1;
    v_response_anchor := v_anchor_seq;
    select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
      into v_rows
      from (
        select hm.*
        from internal.hydrated_messages hm
        where hm.channel_id = p_channel_id
          and hm.deleted_at is null
          and hm.seq < (p_anchor_value::bigint)
        order by hm.seq desc
        limit p_before_limit
      ) t;
    v_has_more_before := exists (
      select 1 from public.messages
      where channel_id = p_channel_id and deleted_at is null
        and seq < coalesce(
          (select min((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
          (p_anchor_value::bigint)
        )
    );
    v_has_more_after := true;
    return jsonb_build_object(
      'rows', v_rows,
      'anchor_seq', v_response_anchor,
      'has_more_before', v_has_more_before,
      'has_more_after', v_has_more_after
    );

  else
    raise exception 'invalid anchor_kind: %', p_anchor_kind using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  into v_rows
  from (
    (
      select hm.*
      from internal.hydrated_messages hm
      where hm.channel_id = p_channel_id and hm.deleted_at is null and hm.seq <= v_anchor_seq
      order by hm.seq desc limit p_before_limit + 1
    )
    union all
    (
      select hm.*
      from internal.hydrated_messages hm
      where hm.channel_id = p_channel_id and hm.deleted_at is null and hm.seq > v_anchor_seq
      order by hm.seq asc limit p_after_limit
    )
  ) t;

  select exists (
    select 1 from public.messages
    where channel_id = p_channel_id and deleted_at is null
      and seq < coalesce(
        (select min((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
        v_anchor_seq + 1
      )
  ) into v_has_more_before;

  select exists (
    select 1 from public.messages
    where channel_id = p_channel_id and deleted_at is null
      and seq > coalesce(
        (select max((value->>'seq')::bigint) from jsonb_array_elements(v_rows)),
        v_anchor_seq - 1
      )
  ) into v_has_more_after;

  return jsonb_build_object(
    'rows', v_rows,
    'anchor_seq', v_response_anchor,
    'has_more_before', v_has_more_before,
    'has_more_after', v_has_more_after
  );
end;
$$;

grant execute on function public.fetch_message_window(varchar, text, text, int, int)
  to authenticated, anon;

-- fetch_messages_since: connection-event refetch. Returns a jsonb array of
-- hydrated message rows (via internal.hydrated_messages) with seq > p_since_seq,
-- ordered ascending. Returning jsonb instead of setof public.messages keeps
-- display parity with fetch_message_window without changing the base rowtype.
drop function if exists public.fetch_messages_since(varchar, bigint, int);
create or replace function public.fetch_messages_since(
  p_channel_id varchar(36),
  p_since_seq  bigint,
  p_limit      int default 100
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(t) order by t.seq asc), '[]'::jsonb)
  from (
    select hm.*
    from internal.hydrated_messages hm
    where hm.channel_id = p_channel_id
      and hm.seq > p_since_seq
      and hm.deleted_at is null
    order by hm.seq asc
    limit p_limit
  ) t;
$$;

grant execute on function public.fetch_messages_since(varchar, bigint, int)
  to authenticated, anon;

-- advance_read_cursor: single-row UPDATE on channel_members.last_read_seq,
-- recomputes unread_message_count (excluding notice rows), stamps last_read_update_at,
-- marks read message-linked non-reaction notifications up to v_new_seq (sparing
-- content_change and reaction), and emits one coalesced BULK_READ broadcast (#858).
create or replace function public.advance_read_cursor(
  p_channel_id varchar(36),
  p_up_to_seq  bigint
) returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_new_seq bigint;
  v_unread int;
  v_prev_suppress text;
  v_marked integer := 0;
  v_workspace_id varchar(36);
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- A past member of a Private document keeps a row, but must not learn its unread count.
  if not internal.can_read_channel(p_channel_id) then
    return;
  end if;

  -- FOR UPDATE locks the row so concurrent advances (open tab + mobile)
  -- cannot interleave SELECT/UPDATE and flap unread_message_count.
  select greatest(last_read_seq, p_up_to_seq) into v_new_seq
  from public.channel_members
  where channel_id = p_channel_id and member_id = v_uid
  for update;

  if v_new_seq is null then
    return;
  end if;

  -- Exclude the reader's own messages and notice rows: the insert trigger
  -- never counts either as unread.
  select coalesce(count(*), 0) into v_unread
  from public.messages
  where channel_id = p_channel_id
    and deleted_at is null
    and type is distinct from 'notification'::public.message_type
    and seq > v_new_seq
    and user_id <> v_uid;

  update public.channel_members
  set last_read_seq = v_new_seq,
      unread_message_count = v_unread,
      last_read_update_at = now()
  where channel_id = p_channel_id and member_id = v_uid;

  -- Mark message-linked non-reaction bell notifications read in bulk with per-row
  -- broadcasts suppressed, sparing content_change (message_id IS NULL) and reaction.
  v_prev_suppress := current_setting('app.suppress_notification_broadcast', true);
  perform set_config('app.suppress_notification_broadcast', 'on', true);

  update public.notifications n
     set readed_at = now()
    from public.messages m
   where n.receiver_user_id = v_uid
     and n.channel_id = p_channel_id
     and n.readed_at is null
     and n.message_id is not null
     and n.type <> 'reaction'::public.notification_category
     and m.id = n.message_id
     and m.seq <= v_new_seq;

  get diagnostics v_marked = row_count;

  perform set_config('app.suppress_notification_broadcast', coalesce(v_prev_suppress, ''), true);

  if v_marked > 0 then
    select c.workspace_id into v_workspace_id
      from public.channels c
     where c.id = p_channel_id;

    begin
      perform realtime.send(
        jsonb_build_object(
          'event', 'BULK_READ',
          'workspace_id', v_workspace_id,
          'channel_id', p_channel_id,
          'count', v_marked
        ),
        'BULK_READ',
        'notifications:' || v_uid::text,
        true
      );
    exception when others then
      raise warning 'notifications BULK_READ broadcast failed: %', sqlerrm;
    end;
  end if;

  -- Private topic `chatroom-read:{id}` gated by chatroom_read_topic_access
  -- on realtime.messages (members-only). The cursor write is the durable
  -- contract; broadcast failure (broker hiccup, missing extension) must
  -- not roll back the UPDATE.
  begin
    perform realtime.send(
      jsonb_build_object('user_id', v_uid, 'seq', v_new_seq),
      'read:advanced',
      'chatroom-read:' || p_channel_id,
      true
    );
  exception when others then
    raise warning 'read:advanced broadcast failed: %', sqlerrm;
  end;
end;
$$;

grant execute on function public.advance_read_cursor(varchar, bigint) to authenticated;
revoke execute on function public.advance_read_cursor(varchar, bigint) from anon, public;

-- Bulk-marks unread notifications for a workspace (or all accessible workspaces),
-- including channel_id IS NULL alerts. Gates on internal.accessible_channels so
-- revoked, expired, trashed, or non-member rows stay unread and never leak counts (#858).
create or replace function public.mark_workspace_notifications_as_read(
  p_workspace_id varchar default null
) returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_prev_suppress text;
  v_marked integer := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1
      from public.users u
     where u.id = v_uid
       and u.deleted_at is null
  ) then
    return 0;
  end if;

  v_prev_suppress := current_setting('app.suppress_notification_broadcast', true);
  perform set_config('app.suppress_notification_broadcast', 'on', true);

  -- Deduplicate unread channel_ids before joining internal.accessible_channels so
  -- access checks run once per distinct channel rather than once per notification row.
  with unread_channels as (
    select distinct n.channel_id
      from public.notifications n
     where n.receiver_user_id = v_uid
       and n.readed_at is null
       and n.channel_id is not null
  ),
  allowed_channels as (
    select ac.channel_id
      from unread_channels uc
      join internal.accessible_channels ac
        on ac.channel_id = uc.channel_id
     where p_workspace_id is null
        or ac.workspace_id = p_workspace_id
  )
  update public.notifications n
     set readed_at = now()
   where n.receiver_user_id = v_uid
     and n.readed_at is null
     and (
       n.channel_id is null
       or n.channel_id in (select channel_id from allowed_channels)
     );

  get diagnostics v_marked = row_count;

  perform set_config('app.suppress_notification_broadcast', coalesce(v_prev_suppress, ''), true);

  if v_marked > 0 then
    begin
      perform realtime.send(
        jsonb_build_object(
          'event', 'BULK_READ',
          'workspace_id', p_workspace_id,
          'channel_id', null,
          'count', v_marked
        ),
        'BULK_READ',
        'notifications:' || v_uid::text,
        true
      );
    exception when others then
      raise warning 'notifications BULK_READ broadcast failed: %', sqlerrm;
    end;
  end if;

  return v_marked;
end;
$$;

revoke all on function public.mark_workspace_notifications_as_read(varchar) from public, anon;
grant execute on function public.mark_workspace_notifications_as_read(varchar) to authenticated;

-- ---------------------------------------------------------------------------
-- Authorization for `chatroom-read:{channel_id}` private topic.
--   - internal.is_channel_member admits active members only, and on an
--     Invite-only document only its owner or an active grantee (false if trashed).
--   - `realtime.messages` RLS is already enabled by 07-3-notification-broadcast.
--   - 14-char prefix `chatroom-read:` -> substring starts at position 15.
-- ---------------------------------------------------------------------------

drop policy if exists "chatroom_read_topic_access" on realtime.messages;

create policy "chatroom_read_topic_access"
on realtime.messages
for select
to authenticated
using (
  realtime.messages.topic like 'chatroom-read:%'
  and internal.is_channel_member(substr(realtime.messages.topic, 15))
);

-- A line comment, not comment on policy: that statement needs ownership of
-- realtime.messages and the seeding postgres role does not have it.
--
-- chatroom_read_topic_access: members-only subscription to
-- chatroom-read:{channel_id}. Pairs with advance_read_cursor, which fans out
-- read:advanced with private := TRUE.


-- ============================================================================
-- File: 11-0-events.sql
-- ============================================================================

-- /*https://github.com/orgs/supabase/discussions/5152*/
-- /*----------------  Events TABLE  ---------------------*/


-- create table public.events (
--   -- a primary key is necessary for realtime RLS to work
--   id int generated always as identity primary key,
--   -- `null` if the event is public, and the `auth.uid` if the event is for specific user.
--   uid uuid,
--   -- customized topic including filters (e.g. "messages_view|{otherUID}" or "comments|{postID}")
--   topic text,
--   -- The inserted/updated data wrapped in a json object
--   data json,
--   -- `INSERT`, `UPDATE`, or `DELETE`
--   event_type text,
--   -- used to delete old events by a cron job
--   created_at timestamp with time zone DEFAULT now() NOT NULL

-- );

-- /*----------------  REALTIME SETUP  ---------------------*/

-- -- clients can only listen to the events table and only for insert events.
-- ALTER PUBLICATION supabase_realtime SET (publish = 'insert');
-- ALTER PUBLICATION supabase_realtime ADD TABLE events;


-- /*----------------- SECURITY  ---------------------*/

-- -- RLS not good for performance

-- -- ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

-- -- CREATE POLICY events_policy
-- -- ON public.events
-- -- FOR SELECT USING (
-- --   events.uid is NULL OR events.uid = auth.uid()
-- -- );


-- /*----------------- INDEXES  ---------------------*/

-- CREATE INDEX events_topic_idx ON public.events (topic);
-- CREATE INDEX events_uid_idx ON public.events (uid);
-- CREATE INDEX events_created_at_idx ON public.events (created_at);

-- COMMENT ON TABLE public.events IS 'Stores all changes to the database. Used for realtime and to trigger webhooks.';

-- /*----------------- TRIGGERS  ---------------------*/


-- ============================================================================
-- File: 11-indexes.sql
-- ============================================================================

-- -----------------------------------------------------------------------------
-- Database Indexes and System User Definition
-- -----------------------------------------------------------------------------
-- Description: Creates performance-optimizing indexes on primary application tables
-- and establishes a system user for automation purposes.
-- -----------------------------------------------------------------------------

-- Indexes on public.messages Table
-- idx_messages_channel_id is covered by the composite (channel_id, created_at desc) below.
-- Composite (user_id, created_at desc) serves check_message_rate_limit and user-id lookups (#856).
create index if not exists idx_messages_user_created_at on public.messages (user_id, created_at desc);
-- Plain created_at index for message analytics RPCs that filter on created_at only.
create index if not exists idx_messages_created_at on public.messages (created_at);

-- Composite Index on public.messages
create index idx_messages_channel_id_created_at on public.messages (channel_id, created_at desc);

-- Indexes on public.channels Table
-- Optimizes query performance for slug, created_by, and last_activity_at.
create index idx_channels_slug on public.channels (slug);
create index idx_channels_created_by on public.channels (created_by);
create index idx_channels_workspace_id on public.channels (workspace_id);
create index idx_channels_last_activity_at on public.channels (last_activity_at desc);

-- Indexes on public.channel_members Table
-- Optimizes query performance for channel_id and member_id.
create unique index idx_channel_members_channel_id_member_id on public.channel_members (channel_id, member_id);

-- Indexes on public.notifications Table
-- Optimizes query performance for receiver_user_id and created_at.
create index idx_notifications_channel on public.notifications (channel_id);
create index idx_notifications_receiver_user_id_created_at on public.notifications (receiver_user_id, created_at desc);
-- Covering partial index for unread bell counts and paginated unread lists (#859).
create index if not exists idx_notifications_receiver_unread_cover
  on public.notifications (receiver_user_id, created_at desc)
  include (type, channel_id)
  where readed_at is null;
-- Compact BRIN index for time-range retention prunes on notifications.created_at (#859).
create index if not exists idx_notifications_created_at_brin
  on public.notifications using brin (created_at);

-- Indexes on public.workspaces Table
-- Optimizes query performance for created_by.
create index idx_workspaces_slug on public.workspaces (slug);

-- Partial composite for the hot pagination read path under the soft-delete filter.
-- Replaces idx_messages_channel_id_not_deleted (channel_id only) which couldn't serve ORDER BY.
create index idx_messages_channel_id_created_at_active
  on public.messages (channel_id, created_at desc)
  where deleted_at is null;

-- workspace_members lookups by member alone (RLS hot path: is_workspace_member()).
-- The unique constraint covers (workspace_id, member_id); reverse direction needs its own index.
create index idx_workspace_members_member_id on public.workspace_members (member_id);

-- Active content-change followers per document (#863).
create index if not exists idx_workspace_members_following
  on public.workspace_members (workspace_id)
  where left_at is null and follow_state = 'following';

-- FK indexes on message-edit / soft-delete / reply hot triggers. Without
-- these every edit or soft-delete does a seq scan on messages /
-- notifications inside an AFTER trigger on the synchronous send path.
create index if not exists idx_messages_reply_to_message_id
  on public.messages (reply_to_message_id)
  where reply_to_message_id is not null;

create index if not exists idx_notifications_message_id
  on public.notifications (message_id);

-- channel_members(member_id) — reverse-direction lookup for user-keyed
-- joins (e.g. get_channel_users). The unique (channel_id, member_id) index
-- only serves channel-keyed scans.
create index if not exists idx_channel_members_member_id
  on public.channel_members (member_id);

-- v2 chatroom hot paths: seq-ordered scans (channel_members.last_read_seq stays unindexed for HOT updates, #859).
create index if not exists idx_messages_channel_id_seq_desc
  on public.messages (channel_id, seq desc)
  where deleted_at is null;

-- Create system user for system messages and notifications
-- Serves the 24-hour dedupe in notify_document_content_change. Without it the
-- planner de-correlates the `not exists` into a Join Filter, measured at 2081 ms
-- for 10,000 followers on a 600k-row table; with it, a Hash Anti Join at 4.9 ms.
-- Partial, so only open carriers of this one type enter it: 592 kB measured, and
-- the first-call insert was 855.8 ms without it and 833.8 ms with it.
create index if not exists idx_notifications_content_change_open
    on public.notifications (channel_id, receiver_user_id)
    where type = 'content_change' and readed_at is null;

-- Admin & delivery indexes (keep public.users.online_at unindexed for HOT heartbeat updates)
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

create index if not exists idx_channels_public_activity
    on public.channels (last_activity_at desc)
    where type = 'PUBLIC' and deleted_at is null;

-- This user serves as the sender for automated system notifications and messages.
insert into auth.users (id, email)
values ('992bb85e-78f8-4747-981a-fd63d9317ff1', 'system@system.com')
on conflict (id) do nothing;

-- comment on table auth.users is 'Auth users table - includes all users with auth accounts including system accounts';
-- comment on column auth.users.id is 'Unique identifier for the auth user';
-- comment on column auth.users.email is 'Email address associated with the auth user';


-- ============================================================================
-- File: 12-buckets.sql
-- ============================================================================

/*
  File: storage_buckets.sql
  Description: This script defines the storage buckets for a messaging application, similar to Slack.
  The buckets are designed to store different types of media: user avatars, channel avatars, and general media files.
  Each bucket has specific policies to control access and usage, ensuring secure and organized file management.

  Reference Documentation:
  - Storage Overview: https://supabase.com/docs/guides/storage
  - Storage Schema: https://supabase.com/docs/guides/storage/schema/design
  - Storage API: https://supabase.com/docs/reference/javascript/storage

  Buckets Overview:
  - 'user_avatars': For storing user profile images.
  - 'channel_avatars': For storing images representing chat channels.
  - 'media': For storing general media files related to messages.

  Idempotency:
  - storage schema persists across `DROP SCHEMA public CASCADE`, so inserts
    must guard against existing rows and policy creates against existing names.
*/

-- User Avatars Bucket Configuration
-- Purpose: Store user profile images.
-- Max File Size: 1MB (1,048,576 bytes).
-- Allowed MIME Types: JPEG, PNG, GIF, WebP. No SVG: a public bucket serves it inline (#431).
insert into storage.buckets
    (id, name, public, file_size_limit, allowed_mime_types)
values
    ('user_avatars', 'user_avatars', true, 1048576,
     '{"image/jpeg", "image/png", "image/gif", "image/webp"}')
on conflict (id) do update set allowed_mime_types = excluded.allowed_mime_types;

-- Policies for User Avatars Bucket.
-- SELECT is scoped to the caller's own folder. Public-URL reads are
-- served by storage's HTTP handler (bucket.public = true) and don't
-- pass through this policy; the SELECT is required only so the upload
-- INSERT-then-readback succeeds (otherwise storage maps the empty
-- readback to a misleading "new row violates row-level security
-- policy" 403). Folder-scoping blocks bucket enumeration.
drop policy if exists "User Avatar is publicly accessible" on storage.objects;
create policy "User Avatar is publicly accessible" on storage.objects
    for select to authenticated using (
        bucket_id = 'user_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );
drop policy if exists "User can upload an avatar" on storage.objects;
create policy "User can upload an avatar" on storage.objects
    for insert to authenticated
    with check (
        bucket_id = 'user_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );
drop policy if exists "User can update own avatar" on storage.objects;
create policy "User can update own avatar" on storage.objects
    for update to authenticated
    using (
        bucket_id = 'user_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );
drop policy if exists "User can delete own avatar" on storage.objects;
create policy "User can delete own avatar" on storage.objects
    for delete to authenticated
    using (
        bucket_id = 'user_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );

-- Channel Avatars Bucket Configuration
-- Purpose: Store images for chat channels.
-- Max File Size: 1MB (1,048,576 bytes).
-- Allowed MIME Types: JPEG, PNG, GIF, WebP. No SVG: a public bucket serves it inline (#431).
insert into storage.buckets
    (id, name, public, file_size_limit, allowed_mime_types)
values
    ('channel_avatars', 'channel_avatars', true, 1048576,
     '{"image/jpeg", "image/png", "image/gif", "image/webp"}')
on conflict (id) do update set allowed_mime_types = excluded.allowed_mime_types;

-- Policies for Channel Avatars Bucket
-- Channel avatars: same SELECT-for-upload-readback rationale as above.
drop policy if exists "Channel Avatar is publicly accessible" on storage.objects;
create policy "Channel Avatar is publicly accessible" on storage.objects
    for select to authenticated using (
        bucket_id = 'channel_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );
drop policy if exists "User can upload a channel avatar" on storage.objects;
create policy "User can upload a channel avatar" on storage.objects
    for insert to authenticated
    with check (
        bucket_id = 'channel_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );
drop policy if exists "User can update own channel avatar" on storage.objects;
create policy "User can update own channel avatar" on storage.objects
    for update to authenticated
    using (
        bucket_id = 'channel_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );
drop policy if exists "User can delete own channel avatar" on storage.objects;
create policy "User can delete own channel avatar" on storage.objects
    for delete to authenticated
    using (
        bucket_id = 'channel_avatars'
        and (storage.foldername(name))[1] = (select auth.uid()::text)
    );

-- Media Files Bucket Configuration
-- Purpose: Store various media files related to messages.
-- Max File Size: 10MB (10,485,760 bytes).
-- Allowed MIME Types: explicit allowlist (keep in sync with apps/webapp chatMediaMime.ts).
insert into storage.buckets
    (id, name, public, file_size_limit, allowed_mime_types)
values
    ('media', 'media', false, 10485760, array[
      'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/heic', 'image/heif',
      'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg', 'video/x-matroska',
      'audio/mpeg', 'audio/webm', 'audio/wav', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/flac', 'audio/opus',
      'application/pdf',
      'text/plain', 'text/csv', 'text/markdown',
      'application/json',
      'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/zip'
    ]::text[])
on conflict (id) do update set
    file_size_limit = excluded.file_size_limit,
    public = excluded.public,
    allowed_mime_types = excluded.allowed_mime_types;

-- Path layout: `{userId}/{channelId}/{uuid}.ext` — ownership + channel membership gate reads.
-- In EXISTS (FROM channels c), qualify objects.name: bare `name` binds to c.name.
-- Members read every object via internal.is_channel_member and upload via
-- internal.can_post_as_channel_member. Anon and signed-in non-members read
-- only objects that a live message names (#432).
-- All arms carry the Private gate (#396), and a past member (left_at set) loses member read.
drop policy if exists "Media files are publicly accessible" on storage.objects;
drop policy if exists "User can upload media files" on storage.objects;
drop policy if exists "User can update own media files" on storage.objects;
drop policy if exists "User can delete own media files" on storage.objects;
drop policy if exists "Authed can read public channel chat media" on storage.objects;
drop policy if exists "Channel members can read chat media" on storage.objects;
drop policy if exists "Authed can read chat media" on storage.objects;
drop policy if exists "Anon can read public channel chat media" on storage.objects;
drop policy if exists "User can upload own channel chat media" on storage.objects;
drop policy if exists "User can update own chat media" on storage.objects;
drop policy if exists "User can delete own chat media" on storage.objects;

-- The upload readback and validate_message_medias read an unsent object as the
-- uploader, so the member arm must stay.
-- The path match is raw on purpose. internal.normalize_chat_media_path stops inlining and keeps signed URLs as is.
create policy "Authed can read chat media" on storage.objects
    for select to authenticated using (
        bucket_id = 'media'
        and (
            internal.is_channel_member((storage.foldername(objects.name))[2])
            or (
                internal.can_read_channel((storage.foldername(objects.name))[2])
                and exists (
                    select 1
                      from public.messages m
                     cross join lateral jsonb_array_elements(coalesce(m.medias, '[]'::jsonb)) elem
                     where m.channel_id = (storage.foldername(objects.name))[2]
                       and m.deleted_at is null
                       and coalesce(nullif(elem->>'path', ''), elem->>'url') = objects.name
                )
            )
        )
    );

create policy "Anon can read public channel chat media" on storage.objects
    for select to anon using (
        bucket_id = 'media'
        and exists (
            select 1
              from public.channels c
             where c.id = (storage.foldername(objects.name))[2]
               and c.type = 'PUBLIC'
               and internal.can_open_document(c.workspace_id, null::uuid)
        )
        and exists (
            select 1
              from public.messages m
             cross join lateral jsonb_array_elements(coalesce(m.medias, '[]'::jsonb)) elem
             where m.channel_id = (storage.foldername(objects.name))[2]
               and m.deleted_at is null
               and coalesce(nullif(elem->>'path', ''), elem->>'url') = objects.name
        )
    );

create policy "User can upload own channel chat media" on storage.objects
    for insert to authenticated with check (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_as_channel_member((storage.foldername(objects.name))[2])
    );

create policy "User can update own chat media" on storage.objects
    for update to authenticated
    using (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    )
    with check (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    );

create policy "User can delete own chat media" on storage.objects
    for delete to authenticated using (
        bucket_id = 'media'
        and (storage.foldername(objects.name))[1] = (select auth.uid())::text
        and internal.can_post_in_channel((storage.foldername(objects.name))[2])
    );


-- ============================================================================
-- File: 13-RLS.sql
-- ============================================================================

-- =====================================================================
-- 13-RLS.sql — Row-Level Security: helpers + policies for chat surface
-- =====================================================================
-- Source of truth for the chat-surface RLS rollout. Mirrored by the
-- migration `20260513130000_chat_rls_rollout_catchup.sql`. See
-- docs/superpowers/plans/chatroom-s3-1-rls-rollout.md for design rationale.
--
-- Load order: this file runs after the table-creation scripts (02-08),
-- the function/RPC scripts (10-*), and the message-counter / cron / extension
-- scripts (11-12). The internal policy primitives (is_workspace_member,
-- is_channel_member, can_read_channel) live in 10-0-func-helpers.sql so the
-- 10-x RPCs that call them seed after their definitions; this file keeps
-- their grants, hardening, and every policy expression.
-- =====================================================================


-- Anon needs USAGE on internal because its policies below call
-- can_open_document. PostgREST does not expose the internal schema.
-- Anon keeps EXECUTE on can_open_document only. Every other internal helper is
-- revoked from public, anon and authenticated in its owning script (#469).
GRANT USAGE ON SCHEMA internal                                      TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION internal.can_open_document(varchar, uuid)    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.is_workspace_member(varchar)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.is_channel_member(varchar)          FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.can_read_channel(varchar)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.can_post_in_document(varchar, uuid)    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.can_post_in_channel(varchar)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.can_post_as_channel_member(varchar)    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal.can_read_message_agent_provenance(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.can_open_document(varchar, uuid)    TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.is_workspace_member(varchar)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.is_channel_member(varchar)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.can_read_channel(varchar)           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.can_post_in_document(varchar, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.can_post_in_channel(varchar)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.can_post_as_channel_member(varchar) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.can_read_message_agent_provenance(uuid) TO anon, authenticated, service_role;

-- Table privileges for authenticated + service_role.
-- Newer Supabase local stacks no longer auto-GRANT ALL on public tables to
-- authenticated/service_role. RLS policies alone are not enough: SECURITY
-- INVOKER RPCs (fetch_message_window, get_channel_aggregate_data, …) and
-- PostgREST need GRANT-layer access or they 42501. Anon SELECT whitelist
-- lives in 29-lint-hardening.sql §3; admin-table revokes stay in §4.
GRANT SELECT ON public.workspaces TO authenticated;
GRANT SELECT ON public.workspace_members TO authenticated;
GRANT SELECT ON public.channels TO authenticated;
GRANT SELECT, INSERT ON public.channel_members TO authenticated;
GRANT SELECT ON public.messages TO authenticated;
-- Some images add a default table-wide grant, so each REVOKE below clears it.
-- A table revoke also clears column grants, so it runs before them.
-- A client never chooses a channel id, type or counter (#402).
REVOKE INSERT ON public.channels FROM authenticated;
GRANT INSERT (workspace_id, heading_id, created_by, name, slug) ON public.channels TO authenticated;
REVOKE INSERT, UPDATE ON public.messages FROM authenticated;
GRANT INSERT (id, channel_id, user_id, content, html, medias, type, metadata, reply_to_message_id)
  ON public.messages TO authenticated;
GRANT UPDATE (content, html, medias, type, deleted_at) ON public.messages TO authenticated;
GRANT SELECT ON public.pinned_messages TO authenticated;
GRANT SELECT ON public.channel_message_counts TO authenticated;
GRANT SELECT ON public.notifications TO authenticated;
REVOKE UPDATE ON public.notifications FROM authenticated;
GRANT UPDATE (readed_at) ON public.notifications TO authenticated;
GRANT SELECT ON public.message_bookmarks TO authenticated;
GRANT SELECT ON public.message_agent_provenance TO authenticated;
-- SECURITY DEFINER RPCs are the only writers (join_workspace, the bookmark RPCs).
REVOKE INSERT, UPDATE ON public.workspaces FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.message_bookmarks FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.message_agent_provenance FROM authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;


-- =====================================================================
-- 2. RLS + policies per table
-- =====================================================================

-- 2a. users — readable by every authenticated user (mention picker, sender
--     info, avatars). Column-level GRANT excludes `email`, `status` and
--     `online_at` from both anon (29-lint-hardening.sql §3) and authenticated
--     (below), so the row policy stays `USING (true)`. Definer code reads them (#434).

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS users_select       ON public.users;
DROP POLICY IF EXISTS users_self_update  ON public.users;

CREATE POLICY users_select ON public.users
  FOR SELECT TO authenticated
  USING (true);

-- An erased account keeps a live token for up to an hour, so USING also refuses
-- a row with `deleted_at` set (#579). update_profile is INVOKER, so this covers it.
CREATE POLICY users_self_update ON public.users
  FOR UPDATE TO authenticated
  USING      (id = (select auth.uid()) and deleted_at is null)
  WITH CHECK (id = (select auth.uid()));

-- Mirror the anon column whitelist for authenticated. `email`, `status` and
-- `online_at` are excluded; DEFINER RPCs bypass column grants.
REVOKE SELECT ON public.users FROM authenticated;
GRANT SELECT (
    id, username, full_name, display_name, avatar_url, avatar_updated_at,
    profile_data, created_at, updated_at, deleted_at
) ON public.users TO authenticated;

-- UPDATE allows only the user-editable profile columns, plus `status` for the heartbeat.
-- `status` is write-only: SELECT does not grant it (#434). `online_at` stays out, because a trigger
-- sets it from `status` and a direct write could skew the push-suppression online window.
-- DEFINER RPCs bypass column grants.
REVOKE UPDATE ON public.users FROM authenticated;
GRANT UPDATE (
    username, full_name, avatar_url, avatar_updated_at, profile_data, status
) ON public.users TO authenticated;


-- 2b. workspaces — visible to active members. No client writes: join_workspace
--     (SECURITY DEFINER) is the only writer, so there is no INSERT policy.

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workspaces_member_select  ON public.workspaces;
DROP POLICY IF EXISTS workspaces_creator_insert ON public.workspaces;

CREATE POLICY workspaces_member_select ON public.workspaces
  FOR SELECT TO authenticated
  USING (internal.is_workspace_member(id));


-- 2c. workspace_members — own row only so co-members cannot read another user's
--     content_email_muted_at or last_connection_closed_at (#856).

ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workspace_members_select ON public.workspace_members;

CREATE POLICY workspace_members_select ON public.workspace_members
  FOR SELECT TO authenticated
  USING (member_id = (select auth.uid()));


-- 2d. channels — PUBLIC bypass + member visibility.
--     INSERT: only as creator and only into a workspace I'm a member of. The column
--     grant above leaves out id, so a new row takes the default id and is keyed by
--     (workspace_id, heading_id).
--     UPDATE: none from the client. SECURITY DEFINER triggers keep the
--     counters, previews and activity time current.

ALTER TABLE public.channels ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS channels_visible_select  ON public.channels;
DROP POLICY IF EXISTS channels_member_insert   ON public.channels;
DROP POLICY IF EXISTS channels_member_update   ON public.channels;

CREATE POLICY channels_visible_select ON public.channels
  FOR SELECT TO authenticated
  USING (
    (type = 'PUBLIC' AND internal.can_open_document(workspace_id, (select auth.uid())))
    OR internal.is_channel_member(id)
  );

CREATE POLICY channels_member_insert ON public.channels
  FOR INSERT TO authenticated
  WITH CHECK (
    created_by = (select auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.workspace_members wm
      WHERE wm.workspace_id = channels.workspace_id
        AND wm.member_id = (select auth.uid())
        AND wm.left_at IS NULL
    )
    AND internal.can_post_in_document(workspace_id, (select auth.uid()))
  );

REVOKE UPDATE ON public.channels FROM authenticated;


-- 2e. channel_members — own row always, plus the full roster to channel members.
--     Not can_read_channel: that returns true for any PUBLIC channel, which would
--     expose every peer's notif_state / mute / read cursors to authed non-members.
--     Members read the roster (is_channel_member); non-members read only their own
--     row. FE: insert own row (joinChannel), update only notification + read cursor
--     columns (column GRANT below).

ALTER TABLE public.channel_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS channel_members_select ON public.channel_members;

CREATE POLICY channel_members_select ON public.channel_members
  FOR SELECT TO authenticated
  USING (member_id = (select auth.uid()) OR internal.is_channel_member(channel_id));

-- FE joinChannel uses PostgREST upsert; invoker must insert/update own row only.
-- A signed-in workspace member seeds their own row in a live PUBLIC channel;
-- can_read_channel is the wrong gate here — the row it looks for does not exist yet.

DROP POLICY IF EXISTS channel_members_join_insert ON public.channel_members;
CREATE POLICY channel_members_join_insert ON public.channel_members
  FOR INSERT TO authenticated
  WITH CHECK (
    member_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = channel_id
        AND c.deleted_at IS NULL
        AND c.type = 'PUBLIC'
        AND internal.is_workspace_member(c.workspace_id)
    )
  );

DROP POLICY IF EXISTS channel_members_self_update ON public.channel_members;
CREATE POLICY channel_members_self_update ON public.channel_members
  FOR UPDATE TO authenticated
  USING (member_id = (select auth.uid()))
  WITH CHECK (member_id = (select auth.uid()));

REVOKE UPDATE ON public.channel_members FROM authenticated;
GRANT UPDATE (
  last_read_message_id,
  last_read_update_at,
  mute_in_app_notifications,
  notif_state
) ON public.channel_members TO authenticated;


-- 2f. messages — readable iff channel is readable; writes require can_post_in_channel.
--     INSERT allows only NULL metadata or a JSON object with at most `comment` (#831).
--     UPDATE excludes `metadata` at the column grant (#400), so authors can edit pinned
--     or `via_agent` rows. Notice rows (`type = 'notification'`) are server-only.

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS messages_visible_select ON public.messages;
DROP POLICY IF EXISTS messages_self_insert    ON public.messages;
DROP POLICY IF EXISTS messages_self_update    ON public.messages;

CREATE POLICY messages_visible_select ON public.messages
  FOR SELECT TO authenticated
  USING (internal.can_read_channel(channel_id));

CREATE POLICY messages_self_insert ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND internal.can_post_in_channel(channel_id)
    AND type IS DISTINCT FROM 'notification'
    AND (
      metadata IS NULL
      OR (
        jsonb_typeof(metadata) = 'object'
        AND (metadata - 'comment') = '{}'::jsonb
      )
    )
  );

CREATE POLICY messages_self_update ON public.messages
  FOR UPDATE TO authenticated
  USING (
    user_id = (select auth.uid())
    AND type IS DISTINCT FROM 'notification'
    AND internal.can_post_in_channel(channel_id)
  )
  WITH CHECK (
    user_id = (select auth.uid())
    AND type IS DISTINCT FROM 'notification'
    AND internal.can_post_in_channel(channel_id)
  );


-- 2g. pinned_messages — readable iff channel is readable.
--     Writes via update_message_on_pin trigger (definer bypass).

ALTER TABLE public.pinned_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pinned_messages_select ON public.pinned_messages;

CREATE POLICY pinned_messages_select ON public.pinned_messages
  FOR SELECT TO authenticated
  USING (internal.can_read_channel(channel_id));


-- 2h. channel_message_counts — readable iff channel is readable.
--     Writes via the counter worker (definer bypass).

ALTER TABLE public.channel_message_counts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS channel_message_counts_select ON public.channel_message_counts;

CREATE POLICY channel_message_counts_select ON public.channel_message_counts
  FOR SELECT TO authenticated
  USING (internal.can_read_channel(channel_id));


-- 2i. notifications — only your own.
--     INSERT via the notification creators (triggers, definer bypass).

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notifications_self_select  ON public.notifications;
DROP POLICY IF EXISTS notifications_self_update  ON public.notifications;

CREATE POLICY notifications_self_select ON public.notifications
  FOR SELECT TO authenticated
  USING (
    receiver_user_id = (select auth.uid())
    AND (channel_id IS NULL OR internal.can_read_channel(channel_id))
  );

CREATE POLICY notifications_self_update ON public.notifications
  FOR UPDATE TO authenticated
  USING (
    receiver_user_id = (select auth.uid())
    AND (channel_id IS NULL OR internal.can_read_channel(channel_id))
    AND EXISTS (
      SELECT 1
        FROM public.users u
       WHERE u.id = (select auth.uid())
         AND u.deleted_at IS NULL
    )
  )
  WITH CHECK (
    receiver_user_id = (select auth.uid())
    AND (channel_id IS NULL OR internal.can_read_channel(channel_id))
    AND EXISTS (
      SELECT 1
        FROM public.users u
       WHERE u.id = (select auth.uid())
         AND u.deleted_at IS NULL
    )
  );


-- 2j. document_views (parent + month-partitions) — analytics only.
--     enqueue_document_view (definer) and analytics RPCs (service_role) bypass RLS.
--     No policy → default deny. 09-document-views.sql enables RLS and revokes the
--     browser roles on each partition it creates (the seed DO block and the cron function).

ALTER TABLE public.document_views ENABLE ROW LEVEL SECURITY;


-- 2k. message_agent_provenance — non-Realtime brand provenance for MCP messages (#899).
--     Writes are service_role-only. Reads go through the message-scoped zero-oracle
--     helper internal.can_read_message_agent_provenance(message_id) so callers never
--     receive a masked brand or probe another user's mask_ai_app_name preference.

ALTER TABLE public.message_agent_provenance ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS message_agent_provenance_select ON public.message_agent_provenance;

CREATE POLICY message_agent_provenance_select ON public.message_agent_provenance
  FOR SELECT TO authenticated
  USING (internal.can_read_message_agent_provenance(message_id));


-- =====================================================================
-- 3. Anonymous read access to PUBLIC channels
-- =====================================================================
-- Product: anonymous visitors can READ chat in PUBLIC channels (lurking).
-- Writes (send, react, bookmark, mark-as-read) require login; the FE
-- gates those actions behind authentication, and the existing INSERT/
-- UPDATE policies (TO authenticated only) keep the DB layer correct
-- even if the FE skips its gate.
--
-- For unread display: anon has no channel_members row, so the FE shows
-- channel_message_counts.message_count as the "messages so far" total
-- (see usePadSession.ts, fetchChannels).
--
-- A Private document is closed to anon: every policy below passes a null user
-- to internal.can_open_document (#396).
--
-- Each policy is a separate `<table>_public_anon_select` rule scoped to
-- TO anon — authenticated paths above remain unchanged. This deliberately
-- re-introduces `pg_graphql_anon_table_exposed` lints on these tables;
-- that's product intent now, not an oversight.

DROP POLICY IF EXISTS channels_public_anon_select       ON public.channels;
CREATE POLICY channels_public_anon_select ON public.channels
  FOR SELECT TO anon
  USING (
    type = 'PUBLIC'
    AND deleted_at IS NULL
    AND internal.can_open_document(workspace_id, null::uuid)
  );

DROP POLICY IF EXISTS messages_public_anon_select       ON public.messages;
CREATE POLICY messages_public_anon_select ON public.messages
  FOR SELECT TO anon
  USING (
    deleted_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = messages.channel_id
        AND c.type = 'PUBLIC'
        AND c.deleted_at IS NULL
        AND internal.can_open_document(c.workspace_id, null::uuid)
    )
  );

DROP POLICY IF EXISTS counts_public_anon_select         ON public.channel_message_counts;
CREATE POLICY counts_public_anon_select ON public.channel_message_counts
  FOR SELECT TO anon
  USING (
    EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = channel_message_counts.channel_id
        AND c.type = 'PUBLIC'
        AND c.deleted_at IS NULL
        AND internal.can_open_document(c.workspace_id, null::uuid)
    )
  );

DROP POLICY IF EXISTS pinned_public_anon_select         ON public.pinned_messages;
CREATE POLICY pinned_public_anon_select ON public.pinned_messages
  FOR SELECT TO anon
  USING (
    EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = pinned_messages.channel_id
        AND c.type = 'PUBLIC'
        AND c.deleted_at IS NULL
        AND internal.can_open_document(c.workspace_id, null::uuid)
    )
  );

DROP POLICY IF EXISTS users_public_anon_select          ON public.users;
CREATE POLICY users_public_anon_select ON public.users
  FOR SELECT TO anon
  USING (true);

DROP POLICY IF EXISTS workspaces_public_anon_select     ON public.workspaces;
CREATE POLICY workspaces_public_anon_select ON public.workspaces
  FOR SELECT TO anon
  USING (
    deleted_at IS NULL
    AND internal.can_open_document(workspaces.id, null::uuid)
    AND EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.workspace_id = workspaces.id
        AND c.type = 'PUBLIC'
        AND c.deleted_at IS NULL
    )
  );

DROP POLICY IF EXISTS message_agent_provenance_public_anon_select ON public.message_agent_provenance;
CREATE POLICY message_agent_provenance_public_anon_select ON public.message_agent_provenance
  FOR SELECT TO anon
  USING (internal.can_read_message_agent_provenance(message_id));


-- ============================================================
-- Hardening: pin search_path = public on functions defined above
-- (idempotent — safe to re-run)
-- ============================================================
ALTER FUNCTION internal.is_workspace_member(p_workspace_id character varying) SET search_path = public;
ALTER FUNCTION internal.is_channel_member(p_channel_id character varying) SET search_path = public;
ALTER FUNCTION internal.can_read_channel(p_channel_id character varying) SET search_path = public;
ALTER FUNCTION internal.can_open_document(p_document_id character varying, p_user_id uuid) SET search_path = public;
ALTER FUNCTION internal.can_post_in_document(p_document_id character varying, p_user_id uuid) SET search_path = public;
ALTER FUNCTION internal.can_post_in_channel(p_channel_id character varying) SET search_path = public;
ALTER FUNCTION internal.can_post_as_channel_member(p_channel_id character varying) SET search_path = public;
ALTER FUNCTION internal.can_read_message_agent_provenance(p_message_id uuid) SET search_path = public;

-- ============================================================
-- v2 chatroom RPC grants (paired with migrations 20260513140500..20260513141500).
-- Mirrored here so privilege review reads in one place.
-- ============================================================
grant execute on function public.fetch_message_window(varchar, text, text, int, int)
  to authenticated, anon;
grant execute on function public.fetch_messages_since(varchar, bigint, int)
  to authenticated, anon;
grant execute on function public.advance_read_cursor(varchar, bigint) to authenticated;
revoke execute on function public.advance_read_cursor(varchar, bigint) from anon, public;
grant execute on function public.add_reaction(uuid, text) to authenticated;
revoke execute on function public.add_reaction(uuid, text) from anon, public;
grant execute on function public.remove_reaction(uuid, text) to authenticated;
revoke execute on function public.remove_reaction(uuid, text) from anon, public;


-- ============================================================================
-- File: 16-cron-jobs.sql
-- ============================================================================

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


-- ============================================================================
-- File: 17-realtime-replica.sql
-- ============================================================================

-- -----------------------------------------------------------------------------
-- Database Extensions and Supabase Realtime Configuration
-- -----------------------------------------------------------------------------
-- Description: Configures the Supabase Realtime publication for selected tables.
-- This enables real-time data synchronization for collaborative features.
-- -----------------------------------------------------------------------------

-- First drop the existing publication if it exists
drop publication if exists supabase_realtime;

-- Create a new publication named 'supabase_realtime'.
-- 31-connected-app-token-gate.sql gates each table listed here. Adding a table
-- later needs that gate block in the same migration.
-- `users` is not published: its rows carry status and online_at (#434).
create publication supabase_realtime for table
  public.channels,              -- Track changes in the 'channels' table
  public.messages,              -- Track changes in the 'messages' table
  public.channel_members,       -- Track changes in the 'channel_members' table
  public.channel_message_counts -- Track changes in the 'channel_message_counts' table
  -- NOTE: notifications uses broadcast trigger (07-3-notification-broadcast.sql)
  -- This is more efficient: O(1) routing vs O(n) filtering
    with (publish = 'insert, update, delete'); -- Publish insert, update, and delete events


-- ============================================================================
-- File: 22-user-retention.sql
-- ============================================================================

-- =============================================================================
-- Admin Analytics & Platform Stats (Service-Role RPCs)
-- =============================================================================
-- Single-pass SQL RPCs for the admin dashboard.
-- Broken online_at period-over-period deltas and unused message/heatmap RPCs
-- are dropped explicitly below.
-- =============================================================================

drop function if exists public.get_retention_metrics();
drop function if exists public.get_dau_trend(integer);
drop function if exists public.get_activity_by_hour(integer);
drop function if exists public.get_top_active_documents(integer, integer);
drop function if exists public.get_message_type_distribution(integer);
drop function if exists public.get_communication_stats(integer);
drop function if exists public.get_notification_reach();

-- -----------------------------------------------------------------------------
-- 1. User Lifecycle Segments (contiguous 0-7d, 7-30d, >30d buckets summing to 100%)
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

comment on function public.get_user_lifecycle_segments() is
'Returns non-deleted user counts across contiguous lifecycle segments: New (<7d), Active (<7d online), At Risk (7-30d), Churned (>30d).';

-- -----------------------------------------------------------------------------
-- 2. Signups Per Day (non-deleted accounts only)
-- -----------------------------------------------------------------------------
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

comment on function public.get_signups_per_day(integer) is
'Returns non-deleted new-account counts per UTC day for the requested window.';

-- -----------------------------------------------------------------------------
-- 3. Direct Active Users Summary (event-backed counts from existing tables)
-- -----------------------------------------------------------------------------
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

comment on function public.get_active_users_summary() is
'Returns direct 7-day and 30-day distinct active chatters, authenticated readers, and recently seen accounts.';

-- -----------------------------------------------------------------------------
-- 4. Single-pass Platform Stats (replaces 13 parallel count:exact HEAD calls)
-- -----------------------------------------------------------------------------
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

comment on function public.get_admin_platform_stats() is
'Single-pass UTC platform counts across users, PUBLIC channels, messages, and notifications.';

-- -----------------------------------------------------------------------------
-- 5. Single-pass Notification Category Stats (all 10 notification_category values)
-- -----------------------------------------------------------------------------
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

comment on function public.get_admin_notification_stats() is
'Single-pass notification totals, read rate, and counts for every notification_category enum value.';

-- -----------------------------------------------------------------------------
-- 6. Paginated Admin User Directory (filters role/status/delivery/search in SQL)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 7. Document Chat Deletion Impact (single SQL RPC filtering deleted_at IS NULL)
-- -----------------------------------------------------------------------------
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

comment on function public.get_document_chat_deletion_impact(varchar) is
'Returns live channel, message, member, and chat media counts for one document workspace.';

-- -----------------------------------------------------------------------------
-- Grants (service_role only)
-- -----------------------------------------------------------------------------
revoke all on function public.get_user_lifecycle_segments() from public, anon, authenticated;
grant execute on function public.get_user_lifecycle_segments() to service_role;

revoke all on function public.get_signups_per_day(integer) from public, anon, authenticated;
grant execute on function public.get_signups_per_day(integer) to service_role;

revoke all on function public.get_active_users_summary() from public, anon, authenticated;
grant execute on function public.get_active_users_summary() to service_role;

revoke all on function public.get_admin_platform_stats() from public, anon, authenticated;
grant execute on function public.get_admin_platform_stats() to service_role;

revoke all on function public.get_admin_notification_stats() from public, anon, authenticated;
grant execute on function public.get_admin_notification_stats() to service_role;

revoke all on function public.list_admin_users(text, text, text, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_admin_users(text, text, text, text, text, text, integer, integer) to service_role;

revoke all on function public.get_document_chat_deletion_impact(varchar) from public, anon, authenticated;
grant execute on function public.get_document_chat_deletion_impact(varchar) to service_role;


-- ============================================================================
-- File: 27-failed-notifications-audit.sql
-- ============================================================================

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


-- ============================================================================
-- File: 28-ghost-accounts-audit.sql
-- ============================================================================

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


-- ============================================================================
-- File: 29-lint-hardening.sql
-- ============================================================================

-- =====================================================================
-- 29 — Lint hardening sweep
-- =====================================================================
-- Loaded last by the script bootstrap so it runs after every function
-- and table is defined. Closes WARN-level Supabase linter findings:
--   • function_search_path_mutable                      (~63 fns)
--   • public_bucket_allows_listing                      (3 buckets)
--   • pg_graphql_anon_table_exposed                     (21 tables)
--   • pg_graphql_authenticated_table_exposed (admin)    (10 tables)
--   • anon_security_definer_function_executable         (31 fns)
--   • authenticated_security_definer_function_executable (selective)
--
-- Strategy: revoke broadly (DO-block sweeps), grant back the small
-- whitelist explicitly. Idempotent — every statement uses IF EXISTS /
-- ALTER / programmatic discovery so re-running is safe.
-- =====================================================================

BEGIN;

-- =====================================================================
-- 1. search_path sweep — pin SET search_path = public on every function
--    in public/internal that doesn't already have it set.
-- =====================================================================
-- Programmatic so future-added fns are caught on re-run. Skips
-- aggregates/window/procedures (only `prokind = 'f'`).

DO $$
DECLARE
    fn record;
BEGIN
    FOR fn IN
        SELECT n.nspname, p.proname,
               pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('public', 'internal')
          AND p.prokind = 'f'
          -- Only functions whose owner is the role running this migration.
          -- Local Supabase exposes some helpers as `supabase_admin`-owned;
          -- those need to be re-grant-tightened by `supabase_admin` (or
          -- left alone). Skip silently here so the migration is portable.
          AND p.proowner = current_user::regrole
          AND NOT EXISTS (
              SELECT 1
              FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS cfg
              WHERE cfg LIKE 'search_path=%'
          )
    LOOP
        EXECUTE format(
            'ALTER FUNCTION %I.%I(%s) SET search_path = public',
            fn.nspname, fn.proname, fn.args
        );
    END LOOP;
END
$$;


-- =====================================================================
-- 2. (Removed) public-bucket SELECT policies are kept, but scoped.
-- =====================================================================
-- Previous revisions dropped the three SELECT policies on the premise
-- that public buckets serve files via direct URL and the SELECT only
-- enables bucket-listing. That missed Supabase Storage's upload path,
-- which runs INSERT then a readback — without SELECT the readback
-- fails and storage emits a misleading 42501 "new row violates RLS".
-- 12-buckets.sql now scopes SELECT to the caller's own folder /
-- owner_id so the upload readback succeeds without exposing the
-- bucket inventory.


-- =====================================================================
-- 3. Tighten anon table access (GraphQL schema discovery)
-- =====================================================================
-- Default-deny anon across public; then re-grant SELECT for the small
-- set of tables that anon legitimately reads (PUBLIC channel lurking).
-- Read access is filtered row-by-row by the `<table>_public_anon_select`
-- policies in 13-RLS.sql §3 so anon only sees PUBLIC-channel rows.

-- REVOKE ALL also drops TRUNCATE, REFERENCES and TRIGGER, and column grants.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

-- Re-grant SELECT for the chat read path. Row-level filtering happens
-- through the anon policies; this just lifts the GRANT-layer block.
GRANT SELECT ON public.channels                 TO anon;
GRANT SELECT ON public.messages                 TO anon;
GRANT SELECT ON public.message_agent_provenance TO anon;
GRANT SELECT ON public.channel_message_counts   TO anon;
GRANT SELECT ON public.pinned_messages          TO anon;
GRANT SELECT ON public.workspaces               TO anon;

-- users: column-level only — `email`, `status` and `online_at` stay hidden from anon (#434).
GRANT SELECT (
    id, username, full_name, display_name, avatar_url, avatar_updated_at,
    profile_data, created_at, updated_at, deleted_at
) ON public.users TO anon;

-- channel_members + message_bookmarks: the read RPCs join these to
-- compose user-specific fields (last_read, is_bookmarked). Anon needs
-- GRANT-layer access so the JOIN doesn't 42501; RLS already yields zero
-- rows for anon (no anon-targeted policy), so user-scoped fields come
-- back NULL — the intended semantics for guest readers.
GRANT SELECT ON public.channel_members  TO anon;
GRANT SELECT ON public.message_bookmarks TO anon;


-- =====================================================================
-- 4. Tighten authenticated table access for admin/internal-only tables
-- =====================================================================
-- Tables whose only authenticated access path is via SECURITY DEFINER
-- RPCs (definer bypass). Direct PostgREST/GraphQL access is removed.

REVOKE ALL ON public.admin_users            FROM authenticated;
REVOKE ALL ON public.email_queue            FROM authenticated;
REVOKE ALL ON public.email_bounces          FROM authenticated;
REVOKE ALL ON public.push_subscriptions     FROM authenticated;
REVOKE ALL ON public.document_view_stats    FROM authenticated;
REVOKE ALL ON public.document_views         FROM authenticated;
REVOKE ALL ON public.document_views_daily   FROM authenticated;

-- Partition tables (document_views_YYYY_MM) are created dynamically by
-- 09-document-views.sql for current + next 3 months, so the exact set
-- depends on when the script runs. Discover them at runtime, turn RLS on
-- and revoke every browser role, as the 2026-09-28 prod fix did (#314).
DO $$
DECLARE
    rec record;
BEGIN
    FOR rec IN
        SELECT n.nspname, c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname ~ '^document_views_[0-9]{4}_[0-9]{2}$'
    LOOP
        EXECUTE format(
            'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
            rec.nspname, rec.relname
        );
        EXECUTE format(
            'REVOKE ALL ON %I.%I FROM public, anon, authenticated',
            rec.nspname, rec.relname
        );
    END LOOP;
END
$$;


-- =====================================================================
-- 5. Mass revoke EXECUTE FROM anon, authenticated on all public-schema
--    SECURITY DEFINER functions. Re-grant the small user-facing whitelist
--    in §6 below.
-- =====================================================================

DO $$
DECLARE
    fn record;
BEGIN
    FOR fn IN
        SELECT n.nspname, p.proname,
               pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prokind = 'f'
          AND p.prosecdef = true
          -- Only functions we own; supabase_admin-owned ones (email pgmq
          -- helpers on local) need to be revoked by their owner. Sprint 3a
          -- already covered them where ownable.
          AND p.proowner = current_user::regrole
    LOOP
        EXECUTE format(
            'REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM public, anon, authenticated',
            fn.nspname, fn.proname, fn.args
        );
    END LOOP;
END
$$;


-- =====================================================================
-- 6. GRANT EXECUTE TO authenticated — user-facing chat RPC whitelist
-- =====================================================================
-- Each entry corresponds to a file under packages/webapp/src/api/rpc/
-- (or a direct policy-primitive). Functions not in this list are
-- service_role-only (admin / worker / cron / trigger).
--
-- `_safe_grant_authenticated` wraps the GRANT in EXISTS check so a
-- function that doesn't exist locally (e.g. work-in-progress) doesn't
-- abort the migration. Keeps the apply portable across local/staging/prod.

DO $$
DECLARE
    fn record;
    fn_name text;
    user_facing_names text[] := ARRAY[
        -- Channel/feed reads
        'get_channel_aggregate_data',
        'get_channel_members_by_last_read_update',
        -- Chat writes (each gates on auth.uid + channel access internally)
        'advance_read_cursor', 'add_reaction', 'remove_reaction', 'moderator_hide_message',
        -- Bookmarks
        'toggle_message_bookmark', 'archive_bookmark', 'mark_bookmark_as_read',
        'get_bookmark_stats', 'get_user_bookmarks',
        -- Notifications
        'notifications_summary', 'get_unread_notif_count',
        'get_unread_notif_counts', 'get_unread_counts_by_workspace',
        'get_unread_notifications_paginated', 'get_channel_notif_state',
        'get_workspace_notifications', 'mark_workspace_notifications_as_read',
        'update_notification_preferences',
        'get_notification_preferences', 'reenable_email_notifications',
        -- Mentions
        'fetch_mentioned_users',
        -- Workspace / presence
        'join_workspace',
        -- Owned-documents member roster (Settings > Documents). Both are
        -- SECURITY DEFINER and member-gate internally, so §5 above sweeps
        -- away the grant their own script makes and only this list restores it.
        'get_document_member_previews', 'get_document_members',
        -- Document content-change follow (issue #203). Both are SECURITY
        -- DEFINER and gate on auth.uid() inside, so §5 above sweeps the grant
        -- their own script makes and only this list restores it. The fan-out
        -- RPC stays out: it is service_role-only.
        'set_document_follow', 'get_document_follow_state',
        -- Push subscriptions (per-user)
        'register_push_subscription', 'unregister_push_subscription',
        -- Admin-dashboard browser RPCs — bodies self-gate on is_admin;
        -- remote already grants these (20260213163344 + parity migration)
        'admin_get_failed_push_subs', 'admin_get_recent_push_activity',
        -- Policy primitive — used inside admin_users RLS, must remain
        -- callable in policy expressions for authenticated callers
        'is_admin'
    ];
BEGIN
    FOREACH fn_name IN ARRAY user_facing_names
    LOOP
        FOR fn IN
            SELECT p.oid, n.nspname, p.proname,
                   pg_get_function_identity_arguments(p.oid) AS args
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname = fn_name
        LOOP
            EXECUTE format(
                'GRANT EXECUTE ON FUNCTION %I.%I(%s) TO authenticated',
                fn.nspname, fn.proname, fn.args
            );
        END LOOP;
    END LOOP;
END
$$;


-- =====================================================================
-- 7. GRANT EXECUTE TO anon — analytics read whitelist
-- =====================================================================
-- `get_channel_aggregate_data` gates internally on
-- `type = 'PUBLIC' OR is_channel_member(...)`, so the anon caller can
-- only fetch PUBLIC-channel rows. Document-view tracking is NOT granted
-- here: enqueue_document_view / update_view_duration run server-side via
-- service_role (09-document-views), never from the browser.

DO $$
DECLARE
    fn record;
BEGIN
    FOR fn IN
        SELECT n.nspname, p.proname,
               pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('get_channel_aggregate_data')
    LOOP
        EXECUTE format(
            'GRANT EXECUTE ON FUNCTION %I.%I(%s) TO anon',
            fn.nspname, fn.proname, fn.args
        );
    END LOOP;
END
$$;


-- =====================================================================
-- 8. supabase_admin-owned cleanup
-- =====================================================================
-- A handful of email/push pgmq helpers are created under the
-- `supabase_admin` role on local Docker (Supabase-internal pattern).
-- The owner-only ACL of REVOKE means our `postgres` migration role
-- cannot strip them locally. On real Supabase projects, the migration
-- role can revoke these. Wrapped in EXCEPTION so a local apply is a
-- no-op while a remote apply succeeds.

DO $$
DECLARE
    revoke_sql text;
    revoke_sqls text[] := ARRAY[
        'REVOKE EXECUTE ON FUNCTION public.ack_email_message(bigint) FROM public, anon, authenticated',
        'REVOKE EXECUTE ON FUNCTION public.compile_digest_emails() FROM public, anon, authenticated',
        'REVOKE EXECUTE ON FUNCTION public.consume_email_queue(integer, integer) FROM public, anon, authenticated',
        'REVOKE EXECUTE ON FUNCTION public.consume_push_queue(integer, integer) FROM public, anon, authenticated',
        'REVOKE EXECUTE ON FUNCTION public.enqueue_push_notification() FROM public, anon, authenticated',
        'REVOKE EXECUTE ON FUNCTION public.record_email_bounce(text, text, text, text) FROM public, anon, authenticated',
        'REVOKE SELECT, INSERT, UPDATE, DELETE ON public.email_bounces FROM anon, authenticated'
    ];
BEGIN
    FOREACH revoke_sql IN ARRAY revoke_sqls
    LOOP
        BEGIN
            EXECUTE revoke_sql;
        EXCEPTION
            WHEN insufficient_privilege THEN
                RAISE NOTICE 'Skipped (local supabase_admin ownership): %', revoke_sql;
            WHEN undefined_function OR undefined_table THEN
                RAISE NOTICE 'Skipped (object not present): %', revoke_sql;
        END;
    END LOOP;
END
$$;


-- =============================================================================
-- 9. Default privileges for role postgres: new objects start closed (#316)
-- Prod gives anon and authenticated EXECUTE on every new function, and ALL on every new table.
-- The built-in PUBLIC EXECUTE is global, so only the last statement removes it.
-- authenticated keeps sequence USAGE: messages.seq uses nextval().
-- Never name supabase_admin: postgres cannot change its defaults.
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on tables from anon;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon;
alter default privileges for role postgres
  revoke execute on functions from public;
-- #570: pgmq and storage close both roles. Storage objects belong to supabase_storage_admin.
alter default privileges for role postgres in schema pgmq
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema pgmq
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema pgmq
  revoke execute on functions from anon, authenticated;
alter default privileges for role postgres in schema storage
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema storage
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema storage
  revoke execute on functions from anon, authenticated;


COMMIT;


-- =====================================================================
-- Post-apply verification
-- =====================================================================
-- Re-run the underlying linter SQL to confirm the four categories are clean:
--
-- (a) Mutable search_path (expect 0)
--   SELECT n.nspname || '.' || p.proname AS fn
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname IN ('public','internal')
--     AND p.prokind = 'f'
--     AND NOT EXISTS (
--       SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) cfg
--       WHERE cfg LIKE 'search_path=%'
--     );
--
-- (b) Public-bucket listing policies (expect 0)
--   SELECT polname FROM pg_policy
--   WHERE polrelid = 'storage.objects'::regclass
--     AND polname IN (
--       'Channel Avatar is publicly accessible',
--       'Media files are publicly accessible',
--       'User Avatar is publicly accessible'
--     );
--
-- (c) anon table and column rights: run scripts/check-grants.sql (expect no anon_* rows).
--   Its read allowlist must equal §3; check-grant-allowlists.ts enforces that.
--
-- (d) anon EXECUTE on SECURITY DEFINER fns (expect 0)
--   SELECT p.proname FROM pg_proc p
--   JOIN pg_namespace n ON n.oid=p.pronamespace
--   WHERE n.nspname='public' AND p.prosecdef = true
--     AND has_function_privilege('anon', p.oid, 'EXECUTE');
--
-- (e) §9 default privileges: run scripts/check-grants.sql (expect no default_acl_* rows).


-- ============================================================================
-- File: 31-connected-app-token-gate.sql
-- ============================================================================

-- Connected apps (Supabase OAuth clients) read and write only through the MCP
-- server, which uses the service role. Their tokens carry `client_id`, so the
-- Data API, Storage and Realtime refuse those tokens here.
-- Pattern: https://supabase.com/docs/guides/auth/oauth-server/token-security

-- 1. Data API. PostgREST runs this before every table, view, RPC and GraphQL
-- request, after it sets the role and the JWT claims.
-- Security invoker on purpose: 29-lint-hardening.sql §5 revokes EXECUTE on every
-- definer function in public, and a hook anon cannot run fails every request.
create or replace function public.refuse_connected_app_request()
returns void
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if (auth.jwt() ->> 'client_id') is not null then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'connected_app',
        'message', 'Connected apps use docs.plus through its MCP server.'
      )::text,
      detail = json_build_object('status', 403, 'headers', json_build_object())::text;
  end if;
end;
$$;

comment on function public.refuse_connected_app_request() is
'PostgREST pre-request hook (pgrst.db_pre_request). Refuses tokens that carry client_id.';

revoke execute on function public.refuse_connected_app_request() from public;
grant execute on function public.refuse_connected_app_request() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.refuse_connected_app_request';
notify pgrst, 'reload config';

-- 2. Storage. The Storage API runs each request as the caller, under RLS.
drop policy if exists "Connected apps use only the MCP server" on storage.objects;
create policy "Connected apps use only the MCP server"
  on storage.objects
  as restrictive
  for all
  to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- 3. Realtime private channels: join, broadcast and presence read this table.
-- No COMMENT ON POLICY here: postgres does not own realtime.messages (42501).
drop policy if exists "Connected apps use only the MCP server" on realtime.messages;
create policy "Connected apps use only the MCP server"
  on realtime.messages
  as restrictive
  for all
  to authenticated
  using ((select auth.jwt() ->> 'client_id') is null)
  with check ((select auth.jwt() ->> 'client_id') is null);

-- 4. Realtime postgres_changes. Realtime checks each change against the table's
-- SELECT policies with the subscriber's claims, so gate every published table.
-- A table added to supabase_realtime later needs this block run again.
do $$
declare
  published record;
begin
  for published in
    select schemaname, tablename
    from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
  loop
    execute format(
      'drop policy if exists "Connected apps use only the MCP server" on %I.%I',
      published.schemaname, published.tablename
    );
    execute format(
      'create policy "Connected apps use only the MCP server" on %I.%I '
      'as restrictive for select to authenticated '
      'using ((select auth.jwt() ->> ''client_id'') is null)',
      published.schemaname, published.tablename
    );
  end loop;
end;
$$;


-- ============================================================================
-- File: 32-password-sign-in-hook.sql
-- ============================================================================

-- docs.plus does not use passwords. As the Custom Access Token hook, this refuses
-- a token for a password sign-in and passes every other event through unchanged.
-- Invoker on purpose: 29-lint-hardening.sql §5 sweeps definer functions only.
-- Docs: https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook
create or replace function public.hook_block_password_tokens(event jsonb)
returns jsonb
language sql
immutable
security invoker
set search_path = ''
as $$
  select case
    when event->>'authentication_method' = 'password' then jsonb_build_object(
      'error', jsonb_build_object('http_code', 400, 'message', 'Invalid login credentials')
    )
    else event
  end;
$$;

comment on function public.hook_block_password_tokens(jsonb) is
'Auth Custom Access Token hook. Refuses a token for a password sign-in.';

grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_block_password_tokens(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_block_password_tokens(jsonb) from authenticated, anon, public;


-- ============================================================================
-- File: 33-admin-connected-apps.sql
-- ============================================================================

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

