import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'

import { collectBlockClientIds } from './index'

const asClient = (
  clientId: number,
  mutate: (fragment: Y.XmlFragment) => void,
  base?: Uint8Array
): Uint8Array => {
  const ydoc = new Y.Doc()
  try {
    ydoc.clientID = clientId
    if (base) Y.applyUpdate(ydoc, base)
    mutate(ydoc.getXmlFragment('default'))
    return Y.encodeStateAsUpdate(ydoc)
  } finally {
    ydoc.destroy()
  }
}

const withTaskItem = (checked: string) => (fragment: Y.XmlFragment) => {
  const list = new Y.XmlElement('taskList')
  const item = new Y.XmlElement('taskItem')
  item.setAttribute('checked', checked)
  const body = new Y.XmlElement('paragraph')
  body.insert(0, [new Y.XmlText('ship it')])
  item.insert(0, [body])
  list.insert(0, [item])
  fragment.insert(0, [list])
}

const setNestedAttr = (key: string, value: string) => (fragment: Y.XmlFragment) => {
  const list = fragment.get(0) as Y.XmlElement
  const item = list.get(0) as Y.XmlElement
  item.setAttribute(key, value)
}

describe('collectBlockClientIds', () => {
  test('credits nested non-volatile attribute editors and ignores toc-id, keyId, and colwidth rewrites', () => {
    const base = asClient(1001, withTaskItem('false'))
    const toggled = asClient(2002, setNestedAttr('checked', 'true'), base)
    const tocRewrite = asClient(3003, setNestedAttr('toc-id', 'regen'), toggled)
    const keyRewrite = asClient(4004, setNestedAttr('keyId', 'k-regen'), tocRewrite)
    const colResize = asClient(5005, setNestedAttr('colwidth', '240'), keyRewrite)

    const ydoc = new Y.Doc()
    try {
      Y.applyUpdate(ydoc, colResize)
      expect(collectBlockClientIds(ydoc, 1)).toEqual([[1001, 2002]])
      // Non-owning read: caller's Y.Doc stays alive after inspection.
      expect(ydoc.getXmlFragment('default').length).toBe(1)
    } finally {
      ydoc.destroy()
    }
  })

  test('returns null when live Y roots do not match expectedBlockCount', () => {
    const base = asClient(1001, withTaskItem('false'))
    const ydoc = new Y.Doc()
    try {
      Y.applyUpdate(ydoc, base)
      expect(collectBlockClientIds(ydoc, 2)).toBeNull()
    } finally {
      ydoc.destroy()
    }
  })
})
