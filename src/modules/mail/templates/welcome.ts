import { emailButton, escapeHtml } from './layout';

export type WelcomeEmailOptions = {
  /**
   * Unused since the email lost its button: the candidate app opens inside
   * WhatsApp, so a web link from an email only leads out of it. Kept so a
   * caller passing it still compiles.
   */
  appUrl?: string;
  /** Granted at signup by `grantWelcomeCredit`; 0 when the grant failed. */
  creditedBalance: number;
  /**
   * Whether the identity documents came with the sign-up. False for « Plus
   * tard »: nothing is under review, and the email says what to send instead.
   * Absent means sent, as every sign-up did before.
   */
  documentsSent?: boolean;
  /**
   * Whether the account opened at once (unverified profiles may work). The
   * review then only adds the « vérifié » badge, and the email says so
   * instead of promising an activation. Absent means waiting, as before.
   */
  active?: boolean;
  /**
   * Says an XAF amount in the person's currency
   * (`PaymentRequestService.moneyFormatterForProfile`). FCFA when absent.
   */
  money?: (xaf: number) => string;
};

/** The preview line for a sign-up without documents. */
export const WELCOME_EMAIL_PREVIEW_NO_DOCUMENTS =
  "Votre compte est créé. Envoyez votre pièce d'identité pour commencer.";

/** The preview line for an account open at once. */
export const WELCOME_EMAIL_PREVIEW_ACTIVE =
  'Votre compte est actif. Vous pouvez postuler ou publier une mission.';

/** The preview line while the documents are checked. */
export const WELCOME_EMAIL_PREVIEW =
  'Votre profil est créé. Nous vérifions vos documents.';

/**
 * Sent the moment a profile is created (`profile.controller.ts`).
 *
 * The account is `PENDING_ACTIVATION` at this point and the KYC documents are
 * already submitted, so this email is a receipt, not a task list. It used to ask
 * the user to "compléter votre profil (photo et informations personnelles)" to
 * activate their account — information they had just submitted — and to expect a
 * verification call that no code path has ever made.
 *
 * The closing line matches the onboarding success screen word for word
 * (`content/onboarding/modals.ts`), so the two messages a new user receives at
 * the same moment agree with each other.
 */
export function sendWelcomeEmail(
  name: string,
  {
    creditedBalance,
    documentsSent = true,
    active = false,
    money = (xaf) => `${xaf.toLocaleString('fr-FR')} FCFA`,
  }: WelcomeEmailOptions,
): string {
  // Hidden entirely when the grant failed, matching the success screen — an
  // empty gift box reads worse than no gift box.
  const creditBlock =
    creditedBalance > 0
      ? `
    <p>
      Un crédit de bienvenue de
      <strong>${escapeHtml(money(creditedBalance))}</strong>
      a été ajouté à votre portefeuille.
    </p>`
      : '';

  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>Bienvenue sur Rabotka. Votre profil est créé.</p>

${
  active
    ? documentsSent
      ? `
    <p>
      Vous pouvez déjà postuler aux offres ou publier une mission. Un agent
      Rabotka vérifie vos documents. Une fois validés, votre profil portera
      le badge « vérifié ».
    </p>`
      : `
    <p>
      Vous pouvez déjà postuler aux offres ou publier une mission. Pour
      obtenir le badge « vérifié », envoyez votre pièce d'identité et un
      selfie dans l'application, rubrique
      <strong>Profil › Vérification d'identité</strong>.
    </p>`
    : documentsSent
      ? `
    <p>
      Une fois vos informations vérifiées, votre compte sera activé.
      Un agent Rabotka examine les documents que vous avez envoyés.
    </p>`
      : `
    <p>
      Pour postuler ou publier une mission, envoyez votre pièce d'identité et
      un selfie dans l'application, rubrique
      <strong>Profil › Vérification d'identité</strong>. Votre compte sera
      activé après vérification.
    </p>`
}
${creditBlock}

${
  active
    ? ''
    : `
    <p>Vous recevrez un message sur WhatsApp dès que votre compte sera activé.</p>`
}

    

    <p>L'équipe Rabotka</p>
  `;
}

export const BUSINESS_WELCOME_EMAIL_PREVIEW =
  'Le compte de votre organisation est créé. Notre équipe vérifie vos documents.';

/**
 * The welcome for a business sign-up. Not the worker/employer one: a business
 * works from its dashboard, by email only — no client app, no WhatsApp, and
 * no welcome credit (a business gets a trial subscription once approved).
 */
export function businessWelcomeEmail(
  name: string,
  {
    businessName,
    organisationUrl,
  }: { businessName: string; organisationUrl: string },
): string {
  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Bienvenue sur Rabotka Business. Le compte de
      <strong>${escapeHtml(businessName)}</strong> est créé.
    </p>

    <p>
      Nous vérifions les documents de votre organisation et vous écrirons dès
      que ce sera fait.
    </p>

    ${emailButton(organisationUrl, 'Accéder à mon espace')}

    <p>L'équipe Rabotka Business</p>
  `;
}
