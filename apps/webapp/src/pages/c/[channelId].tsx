import Chatroom from '@components/chatroom/Chatroom'
import { GlobalDialog } from '@components/ui/GlobalDialog'
import { useAuthStore, useChatStore, useChatWindowsStore, useStore } from '@stores'
import type { User } from '@supabase/supabase-js'
import type { DocumentMetadata } from '@utils/fetchDocument'
import { GetServerSideProps } from 'next'
import { useRouter } from 'next/router'
import { useEffect } from 'react'

// One id, as on a pad: the chat room, the composer drafts and the workspace reads share it.
const E2E_DOCUMENT_ID = 'e2e-doc'

function bootstrapE2EChannel(channelId: string, fetchMsgsFromId?: string | null) {
  const e2eProfile = {
    id: 'user-1',
    username: 'tester',
    full_name: 'Tester'
  } as ReturnType<typeof useAuthStore.getState>['profile']
  useAuthStore.getState().setProfile(e2eProfile)
  useAuthStore.getState().setSession({ id: 'user-1' } as User)

  // Cypress seeds the browser session; do not replace it with an invalid JWT.

  useChatWindowsStore.getState().openDocked({
    headingId: channelId,
    documentId: E2E_DOCUMENT_ID,
    fetchMsgsFromId: fetchMsgsFromId ?? undefined,
    ...(channelId !== E2E_DOCUMENT_ID
      ? { headingPath: [{ id: channelId, text: channelId, url: `/c/${channelId}` }] }
      : {})
  })
  useChatStore.getState().bootstrapChannel(
    channelId,
    {
      channel_info: { id: channelId, type: 'PUBLIC', name: channelId, slug: channelId },
      is_user_channel_member: true,
      is_user_channel_owner: true,
      is_user_channel_admin: true,
      channel_member_info: { member_id: e2eProfile!.id, channel_id: channelId },
      pinned_messages: [],
      peer_max_read_seq: null
    } as any,
    e2eProfile!.id
  )
  useStore
    .getState()
    .setWorkspaceSetting('metadata', { documentId: E2E_DOCUMENT_ID } as DocumentMetadata)
}

export default function E2EChatroomPage() {
  const router = useRouter()
  const channelId = typeof router.query.channelId === 'string' ? router.query.channelId : ''
  const msgParam =
    typeof router.query.msg === 'string'
      ? router.query.msg
      : typeof router.query.msg_id === 'string'
        ? router.query.msg_id
        : null

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_E2E !== 'true' || !channelId) return
    bootstrapE2EChannel(channelId, msgParam)
  }, [channelId, msgParam])

  if (process.env.NEXT_PUBLIC_E2E !== 'true') {
    return null
  }

  if (!channelId) return null

  return (
    <div className="bg-base-100 flex h-dvh flex-col">
      <Chatroom
        variant={router.query.variant === 'mobile' ? 'mobile' : 'desktop'}
        className="flex min-h-0 flex-1 flex-col">
        <Chatroom.Toolbar>
          <span className="text-sm font-medium">E2E Chat</span>
          <div className="ml-auto flex items-center gap-1" />
        </Chatroom.Toolbar>
        <Chatroom.MessageFeed showScrollToBottom />
        <Chatroom.ChannelComposer className="w-full" />
      </Chatroom>
      <GlobalDialog />
    </div>
  )
}

export const getServerSideProps: GetServerSideProps = async () => {
  // Cypress-only chatroom harness. Ungated, every /c/<id> answers 200 with an
  // empty page, which reads to a crawler as an unlimited soft 404.
  if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_E2E !== 'true') {
    return { notFound: true }
  }

  return { props: {} }
}
