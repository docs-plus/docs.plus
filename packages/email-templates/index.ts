/**
 * eta templates in /templates/. Supabase auth templates use Go syntax and live
 * in packages/supabase/templates/ — this engine does not manage them.
 */

export {
  DIGEST_FIT_MAX_RENDERS,
  DIGEST_QP_HEADROOM_RATIO,
  type DigestFitParams
} from './src/digestFit'
export { countDocumentItems } from './src/digestWalk'
export {
  buildListUnsubscribeHeaders,
  countDigestItems,
  getEmailSubject,
  renderNewDocumentEmail,
  renderNotificationEmail,
  renderTestEmail,
  renderUnsubscribePage
} from './src/engine'
export type { EmailFooter } from './src/helpers'
export type { BuildDigestParams, DigestEmail } from './src/templates'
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
  RADIUS
} from './src/tokens'
export type {
  DigestChangedSection,
  DigestChangeRun,
  DigestChannel,
  DigestContentChanges,
  DigestDocument,
  DigestFrequency,
  DigestNotification,
  DigestSectionMagnitude,
  DocumentInviteEmail,
  DocumentInviteEmailParams,
  InviteEmailRole,
  NotificationType
} from './src/types'
