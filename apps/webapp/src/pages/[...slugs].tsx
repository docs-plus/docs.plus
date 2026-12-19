import { HomepageLink, PageCard } from '@components/PageCard'
import PrivateDocumentGate from '@components/pages/document/components/PrivateDocumentGate'
import useAddDeviceTypeHtmlClass from '@components/pages/document/hooks/useAddDeviceTypeHtmlClass'
import { SlugPageLoader } from '@components/skeleton/SlugPageLoader'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import * as Sentry from '@sentry/nextjs'
import { useStore } from '@stores'
import { documentServerSideProps } from '@utils/documentServerSideProps'
import { isIPadDevice } from '@utils/platform'
import type { PrivateGateVariant } from '@utils/toPrivateGateVariant'
import { type GetServerSidePropsContext } from 'next'
import dynamic from 'next/dynamic'
import Head from 'next/head'
import { useEffect, useRef, useState } from 'react'

const PadErrorCard = ({ title, body }: { title: string; body: string }) => (
  <div className="bg-base-100 fixed inset-0 z-50 flex items-center justify-center">
    <EmptyState
      tone="error"
      title={title}
      body={body}
      action={
        <Button variant="primary" size="sm" onClick={() => window.location.reload()}>
          Reload
        </Button>
      }
    />
  </div>
)

// Chunk-load failure (e.g. stale hashes after a deploy) would otherwise leave the
// SSR skeleton up forever — every in-app recovery path lives inside the failed chunk.
const ChunkLoadError = () => (
  <PadErrorCard title="Couldn’t load the editor." body="A new version may have been deployed." />
)

// Start fetching the DocumentPage chunk at module load so it overlaps `_app` hydration (#733).
if (typeof window !== 'undefined') {
  void import('@components/pages/document/DocumentPage').catch(() => {})
}

const DocumentPage = dynamic(() => import('@components/pages/document/DocumentPage'), {
  ssr: false,
  loading: ({ error }) => (error ? <ChunkLoadError /> : null)
})

function resolveDeviceType(isMobileDevice: boolean, deviceType?: 'desktop' | 'mobile' | 'tablet') {
  if (!isMobileDevice) return 'desktop'
  if (deviceType === 'mobile' || deviceType === 'tablet') return deviceType
  return 'tablet'
}

const Document = ({
  docMetadata,
  isMobile,
  deviceType,
  isAuthed,
  gateVariant,
  documentUnavailable,
  slug,
  gateTitle,
  gateHasPendingRequest,
  gateCooldownUntil
}: any) => {
  // iPadOS sends a Macintosh user-agent, so the server prop reads desktop. The store
  // write is an effect; `isIPadDevice` covers the first client paint so the html
  // class and DocumentPage do not spend a frame on desktop.
  const isMobileDevice =
    useStore((state) => state.settings.editor.isMobile) ?? (isMobile || isIPadDevice())
  const resolvedDeviceType = resolveDeviceType(isMobileDevice, deviceType)
  useAddDeviceTypeHtmlClass(isMobileDevice)

  // Zustand's initial state has no provider, so the skeleton is part of the SSR HTML
  // and survives the dynamic-chunk load without a remount. The skeleton unmounts exactly
  // when the real layout mounts (provider created), and returns on doc switch (provider destroyed).
  const hasProvider = useStore((state) => Boolean(state.settings.hocuspocusProvider))
  const accessRemoved = useStore((state) => Boolean(state.settings.accessRemoved))

  const documentId: string | undefined = docMetadata?.documentId
  const boundaryRef = useRef<InstanceType<typeof Sentry.ErrorBoundary>>(null)
  const [crashedDocId, setCrashedDocId] = useState<string | null>(null)

  // `[...slugs]` stays mounted across pad switches; reset a tripped boundary without
  // keying it (keying would remount DocumentPage on every switch).
  useEffect(() => {
    if (crashedDocId && crashedDocId !== documentId) {
      if (boundaryRef.current) {
        boundaryRef.current.resetErrorBoundary()
      } else {
        setCrashedDocId(null)
      }
    }
  }, [crashedDocId, documentId])

  // Blocked viewers short-circuit BEFORE SlugPageLoader/DocumentPage — no provider, no WS,
  // no private title/description/OG. Hooks run first so the order stays stable across navs.
  if (gateVariant) {
    return (
      <>
        <Head>
          <title>docs.plus</title>
          <meta name="robots" content="noindex, nofollow" />
        </Head>
        <PrivateDocumentGate
          variant={gateVariant as PrivateGateVariant}
          slug={slug}
          title={gateTitle}
          hasPendingRequest={Boolean(gateHasPendingRequest)}
          cooldownUntil={gateCooldownUntil ?? null}
        />
      </>
    )
  }

  if (documentUnavailable) {
    return (
      <>
        <Head>
          <title>Document not available — docs.plus</title>
          <meta name="robots" content="noindex, nofollow" />
        </Head>
        <PageCard
          title="Document not available"
          description="This document was deleted or is no longer available."
          meta={slug ? `docs.plus/${slug}` : undefined}
          actions={<HomepageLink />}
        />
      </>
    )
  }

  // Title and OG tags live in _app.tsx (DocumentHead).
  return (
    <>
      {!hasProvider && !accessRemoved && !crashedDocId && (
        <SlugPageLoader isMobile={isMobile} isAuthed={isAuthed} />
      )}

      <Sentry.ErrorBoundary
        ref={boundaryRef}
        onError={() => setCrashedDocId(documentId ?? '__unknown__')}
        onReset={() => setCrashedDocId(null)}
        fallback={
          <PadErrorCard title="Couldn’t show this document." body="Reload to try again." />
        }>
        <DocumentPage
          docMetadata={docMetadata}
          isMobile={isMobileDevice}
          deviceType={resolvedDeviceType}
        />
      </Sentry.ErrorBoundary>
    </>
  )
}

export default Document

export async function getServerSideProps(context: GetServerSidePropsContext) {
  return documentServerSideProps(context)
}
