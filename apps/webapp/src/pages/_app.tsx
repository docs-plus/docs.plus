import '../styles/globals.scss'
import '../styles/shell.scss'
import '@config'

import { AppQueryClientRoot } from '@components/AppQueryClientRoot'
import BottomSheet from '@components/BottomSheet'
import GoogleAnalytics from '@components/GoogleAnalytics'
import {
  HOME_OG_IMAGE,
  HOME_OG_IMAGE_ALT,
  HOME_OG_IMAGE_HEIGHT,
  HOME_OG_IMAGE_WIDTH,
  HOME_SITE_URL
} from '@components/pages/home/homeMetadata'
import { AppLiveAnnouncer } from '@components/ui/AppLiveAnnouncer'
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { installChunkLoadRecovery } from '@utils/chunkLoadRecovery'
import type { DocumentMetadata } from '@utils/fetchDocument'
import { captureUnknown } from '@utils/observability'
import { getRoutePolicy, isDocumentAsPath } from '@utils/routePolicy'
import { lockWebVitalsRouteGroup, reportWebVital } from '@utils/webVitalsBeacon'
import { MotionConfig } from 'motion/react'
import dynamic from 'next/dynamic'
import localFont from 'next/font/local'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { useReportWebVitals } from 'next/web-vitals'
import { type ComponentType, useEffect, useState } from 'react'
import { Toaster } from 'react-hot-toast'

const AppProviders = dynamic(() => import('@components/AppProviders'), { ssr: false })
const PWAInstallPrompt = dynamic(
  () => import('@components/pwa').then((module) => module.PWAInstallPrompt),
  { ssr: false }
)

// Install before dynamic chunks load so a stale-asset failure after a deploy
// reloads the page once instead of leaving a broken shell.
if (typeof window !== 'undefined') installChunkLoadRecovery()

function loadDocumentStyles() {
  void import('../styles/document-styles.scss').then(
    () => import('../styles/editor-extensions.scss')
  )
}

// Self-hosted Inter variable font (latin normal + italic, SIL OFL 1.1) — offline-safe for Docker builds.
const inter = localFont({
  src: [
    { path: '../fonts/InterVariable-latin.woff2', weight: '100 900', style: 'normal' },
    { path: '../fonts/InterVariable-Italic-latin.woff2', weight: '100 900', style: 'italic' }
  ],
  variable: '--font-inter',
  display: 'swap'
})

const Header = () => {
  return (
    <Head>
      <style id="font-inter">{`:root { --font-inter: ${inter.style.fontFamily}; }`}</style>
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />

      <meta httpEquiv="X-UA-Compatible" content="IE=edge" />

      <meta
        name="keywords"
        content="docs.plus, real-time, collaborative, open-source, communities, knowledge sharing, document editor"
      />
    </Head>
  )
}

const DOCUMENT_OG_DESCRIPTION =
  'docs.plus is an open-source, real-time collaborative tool that enables communities to share and organize knowledge efficiently.'

type DocumentHeadMetadata = Pick<
  DocumentMetadata,
  'documentId' | 'title' | 'description' | 'slug' | 'isPrivate' | 'card'
>

const sameText = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()

// The server defaults a new pad's description to its slug, so most pads would print
// their title twice in an unfurl. Those get the product description instead.
const headDescription = ({ description, title, slug }: DocumentHeadMetadata) =>
  !description?.trim() || sameText(description, title) || sameText(description, slug)
    ? DOCUMENT_OG_DESCRIPTION
    : description

// The Fallback card, for a pad with no card of its own. `v` is the start of the file's
// sha256; REST names the same URL in `apps/hocuspocus.server/src/config/env.ts`.
const PAD_FALLBACK_IMAGE = {
  url: `${HOME_OG_IMAGE}?v=8164407d`,
  alt: HOME_OG_IMAGE_ALT,
  width: HOME_OG_IMAGE_WIDTH,
  height: HOME_OG_IMAGE_HEIGHT
}

// The card is served by REST; its `v` changes whenever anything it draws changes.
const headImage = ({ documentId, card }: DocumentHeadMetadata) =>
  card && process.env.NEXT_PUBLIC_RESTAPI_URL
    ? {
        url: `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/card.png?${card.query}`,
        alt: card.alt,
        // REST's `CARD_WIDTH` × `CARD_HEIGHT`, in the social-card module's `infra/renderer.ts`.
        width: '1200',
        height: '630'
      }
    : PAD_FALLBACK_IMAGE

// The document shell is ssr:false, so a <Head> inside the page never reaches a social
// crawler. These tags render from _app, outside that boundary, so the server response
// carries them. HeadSeo still owns the client-side title on SPA navigation.
const DocumentHead = ({ docMetadata }: { docMetadata: DocumentHeadMetadata }) => {
  const { card } = docMetadata
  // A Heading, Chat or Version card names what the link opens, so its URL and title do too.
  const title = card?.title || docMetadata.title || 'docs.plus'
  // `||`: an older REST sends no `description`, so the page's own stays.
  const description = card?.description || headDescription(docMetadata)
  const url = card
    ? `${HOME_SITE_URL}${card.path}`
    : docMetadata.slug
      ? `${HOME_SITE_URL}/${docMetadata.slug}`
      : HOME_SITE_URL
  const image = headImage(docMetadata)

  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <meta name="robots" content="noindex, nofollow" />

      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={url} />
      <meta property="og:image" content={image.url} />
      <meta property="og:image:width" content={image.width} />
      <meta property="og:image:height" content={image.height} />
      <meta property="og:image:alt" content={image.alt} />

      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:url" content={url} />
      <meta name="twitter:image" content={image.url} />
      <meta name="twitter:image:alt" content={image.alt} />
    </Head>
  )
}

interface AppPageProps {
  isMobile?: boolean
  isAuthServiceAvailable?: boolean
  docMetadata?: DocumentHeadMetadata | null
  gateVariant?: string | null
}

export default function MyApp({
  Component,
  pageProps
}: {
  Component: ComponentType<AppPageProps>
  pageProps: AppPageProps
}) {
  const router = useRouter()
  const [queryClient] = useState(() => {
    // No `onlineManager.setOnline(navigator.onLine)` seed: a stale false flag paused every
    // query until an 'online' event that never came. A query sent offline just fails.
    return new QueryClient({
      queryCache: new QueryCache({
        onError: (error) => captureUnknown(error, { tags: { surface: 'react-query' } })
      }),
      mutationCache: new MutationCache({
        onError: (error) => captureUnknown(error, { tags: { surface: 'react-query' } })
      })
    })
  })
  const isMobileInitial = pageProps.isMobile || false
  const isAuthServiceAvailable = pageProps.isAuthServiceAvailable
  const documentShell = getRoutePolicy(router.pathname).documentShell
  // A blocked viewer gets `docMetadata: null`, and a private doc resolves only for its
  // owner — neither may put a title or description in the server response.
  const documentHeadMetadata =
    !pageProps.gateVariant && pageProps.docMetadata && !pageProps.docMetadata.isPrivate
      ? pageProps.docMetadata
      : null

  useEffect(() => {
    lockWebVitalsRouteGroup(router.pathname)
  }, [router.pathname])

  useReportWebVitals(reportWebVital)

  useEffect(() => {
    if (!documentShell) return
    loadDocumentStyles()
  }, [documentShell])

  useEffect(() => {
    const prefetchOnNavigate = (url: string) => {
      if (isDocumentAsPath(url)) loadDocumentStyles()
    }
    router.events.on('routeChangeStart', prefetchOnNavigate)
    return () => router.events.off('routeChangeStart', prefetchOnNavigate)
  }, [router.events])

  return (
    <div id="root" className={inter.variable}>
      <MotionConfig reducedMotion="user">
        <Header />
        {documentHeadMetadata && <DocumentHead docMetadata={documentHeadMetadata} />}
        <GoogleAnalytics />
        <PWAInstallPrompt />
        {/* AppProviders lives in AppQueryClientRoot's persistent `providers` slot so it can call
            `useQueryClient()` directly without remounting on `/` <-> `/<slug>`.
            BottomSheet hosts LinkEditorSheet → useQuery. Outside this provider
            a phone link-edit throws and Next paints the client crash page. */}
        <AppQueryClientRoot
          queryClient={queryClient}
          providers={
            <AppProviders
              isMobileInitial={isMobileInitial}
              isAuthServiceAvailable={isAuthServiceAvailable}
            />
          }>
          <Component {...pageProps} />
          <AppLiveAnnouncer />
          <Toaster
            containerStyle={{
              zIndex: 110,
              bottom: 'max(1rem, env(safe-area-inset-bottom))'
            }}
          />
          <BottomSheet />
        </AppQueryClientRoot>
      </MotionConfig>
    </div>
  )
}
