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
