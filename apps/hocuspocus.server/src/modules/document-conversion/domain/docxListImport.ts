import type numberingXmlModule from 'mammoth/lib/docx/numbering-xml'
import type { NumberingLevel } from 'mammoth/lib/docx/numbering-xml'
import type xmlModule from 'mammoth/lib/xml'
import type { XmlElement } from 'mammoth/lib/xml'

import type { ConversionWarning, TiptapDocJson } from '../types'
import { CHECKED_BOX, EMPTY_ITEM, TASK_TAG, UNCHECKED_BOX } from './docxListExport'
import { childrenOf, type JsonNode, toStart } from './mapNodes'

// Word stops at 9 levels and our export does not. The cap bounds a crafted level.
const MAX_LIST_LEVEL = 31
const WORD_LAST_LEVEL = 8
const WORD_LEVEL = new RegExp(`^[0-${WORD_LAST_LEVEL}]$`)
// Empty parent items stand in for a skipped level, up to this many per file.
const MAX_FILLER_ITEMS = 500

const attr = (element: XmlElement, name: string): string | undefined =>
  element.firstOrEmpty(name).attributes['w:val']

interface LevelData {
  abstractId: string
  start?: string
  numFmt?: string
}

/** mammoth keeps only "ordered or not", so this adds the list id, start and glyph. */
export const withListData = (
  root: XmlElement,
  numbering: ReturnType<typeof numberingXmlModule.readNumberingXml>
) => {
  const abstracts = new Map<string, Map<string, LevelData>>()
  for (const abstract of root.getElementsByTagName('w:abstractNum')) {
    const abstractId = abstract.attributes['w:abstractNumId'] ?? ''
    const levels = new Map<string, LevelData>()
    // A linked definition has no levels of its own, and each lookup walks its whole link chain.
    const linked = attr(abstract, 'w:numStyleLink') !== undefined
    for (const level of linked ? [] : abstract.getElementsByTagName('w:lvl')) {
      const ilvl = level.attributes['w:ilvl'] ?? '0'
      // Word defines no other level, so a definition costs at most nine lookups.
      if (!WORD_LEVEL.test(ilvl)) continue
      levels.set(ilvl, {
        abstractId,
        start: attr(level, 'w:start'),
        numFmt: attr(level, 'w:numFmt')
      })
    }
    abstracts.set(abstractId, levels)
  }

  const restarts = new Map<string, string>()
  // mammoth keeps the last `w:num` of an id, and so does this map.
  const abstractOf = new Map<string, string>()
  for (const num of root.getElementsByTagName('w:num')) {
    const numId = num.attributes['w:numId'] ?? ''
    for (const override of num.getElementsByTagName('w:lvlOverride')) {
      const start = attr(override, 'w:startOverride')
      if (start !== undefined) restarts.set(`${numId}:${override.attributes['w:ilvl']}`, start)
    }
    abstractOf.set(numId, attr(num, 'w:abstractNumId') ?? '')
  }

  const dataOf = new Map<NumberingLevel, LevelData>()
  for (const [numId, abstractId] of abstractOf) {
    for (const [ilvl, data] of abstracts.get(abstractId) ?? []) {
      const level = numbering.findLevel(numId, ilvl)
      if (level) dataOf.set(level, data)
    }
    // mammoth gives every list of a definition the same level objects, so one walk is enough.
    abstracts.delete(abstractId)
  }

  const tag = (level: NumberingLevel | null | undefined, numId = '', ilvl = level?.level) =>
    level && {
      ...level,
      level: ilvl ?? level.level,
      list: { ...dataOf.get(level), numId, restart: restarts.get(`${numId}:${ilvl}`) }
    }

  const find = (numId: string, ilvl: string) =>
    numbering.findLevel(numId, Number(ilvl) > WORD_LAST_LEVEL ? String(WORD_LAST_LEVEL) : ilvl)

  return {
    findLevel: (numId: string, ilvl: string) => {
      if (!ilvl.startsWith(STYLE_LEVEL)) return tag(find(numId, ilvl), numId, ilvl)
      // A list style gives the level. The paragraph's own list id wins, as in Word.
      const styled = numbering.findLevelByParagraphStyleId(ilvl.slice(STYLE_LEVEL.length))
      const own = find(numId, styled?.level ?? '0')
      return tag(own ?? styled, numId, (own ?? styled)?.level)
    },
    findLevelByParagraphStyleId: (styleId: string) =>
      tag(numbering.findLevelByParagraphStyleId(styleId))
  }
}

const STYLE_LEVEL = 'style:'

/**
 * mammoth drops the list id of a paragraph that takes its level from a style,
 * so a restart is lost. This writes a level that carries the style to `findLevel`.
 */
const keepParagraphListIds = (root: XmlElement, Element: typeof xmlModule.Element): void => {
  const stack = [root]
  for (let node = stack.pop(); node; node = stack.pop()) {
    for (const child of node.children ?? []) stack.push(child)
    if (node.name !== 'w:pPr') continue
    const numPr = node.first('w:numPr')
    const styleId = attr(node, 'w:pStyle')
    if (!numPr?.first('w:numId') || numPr.first('w:ilvl') || !styleId) continue
    numPr.children?.push(new Element('w:ilvl', { 'w:val': `${STYLE_LEVEL}${styleId}` }))
  }
}

let hooked = false
// Only a mammoth that asks for our numbering understands the level written above.
let numberingHookRan = false
// Counted, so that an import knows if its own paragraphs lost their list ids.
let listIdFailures = 0

// mammoth has no public hook for numbering. A moved internal must not stop the
// server or an import, so a failure here leaves mammoth's own lists in place.
const hookMammoth = (): void => {
  if (hooked) return
  hooked = true
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- a static import would stop the server
    const numberingXml = require('mammoth/lib/docx/numbering-xml') as typeof numberingXmlModule
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- a static import would stop the server
    const xml = require('mammoth/lib/xml') as typeof xmlModule
    const readNumbering = numberingXml.readNumberingXml
    const readString = xml.readString
    numberingXml.readNumberingXml = (root, options) => {
      const numbering = readNumbering(root, options)
      try {
        const withData = withListData(root, numbering)
        numberingHookRan = true
        return withData
      } catch {
        return numbering
      }
    }
    xml.readString = (source, namespaces) =>
      readString(source, namespaces).then((root) => {
        try {
          if (numberingHookRan) keepParagraphListIds(root, xml.Element)
        } catch {
          listIdFailures += 1
        }
        return root
      })
  } catch {
    // `mark` finds no list data and warns.
  }
}

interface Element {
  type: string
  value?: string
  breakType?: string
  children?: Element[]
  checked?: boolean
  styleId?: string | null
  styleName?: string | null
  numbering?: ReturnType<ReturnType<typeof withListData>['findLevel']>
}

// mammoth maps these styles to a heading, a quote or a paragraph before any list.
const OWN_BLOCK_STYLE =
  /^(title|subtitle|quote|intense ?quote|heading ?[1-6]?|(footnote|endnote|annotation) ?(text)?)$/i

const LIST_DATA_LOST =
  'Word list data could not be read, so start numbers and deep levels may be lost.'

const START = '\ue000'
const END = '\ue002'

const textRun = (value: string): Element & Record<string, unknown> => ({
  type: 'run',
  children: [{ type: 'text', value }],
  highlight: null
})

const NUMBER_TYPES: Record<string, string> = {
  lowerLetter: 'a',
  upperLetter: 'A',
  lowerRoman: 'i',
  upperRoman: 'I'
}

// mammoth drops an empty paragraph, and marking one would bring it back.
const hasContent = (element: Element): boolean => {
  if (element.type === 'text') return Boolean(element.value)
  if (element.type === 'break') return element.breakType === 'line'
  if (['image', 'tab', 'noteReference'].includes(element.type)) return true
  return element.children?.some(hasContent) ?? false
}

/**
 * mammoth merges lists that differ, stops at five levels, drops start numbers
 * and drops checkboxes. So `mark` turns each list paragraph into a plain one
 * with its list data in a marker, and `build` makes the lists after the parse.
 */
export const createListImport = () => {
  hookMammoth()
  // Per import, so no text in a file can pass for a marker.
  const nonce = crypto.randomUUID().slice(0, 8)
  const startMarker = new RegExp(`^${START}${nonce};(\\d+);([^;]*);([^\ue001]*)\ue001`)
  const counters = new Map<string, number[]>()
  const restarted = new Set<string>()
  const lost = new Set<string>()
  const failuresBefore = listIdFailures

  // Word restarts a level after any higher item, so a bullet cuts the counts too.
  const nextNumber = (
    list: NonNullable<NonNullable<Element['numbering']>['list']>,
    level: number,
    isOrdered: boolean
  ): number | '' => {
    const { abstractId, numId, start, restart } = list
    const key = abstractId ?? numId
    const counts = counters.get(key) ?? []
    counters.set(key, counts)
    if (!isOrdered) {
      counts.length = level + 1
      return ''
    }
    const restartKey = `${numId}:${level}`
    if (restart !== undefined && !restarted.has(restartKey)) {
      restarted.add(restartKey)
      counts[level] = toStart(restart)
    }
    const number = counts[level] ?? toStart(start)
    counts[level] = number + 1
    counts.length = level + 1
    return number
  }

  const mark = (element: Element): Element => {
    // A checkbox renders as an `input`, which the editor schema drops.
    if (element.type === 'checkbox') {
      const box = element.checked ? CHECKED_BOX : UNCHECKED_BOX
      return { type: 'text', value: `${box}${TASK_TAG}` }
    }
    const children = element.children?.map(mark)
    const copy = children ? { ...element, children } : element
    const { numbering } = copy
    if (copy.type !== 'paragraph' || !numbering) return copy
    if (!numbering.list) {
      lost.add(LIST_DATA_LOST)
      return copy
    }

    // A file can hold any string here, and the list code needs a whole level from 0.
    const written = Math.trunc(Number(numbering.level) || 0)
    const level = Math.min(Math.max(written, 0), MAX_LIST_LEVEL + 1)
    const number = nextNumber(numbering.list, level, numbering.isOrdered)
    const ownBlock = [copy.styleName, copy.styleId].some((name) => OWN_BLOCK_STYLE.test(name ?? ''))
    // An empty numbered line stays an item, or it would split its list.
    if (ownBlock || (!numbering.isOrdered && !hasContent(copy))) return copy

    const format = numbering.list.numFmt ?? ''
    const type = Object.hasOwn(NUMBER_TYPES, format) ? NUMBER_TYPES[format] : ''
    const marker = `${START}${nonce};${level};${number};${number === '' ? '' : type}\ue001`
    return {
      ...copy,
      numbering: null,
      // The list style has no mapping of its own, and mammoth would warn about it.
      styleId: null,
      styleName: null,
      children: [textRun(marker), ...(children ?? []), textRun(END)]
    }
  }

  return {
    mark,
    build: (doc: TiptapDocJson) => {
      if (listIdFailures > failuresBefore) lost.add(LIST_DATA_LOST)
      return buildLists(doc, startMarker, lost)
    }
  }
}

interface ListItemData {
  level: number
  number: number | null
  type: string | null
}

const readMarker = (node: JsonNode, startMarker: RegExp): ListItemData | null => {
  const first = childrenOf(node)[0]
  if (node.type !== 'paragraph' || typeof first?.text !== 'string') return null
  const match = startMarker.exec(first.text)
  if (!match) return null
  const [, level, number, format] = match
  return {
    level: Number(level),
    number: number === '' ? null : Number(number),
    type: format || null
  }
}

/** Cuts `pattern` from the text at one end of a paragraph, and drops an emptied node. */
const trimEdge = (nodes: JsonNode[], at: 0 | -1, pattern: RegExp): string | null => {
  const node = nodes.at(at)
  if (typeof node?.text !== 'string') return null
  const match = pattern.exec(node.text)
  if (!match) return null
  const text = node.text.replace(pattern, '')
  const index = at === 0 ? 0 : nodes.length - 1
  if (text) nodes[index] = { ...node, text }
  else nodes.splice(index, 1)
  return match[0]
}

const TASK_BOX = new RegExp(`^[${CHECKED_BOX}${UNCHECKED_BOX}]${TASK_TAG} ?`)
const TAGGED_BOX = new RegExp(`([${CHECKED_BOX}${UNCHECKED_BOX}])${TASK_TAG}`, 'g')

const dropTaskTags = (node: JsonNode): JsonNode =>
  typeof node.text === 'string' && node.text.includes(TASK_TAG)
    ? { ...node, text: node.text.replace(TAGGED_BOX, '$1') }
    : node

interface Item {
  data: ListItemData
  paragraph: JsonNode
  checked: boolean | null
}

const readItem = (node: JsonNode, startMarker: RegExp): Item | null => {
  const data = readMarker(node, startMarker)
  if (!data) return null
  const content = [...childrenOf(node)]
  trimEdge(content, 0, startMarker)
  trimEdge(content, -1, new RegExp(`${END}$`))
  // The marker kept the parser from trimming these.
  trimEdge(content, 0, /^[ \t\r\n]+/)
  trimEdge(content, -1, /[ \t\r\n]+$/)
  trimEdge(content, 0, new RegExp(`^${EMPTY_ITEM}`))
  const box = data.number === null ? trimEdge(content, 0, TASK_BOX) : null
  return {
    data,
    paragraph: { ...node, content },
    checked: box ? box.startsWith(CHECKED_BOX) : null
  }
}

interface OpenList {
  level: number
  type: string
  format: string | null
  next: number | null
  items: JsonNode[]
}

const buildLists = (
  doc: TiptapDocJson,
  startMarker: RegExp,
  lost: Set<string>
): { doc: TiptapDocJson; warnings: ConversionWarning[] } => {
  let fillers = 0

  const group = (nodes: JsonNode[]): JsonNode[] => {
    const out: JsonNode[] = []
    const open: OpenList[] = []

    const start = (list: Omit<OpenList, 'items'>, attrs?: JsonNode): OpenList => {
      const items: JsonNode[] = []
      const node: JsonNode = { type: list.type, content: items, ...(attrs ? { attrs } : {}) }
      const parent = open.at(-1)?.items.at(-1)
      if (parent) (parent.content as JsonNode[]).push(node)
      else out.push(node)
      const entry = { ...list, items }
      open.push(entry)
      return entry
    }

    for (const node of nodes) {
      const item = readItem(node, startMarker)
      if (!item) {
        out.push(node)
        open.length = 0
        continue
      }
      const { number, type: format } = item.data
      const level = Math.min(item.data.level, MAX_LIST_LEVEL)
      if (level < item.data.level) lost.add('A list was too deep, so its last level moved up.')

      let type = 'bulletList'
      if (number !== null) type = 'orderedList'
      else if (item.checked !== null) type = 'taskList'
      if (number !== null && TASK_BOX.test(String(childrenOf(item.paragraph)[0]?.text))) {
        lost.add('A numbered list cannot hold checkboxes, so each checkbox is now text.')
      }

      while (open.length && open[open.length - 1].level > level) open.pop()
      let top = open.at(-1)
      // As mammoth did, lists of one kind join, unless the numbers or format differ.
      if (
        top?.level === level &&
        !(top.type === type && top.format === format && top.next === number)
      ) {
        open.pop()
        top = open.at(-1)
      }
      if (!top || top.level < level) {
        for (let filler = (top?.level ?? -1) + 1; filler < level; filler += 1) {
          if (fillers >= MAX_FILLER_ITEMS) {
            lost.add('A list skipped a level, so it moved up a level.')
            break
          }
          fillers += 1
          lost.add('A nested item had no parent item, so an empty one was added.')
          start({ level: filler, type: 'bulletList', format: null, next: null }).items.push({
            type: 'listItem',
            content: [{ type: 'paragraph' }]
          })
        }
        top = start(
          { level, type, format, next: number },
          number === null ? undefined : { start: number, type: format }
        )
      }
      top.items.push(
        type === 'taskList'
          ? { type: 'taskItem', attrs: { checked: item.checked }, content: [item.paragraph] }
          : { type: 'listItem', content: [item.paragraph] }
      )
      top.next = number === null ? null : number + 1
    }
    return out
  }

  // A stack, not recursion, by the same rule as `mapNodes`.
  const root: JsonNode = { content: doc.content }
  const stack: JsonNode[] = [root]
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!Array.isArray(node.content)) continue
    node.content = group(node.content as JsonNode[]).map(dropTaskTags)
    for (const child of node.content as JsonNode[]) stack.push(child)
  }

  return {
    doc: { ...doc, content: root.content as TiptapDocJson['content'] },
    warnings: [...lost].map((message) => ({ code: 'unsupported-element', message }))
  }
}
