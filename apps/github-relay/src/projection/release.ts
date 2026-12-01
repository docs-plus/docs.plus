import { DISCORD_COLORS, MAX_DISCORD_BUTTON_URL_LEN } from '../discord/renderer.ts'
import {
  cleanText,
  convertMarkdownTablesToLists,
  isSafeHttpsUrl,
  splitMarkdownFences,
  stripHtmlAndExtractBanner,
  truncateMarkdownSafe,
  truncateTitle
} from '../security.ts'
import type {
  CardButton,
  CardModel,
  GitHubReleaseEvent,
  RelayConfig,
  ReleaseCompareTarget,
  ReleaseEntityState
} from '../types.ts'

const GITHUB_COMPARE_RE =
  /https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/compare\/([^\s)\]>'"`|]+)/g
const TRAILING_URL_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', '*', '_', '~', '|'])

interface ParsedReleaseTag {
  kind: 'extension' | 'product' | 'generic'
  pkg: string
  version: string
  extensionDir?: string
}

export function parseReleaseTag(tagName: string, repo: string): ParsedReleaseTag {
  const pkgMatch = /^(@?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)@(.+)$/.exec(tagName)
  if (pkgMatch) {
    const pkg = pkgMatch[1]
    const version = pkgMatch[2]
    const extensionDir = pkg.startsWith('@docs.plus/extension-')
      ? pkg.slice('@docs.plus/'.length)
      : undefined
    return { kind: 'extension', pkg, version, extensionDir }
  }

  const verMatch = /^v(.+)$/.exec(tagName)
  if (verMatch) {
    return { kind: 'product', pkg: repo, version: verMatch[1] }
  }

  return { kind: 'generic', pkg: repo, version: tagName }
}

export function buildCompareUrl(repo: string, previousTag: string, currentTag: string): string {
  return `https://github.com/${repo}/compare/${encodeURIComponent(previousTag)}...${encodeURIComponent(currentTag)}`
}

export function appendCompareDiffButton(card: CardModel, compareUrl: string): CardModel {
  if (!isSafeHttpsUrl(compareUrl) || compareUrl.length > MAX_DISCORD_BUTTON_URL_LEN) {
    return card
  }
  return {
    ...card,
    buttons: [...(card.buttons ?? []), { label: 'Compare Diff ↗', url: compareUrl }]
  }
}

function trimTrailingUrlPunctuation(url: string): string {
  let end = url.length
  while (end > 0 && TRAILING_URL_PUNCTUATION.has(url[end - 1])) {
    end -= 1
  }
  return url.slice(0, end)
}

function isValidCompareRange(range: string): boolean {
  const sep = range.includes('...') ? '...' : range.includes('..') ? '..' : null
  if (!sep) return false
  const parts = range.split(sep)
  if (parts.length !== 2) return false
  const [base, head] = parts
  return base.length > 0 && head.length > 0 && !base.endsWith('.') && !head.startsWith('.')
}

export function extractCompareUrlFromBody(body: string, repo: string): string | null {
  const targetPrefix = `/${repo.toLowerCase()}/compare/`

  for (const segment of splitMarkdownFences(body)) {
    if (segment.isCode) continue
    for (const match of segment.text.matchAll(GITHUB_COMPARE_RE)) {
      const candidate = trimTrailingUrlPunctuation(match[0])
      if (candidate.length > MAX_DISCORD_BUTTON_URL_LEN || !isSafeHttpsUrl(candidate)) continue

      let parsed: URL
      try {
        parsed = new URL(candidate)
      } catch {
        continue
      }
      if (parsed.origin !== 'https://github.com') continue
      if (!parsed.pathname.toLowerCase().startsWith(targetPrefix)) continue

      const range = parsed.pathname.slice(targetPrefix.length)
      if (!isValidCompareRange(range)) continue
      return candidate
    }
  }

  return null
}

export function buildReleaseProjection(
  event: GitHubReleaseEvent,
  config: RelayConfig
): {
  entityKey: string
  state: ReleaseEntityState
  card: CardModel
  compareTarget: ReleaseCompareTarget | null
} | null {
  const action = event.action
  if (!['published', 'prereleased', 'edited'].includes(action)) return null

  const rel = event.release
  if (rel.draft) return null

  const repo = event.repository.full_name || config.githubRepository
  const parsed = parseReleaseTag(rel.tag_name, repo)
  const prerelease = Boolean(rel.prerelease)
  const rawName = cleanText(rel.name || rel.tag_name)
  const author = cleanText(rel.author?.login || event.sender?.login || 'docs-plus')
  const publishedAt = rel.published_at || new Date().toISOString()

  const { text: strippedBody, bannerUrl } = stripHtmlAndExtractBanner(rel.body ?? '')
  const formattedBody = convertMarkdownTablesToLists(strippedBody)
  const { text: bodyText, truncated } = truncateMarkdownSafe(formattedBody, 2200)
  const bodySection = truncated
    ? `${bodyText}\n\n[Read full release notes ↗](${rel.html_url})`
    : bodyText

  const sections: string[] = []
  if (bodySection) sections.push(bodySection)

  const buttons: CardButton[] = []
  let badge = prerelease ? 'Pre-release' : 'Product Release'

  if (parsed.kind === 'extension') {
    badge = prerelease ? 'Extension Pre-release' : 'Extension Release'
    const safeVersion = cleanText(parsed.version).replace(/`/g, '')
    sections.push(`\`\`\`bash\nnpm install ${parsed.pkg}@${safeVersion}\n\`\`\``)
    buttons.push({ label: 'View on npm ↗', url: `https://www.npmjs.com/package/${parsed.pkg}` })
    if (parsed.extensionDir) {
      buttons.push({
        label: 'CHANGELOG ↗',
        url: `https://github.com/${repo}/blob/main/extensions/${parsed.extensionDir}/CHANGELOG.md`
      })
    }
  } else if (parsed.kind === 'product') {
    buttons.push({ label: 'Try docs.plus ↗', url: config.appUrl })
    buttons.push({ label: 'Self-Host Upgrade ↗', url: config.selfHostDocsUrl })
    buttons.push({
      label: 'CHANGELOG ↗',
      url: `https://github.com/${repo}/blob/main/CHANGELOG.md`
    })
  }

  const bodyCompareUrl = extractCompareUrlFromBody(strippedBody, repo)
  if (bodyCompareUrl) {
    buttons.push({
      label: 'Compare Diff ↗',
      url: bodyCompareUrl
    })
  }

  const editedNote = action === 'edited' ? ' · updated via release.edited' : ''
  const titlePrefix = parsed.kind === 'product' ? '🚀 ' : ''

  const card: CardModel = {
    accentColor: prerelease ? DISCORD_COLORS.AMBER : DISCORD_COLORS.GREEN,
    stateBadge: badge,
    title: truncateTitle(`${titlePrefix}${rawName}`, 100),
    primaryButton: { label: 'Release Notes ↗', url: rel.html_url },
    bannerImageUrl: bannerUrl,
    sections,
    buttons,
    footer: `Tag: ${rel.tag_name} · Published by @${author}${editedNote}`,
    silent: action === 'edited'
  }

  const state: ReleaseEntityState = {
    kind: 'release',
    id: rel.id,
    tagName: rel.tag_name,
    name: rawName,
    url: rel.html_url,
    author,
    prerelease,
    publishedAt,
    body: bodyText
  }

  const compareTarget: ReleaseCompareTarget | null = bodyCompareUrl
    ? null
    : { repo, tagName: rel.tag_name, prerelease, publishedAt }

  return {
    entityKey: `release:${rel.id}`,
    state,
    card,
    compareTarget
  }
}
