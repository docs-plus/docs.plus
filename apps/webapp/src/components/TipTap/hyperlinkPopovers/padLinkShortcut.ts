import { Extension } from '@tiptap/core'

/**
 * On a phone the link sheet makes the extension's Mod+K return false, so the browser would act
 * on the key too. Priority stays below Hyperlink, which therefore still runs first.
 */
export const PadLinkShortcut = Extension.create({
  name: 'padLinkShortcut',
  addKeyboardShortcuts: () => ({ 'Mod-k': () => true })
})
