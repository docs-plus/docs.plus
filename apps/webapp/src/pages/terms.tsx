import {
  LEGAL_CONTACT_EMAIL,
  LEGAL_OPERATOR,
  LEGAL_OPERATOR_URL,
  LEGAL_POSTAL_ADDRESS,
  LEGAL_UPDATED,
  PRIVACY_PATH,
  TERMS_PATH
} from '@components/pages/legal/legalMetadata'
import { LegalPage, LegalSection } from '@components/pages/legal/LegalPage'
import { TextLink } from '@components/ui/TextLink'

const CONTACT_MAILTO = `mailto:${LEGAL_CONTACT_EMAIL}`
const SECURITY_EMAIL = 'security@docs.plus'

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of use"
      path={TERMS_PATH}
      updated={LEGAL_UPDATED}
      description="Rules for using docs.plus documents, chat, and accounts.">
      <LegalSection title="The service">
        <p>
          docs.plus lets people write documents together and chat beside a heading.{' '}
          <TextLink href={LEGAL_OPERATOR_URL}>{LEGAL_OPERATOR}</TextLink> operates it. The source is
          open on GitHub.
        </p>
        <p>
          Write to us at <TextLink href={CONTACT_MAILTO}>{LEGAL_CONTACT_EMAIL}</TextLink>. An
          authority may use the same address to reach us.
        </p>
      </LegalSection>

      <LegalSection title="Who may use docs.plus">
        <p>You must be 13 or older to open an account.</p>
        <p>
          In the European Union, a person under 16 needs a parent or guardian to agree first. Some
          member states set a lower age, and never below 13.
        </p>
        <p>
          A school may use docs.plus with its students. The school decides that, and the school
          supervises it. We do not check the age of anyone who opens a document.
        </p>
      </LegalSection>

      <LegalSection title="Your account">
        <p>You may open a public document without an account.</p>
        <p>A Google sign-in or an email link creates an account.</p>
        <p>
          A new account gets service notification mail for documents where you edit or chat. It has
          no promotions. You can change it in Settings, or turn it off with the unsubscribe link in
          any mail. The <TextLink href={PRIVACY_PATH}>privacy policy</TextLink> explains what we
          store for it.
        </p>
      </LegalSection>

      <LegalSection title="Your content">
        <p>You keep the rights to text and files you add.</p>
        <p>
          You grant us the right to store them and show them to people who can open that document.
        </p>
      </LegalSection>

      <LegalSection title="Document access">
        <p>
          A public document is open to anyone with the link. An owner can set link access to Can
          edit, Can comment, or Can view.
        </p>
        <p>
          An Invite only document and its chat are open only to the owner and signed-in People with
          access. An owner or Full access member can grant Full access, Can edit, Can comment, or
          Can view.
        </p>
      </LegalSection>

      <LegalSection title="Acceptable use">
        <ul className="list-disc space-y-2 pl-5">
          <li>Do not use the service to break the law.</li>
          <li>Do not use it to harm people or to attack the service.</li>
          <li>Do not post content that is harmful to children.</li>
          <li>We may remove content or close an account that does this. See How we moderate.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Report a problem">
        <p>
          Tell us if you find content that breaks these rules or the law. Press{' '}
          <strong>Report a problem</strong> in Settings while a document is open, after Report an
          Issue. That starts a message to us with the link already filled in.
        </p>
        <p>
          You can also email <TextLink href={CONTACT_MAILTO}>{LEGAL_CONTACT_EMAIL}</TextLink>. Give
          the document or message link, and say what is wrong.
        </p>
        <p>We read every report. We treat these as urgent, in this order:</p>
        <ul className="list-disc space-y-2 pl-5">
          <li>Child sexual abuse material.</li>
          <li>A threat to someone's life or safety.</li>
          <li>Content that is illegal for another reason.</li>
          <li>A report that a user is under 13.</li>
          <li>A copyright or defamation notice.</li>
        </ul>
        <p>
          Report a security weakness to{' '}
          <TextLink href={`mailto:${SECURITY_EMAIL}`}>{SECURITY_EMAIL}</TextLink> instead, and not
          in a public place.
        </p>
      </LegalSection>

      <LegalSection title="How we moderate">
        <p>
          We may remove content, close a document, or close an account. We do that when content
          breaks these rules, breaks the law, or when the law tells us to.
        </p>
        <p>
          {LEGAL_OPERATOR} decides. We tell the document owner the reason, unless the law stops us.
        </p>
        <p>
          Disagree with a decision? Reply to that email, or write to{' '}
          <TextLink href={CONTACT_MAILTO}>{LEGAL_CONTACT_EMAIL}</TextLink>. A person reads it, and
          we answer.
        </p>
      </LegalSection>

      <LegalSection title="No warranty">
        <p>The service is free and provided as is.</p>
        <p>We do not promise it will always be up.</p>
      </LegalSection>

      <LegalSection title="Changes">
        <p>We may change these terms. The date at the top is the current version.</p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          <TextLink href={LEGAL_OPERATOR_URL}>{LEGAL_OPERATOR}</TextLink>, {LEGAL_POSTAL_ADDRESS}.
        </p>
        <p>
          Email <TextLink href={CONTACT_MAILTO}>{LEGAL_CONTACT_EMAIL}</TextLink>. See also the{' '}
          <TextLink href={PRIVACY_PATH}>privacy page</TextLink>.
        </p>
      </LegalSection>
    </LegalPage>
  )
}
