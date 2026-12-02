export type {
  BounceType,
  DigestChannel,
  DigestDocument,
  DigestEmailRequest,
  DigestNotification,
  EmailBounceEvent,
  EmailFooter,
  EmailFrequency,
  EmailGatewayHealth,
  EmailJobData,
  EmailResult,
  EmailStatus,
  GenericEmailRequest,
  NotificationEmailRequest,
  NotificationType
} from '../../types/email.types'
export {
  deliverEmail,
  oneClickUrl,
  recordEmailBounce,
  unsubscribeLinkUrl,
  updateSupabaseEmailStatuses
} from './delivery'
export {
  DEFAULT_DIGEST_MAX_KB,
  DIGEST_MAX_KB_MAX,
  DIGEST_MAX_KB_MIN,
  type DigestGrouping,
  resolveHeadingLabel
} from './digest'
export {
  discardEmailDlqEntry,
  drainEmailDeadLetterQueue,
  getEmailDlqDepth,
  listEmailDlqEntries,
  replayEmailDlqEntry
} from './dlq'
export { sendNewDocumentNotification } from './newDocumentEmail'
export {
  checkEmailProviderConnection,
  closeEmailQueue,
  createEmailWorker,
  getEmailDeadLetterQueue,
  getEmailGatewayHealth,
  getEmailQueue,
  getEmailQueueHealth,
  logEmailConfig,
  queueEmail,
  sendGenericEmail
} from './queue'
export {
  readDigestGrouping,
  readDigestMaxKb,
  writeDigestGrouping,
  writeDigestMaxKb
} from './settings'
export {
  buildDigestEmail,
  buildListUnsubscribeHeaders,
  buildNewDocumentEmailText,
  buildNotificationEmailText,
  getEmailSubject,
  renderNewDocumentEmail,
  renderNotificationEmail,
  renderUnsubscribePage
} from '@docs.plus/email-templates'
