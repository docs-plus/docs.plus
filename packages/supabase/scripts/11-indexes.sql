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
