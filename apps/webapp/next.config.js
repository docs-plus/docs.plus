/** @type {import('next').NextConfig} */

const { withSentryConfig } = require('@sentry/nextjs/config')
const runtimeCaching = require('./config/pwa/workbox-runtime-caching')
const {
  X_SCRIPT_HOSTS,
  X_SYNDICATION_HOSTS,
  X_CONNECT_HOSTS,
  IFRAME_EMBED_HOSTS,
  GA_CONNECT_HOSTS,
  GIPHY_CONNECT_HOSTS,
  GLITCHTIP_CONNECT_HOSTS
} = require('./config/security/third-party-hosts')
const isProduction = process.env.NODE_ENV === 'production'
const isE2E = process.env.NEXT_PUBLIC_E2E === 'true'
const isCoverageInstrumentation =
  process.env.COVERAGE === 'true' || process.env.CYPRESS_COVERAGE === 'true'
const path = require('path')
const { createSecureHeaders } = require('next-secure-headers')
// workbox 6 stops at the first function in `exclude`, so next-pwa's own one never runs.
// Its two production rules are copied here from next-pwa 5.6.0 (index.js, buildExcludes).
if (require('next-pwa/package.json').version !== '5.6.0') {
  throw new Error('next-pwa changed: re-check nextPwaProdExcludes against its buildExcludes')
}
const nextPwaProdExcludes = ({ asset }) =>
  asset.name.startsWith('server/') ||
  /^(build-manifest|react-loadable-manifest)\.json$/.test(asset.name)
// pele is a lazy chunk. Precaching it would cost every first visit the diagram engine.
const excludesPeleChunks = ({ asset, compilation }) =>
  [...compilation.chunks].some(
    (chunk) =>
      chunk.files.has(asset.name) &&
      compilation.chunkGraph
        .getChunkModules(chunk)
        .some((m) => /[\\/]node_modules[\\/]pele[\\/]/.test(m.nameForCondition?.() ?? ''))
  )
const withPWA = require('next-pwa')({
  dest: 'public',
  // Fixture suites need a stable page; worker activation otherwise reloads mid-test.
  disable: !isProduction || isE2E,
  // useServiceWorker registers /sw.js with ?supabaseOrigin=... for push avatar checks.
  register: false,
  skipWaiting: false,
  // next-pwa defaults this on, and reloads the page the moment the network returns.
  // On a phone that costs the caret, the scroll spot and any unsent draft.
  reloadOnOnline: false,
  runtimeCaching,
  // Demo-document media, sample HTML, and the manifest screenshots. No page in src
  // references any of them: the screenshots are read only by the browser's own install
  // prompt, over the network. Precaching all of it costs every first visit ~8.3M.
  // The leading "!" is next-pwa's own globby syntax.
  publicExcludes: [
    '!demo-assets/**/*',
    '!external-html/**/*',
    '!icons/screenshot-*',
    '!icons/apple-splash-*',
    '!icons/og-card-*',
    '!badges/**/*'
  ],
  // Exclude files that don't exist in Next.js 15+ and source maps (next-pwa replaces Workbox's default /\.map$/).
  buildExcludes: [
    /dynamic-css-manifest\.json$/,
    /middleware-manifest\.json$/,
    /\.map$/,
    // One function only: workbox ignores any after the first.
    (args) => nextPwaProdExcludes(args) || excludesPeleChunks(args)
  ],
  // Import custom service worker for push notifications
  importScripts: ['/service-worker.js']
})

module.exports = withPWA({
  // Production build optimization - standalone output for Docker
  output: 'standalone',

  // Fix for monorepo with multiple lockfiles
  outputFileTracingRoot: path.join(__dirname, '../../'),

  // Dev mode optimizations (faster compilation, especially in Docker)
  ...(process.env.NODE_ENV === 'development' && {
    // Faster refresh
    reactStrictMode: true,
    // Reduce logging in dev
    logging: {
      fetches: {
        fullUrl: false
      }
    },
    // Optimize for Docker/macOS volume performance
    // Disable source maps in dev for faster compilation (can re-enable if needed for debugging)
    productionBrowserSourceMaps: false
  }),

  // Performance optimizations
  poweredByHeader: false,
  generateEtags: true,
  compress: true,

  // Build optimizations (swcMinify is now default in Next.js 15)
  modularizeImports: {
    '@mui/icons-material': {
      transform: '@mui/icons-material/{{member}}'
    },
    'react-icons': {
      transform: 'react-icons/{{member}}'
    }
  },

  // Experimental features for performance
  experimental: {
    optimizePackageImports: [
      '@emoji-mart/react',
      '@tiptap/react',
      'react-icons',
      '@supabase/supabase-js',
      '@supabase/ssr'
    ]
  },

  // Turbopack configuration (moved from experimental.turbo in Next.js 15)
  turbopack: {
    rules: {
      '*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js'
      }
    }
  },

  // Workspace packages that ship raw TypeScript source.
  transpilePackages: ['@docs.plus/pad-url', '@docs.plus/doc-diff', '@docs.plus/app-trust'],

  // Server external packages (moved from experimental in Next.js 15)
  serverExternalPackages: ['@tiptap/pm'],

  webpack: (config) => {
    if (isCoverageInstrumentation) {
      config.module.rules.push({
        test: /\.(js|jsx|ts|tsx)$/,
        include: [path.join(__dirname, 'src')],
        exclude: [/node_modules/, /\.d\.ts$/, /__tests__/, /\.test\./, /\.spec\./, /\.cy\./],
        use: {
          loader: 'babel-loader',
          options: {
            presets: ['next/babel'],
            plugins: [
              [
                'istanbul',
                {
                  include: ['src/**/*.{js,jsx,ts,tsx}'],
                  exclude: [
                    'cypress/**/*',
                    'src/**/*.cy.{js,jsx,ts,tsx}',
                    'src/**/*.test.{js,jsx,ts,tsx}',
                    'src/**/__tests__/**',
                    'src/**/*.d.ts'
                  ]
                }
              ]
            ]
          }
        },
        enforce: 'post'
      })
    }

    return config
  },

  sassOptions: {
    silenceDeprecations: ['legacy-js-api', 'import']
  },

  images: {
    // No remote host in production: /_next/image must not fetch arbitrary images (#641).
    remotePatterns:
      process.env.NODE_ENV === 'production'
        ? []
        : [
            { protocol: 'http', hostname: '*.localhost', port: '', pathname: '/**' },
            { protocol: 'http', hostname: '127.0.0.1', port: '', pathname: '/**' }
          ]
  },
  // The prod deploy sets NEXT_SKIP_TYPECHECK=1 on the Docker build only. The
  // `typecheck` job and Build Verification already type-check that commit.
  typescript: {
    ignoreBuildErrors: process.env.NEXT_SKIP_TYPECHECK === '1'
  },
  eslint: {
    ignoreDuringBuilds: true
  },
  compiler: {
    removeConsole: false,
    // Keep Cypress selectors in the explicitly opted-in local/CI test build.
    reactRemoveProperties: isProduction && !isE2E
  },

  // Production logging and monitoring
  logging: {
    fetches: {
      fullUrl: !isProduction
    }
  },
  /**
   * The unsubscribe page is served by the backend, which renders it with no
   * JavaScript. A mail client runs none, and this URL must stay on the app's own
   * domain: a reader will not trust an infrastructure hostname on a consent link.
   * Next proxies the rewrite, so the query string and the token ride along.
   */
  async rewrites() {
    // Next bakes this into routes-manifest.json at BUILD time, so an empty value
    // cannot be repaired at runtime. Without it `/unsubscribe` falls to the
    // catch-all, hits `reservedSlugs.ts`, and every email consent link 404s.
    // Fail the build instead of shipping that image.
    const restApi = process.env.NEXT_PUBLIC_RESTAPI_URL
    if (!restApi) {
      throw new Error(
        'NEXT_PUBLIC_RESTAPI_URL is required at build time: /unsubscribe has no route without it'
      )
    }
    return [{ source: '/unsubscribe', destination: `${restApi}/email/unsubscribe` }]
  },
  async headers() {
    // 🚀 Clean, modular CSP - only what each directive needs
    // Reduces header size by 70%+ and makes maintenance easier
    // Extract domains from environment URLs (remove paths for CSP)
    const envUrls = [
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_PROVIDER_URL,
      process.env.NEXT_PUBLIC_RESTAPI_URL
    ]
      .filter(Boolean)
      .map((url) => {
        try {
          // Extract just the origin (protocol + domain) from full URLs
          const urlObj = new URL(url)
          return urlObj.origin
        } catch {
          // If it's not a valid URL, return as-is
          return url
        }
      })

    // Always include localhost for Docker deployments
    const localUrls = [
      'localhost:*',
      'http://localhost:*',
      'ws://localhost:*',
      'wss://localhost:*',
      '127.0.0.1:*',
      'http://127.0.0.1:*',
      'ws://127.0.0.1:*',
      'host.docker.internal:*',
      'http://host.docker.internal:*',
      'ws://host.docker.internal:*',
      'wss://host.docker.internal:*'
    ]

    const devUrls = !isProduction
      ? [
          '*.localhost',
          '*.127.0.0.1',
          'http://127.0.0.1:54321', // Supabase local
          'ws://127.0.0.1:54321', // Supabase realtime WebSocket
          'ws://0.0.0.0:4001', // Hocuspocus WebSocket
          'ws://127.0.0.1:4001' // Hocuspocus WebSocket alternative
        ]
      : []

    // Host lists: config/security/third-party-hosts.js (shared with config/pwa/workbox-runtime-caching.js).

    // Each directive gets exactly what it needs - no bloat
    const cspSources = {
      script: [
        "'self'",
        "'unsafe-inline'",
        "'unsafe-eval'",
        '*.googletagmanager.com',
        '*.google-analytics.com',
        'accounts.google.com', // Google One Tap Auth
        '*.cloudflare.com',
        // Hypermultimedia X embed (widgets.js)
        ...X_SCRIPT_HOSTS,
        ...localUrls,
        ...envUrls,
        ...devUrls
      ],
      // Pele's SVG carries `style` attributes, so diagrams need 'unsafe-inline' here.
      style: [
        "'self'",
        "'unsafe-inline'",
        'fonts.googleapis.com',
        'accounts.google.com',
        ...localUrls,
        ...envUrls,
        ...devUrls
      ],
      connect: [
        "'self'",
        '*.supabase.co',
        'wss://*.supabase.co',
        '*.google-analytics.com',
        ...GA_CONNECT_HOSTS,
        '*.googletagmanager.com',
        'accounts.google.com',
        '*.googleusercontent.com',
        '*.cloudflare.com',
        'api.github.com',
        '*.githubusercontent.com',
        // Hypermultimedia X oEmbed + widgets.js follow-up requests
        ...X_CONNECT_HOSTS,
        ...GIPHY_CONNECT_HOSTS,
        // GlitchTip error reporting — Sentry SDK POSTs client errors to the DSN host
        ...GLITCHTIP_CONNECT_HOSTS,
        ...localUrls,
        ...envUrls,
        ...devUrls
      ],
      font: ["'self'", 'data:', 'fonts.gstatic.com', ...localUrls, ...envUrls],
      image: ["'self'", 'data:', 'blob:', 'https:', ...localUrls, ...devUrls], // 🔥 All HTTPS images
      media: ["'self'", 'data:', 'blob:', 'https:', ...localUrls, ...devUrls],
      frame: [
        "'self'",
        '*.cloudflare.com',
        'accounts.google.com',
        // Hypermultimedia iframe embeds (extension-hypermultimedia node views)
        ...IFRAME_EMBED_HOSTS,
        // Hypermultimedia X embed iframes (widgets.js)
        ...X_SCRIPT_HOSTS,
        ...X_SYNDICATION_HOSTS,
        ...localUrls,
        ...envUrls,
        ...devUrls
      ],
      form: ["'self'", ...localUrls, ...envUrls, ...devUrls]
    }

    return [
      // ── Service Worker: MUST revalidate on every navigation ──
      // Per Google PWA best practices: browsers check for sw.js updates
      // on every navigation, but HTTP cache can prevent the fetch.
      // no-cache ensures the browser always revalidates with the server.
      // https://web.dev/articles/service-worker-lifecycle#updates
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' }
        ]
      },
      {
        source: '/workbox-:hash.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' }
        ]
      },
      {
        source: '/service-worker.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' }
        ]
      },
      {
        source: '/manifest.json',
        headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }]
      },
      {
        source: '/:path*',
        headers: createSecureHeaders({
          contentSecurityPolicy: {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: cspSources.script,
              styleSrc: cspSources.style,
              imgSrc: cspSources.image,
              mediaSrc: cspSources.media,
              connectSrc: cspSources.connect,
              fontSrc: cspSources.font,
              objectSrc: ["'none'"],
              frameSrc: cspSources.frame,
              frameAncestors: ["'self'"],
              formAction: cspSources.form,
              upgradeInsecureRequests: []
            }
          },
          strictTransportSecurity: {
            maxAge: 63072000,
            includeSubDomains: true,
            preload: true
          },
          xContentTypeOptions: 'nosniff',
          referrerPolicy: 'same-origin',
          xFrameOptions: 'DENY',
          xXSSProtection: '1; mode=block'
        })
      },
      {
        source: '/robots.txt',
        headers: [
          {
            key: 'Content-Type',
            value: 'text/plain; charset=utf-8'
          },
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=86400, stale-while-revalidate=604800'
          }
        ]
      },
      {
        source: '/llms.txt',
        headers: [
          {
            key: 'Content-Type',
            value: 'text/plain; charset=utf-8'
          },
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=86400, stale-while-revalidate=604800'
          }
        ]
      },
      {
        source: '/sitemap.xml',
        headers: [
          {
            key: 'Content-Type',
            value: 'application/xml; charset=utf-8'
          },
          {
            key: 'Cache-Control',
            value: 'public, s-maxage=86400, stale-while-revalidate=604800'
          }
        ]
      }
    ]
  }
})

// Sourcemap upload to GlitchTip only when a token is present; without one the
// build stays capture-only and byte-identical (no upload plugin activity).
module.exports = withSentryConfig(module.exports, {
  silent: true,
  bundleSizeOptimizations: { excludeDebugStatements: true, excludeTracing: true },
  ...(process.env.SENTRY_AUTH_TOKEN
    ? {
        telemetry: false,
        sentryUrl: process.env.SENTRY_URL,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: process.env.SENTRY_ORG || 'docsplus',
        project: process.env.SENTRY_PROJECT || 'prod_docsplus',
        sourcemaps: { deleteSourcemapsAfterUpload: true }
      }
    : { sourcemaps: { disable: true } }) // capture only; no sourcemap upload without a token
})
