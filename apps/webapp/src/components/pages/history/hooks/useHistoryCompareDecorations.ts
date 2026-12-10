import { isHistorySyncError } from '@components/pages/history/helpers'
import { decodeHistorySnapshot } from '@components/pages/history/historyDecodeCache'
import type {
  CompareChangeStep,
  HistorySectionScopeState,
  SectionCompareStatus,
  SectionLookupResult
} from '@components/pages/history/types'
import {
  buildActiveCompareStepDecoration,
  buildCompareDecorations
} from '@components/pages/history/utils/compareDecorations'
import {
  buildSectionFocusDecorations,
  createHistorySectionFoldSession,
  revealFoldedSectionsAtPos
} from '@components/pages/history/utils/historySectionFocus'
import {
  captureRestoreScrollAnchor,
  createHistoryScrollCoordinator
} from '@components/pages/history/utils/historySectionScroll'
import {
  createMetaDecorationPlugin,
  dispatchDecorationSet
} from '@components/pages/history/utils/metaDecorationPlugin'
import { lookupUniqueSectionRanges } from '@components/pages/history/utils/sectionRanges'
import * as toast from '@components/toast'
import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { exitCompareState, useHistoryStore, useStore } from '@stores'
import type { Node as PMNode } from '@tiptap/pm/model'
import { PluginKey } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'
import { prefersReducedMotion } from '@utils/motion'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

const historySectionFocusPluginKey = new PluginKey<DecorationSet>('historySectionFocus')
const historyComparePluginKey = new PluginKey<DecorationSet>('historyCompare')
const historyCompareActiveStepPluginKey = new PluginKey<DecorationSet>('historyCompareActiveStep')

const SECTION_STATUS_ANNOUNCEMENTS: Record<Exclude<SectionCompareStatus, 'changed'>, string> = {
  unchanged: 'This section did not change between these versions.',
  'subheadings-only': 'Only sub-headings changed in this section.',
  added: 'This section was added in this version.',
  'not-in-active': 'This section is not in the viewed version.',
  duplicate: 'Duplicate section ID in this version.'
}

type SectionScopePatch = Partial<
  Pick<
    HistorySectionScopeState,
    'sectionStatus' | 'hasSubheadings' | 'headingText' | 'includeSubheadings'
  >
>

function buildSectionScopePatch(
  lookup: SectionLookupResult,
  compareActive: boolean
): SectionScopePatch | null {
  if (lookup.status === 'found') {
    return compareActive
      ? { headingText: lookup.ranges.headingText }
      : {
          sectionStatus: null,
          hasSubheadings: lookup.ranges.hasSubheadings,
          headingText: lookup.ranges.headingText
        }
  }
  if (compareActive) return null
  return {
    sectionStatus: lookup.status === 'duplicate' ? 'duplicate' : 'not-in-active',
    hasSubheadings: false
  }
}

function patchSectionScope(
  scope: HistorySectionScopeState,
  patch: SectionScopePatch
): HistorySectionScopeState {
  const sectionStatus =
    patch.sectionStatus !== undefined ? patch.sectionStatus : scope.sectionStatus
  const hasSubheadings =
    patch.hasSubheadings !== undefined ? patch.hasSubheadings : scope.hasSubheadings
  const headingText = patch.headingText !== undefined ? patch.headingText : scope.headingText
  const includeSubheadings =
    patch.includeSubheadings !== undefined ? patch.includeSubheadings : scope.includeSubheadings
  if (
    scope.sectionStatus === sectionStatus &&
    scope.hasSubheadings === hasSubheadings &&
    scope.headingText === headingText &&
    scope.includeSubheadings === includeSubheadings
  ) {
    return scope
  }
  return { ...scope, sectionStatus, hasSubheadings, headingText, includeSubheadings }
}

function syncSectionScopeFromDoc(doc: PMNode, sectionTocId: string): SectionLookupResult {
  const lookup = lookupUniqueSectionRanges(doc, sectionTocId)
  useHistoryStore.setState((s) => {
    if (s.sectionScope.tocId !== sectionTocId) return s
    const patch = buildSectionScopePatch(lookup, s.compare.active)
    if (!patch) return s
    const nextScope = patchSectionScope(s.sectionScope, patch)
    return nextScope === s.sectionScope ? s : { sectionScope: nextScope }
  })
  return lookup
}

function clearDiffState(
  editor: Editor | null,
  sectionTocId: string | null,
  canReadDoc: boolean
): void {
  const cleanPatch: SectionScopePatch =
    sectionTocId && canReadDoc && editor && !editor.isDestroyed
      ? (buildSectionScopePatch(
          lookupUniqueSectionRanges(editor.state.doc, sectionTocId),
          false
        ) ?? { sectionStatus: null })
      : { sectionStatus: null }
  useHistoryStore.setState((s) => {
    const compareClear =
      s.compare.steps.length === 0 && s.compare.activeStepIndex === -1 && !s.compare.coarse
    const nextScope = patchSectionScope(s.sectionScope, {
      ...cleanPatch,
      includeSubheadings: s.sectionScope.includeSubheadingsUserChoice
        ? s.sectionScope.includeSubheadings
        : false
    })
    if (compareClear && nextScope === s.sectionScope) return s
    return {
      ...(compareClear
        ? {}
        : { compare: { ...s.compare, steps: [], activeStepIndex: -1, coarse: false } }),
      ...(nextScope === s.sectionScope ? {} : { sectionScope: nextScope })
    }
  })
}

export function useHistoryCompareDecorations(): void {
  const {
    editor,
    loading,
    appliedVersion,
    compareActive,
    compareBaseItem,
    activeVersion,
    sectionTocId,
    includeSubheadings,
    includeSubheadingsUserChoice,
    compareSteps,
    compareActiveStepIndex
  } = useHistoryStore(
    useShallow((s) => ({
      editor: s.editor,
      loading: s.loading,
      appliedVersion: s.appliedVersion,
      compareActive: s.compare.active,
      compareBaseItem: s.compare.baseItem,
      activeVersion: s.active?.version ?? null,
      sectionTocId: s.sectionScope.tocId,
      includeSubheadings: s.sectionScope.includeSubheadings,
      includeSubheadingsUserChoice: s.sectionScope.includeSubheadingsUserChoice,
      compareSteps: s.compare.steps,
      compareActiveStepIndex: s.compare.activeStepIndex
    }))
  )

  const { providerSyncing, providerStatus } = useStore(
    useShallow((s) => ({
      providerSyncing: s.settings.editor.providerSyncing,
      providerStatus: s.settings.providerStatus
    }))
  )

  const hideEditor =
    isHistorySyncError({ providerSyncing, providerStatus, loadingHistory: loading }) ||
    loading ||
    !editor

  const [scroll] = useState(createHistoryScrollCoordinator)
  const [foldSession] = useState(createHistorySectionFoldSession)
  const lastFocusDecoRef = useRef<{ doc: PMNode; key: string } | null>(null)
  const prevStepsRef = useRef<readonly CompareChangeStep[] | null>(null)

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.registerPlugin(createMetaDecorationPlugin(historySectionFocusPluginKey))
    editor.registerPlugin(createMetaDecorationPlugin(historyComparePluginKey))
    editor.registerPlugin(createMetaDecorationPlugin(historyCompareActiveStepPluginKey))
    return () => {
      lastFocusDecoRef.current = null
      prevStepsRef.current = null
      scroll.resetAll()
      foldSession.exit(editor)
      if (editor.isDestroyed) return
      editor.unregisterPlugin(historyCompareActiveStepPluginKey)
      editor.unregisterPlugin(historyComparePluginKey)
      editor.unregisterPlugin(historySectionFocusPluginKey)
    }
  }, [editor, foldSession, scroll])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (!sectionTocId) {
      scroll.resetSection()
      const compensateScroll = foldSession.isActive(editor)
        ? captureRestoreScrollAnchor(editor)
        : null
      lastFocusDecoRef.current = null
      dispatchDecorationSet(editor, historySectionFocusPluginKey, DecorationSet.empty)
      foldSession.exit(editor)
      compensateScroll?.()
      return
    }

    if (hideEditor || activeVersion == null || appliedVersion !== activeVersion) {
      scroll.cancelLanding()
      return
    }

    const lookup = syncSectionScopeFromDoc(editor.state.doc, sectionTocId)
    if (lookup.status !== 'found') {
      scroll.resetSection()
      lastFocusDecoRef.current = null
      dispatchDecorationSet(editor, historySectionFocusPluginKey, DecorationSet.empty)
      foldSession.revealMissing(editor)
      return
    }

    const { ranges } = lookup
    const showSubheadings = includeSubheadings && ranges.hasSubheadings
    const sectionKey = `section:${activeVersion}:${sectionTocId}`
    foldSession.sync(editor, { baseKey: sectionKey, ranges, sectionTocId, showSubheadings })

    const focusKey = `${sectionTocId}:${showSubheadings}`
    const currentDecos = historySectionFocusPluginKey.getState(editor.state)
    if (
      lastFocusDecoRef.current?.doc !== editor.state.doc ||
      lastFocusDecoRef.current.key !== focusKey ||
      !currentDecos ||
      currentDecos === DecorationSet.empty
    ) {
      const decos = buildSectionFocusDecorations(ranges, sectionTocId, includeSubheadings)
      dispatchDecorationSet(
        editor,
        historySectionFocusPluginKey,
        DecorationSet.create(editor.state.doc, decos)
      )
      lastFocusDecoRef.current = { doc: editor.state.doc, key: focusKey }
    }

    scroll.landOnSection(editor, sectionKey, ranges.headingPos)
  }, [
    editor,
    hideEditor,
    activeVersion,
    appliedVersion,
    sectionTocId,
    includeSubheadings,
    foldSession,
    scroll
  ])

  // Only forward `includeSubheadings` on explicit user choice so auto-expansion neither
  // triggers a redundant second diff nor leaks across version pairs.
  const requestedIncludeSubheadings = includeSubheadingsUserChoice ? includeSubheadings : false

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (!compareActive || !compareBaseItem) {
      scroll.resetWholeDoc()
      dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
      if (!compareActive) {
        clearDiffState(
          editor,
          sectionTocId,
          !hideEditor && activeVersion != null && appliedVersion === activeVersion
        )
      }
      return
    }

    if (activeVersion == null || hideEditor || appliedVersion !== activeVersion) return

    const capturedDoc = editor.state.doc
    const decodedA = decodeHistorySnapshot(compareBaseItem.version, compareBaseItem.data)
    const result = decodedA
      ? buildCompareDecorations(editor.schema, decodedA.doc, capturedDoc, {
          sectionTocId,
          includeSubheadings: requestedIncludeSubheadings,
          includeSubheadingsUserChoice
        })
      : null
    if (!result || 'error' in result) {
      dispatchDecorationSet(editor, historyComparePluginKey, DecorationSet.empty)
      exitCompareState()
      clearDiffState(editor, sectionTocId, true)
      toast.Error("Can't compare this version")
      return
    }

    dispatchDecorationSet(
      editor,
      historyComparePluginKey,
      result.decorations.length > 0
        ? DecorationSet.create(capturedDoc, result.decorations)
        : DecorationSet.empty
    )

    useHistoryStore.setState((s) => ({
      compare: {
        ...s.compare,
        steps: result.steps,
        activeStepIndex: result.steps.length > 0 ? 0 : -1,
        coarse: result.coarse
      },
      sectionScope:
        sectionTocId && s.sectionScope.tocId === sectionTocId
          ? patchSectionScope(s.sectionScope, {
              sectionStatus: result.sectionStatus,
              hasSubheadings: result.hasSubheadings,
              headingText: result.sectionHeadingText ?? s.sectionScope.headingText,
              includeSubheadings: s.sectionScope.includeSubheadingsUserChoice
                ? s.sectionScope.includeSubheadings
                : result.autoExpandedSubheadings
            })
          : patchSectionScope(s.sectionScope, { sectionStatus: null })
    }))

    if (result.sectionStatus === 'added') {
      announcePolite(SECTION_STATUS_ANNOUNCEMENTS.added)
    } else if (result.steps.length === 0) {
      const status = result.sectionStatus
      announcePolite(
        status && status !== 'changed'
          ? SECTION_STATUS_ANNOUNCEMENTS[status]
          : 'No changes between these versions'
      )
    }

    if (sectionTocId || result.steps.length === 0) return

    return scroll.landOnWholeDocStep(
      editor,
      `whole:${compareBaseItem.version}:${activeVersion}`,
      result.steps[0].from,
      () => revealFoldedSectionsAtPos(editor, result.steps[0].from)
    )
  }, [
    editor,
    hideEditor,
    compareActive,
    compareBaseItem,
    activeVersion,
    appliedVersion,
    sectionTocId,
    requestedIncludeSubheadings,
    includeSubheadingsUserChoice,
    scroll
  ])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    const stepsChanged = compareSteps !== prevStepsRef.current
    prevStepsRef.current = compareSteps

    if (
      !compareActive ||
      compareSteps.length === 0 ||
      compareActiveStepIndex < 0 ||
      compareActiveStepIndex >= compareSteps.length
    ) {
      dispatchDecorationSet(editor, historyCompareActiveStepPluginKey, DecorationSet.empty)
      return
    }

    const activeStep = compareSteps[compareActiveStepIndex]
    const activeDeco = buildActiveCompareStepDecoration(editor.state.doc, activeStep)
    dispatchDecorationSet(
      editor,
      historyCompareActiveStepPluginKey,
      activeDeco ? DecorationSet.create(editor.state.doc, [activeDeco]) : DecorationSet.empty
    )

    if (stepsChanged) return

    return scroll.scrollToStep(
      editor,
      activeStep.from,
      prefersReducedMotion() ? 'instant' : 'smooth',
      () => revealFoldedSectionsAtPos(editor, activeStep.from)
    )
  }, [editor, compareActive, compareSteps, compareActiveStepIndex, scroll])
}
