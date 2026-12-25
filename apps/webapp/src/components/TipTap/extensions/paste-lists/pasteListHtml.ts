/**
 * Other apps write checklists and Word lists in shapes the schema does not parse. These rewrites
 * turn them into list markup the editor already reads. Anything else is returned untouched.
 */

type ListItem = {
  level: number
  ordered: boolean
  type: string | null
  start: number
  listId: string
  content: Node[]
}

/** Nests flat items by level. A new list starts when the kind or the source list changes. */
const buildLists = (doc: Document, items: ListItem[]): Element[] => {
  const roots: Element[] = []
  const open: { first: ListItem; list: Element }[] = []

  for (const item of items) {
    let top = open.at(-1)
    while (
      top &&
      (top.first.level > item.level ||
        (top.first.level === item.level &&
          (top.first.ordered !== item.ordered || top.first.listId !== item.listId)))
    ) {
      open.pop()
      top = open.at(-1)
    }

    if (!top || top.first.level < item.level) {
      const list = doc.createElement(item.ordered ? 'ol' : 'ul')
      if (item.start !== 1) list.setAttribute('start', String(item.start))
      if (item.type) list.setAttribute('type', item.type)
      if (top) top.list.lastElementChild!.append(list)
      else roots.push(list)
      top = { first: item, list }
      open.push(top)
    }

    const li = doc.createElement('li')
    li.append(...item.content)
    top.list.append(li)
  }

  return roots
}

/** A walk, because spreading `children` is quadratic on a long list in some DOMs. */
const childrenOf = (parent: Element): Element[] => {
  const all: Element[] = []
  for (let el = parent.firstElementChild; el; el = el.nextElementSibling) all.push(el)
  return all
}

/** Groups matching elements that follow each other. */
const siblingRuns = (all: Element[], matches: (el: Element) => boolean): Element[][] => {
  const seen = new Set<Element>()
  return all.flatMap((first) => {
    if (seen.has(first)) return []
    const run = [first]
    for (let next = first.nextElementSibling; next && matches(next);) {
      run.push(next)
      next = next.nextElementSibling
    }
    run.forEach((el) => seen.add(el))
    return [run]
  })
}

const replaceRun = (doc: Document, run: Element[], items: ListItem[]) => {
  run[0].before(...buildLists(doc, items))
  run.forEach((el) => el.remove())
}

// Desktop Word: one paragraph per item, with the level in `mso-list` and the marker as text.
const WORD_LEVEL = /mso-list:\s*(l\d+)\s+level(\d+)/i
const WORD_MARKER = /mso-list:\s*ignore/i
const BULLET_FONT = /font-family:\s*["']?(wingdings|symbol)/i

const styleOf = (el: Element) => el.getAttribute('style') ?? ''

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50 }

const romanValue = (text: string) =>
  [...text.toLowerCase()]
    .map((char) => ROMAN[char])
    .reduce((sum, value, i, all) => sum + (value < (all[i + 1] ?? 0) ? -value : value), 0)

type Kind = Pick<ListItem, 'ordered' | 'type' | 'start'>

const BULLET: Kind = { ordered: false, type: null, start: 1 }

const isBulletFont = (marker: Element) => {
  for (let el: Element | null = marker; el && el.tagName !== 'P'; el = el.parentElement) {
    if (BULLET_FONT.test(styleOf(el))) return true
  }
  return false
}

/**
 * `3.`, `b)` and `iv.` are numbers, and one glyph is a bullet. A list cannot show any other
 * marker, such as `Step 1:`, so that one gives null and its paragraph stays text.
 */
const readWordMarker = (el: Element | undefined): Kind | null => {
  const marker = el?.textContent?.replace(/\s/g, '') ?? ''
  if (!marker) return BULLET
  const match = /^\(?((?:\d+\.)*\d+|[ivxl]+|[a-z])([.)])?$/i.exec(marker)
  if (!match || !(match[2] || match[1].includes('.'))) {
    // Wingdings draws some letters as bullets; a digit of any script is never one.
    const glyph =
      marker === 'o' ||
      !/[\p{L}\p{N}]/u.test(marker) ||
      (!/\p{N}/u.test(marker) && isBulletFont(el!))
    return marker.length === 1 && glyph ? BULLET : null
  }
  const token = match[1].split('.').at(-1)!
  if (/^\d+$/.test(token)) return { ordered: true, type: null, start: Number(token) }

  const lower = token === token.toLowerCase()
  // A lone `v` or `c` is a letter; only `i` and longer strings are read as roman.
  if (/^[ivxl]+$/i.test(token) && (token.length > 1 || token.toLowerCase() === 'i')) {
    return { ordered: true, type: lower ? 'i' : 'I', start: romanValue(token) }
  }
  return { ordered: true, type: lower ? 'a' : 'A', start: token.toLowerCase().charCodeAt(0) - 96 }
}

const readWordItem = (paragraph: Element) => {
  const level = WORD_LEVEL.exec(styleOf(paragraph))
  if (!level) return null
  const marker = [...paragraph.querySelectorAll('[style]')].find((el) =>
    WORD_MARKER.test(styleOf(el))
  )
  const kind = readWordMarker(marker)
  return kind && { marker, listId: level[1], level: Number(level[2]), ...kind }
}

/** `i.` then `j.` are the ninth and tenth letters, not a roman one. */
const readLetterI = (items: ListItem[]) => {
  items.forEach((item, index) => {
    if (item.start !== 1 || item.type?.toLowerCase() !== 'i') return
    let at = index + 1
    while (items[at] && items[at].level > item.level) at += 1
    const next = items[at]
    const letter = item.type === 'i' ? 'a' : 'A'
    if (next?.listId !== item.listId || next.type !== letter || next.start !== 10) return
    item.type = letter
    item.start = 9
  })
}

const convertWordParagraphs = (doc: Document): boolean => {
  const found = new Map<Element, NonNullable<ReturnType<typeof readWordItem>>>()
  for (const paragraph of doc.body.querySelectorAll('p')) {
    const item = readWordItem(paragraph)
    if (item) found.set(paragraph, item)
  }

  for (const run of siblingRuns([...found.keys()], (el) => found.has(el))) {
    const items = run.map((paragraph) => {
      const { marker, ...item } = found.get(paragraph)!
      marker?.remove()
      const body = doc.createElement('p')
      body.append(...paragraph.childNodes)
      return { ...item, content: [body] }
    })
    readLetterI(items)
    replaceRun(doc, run, items)
  }

  return found.size > 0
}

// Word for the web: every level is a list of its own, side by side in wrapper blocks.
const isWordWrapper = (el: Element) => el.classList.contains('ListContainerWrapper')

const LIST_STYLE_TYPES: Record<string, string> = {
  'lower-alpha': 'a',
  'upper-alpha': 'A',
  'lower-roman': 'i',
  'upper-roman': 'I'
}

const convertWordOnline = (doc: Document): boolean => {
  const found = [...doc.body.querySelectorAll('.ListContainerWrapper')].filter((wrapper) =>
    wrapper.querySelector('li[data-aria-level]')
  )

  for (const run of siblingRuns(found, isWordWrapper)) {
    const items = run.flatMap((wrapper) =>
      [...wrapper.querySelectorAll('li')].map((li) => {
        const list = li.parentElement!
        const ordered = list.tagName === 'OL'
        // Word adds an end-of-paragraph span that holds one hard space.
        li.querySelectorAll('span.EOP').forEach((span) => {
          if (!span.textContent?.trim()) span.remove()
        })
        return {
          level: Number(li.getAttribute('data-aria-level')) || 1,
          ordered,
          type: (ordered && LIST_STYLE_TYPES[(list as HTMLElement).style.listStyleType]) || null,
          start: (ordered && Number(list.getAttribute('start'))) || 1,
          listId: li.getAttribute('data-listid') ?? '',
          content: [...li.childNodes]
        }
      })
    )
    replaceRun(doc, run, items)
  }

  return found.length > 0
}

// Checklists: GitHub and Notion write an input, Google Docs a role and a picture.
const TEXT_MARKER = /^\s*\[([ xX]?)\](?:\s+|$)/

type Box = { checked: boolean; fromText?: boolean; remove: () => void }

/** True when `node` belongs to `li` itself and not to a sub-list. */
const isOwn = (li: Element, node: Element) => node.closest('li') === li

/** The first text of the item that is not blank. */
const firstText = (li: Element): Text | null => {
  const walker = li.ownerDocument.createTreeWalker(li, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.trim()) return node as Text
  }
  return null
}

const readBox = (li: Element): Box | null => {
  if (li.getAttribute('data-type') === 'taskItem') return null

  if (li.getAttribute('role') === 'checkbox') {
    const checked = li.getAttribute('aria-checked') === 'true'
    return {
      checked,
      remove: () => {
        li.querySelectorAll('img[aria-roledescription="checkbox"]').forEach((img) => {
          if (isOwn(li, img)) img.remove()
        })
        if (!checked) return
        // Google Docs strikes a checked line by itself; the box already says it.
        li.querySelectorAll('[style*="line-through"]').forEach((el) => {
          if (!isOwn(li, el)) return
          el.setAttribute(
            'style',
            styleOf(el).replace(/text-decoration[\w-]*:\s*line-through;?/g, '')
          )
        })
      }
    }
  }

  const text = firstText(li)
  const input = li.querySelector('input[type="checkbox"]')
  if (
    input &&
    isOwn(li, input) &&
    !(text && input.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_PRECEDING)
  ) {
    return { checked: input.hasAttribute('checked'), remove: () => input.remove() }
  }

  const marker = text && TEXT_MARKER.exec(text.data)
  if (!marker || !isOwn(li, text.parentElement!) || text.parentElement!.closest('code, pre')) {
    return null
  }
  return {
    checked: marker[1].toLowerCase() === 'x',
    fromText: true,
    remove: () => (text.data = text.data.slice(marker[0].length))
  }
}

const toTaskItem = (li: Element, box: Box) => {
  box.remove()
  // TaskItem reads the first `div` as the content, so the content gets one of its own.
  const body = li.ownerDocument.createElement('div')
  body.append(...li.childNodes)
  li.append(body)
  li.setAttribute('data-type', 'taskItem')
  li.setAttribute('data-checked', String(box.checked))
}

/**
 * The schema has no mixed list, so a list splits into runs of checked and plain items. It has no
 * numbered checklist either: a box wins over its number, and the plain items keep theirs.
 */
const convertChecklist = (list: Element): boolean => {
  // Google Docs puts a sub-list beside its item, not inside it. A stray `br` must not stop that.
  const nestStrays = () => {
    for (const child of childrenOf(list)) {
      const previous = child.previousElementSibling
      if (child.tagName === 'BR') child.remove()
      else if (/^[OU]L$/.test(child.tagName) && previous?.tagName === 'LI') previous.append(child)
    }
  }

  const items = childrenOf(list).filter((child) => child.tagName === 'LI')
  let boxes = items.map(readBox)
  // Brackets alone count only when the whole list has boxes.
  if (!boxes.every(Boolean)) boxes = boxes.map((box) => (box?.fromText ? null : box))
  if (!boxes.some(Boolean)) return false

  nestStrays()
  const doc = list.ownerDocument
  const start = Number(list.getAttribute('start') ?? 1)
  const parts: ChildNode[] = []
  let part: Element | null = null
  let index = 0

  for (let node = list.firstChild, next; node; node = next) {
    next = node.nextSibling
    if (node.nodeName !== 'LI') {
      // Anything else keeps its place, or the paste loses it.
      if (node.nodeName === '#text' ? node.textContent!.trim() : node.nodeName !== '#comment') {
        parts.push(node)
        part = null
      }
      continue
    }
    const li = node as Element
    const box = boxes[index]
    if (!part || (part.getAttribute('data-type') === 'taskList') !== Boolean(box)) {
      part = box ? doc.createElement('ul') : (list.cloneNode(false) as Element)
      if (box) part.setAttribute('data-type', 'taskList')
      else if (part.tagName === 'OL' && start + index !== 1) {
        part.setAttribute('start', String(start + index))
      }
      parts.push(part)
    }
    if (box) toTaskItem(li, box)
    part.append(li)
    index++
  }

  list.replaceWith(...parts)
  return true
}

export const normalizePastedListHtml = (html: string): string => {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const word = [convertWordParagraphs(doc), convertWordOnline(doc)]
  const boxes = [...doc.body.querySelectorAll('ul, ol')].map(convertChecklist)
  return [...word, ...boxes].some(Boolean) ? doc.documentElement.outerHTML : html
}
