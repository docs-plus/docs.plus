/**
 * eta templates in /templates/. Supabase auth templates use Go syntax and live
 * in packages/supabase/templates/ — this engine does not manage them.
 */

export {
  DIGEST_FIT_MAX_RENDERS,
  DIGEST_QP_HEADROOM_RATIO,
  type DigestFitParams
} from './src/digestFit'
export {
  buildDocumentInviteSubject,
  buildListUnsubscribeHeaders,
  countDigestItems,
  getEmailSubject,
  inviteRoleLabel,
  renderDocumentInviteEmail,
  renderNewDocumentEmail,
  renderNotificationEmail,
  renderTestEmail,
  renderUnsubscribePage
} from './src/engine'
export { type EmailFooter, safeAvatarSrc } from './src/helpers'
export type { BuildDigestParams, DigestEmail, DocumentInviteEmail } from './src/templates'
export {
  buildDigestEmail,
  buildDigestSubject,
  buildDocumentInviteEmail,
  buildNewDocumentEmailText,
  buildNotificationEmailText,
  fitDigestDocuments
} from './src/templates'
export {
  APP_NAME,
  APP_URL,
  COLORS,
  DARK_COLORS,
  FONT_STACK,
  LEGAL_OPERATOR,
  LEGAL_POSTAL_ADDRESS,
  LEGAL_REASON,
  RADIUS,
  SPACING
} from './src/tokens'
export type {
  DigestChangedSection,
  DigestChangeRun,
  DigestChannel,
  DigestContentChanges,
  DigestDocument,
  DigestFrequency,
  DigestNotification,
  DocumentInviteEmailParams,
  InviteEmailRole,
  NotificationType
} from './src/types'
