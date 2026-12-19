import type { Database } from '@docs.plus/supabase_back/types'
import { createServerClient, serializeCookieHeader } from '@supabase/ssr'
import { type NextApiRequest, type NextApiResponse } from 'next'

import { createSupabaseFetch } from './error-handler'
import { getSupabasePublishableKey } from './key'
import { getSupabaseUrl } from './url'

export default function createClient(req: NextApiRequest, res: NextApiResponse) {
  const supabaseFetch = createSupabaseFetch()

  const supabase = createServerClient<Database>(getSupabaseUrl(), getSupabasePublishableKey()!, {
    cookies: {
      getAll() {
        return Object.keys(req.cookies).map((name) => ({ name, value: req.cookies[name] || '' }))
      },
      setAll(cookiesToSet, headers) {
        res.setHeader(
          'Set-Cookie',
          cookiesToSet.map(({ name, value, options }) =>
            serializeCookieHeader(name, value, options)
          )
        )
        if (headers) {
          for (const [key, value] of Object.entries(headers)) {
            res.setHeader(key, value)
          }
        }
      }
    },
    global: {
      fetch: async (url, options = {}) => {
        const controller = new AbortController()
        // 10s — longer than server-props 5s; API routes can do more work.
        const timeoutId = setTimeout(() => controller.abort(), 10000)

        try {
          return await supabaseFetch(url, {
            ...options,
            signal: controller.signal
          })
        } finally {
          clearTimeout(timeoutId)
        }
      }
    }
  })

  return supabase
}
