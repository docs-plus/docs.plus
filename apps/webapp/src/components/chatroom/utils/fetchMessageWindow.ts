import { supabaseClient } from '@utils/supabase'

import {
  type ChannelFeedMode,
  feedUsesTailAnchor,
  feedWindowRpcBody
} from './channelFeedProjection'
import {
  type AnchorKind,
  buildItemsFromWindow,
  type MessageWindow,
  parseWindow
} from './messageWindow'

export type FetchMessageWindowParams = {
  channelId: string
  anchorKind: AnchorKind | 'before_seq'
  anchorValue?: string | null
  beforeLimit: number
  afterLimit: number
  feedMode?: ChannelFeedMode
}

export async function fetchMessageWindow(
  params: FetchMessageWindowParams
): Promise<{ win: MessageWindow; items: ReturnType<typeof buildItemsFromWindow> } | null> {
  const feedMode = params.feedMode ?? 'all'
  const { rpc, body } =
    params.anchorKind === 'before_seq'
      ? feedWindowRpcBody(feedMode, {
          kind: 'older',
          channelId: params.channelId,
          beforeSeq: Number(params.anchorValue),
          pageLimit: params.beforeLimit
        })
      : feedWindowRpcBody(feedMode, {
          kind: 'initial',
          channelId: params.channelId,
          anchorKind: params.anchorKind,
          anchorValue: params.anchorValue,
          pageLimit: params.beforeLimit,
          beforeLimit: params.beforeLimit,
          afterLimit: params.afterLimit
        })

  try {
    const { data, error } = await supabaseClient.rpc(rpc, body)
    if (error) {
      console.warn(`[chatroom] ${rpc} error:`, error)
    }
    if (error || !data) return null
    const win = parseWindow(data)
    const buildAnchor =
      feedUsesTailAnchor(feedMode) || params.anchorKind === 'before_seq'
        ? 'tail'
        : params.anchorKind
    const items = buildItemsFromWindow(win, params.channelId, buildAnchor)
    return { win, items }
  } catch (error) {
    console.warn(`[chatroom] ${rpc} error:`, error)
    return null
  }
}
