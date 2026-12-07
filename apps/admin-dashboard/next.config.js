const { withSentryConfig } = require('@sentry/nextjs/config')

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@docs.plus/pad-url'],

  experimental: {
    optimizePackageImports: ['react-icons', 'recharts', 'date-fns']
  },

  // Sass deprecation warnings
  sassOptions: {
    silenceDeprecations: ['legacy-js-api', 'import']
  },

  // Image optimization
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co'
      }
    ]
  },

  // Turbopack workspace root (silence monorepo warning)
  turbopack: {
    root: '../../'
  },

  // Security headers (OWASP compliant)
  async headers() {
    const isDev = process.env.NODE_ENV === 'development'

    const localDevHosts = isDev
      ? ' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*'
      : ''
    const originOf = (url) => {
      try {
        return new URL(url).origin
      } catch {
        return ''
      }
    }
    const supabaseOrigin = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL)
    const configuredHosts = [
      originOf(process.env.NEXT_PUBLIC_API_URL),
      supabaseOrigin,
      supabaseOrigin.replace(/^http/, 'ws'),
      originOf(process.env.NEXT_PUBLIC_GLITCHTIP_DSN)
    ]
      .filter(Boolean)
      .map((host) => ` ${host}`)
      .join('')

    const cspDirectives = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob: https://*.supabase.co https://*.googleusercontent.com${supabaseOrigin ? ` ${supabaseOrigin}` : ''}${isDev ? ' http://localhost:* http://127.0.0.1:*' : ''}`,
      "font-src 'self' data:",
      `connect-src 'self' https://*.supabase.co wss://*.supabase.co https://accounts.google.com https://*.docs.plus${configuredHosts}${localDevHosts}`,
      `frame-src 'self' https://accounts.google.com${isDev ? ' http://localhost:*' : ''}`,
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'self'",
      "object-src 'none'"
    ]

    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          ...(isDev
            ? []
            : [
                {
                  key: 'Strict-Transport-Security',
                  value: 'max-age=31536000; includeSubDomains; preload'
                }
              ]),
          { key: 'Content-Security-Policy', value: cspDirectives.join('; ') },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()'
          },
          { key: 'X-XSS-Protection', value: '1; mode=block' }
        ]
      }
    ]
  }
}

module.exports = withSentryConfig(nextConfig, {
  silent: true,
  bundleSizeOptimizations: { excludeDebugStatements: true },
  sourcemaps: { disable: true }
})
