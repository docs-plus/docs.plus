import { isiOS, isMacOS } from '@tiptap/core'

/** The keys that @tiptap/core src/extensions/keymap.ts sends to its Backspace and Delete handlers. */
export function joinKeys(
  backward: () => boolean,
  forward: () => boolean
): Record<string, () => boolean> {
  const keys: Record<string, () => boolean> = {
    Backspace: backward,
    'Mod-Backspace': backward,
    'Shift-Backspace': backward,
    Delete: forward,
    'Mod-Delete': forward
  }
  if (isiOS() || isMacOS()) {
    Object.assign(keys, {
      'Ctrl-h': backward,
      'Alt-Backspace': backward,
      'Ctrl-d': forward,
      'Ctrl-Alt-Backspace': forward,
      'Alt-Delete': forward,
      'Alt-d': forward
    })
  }
  return keys
}
