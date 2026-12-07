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
