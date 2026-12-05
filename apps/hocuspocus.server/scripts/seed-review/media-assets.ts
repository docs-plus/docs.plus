/** Cached async demo asset reads, PNG/WAV synthesis, and local/Supabase media uploads. */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

import type { SupabaseClient } from '@supabase/supabase-js'

import { buildHypermultimediaUrl } from '../../src/lib/mediaSession'
import { getMediaStore } from '../../src/lib/storage/mediaStore'
import { HOUR_MS } from './constants'
import { mustOk, runConcurrent } from './supabase-ops'
import type {
  ChatMediaSet,
  DocMediaSet,
  MessageMediaPayload,
  SeedChannelKey,
  SeedPersonas,
  UploadedDocMedia
} from './types'

const CHAT_MEDIA_CONCURRENCY = 4
const DEMO_ASSETS_DIR = path.resolve(import.meta.dir, '../../../webapp/public/demo-assets')
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export interface DemoAssetCache {
  readBytes: (fileName: string) => Promise<Buffer>
  readImageWithDims: (
    fileName: string,
    fallback: { width: number; height: number }
  ) => Promise<{ bytes: Buffer; width: number; height: number }>
}

const readImageDimensions = (
  buf: Buffer,
  fallback: { width: number; height: number }
): { width: number; height: number } => {
  if (buf.byteLength >= 24 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  }
  if (buf.byteLength >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buf.byteLength) {
      if (buf[offset] !== 0xff) break
      const marker = buf[offset + 1]
      const length = buf.readUInt16BE(offset + 2)
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) }
      }
      offset += 2 + length
    }
  }
  return fallback
}

/** Creates a per-run async cache so shared demo files are read and parsed once. */
export const createDemoAssetCache = (): DemoAssetCache => {
  const bytesCache = new Map<string, Promise<Buffer>>()
  const dimsCache = new Map<string, Promise<{ width: number; height: number }>>()

  const readBytes = (fileName: string): Promise<Buffer> => {
    let pending = bytesCache.get(fileName)
    if (!pending) {
      pending = fs.promises.readFile(path.join(DEMO_ASSETS_DIR, fileName))
      bytesCache.set(fileName, pending)
    }
    return pending
  }

  const readImageWithDims = async (
    fileName: string,
    fallback: { width: number; height: number }
  ): Promise<{ bytes: Buffer; width: number; height: number }> => {
    const bytes = await readBytes(fileName)
    let pendingDims = dimsCache.get(fileName)
    if (!pendingDims) {
      pendingDims = Promise.resolve(readImageDimensions(bytes, fallback))
      dimsCache.set(fileName, pendingDims)
    }
    return { bytes, ...(await pendingDims) }
  }

  return { readBytes, readImageWithDims }
}

const pngChunk = (type: string, data: Buffer): Buffer => {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

/** Synthesizes a 128×128 geometric PNG avatar badge (bucket forbids SVG). */
export const synthesizeAvatarPng = (
  bg: readonly [number, number, number],
  accent: readonly [number, number, number]
): Buffer => {
  const size = 128
  const stride = 1 + size * 3
  const raw = Buffer.alloc(stride * size)
  const cx = size / 2

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * stride
    for (let x = 0; x < size; x += 1) {
      const dx = x - cx
      const inSilhouette =
        dx * dx + (y - 46) * (y - 46) <= 21 * 21 ||
        dx * dx * 0.65 + (y - 108) * (y - 108) <= 38 * 38
      const scale = 0.86 + (0.22 * (x + y)) / (size * 2)
      const px = rowStart + 1 + x * 3
      for (let c = 0; c < 3; c += 1) {
        raw[px + c] = inSilhouette
          ? (accent[c] ?? 0)
          : Math.max(0, Math.min(255, Math.round((bg[c] ?? 0) * scale)))
      }
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** Generates a 2.4 s 8 kHz 16-bit mono PCM WAV buffer and its 40-bar peak waveform. */
const synthesizeVoiceNoteWav = (): { buffer: Buffer; durationSec: number; waveform: number[] } => {
  const sampleRate = 8000
  const durationSec = 2.4
  const totalSamples = Math.floor(sampleRate * durationSec)
  const samples = new Int16Array(totalSamples)

  for (let i = 0; i < totalSamples; i += 1) {
    const t = i / sampleRate
    const env =
      Math.min(1, t / 0.08) *
      Math.min(1, (durationSec - t) / 0.14) *
      (0.32 +
        0.42 * Math.pow(Math.sin(Math.PI * t * 2.2), 2) +
        0.26 * Math.pow(Math.sin(Math.PI * t * 5.1 + 0.6), 2))
    const tone =
      0.65 * Math.sin(2 * Math.PI * 280 * t) +
      0.25 * Math.sin(2 * Math.PI * 420 * t) +
      0.1 * Math.sin(2 * Math.PI * 560 * t)
    samples[i] = Math.round(tone * env * 0.35 * 32767)
  }

  const bars = 40
  const chunkSize = Math.ceil(totalSamples / bars)
  const rawPeaks = Array.from({ length: bars }, (_, bar) => {
    let peak = 0
    const end = Math.min(totalSamples, (bar + 1) * chunkSize)
    for (let i = bar * chunkSize; i < end; i += 1) {
      const mag = Math.abs(samples[i] ?? 0)
      if (mag > peak) peak = mag
    }
    return peak
  })
  const maxPeak = Math.max(...rawPeaks, 1)
  const waveform = rawPeaks.map((peak) => Math.max(12, Math.round((peak / maxPeak) * 100)))

  const dataBytes = totalSamples * 2
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + dataBytes, 4)
  wav.write('WAVEfmt ', 8, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < totalSamples; i += 1) wav.writeInt16LE(samples[i] ?? 0, 44 + i * 2)

  return { buffer: wav, durationSec, waveform }
}

const uploadDocMediaAsset = async (
  documentId: string,
  restApiUrl: string,
  fileName: string,
  mimeType: string,
  cache: DemoAssetCache
): Promise<UploadedDocMedia> => {
  const loaded = mimeType.startsWith('image/')
    ? await cache.readImageWithDims(fileName, { width: 1280, height: 720 })
    : { bytes: await cache.readBytes(fileName), width: 1280, height: 704 }

  const res = await getMediaStore().upload(
    documentId,
    new File([loaded.bytes], fileName, { type: mimeType })
  )
  if (res.error || !res.fileAddress) throw new Error(`Failed to upload local doc media ${fileName}`)
  return {
    url: buildHypermultimediaUrl(restApiUrl, res.fileAddress),
    width: loaded.width,
    height: loaded.height
  }
}

export const uploadAllDocMedia = async (
  documentId: string,
  restApiUrl: string,
  cache: DemoAssetCache
): Promise<DocMediaSet> => {
  const up = (file: string, mime: string) =>
    uploadDocMediaAsset(documentId, restApiUrl, file, mime, cache)
  const [
    archDiagram,
    floatPhoto,
    shareCard,
    historyPreview,
    deprecatedDraft,
    demoVideo,
    demoAudio
  ] = await Promise.all([
    up('d17-diagrams.png', 'image/png'),
    up('sample-photo.jpg', 'image/jpeg'),
    up('d23-share-card.png', 'image/png'),
    up('d16-history.png', 'image/png'),
    up('d2-outline.png', 'image/png'),
    up('demo-video.mp4', 'video/mp4'),
    up('demo-audio.mp3', 'audio/mpeg')
  ])
  return {
    archDiagram,
    floatPhoto,
    shareCard,
    historyPreview,
    deprecatedDraft,
    demoVideo,
    demoAudio
  }
}

type ChatUploadKey =
  'mosaic0' | 'mosaic1' | 'mosaic2' | 'voice' | 'nonVoiceAudio' | 'spoilerImage' | 'video' | 'md'

interface ChatUploadTask {
  key: ChatUploadKey
  userId: string
  channelId: string
  ext: string
  contentType: string
  bytes: Buffer
  toPayload: (storagePath: string) => MessageMediaPayload
}

const CHECKLIST_MD_BYTES = Buffer.from(
  [
    '# Q4 Cutover & Rollback Checklist',
    '',
    '- [x] Verify `check-grants.sql` returns zero unexpected definer grants',
    '- [x] Confirm `bun run --filter @docs.plus/supabase_back test` passes 86/86 pgTAP checks',
    '- [ ] Confirm canary error budget stays below 0.1% for 30 minutes',
    '- [ ] Post release-complete update in Workspace Chat',
    ''
  ].join('\n'),
  'utf8'
)

const mediaPayload = (
  storagePath: string,
  type: MessageMediaPayload['type'],
  name: string,
  size: number,
  extra: Partial<MessageMediaPayload> = {}
): MessageMediaPayload => ({ path: storagePath, url: storagePath, type, name, size, ...extra })

export const uploadAllChatMedia = async (
  supabase: SupabaseClient,
  personas: SeedPersonas,
  channelIds: Record<SeedChannelKey, string>,
  nowMs: number,
  cache: DemoAssetCache
): Promise<{ chatMedia: ChatMediaSet; uploadedMediaPaths: string[] }> => {
  const { maya, priya, samir, clara } = personas
  const voice = synthesizeVoiceNoteWav()
  const fallback = { width: 1200, height: 800 }

  const [mosaic0, mosaic1, mosaic2, mp3Bytes, spoilerImg, videoBytes] = await Promise.all([
    cache.readImageWithDims('d2-outline.png', fallback),
    cache.readImageWithDims('d6-collab.png', fallback),
    cache.readImageWithDims('d16-history.png', fallback),
    cache.readBytes('demo-audio.mp3'),
    cache.readImageWithDims('sample-photo.jpg', fallback),
    cache.readBytes('demo-video.mp4')
  ])

  const mosaicTask = (
    key: 'mosaic0' | 'mosaic1' | 'mosaic2',
    name: string,
    img: { bytes: Buffer; width: number; height: number }
  ): ChatUploadTask => ({
    key,
    userId: priya.id,
    channelId: channelIds.archOverview,
    ext: 'png',
    contentType: 'image/png',
    bytes: img.bytes,
    toPayload: (p) =>
      mediaPayload(p, 'image', name, img.bytes.byteLength, { width: img.width, height: img.height })
  })

  const tasks: ChatUploadTask[] = [
    mosaicTask('mosaic0', 'd2-outline.png', mosaic0),
    mosaicTask('mosaic1', 'd6-collab.png', mosaic1),
    mosaicTask('mosaic2', 'd16-history.png', mosaic2),
    {
      key: 'voice',
      userId: maya.id,
      channelId: channelIds.execSummary,
      ext: 'wav',
      contentType: 'audio/wav',
      bytes: voice.buffer,
      toPayload: (p) =>
        mediaPayload(p, 'audio', `voice-${nowMs - 29 * HOUR_MS}.wav`, voice.buffer.byteLength, {
          duration: voice.durationSec,
          waveform: voice.waveform
        })
    },
    {
      key: 'nonVoiceAudio',
      userId: clara.id,
      channelId: channelIds.execSummary,
      ext: 'mp3',
      contentType: 'audio/mpeg',
      bytes: mp3Bytes,
      toPayload: (p) => mediaPayload(p, 'audio', 'release-jingle.mp3', mp3Bytes.byteLength)
    },
    {
      key: 'spoilerImage',
      userId: clara.id,
      channelId: channelIds.qaMatrixPlan,
      ext: 'jpg',
      contentType: 'image/jpeg',
      bytes: spoilerImg.bytes,
      toPayload: (p) =>
        mediaPayload(p, 'image', 'canary-dark-theme-preview.jpg', spoilerImg.bytes.byteLength, {
          width: spoilerImg.width,
          height: spoilerImg.height,
          spoiler: true
        })
    },
    {
      key: 'video',
      userId: priya.id,
      channelId: channelIds.releaseNotes,
      ext: 'mp4',
      contentType: 'video/mp4',
      bytes: videoBytes,
      toPayload: (p) =>
        mediaPayload(p, 'video', 'desktop-layout-walkthrough.mp4', videoBytes.byteLength, {
          width: 1280,
          height: 704
        })
    },
    {
      key: 'md',
      userId: samir.id,
      channelId: channelIds.rollbRunbook,
      ext: 'md',
      contentType: 'text/markdown',
      bytes: CHECKLIST_MD_BYTES,
      toPayload: (p) =>
        mediaPayload(p, 'file', 'q4-cutover-checklist.md', CHECKLIST_MD_BYTES.byteLength)
    }
  ]

  const uploaded = await runConcurrent(tasks, CHAT_MEDIA_CONCURRENCY, async (task) => {
    const storagePath = `${task.userId}/${task.channelId}/${crypto.randomUUID()}.${task.ext}`
    await mustOk(
      `Failed to upload chat media (${storagePath})`,
      supabase.storage
        .from('media')
        .upload(storagePath, task.bytes, { contentType: task.contentType, upsert: false })
    )
    return { key: task.key, storagePath, payload: task.toPayload(storagePath) }
  })

  const byKey = new Map(uploaded.map((entry) => [entry.key, entry.payload]))
  const requirePayload = (key: ChatUploadKey): MessageMediaPayload => {
    const payload = byKey.get(key)
    if (!payload) throw new Error(`Missing uploaded chat media for "${key}"`)
    return payload
  }

  return {
    uploadedMediaPaths: uploaded.map((item) => item.storagePath),
    chatMedia: {
      mosaicMedias: [
        requirePayload('mosaic0'),
        requirePayload('mosaic1'),
        requirePayload('mosaic2')
      ],
      voiceMedia: requirePayload('voice'),
      nonVoiceAudioMedia: requirePayload('nonVoiceAudio'),
      spoilerImageMedia: requirePayload('spoilerImage'),
      videoMedia: requirePayload('video'),
      mdMedia: requirePayload('md')
    }
  }
}
