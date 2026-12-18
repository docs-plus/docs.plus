import '@/styles/globals.scss'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AppProps } from 'next/app'
import { type DefaultToastOptions, Toaster } from 'react-hot-toast'

import AuthGuard from '@/components/auth/AuthGuard'
import { isRetryableAdminError } from '@/services/adminSession'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 15 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => failureCount < 1 && isRetryableAdminError(error)
    }
  }
})

// The toast bar is styled by unlayered goober CSS, which beats Tailwind classes,
// so theme tokens go in inline styles. The vendor shadow stays; it is black-based.
const toastOptions: DefaultToastOptions = {
  style: {
    background: 'var(--color-base-100)',
    color: 'var(--color-base-content)',
    border: '1px solid var(--color-base-300)',
    borderRadius: 'var(--radius-box)'
  },
  success: {
    iconTheme: { primary: 'var(--color-success)', secondary: 'var(--color-success-content)' }
  },
  error: {
    iconTheme: { primary: 'var(--color-error)', secondary: 'var(--color-error-content)' }
  },
  loading: {
    iconTheme: { primary: 'var(--color-base-content)', secondary: 'var(--color-base-300)' }
  }
}

export default function App({ Component, pageProps }: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthGuard>
        <Component {...pageProps} />
      </AuthGuard>
      <Toaster position="bottom-right" toastOptions={toastOptions} />
    </QueryClientProvider>
  )
}
