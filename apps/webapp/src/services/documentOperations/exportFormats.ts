import { Icons } from '@icons'

import type { ExportFormatDescriptor } from './types'

/**
 * Canonical export format list shared across `ImportExportSection` and `documentActions`.
 * Kept in a zero-Supabase / zero-transport leaf so `documentActions` (imported by `CommandJump`
 * on Home `/`) never pulls document REST or export modules into the initial Home bundle.
 */
export const EXPORT_FORMATS: readonly ExportFormatDescriptor[] = [
  {
    format: 'docx',
    label: 'Word',
    hint: '.docx',
    icon: Icons.fileText,
    keywords: ['download', 'export', 'word', 'docx', 'document']
  },
  {
    format: 'md',
    label: 'Markdown',
    hint: '.md',
    icon: Icons.code,
    keywords: ['download', 'export', 'markdown', 'md']
  },
  // Word and OpenDocument share a glyph on purpose — the registry has no per-format
  // icon, and the label plus extension already separates them.
  {
    format: 'odt',
    label: 'OpenDocument',
    hint: '.odt',
    icon: Icons.fileText,
    keywords: ['download', 'export', 'opendocument', 'odt', 'libreoffice']
  }
]
