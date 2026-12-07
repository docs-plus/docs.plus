import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { TextLine } from '@components/ui/TextLine'
import {
  type DocumentEditorPerson,
  type DocumentPersonProfile,
  useDocumentPeople
} from '@hooks/useDocumentPeople'
import { Icons } from '@icons'
import { resolveDisplayName } from '@utils/avatarFace'
import { formatTimeAgo } from '@utils/formatTime'
import { useState } from 'react'

const INITIAL_VISIBLE_ROWS = 5

interface DocumentPeopleSectionProps {
  documentId?: string
  isSignedIn: boolean
  currentUserId?: string
  onSignIn: () => void
}

const personName = (profile: DocumentPersonProfile | null): string =>
  resolveDisplayName(profile) ?? 'Unknown'

const formatEditorSubtitle = (editor: DocumentEditorPerson): string => {
  const editPart = editor.lastEditAt ? `last edit ${formatTimeAgo(editor.lastEditAt)} ago` : null
  if (editor.isOwner && editPart) return `Owner · ${editPart}`
  if (editor.isOwner) return 'Owner'
  return editPart ?? ''
}

function PersonRow({
  profile,
  isYou,
  subtitle
}: {
  profile: DocumentPersonProfile | null
  isYou: boolean
  subtitle: string
}) {
  const name = personName(profile)
  return (
    <li className="flex items-center gap-2.5 py-1.5">
      <Avatar size="sm" clickable={false} face={profile} alt={name} className="shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1 text-sm">
          <span className="text-base-content truncate font-medium">
            <bdi>{name}</bdi>
          </span>
          {isYou ? <span className="text-base-content/60 shrink-0">(you)</span> : null}
        </span>
        {subtitle ? (
          <span className="text-meta text-base-content/60 truncate">{subtitle}</span>
        ) : null}
      </span>
    </li>
  )
}

/** People section in Details: Editors (with last edit) and owner-only Visitors (with last seen). */
export function DocumentPeopleSection({
  documentId,
  isSignedIn,
  currentUserId,
  onSignIn
}: DocumentPeopleSectionProps) {
  const [showAll, setShowAll] = useState(false)
  const { data, isLoading, isError, isFetching, refetch } = useDocumentPeople(
    documentId,
    isSignedIn
  )

  if (!isSignedIn) {
    return (
      <section className="rounded-box border-base-300 bg-base-100 flex flex-col gap-2 border p-4">
        <div className="flex items-center gap-2">
          <Icons.share size={16} aria-hidden className="text-base-content/50 shrink-0" />
          <h3 className="text-base-content text-sm font-semibold">People</h3>
        </div>
        <p className="text-meta text-base-content/60">Sign in to see who works on this document.</p>
        <Button variant="quiet" className="self-start" onClick={onSignIn}>
          Sign in
        </Button>
      </section>
    )
  }

  const hasVisitorList = Boolean(data && Array.isArray(data.visitors))
  const totalPeople = data ? data.editors.length + data.visitorCount : null
  const visibleRowTotal = data ? data.editors.length + (data.visitors?.length ?? 0) : 0
  const hasHiddenRows = !showAll && visibleRowTotal > INITIAL_VISIBLE_ROWS

  const visibleEditors = data
    ? showAll
      ? data.editors
      : data.editors.slice(0, INITIAL_VISIBLE_ROWS)
    : []
  const remainingSlots = Math.max(0, INITIAL_VISIBLE_ROWS - visibleEditors.length)
  const visibleVisitors =
    data && Array.isArray(data.visitors)
      ? showAll
        ? data.visitors
        : data.visitors.slice(0, remainingSlots)
      : undefined
  const showVisitorsSection =
    !hasVisitorList || data!.visitors!.length === 0 || (visibleVisitors?.length ?? 0) > 0

  return (
    <section className="rounded-box border-base-300 bg-base-100 flex flex-col gap-3 border p-4">
      <div className="flex items-center gap-2">
        <Icons.share size={16} aria-hidden className="text-base-content/50 shrink-0" />
        <h3 className="text-base-content text-sm font-semibold tabular-nums">
          {totalPeople !== null ? `People · ${totalPeople}` : 'People'}
        </h3>
      </div>

      {isLoading ? (
        <div className="flex flex-col" aria-hidden>
          {Array.from({ length: 3 }, (_, idx) => (
            <div key={idx} className="flex items-center gap-2.5 py-1.5">
              <div className="skeleton size-8 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1">
                <TextLine bone="h-3.5 w-2/3" />
                <TextLine bone="h-3 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      ) : isError || !data ? (
        <EmptyState
          layout="inline"
          tone="error"
          title="Couldn’t load people."
          onRetry={refetch}
          retrying={isFetching}
        />
      ) : (
        <>
          {data.lastEdit ? (
            <p className="text-meta text-base-content/60">
              Last edit by{' '}
              <bdi className="text-base-content font-medium">
                {personName(data.lastEdit.profile)}
              </bdi>
              , {formatTimeAgo(data.lastEdit.lastEditAt)} ago
            </p>
          ) : null}

          <div className="flex flex-col gap-1">
            <h4 className="text-meta text-base-content/60 font-semibold tabular-nums">
              Editors · {data.editors.length}
            </h4>
            {visibleEditors.length > 0 ? (
              <ul role="list" className="flex flex-col">
                {visibleEditors.map((editor) => (
                  <PersonRow
                    key={editor.userId}
                    profile={editor.profile}
                    isYou={Boolean(currentUserId && editor.userId === currentUserId)}
                    subtitle={formatEditorSubtitle(editor)}
                  />
                ))}
              </ul>
            ) : (
              <p className="text-meta text-base-content/60">No named edits yet.</p>
            )}
          </div>

          {showVisitorsSection ? (
            <div className="flex flex-col gap-1">
              <h4 className="text-meta text-base-content/60 font-semibold tabular-nums">
                Visitors · {data.visitorCount}
              </h4>
              {Array.isArray(data.visitors) ? (
                data.visitors.length === 0 ? (
                  <p className="text-meta text-base-content/60">No visitors yet.</p>
                ) : visibleVisitors && visibleVisitors.length > 0 ? (
                  <ul role="list" className="flex flex-col">
                    {visibleVisitors.map((visitor) => (
                      <PersonRow
                        key={visitor.userId}
                        profile={visitor.profile}
                        isYou={Boolean(currentUserId && visitor.userId === currentUserId)}
                        subtitle={`Last seen ${formatTimeAgo(visitor.lastSeenAt)} ago`}
                      />
                    ))}
                  </ul>
                ) : null
              ) : (
                <p className="text-meta text-base-content/60">Only the owner sees who visited.</p>
              )}
            </div>
          ) : null}

          {hasHiddenRows ? (
            <Button variant="quiet" className="self-start" onClick={() => setShowAll(true)}>
              {hasVisitorList
                ? `Show all ${visibleRowTotal} people`
                : `Show all ${data.editors.length} editors`}
            </Button>
          ) : null}

          <p className="text-meta text-base-content/60 border-base-300 border-t pt-2.5">
            Editors wrote in it. Visitors only opened it. Edits made while signed out have no name.
          </p>
        </>
      )}
    </section>
  )
}
