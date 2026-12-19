/** Prefers the publishable key and falls back to the legacy anon key. */
export const getSupabasePublishableKey = (): string | undefined =>
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
