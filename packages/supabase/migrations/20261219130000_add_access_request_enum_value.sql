-- Issues #830 / #834, part one of two. The enum value ships alone and consumes nothing.
-- Supabase wraps each migration in one transaction, and Postgres forbids using
-- an enum value added inside the same transaction. The unread-count RPC updates
-- therefore live in the next, later-timestamped migration.
-- Paired with scripts/01-enum.sql.

alter type public.notification_category add value if not exists 'access_request';
