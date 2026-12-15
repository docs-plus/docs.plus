import {
  ariaKeyShortcuts,
  formatModKey,
  formatShortcut,
  formatShortcutHint,
  isEditableShortcutTarget,
  isModShortcut,
  matchesShortcut,
  resolveShortcutChords,
  resolveShortcutLabels,
  SHORTCUT_HELP_GROUPS,
  type ShortcutPlatform,
  SHORTCUTS
} from './shortcuts'

interface FakeKeyEventInit {
  key?: string
  code?: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  repeat?: boolean
  isComposing?: boolean
  altGraph?: boolean
}

function makeKeyEvent(init: FakeKeyEventInit): KeyboardEvent {
  return {
    key: init.key ?? '',
    code: init.code ?? '',
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    repeat: init.repeat ?? false,
    isComposing: init.isComposing ?? false,
    getModifierState: (modifier: string) => modifier === 'AltGraph' && Boolean(init.altGraph)
  } as unknown as KeyboardEvent
}

describe('shortcut matching', () => {
  describe('isModShortcut', () => {
    it('enforces strict platform primary modifier (Meta on Apple, Ctrl on Windows/Linux)', () => {
      const metaK = makeKeyEvent({ key: 'k', code: 'KeyK', metaKey: true })
      const ctrlK = makeKeyEvent({ key: 'k', code: 'KeyK', ctrlKey: true })
      const bothK = makeKeyEvent({ key: 'k', code: 'KeyK', metaKey: true, ctrlKey: true })

      expect(isModShortcut(metaK, 'k', { platform: 'apple' })).toBe(true)
      expect(isModShortcut(ctrlK, 'k', { platform: 'apple' })).toBe(false)
      expect(isModShortcut(bothK, 'k', { platform: 'apple' })).toBe(false)

      expect(isModShortcut(ctrlK, 'k', { platform: 'windows' })).toBe(true)
      expect(isModShortcut(metaK, 'k', { platform: 'windows' })).toBe(false)
      expect(isModShortcut(bothK, 'k', { platform: 'windows' })).toBe(false)

      expect(isModShortcut(ctrlK, 'k', { platform: 'other' })).toBe(true)
      expect(isModShortcut(metaK, 'k', { platform: 'other' })).toBe(false)
    })

    it('matches macOS Option-composed characters and non-Latin layouts via Key* code fallback', () => {
      // macOS Option+Cmd+M yields event.key === 'µ' with event.code === 'KeyM'
      const macOptionM = makeKeyEvent({
        key: 'µ',
        code: 'KeyM',
        metaKey: true,
        altKey: true
      })
      expect(isModShortcut(macOptionM, 'm', { alt: true, platform: 'apple' })).toBe(true)

      // macOS Option+Shift+Cmd+C yields 'Ç'
      const macOptionShiftC = makeKeyEvent({
        key: 'Ç',
        code: 'KeyC',
        metaKey: true,
        altKey: true,
        shiftKey: true
      })
      expect(
        isModShortcut(macOptionShiftC, 'c', { alt: true, shift: true, platform: 'apple' })
      ).toBe(true)

      // Non-Latin (Cyrillic) keyboard layout falls back to KeyK
      const cyrillicModK = makeKeyEvent({
        key: 'л',
        code: 'KeyK',
        ctrlKey: true,
        shiftKey: true
      })
      expect(isModShortcut(cyrillicModK, 'k', { shift: true, platform: 'windows' })).toBe(true)
    })

    it('prefers Latin event.key over event.code so Dvorak/AZERTY letters remain logical', () => {
      // On Dvorak, logical 'u' sits on physical KeyF
      const dvorakU = makeKeyEvent({ key: 'u', code: 'KeyF', metaKey: true })
      expect(isModShortcut(dvorakU, 'u', { platform: 'apple' })).toBe(true)
      expect(isModShortcut(dvorakU, 'f', { platform: 'apple' })).toBe(false)
    })

    it('matches Digit0–Digit6 including macOS Option-composed symbols', () => {
      const macOptionSymbols = ['º', '¡', '™', '£', '¢', '∞', '§'] as const
      macOptionSymbols.forEach((symbol, digit) => {
        const ev = makeKeyEvent({
          key: symbol,
          code: `Digit${digit}`,
          metaKey: true,
          altKey: true
        })
        expect(isModShortcut(ev, String(digit), { alt: true, platform: 'apple' })).toBe(true)
        const otherDigit = String((digit + 1) % 7)
        expect(isModShortcut(ev, otherDigit, { alt: true, platform: 'apple' })).toBe(false)
      })

      const plainDigit = makeKeyEvent({ key: '2', code: 'Digit2', ctrlKey: true, altKey: true })
      expect(isModShortcut(plainDigit, '2', { alt: true, platform: 'windows' })).toBe(true)
      expect(isModShortcut(plainDigit, '3', { alt: true, platform: 'windows' })).toBe(false)
    })

    it('rejects Windows AltGr on alt shortcuts while allowing real Left Ctrl+Alt', () => {
      const altGrM = makeKeyEvent({
        key: 'µ',
        code: 'KeyM',
        ctrlKey: true,
        altKey: true,
        altGraph: true
      })
      const altGrZero = makeKeyEvent({
        key: '}',
        code: 'Digit0',
        ctrlKey: true,
        altKey: true,
        altGraph: true
      })
      const leftCtrlAltM = makeKeyEvent({
        key: 'm',
        code: 'KeyM',
        ctrlKey: true,
        altKey: true,
        altGraph: false
      })

      expect(isModShortcut(altGrM, 'm', { alt: true, platform: 'windows' })).toBe(false)
      expect(isModShortcut(altGrZero, '0', { alt: true, platform: 'windows' })).toBe(false)
      expect(isModShortcut(leftCtrlAltM, 'm', { alt: true, platform: 'windows' })).toBe(true)
    })

    it('ignores composing events and auto-repeat unless repeat is opted in', () => {
      const composing = makeKeyEvent({ key: 'f', code: 'KeyF', metaKey: true, isComposing: true })
      const repeated = makeKeyEvent({ key: 'f', code: 'KeyF', metaKey: true, repeat: true })

      expect(isModShortcut(composing, 'f', { platform: 'apple' })).toBe(false)
      expect(isModShortcut(composing, 'f', { platform: 'apple', repeat: true })).toBe(false)
      expect(isModShortcut(repeated, 'f', { platform: 'apple' })).toBe(false)
      expect(isModShortcut(repeated, 'f', { platform: 'apple', repeat: true })).toBe(true)
    })

    it('matches named keys like Enter symmetrically across platforms', () => {
      const macCmdEnter = makeKeyEvent({ key: 'Enter', code: 'Enter', metaKey: true })
      const winCtrlEnter = makeKeyEvent({ key: 'Enter', code: 'Enter', ctrlKey: true })

      expect(isModShortcut(macCmdEnter, 'Enter', { platform: 'apple' })).toBe(true)
      expect(isModShortcut(winCtrlEnter, 'Enter', { platform: 'apple' })).toBe(false)
      expect(isModShortcut(winCtrlEnter, 'Enter', { platform: 'windows' })).toBe(true)
      expect(isModShortcut(macCmdEnter, 'Enter', { platform: 'windows' })).toBe(false)
    })
  })

  describe('matchesShortcut', () => {
    it('protects QWERTZ/Nordic Mod+- zoom-out while allowing non-Latin physical Slash for Mod+/', () => {
      const usSlash = makeKeyEvent({ key: '/', code: 'Slash', metaKey: true })
      const cyrillicSlash = makeKeyEvent({ key: '.', code: 'Slash', ctrlKey: true })
      const qwertzZoomOut = makeKeyEvent({ key: '-', code: 'Slash', metaKey: true })
      const nordicWinZoomOut = makeKeyEvent({ key: '-', code: 'Slash', ctrlKey: true })

      expect(matchesShortcut(usSlash, SHORTCUTS.help, { platform: 'apple' })).toBe(true)
      expect(matchesShortcut(cyrillicSlash, SHORTCUTS.help, { platform: 'windows' })).toBe(true)
      expect(matchesShortcut(qwertzZoomOut, SHORTCUTS.help, { platform: 'apple' })).toBe(false)
      expect(matchesShortcut(nordicWinZoomOut, SHORTCUTS.help, { platform: 'windows' })).toBe(false)
    })

    it('matches theme flip, shifted punctuation (Period/Comma), NumpadEnter, and Alt+Arrow chords', () => {
      expect(
        matchesShortcut(
          makeKeyEvent({ key: 'L', code: 'KeyL', metaKey: true, shiftKey: true }),
          SHORTCUTS.flipTheme,
          { platform: 'apple' }
        )
      ).toBe(true)
      expect(
        matchesShortcut(
          makeKeyEvent({ key: '>', code: 'Period', metaKey: true, shiftKey: true }),
          SHORTCUTS.chatToggle,
          { platform: 'apple' }
        )
      ).toBe(true)
      expect(
        matchesShortcut(
          makeKeyEvent({ key: '<', code: 'Comma', ctrlKey: true, shiftKey: true }),
          SHORTCUTS.chatDetails,
          { platform: 'windows' }
        )
      ).toBe(true)
      expect(
        matchesShortcut(
          makeKeyEvent({ key: 'Enter', code: 'NumpadEnter', metaKey: true, shiftKey: true }),
          SHORTCUTS.chatFull,
          { platform: 'apple' }
        )
      ).toBe(true)
      expect(
        matchesShortcut(
          makeKeyEvent({ key: 'ArrowDown', code: 'ArrowDown', altKey: true }),
          SHORTCUTS.channelStep,
          { platform: 'apple' }
        )
      ).toBe(true)
      expect(
        matchesShortcut(
          makeKeyEvent({ key: 'ArrowUp', code: 'ArrowUp', altKey: true, shiftKey: true }),
          SHORTCUTS.channelStep,
          { platform: 'apple' }
        )
      ).toBe(false)
      expect(
        matchesShortcut(
          makeKeyEvent({ key: 'ArrowUp', code: 'ArrowUp', altKey: true, shiftKey: true }),
          SHORTCUTS.channelStepUnread,
          { platform: 'apple' }
        )
      ).toBe(true)
    })
  })

  describe('isEditableShortcutTarget', () => {
    afterEach(() => {
      document.body.innerHTML = ''
    })

    it('blocks native form controls and contenteditable hosts while honoring contenteditable="false" and allowContentEditable', () => {
      const input = document.createElement('input')
      const textarea = document.createElement('textarea')
      const select = document.createElement('select')
      const button = document.createElement('button')
      const readOnlyPad = document.createElement('div')
      readOnlyPad.setAttribute('contenteditable', 'false')
      const editablePad = document.createElement('div')
      editablePad.setAttribute('contenteditable', 'true')
      const editableChild = document.createElement('span')
      editablePad.appendChild(editableChild)

      const composerWrapper = document.createElement('div')
      composerWrapper.setAttribute('data-chatroom-editor', '')
      const composerEditable = document.createElement('div')
      composerEditable.setAttribute('contenteditable', 'true')
      composerWrapper.appendChild(composerEditable)

      const combobox = document.createElement('div')
      combobox.setAttribute('role', 'combobox')

      document.body.append(
        input,
        textarea,
        select,
        button,
        readOnlyPad,
        editablePad,
        composerWrapper,
        combobox
      )

      expect(isEditableShortcutTarget(null)).toBe(false)
      expect(isEditableShortcutTarget(button)).toBe(false)
      expect(isEditableShortcutTarget(readOnlyPad)).toBe(false)
      expect(isEditableShortcutTarget(input)).toBe(true)
      expect(isEditableShortcutTarget(textarea)).toBe(true)
      expect(isEditableShortcutTarget(select)).toBe(true)
      expect(isEditableShortcutTarget(editableChild)).toBe(true)
      expect(isEditableShortcutTarget(composerEditable)).toBe(true)

      // Allowlisting only chatroom composer leaves pad editor and inputs blocked.
      const allowComposer = (host: Element) => host.closest('[data-chatroom-editor]') !== null
      expect(
        isEditableShortcutTarget(composerEditable, { allowContentEditable: allowComposer })
      ).toBe(false)
      expect(isEditableShortcutTarget(editableChild, { allowContentEditable: allowComposer })).toBe(
        true
      )
      expect(isEditableShortcutTarget(input, { allowContentEditable: allowComposer })).toBe(true)

      // ARIA widgets opt-in via includeAriaWidgets.
      expect(isEditableShortcutTarget(combobox)).toBe(false)
      expect(isEditableShortcutTarget(combobox, { includeAriaWidgets: true })).toBe(true)
    })
  })
})

describe('formatShortcut, formatShortcutHint & ariaKeyShortcuts', () => {
  it('formats Apple shortcuts in canonical ⌃⌥⇧⌘ order with no + separators', () => {
    expect(formatModKey('apple')).toBe('⌘')
    expect(formatShortcut('Mod+B', 'apple')).toBe('⌘B')
    expect(formatShortcut('Mod+Shift+K', 'apple')).toBe('⇧⌘K')
    expect(formatShortcut('Mod+Alt+M', 'apple')).toBe('⌥⌘M')
    expect(formatShortcut('Mod+Shift+Enter', 'apple')).toBe('⇧⌘↵')
    expect(formatShortcut('Mod+Shift+V', 'apple')).toBe('⇧⌘V')
    expect(formatShortcut('Mod+Alt+Shift+C', 'apple')).toBe('⌥⇧⌘C')
    expect(formatShortcut('Ctrl+Alt+Shift+Mod+X', 'apple')).toBe('⌃⌥⇧⌘X')
    expect(formatShortcut('Mod+\\', 'apple')).toBe('⌘\\')
    expect(formatShortcut('Shift+Enter', 'apple')).toBe('⇧↵')
    expect(formatShortcut('Escape', 'apple')).toBe('Esc')
    expect(formatShortcut('Mod+Alt+0', 'apple')).toBe('⌥⌘0')
    expect(formatShortcutHint(SHORTCUTS.clearFormatting, 'apple')).toBe('⌘\\')
  })

  it('formats Windows/Linux shortcuts in Ctrl+Alt+Shift+* order', () => {
    expect(formatModKey('windows')).toBe('Ctrl')
    expect(formatModKey('other')).toBe('Ctrl')
    expect(formatShortcut('Mod+B', 'windows')).toBe('Ctrl+B')
    expect(formatShortcut('Mod+Shift+K', 'windows')).toBe('Ctrl+Shift+K')
    expect(formatShortcut('Mod+Alt+M', 'windows')).toBe('Ctrl+Alt+M')
    expect(formatShortcut('Mod+Shift+Enter', 'windows')).toBe('Ctrl+Shift+Enter')
    expect(formatShortcut('Mod+Shift+V', 'other')).toBe('Ctrl+Shift+V')
    expect(formatShortcut('Mod+Alt+Shift+C', 'windows')).toBe('Ctrl+Alt+Shift+C')
    expect(formatShortcut('Ctrl+Mod+X', 'windows')).toBe('Ctrl+X')
    expect(formatShortcut('Shift+Enter', 'windows')).toBe('Shift+Enter')
    expect(formatShortcut('Escape', 'windows')).toBe('Esc')
    expect(formatShortcutHint(SHORTCUTS.clearFormatting, 'windows')).toBe('Ctrl+\\ or Ctrl+Space')
  })

  it('formats WAI-ARIA aria-keyshortcuts tokens with zero Mac glyphs', () => {
    expect(ariaKeyShortcuts('Mod+Alt+M', 'apple')).toBe('Meta+Alt+M')
    expect(ariaKeyShortcuts('Mod+Alt+M', 'windows')).toBe('Control+Alt+M')
    expect(ariaKeyShortcuts('Mod+Shift+Enter', 'apple')).toBe('Meta+Shift+Enter')
    expect(ariaKeyShortcuts('Mod+Shift+Enter', 'windows')).toBe('Control+Shift+Enter')
    expect(ariaKeyShortcuts('Mod+Alt+Shift+C', 'apple')).toBe('Meta+Alt+Shift+C')
    expect(ariaKeyShortcuts('Mod+Alt+Shift+C', 'windows')).toBe('Control+Alt+Shift+C')
    expect(ariaKeyShortcuts(SHORTCUTS.clearFormatting, 'apple')).toBe('Meta+\\')
    expect(ariaKeyShortcuts(SHORTCUTS.clearFormatting, 'windows')).toBe('Control+\\ Control+Space')
    expect(ariaKeyShortcuts('Escape', 'apple')).toBe('Escape')
    expect(ariaKeyShortcuts('Mod++', 'apple')).toBe('Meta+Plus')

    const sample = ariaKeyShortcuts(['Mod+Alt+Shift+Enter', 'Ctrl+Mod+K'], 'apple')
    expect(sample).not.toMatch(/[⌘⌥⇧⌃↵]/)
  })
})

describe('SHORTCUTS & SHORTCUT_HELP_GROUPS catalog invariants', () => {
  it('resolves every help-group item from canonical SHORTCUTS with zero accidental chord collisions', () => {
    const platforms: readonly ShortcutPlatform[] = ['apple', 'windows', 'other']
    const seenIds = new Set<string>()
    const allItems = SHORTCUT_HELP_GROUPS.flatMap((group) => group.items)

    for (const item of allItems) {
      expect(SHORTCUTS).toHaveProperty(item.id)
      expect(seenIds.has(item.id)).toBe(false)
      seenIds.add(item.id)
    }

    for (const platform of platforms) {
      const chordOwners = new Map<string, string>()

      for (const item of allItems) {
        const chords = resolveShortcutChords(SHORTCUTS[item.id], platform)
        const labels = resolveShortcutLabels(item, platform)
        expect(chords.length).toBeGreaterThan(0)
        expect(labels.length).toBe(chords.length)
        for (const label of labels) {
          expect(label.trim().length).toBeGreaterThan(0)
        }

        for (const chord of chords) {
          const normalized = ariaKeyShortcuts(chord, platform)
          const existing = chordOwners.get(normalized)
          expect(existing).toBeUndefined()
          chordOwners.set(normalized, item.id)
        }
      }

      // Non-alias extra canonical chords (headings 1–6 and plain-text paste) must also stay collision-free.
      const extraCanonicalIds = [
        'heading1',
        'heading2',
        'heading3',
        'heading4',
        'heading5',
        'heading6',
        'pastePlainText'
      ] as const
      for (const id of extraCanonicalIds) {
        const normalized = ariaKeyShortcuts(SHORTCUTS[id], platform)
        expect(chordOwners.get(normalized)).toBeUndefined()
        chordOwners.set(normalized, id)
      }
    }
  })
})
