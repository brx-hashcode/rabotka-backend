import {
  EmploymentType,
  ExternalApplicationStatus,
  OfferLetterStatus,
  PaymentFlow,
  Prisma,
} from '@prisma/client';
import { formatOfferMoney } from '../../../common/services/fx/offer-currency';
import { escapeHtml, type MailLanguage } from '../../mail/templates/layout';
import {
  EMPLOYMENT_LABEL,
  EMPLOYMENT_LABEL_EN,
} from '../../job-offer/utils/employment-type.util';

/** Days the candidate has to answer, when the business doesn't say. */
export const OFFER_LETTER_DEFAULT_DAYS = 7;
export const OFFER_LETTER_MAX_DAYS = 30;
export const OFFER_LETTER_POSITION_MAX = 200;
export const OFFER_LETTER_CONDITIONS_MAX = 2000;
export const OFFER_LETTER_MESSAGE_MAX = 500;
/** Hours, trial period, paid leave: a line each. */
export const OFFER_LETTER_TERM_MAX = 200;
export const OFFER_LETTER_BENEFITS_MAX = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export function offerLetterExpiry(days: number, now = new Date()): Date {
  return new Date(now.getTime() + days * DAY_MS);
}

export const OFFER_LETTER_SELECT = {
  id: true,
  created_at: true,
  position: true,
  contract_type: true,
  start_date: true,
  amount: true,
  currency: true,
  payment_flow: true,
  conditions: true,
  hours: true,
  probation: true,
  paid_leave: true,
  benefits: true,
  signer_name: true,
  language: true,
  status: true,
  expires_at: true,
  answered_at: true,
  answer_message: true,
} satisfies Prisma.OfferLetterSelect;

export type OfferLetterRow = Prisma.OfferLetterGetPayload<{
  select: typeof OFFER_LETTER_SELECT;
}>;

/** SENT past its date is EXPIRED, whether or not the hourly sweep ran yet. */
export function effectiveStatus(
  l: Pick<OfferLetterRow, 'status' | 'expires_at'>,
  now = new Date(),
): OfferLetterStatus {
  return l.status === OfferLetterStatus.SENT &&
    l.expires_at.getTime() <= now.getTime()
    ? OfferLetterStatus.EXPIRED
    : l.status;
}

export function letterLanguage(value: string | null | undefined): MailLanguage {
  return value === 'en' ? 'en' : 'fr';
}

const PERIOD: Record<MailLanguage, Record<PaymentFlow, string>> = {
  fr: {
    HOURLY: 'par heure',
    DAILY: 'par jour',
    MONTHLY: 'par mois',
    YEARLY: 'par an',
    TASK: '(forfait)',
  },
  en: {
    HOURLY: 'per hour',
    DAILY: 'per day',
    MONTHLY: 'per month',
    YEARLY: 'per year',
    TASK: '(fixed price)',
  },
};

/** « 250 000 FCFA par mois »; null when the pay is left « à convenir ». */
export function payLabel(
  amount: Prisma.Decimal | number | null,
  currency: string,
  flow: PaymentFlow | null,
  language: MailLanguage,
): string | null {
  if (amount == null) return null;
  const money = formatOfferMoney(Number(amount), currency);
  return flow ? `${money} ${PERIOD[language][flow]}` : money;
}

export function contractLabel(
  type: EmploymentType,
  language: MailLanguage,
): string {
  return (language === 'en' ? EMPLOYMENT_LABEL_EN : EMPLOYMENT_LABEL)[type];
}

/** « 5 janvier 2027 », « 5 January 2027 ». A date column is UTC midnight. */
export function letterDate(
  d: Date,
  language: MailLanguage,
  timeZone = 'UTC',
): string {
  return d.toLocaleDateString(language === 'en' ? 'en-GB' : 'fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone,
  });
}

/** The list's badge: SENT, ACCEPTED…; a waiting one whose application ended is CANCELLED. */
export function offerLetterBadge(
  l: Pick<OfferLetterRow, 'status' | 'expires_at'> | undefined,
  applicationStatus: ExternalApplicationStatus,
): OfferLetterStatus | null {
  if (!l) return null;
  const status = effectiveStatus(l);
  return status === OfferLetterStatus.SENT &&
    applicationStatus !== ExternalApplicationStatus.PENDING &&
    applicationStatus !== ExternalApplicationStatus.RETAINED
    ? OfferLetterStatus.CANCELLED
    : status;
}

/** The letter as both sides read it; the business also gets the candidate's word. */
export type OfferLetterView = {
  id: string;
  status: OfferLetterStatus;
  sentAt: string;
  expiresAt: string;
  answeredAt: string | null;
  position: string;
  contractType: EmploymentType;
  /** yyyy-mm-dd; null: « à convenir ». */
  startDate: string | null;
  /** Worded in the letter's language; null: « à convenir ». */
  pay: string | null;
  amount: number | null;
  currency: string;
  paymentFlow: PaymentFlow | null;
  conditions: string | null;
  /** The terms an offer letter usually states; null: not stated. */
  hours: string | null;
  probation: string | null;
  paidLeave: string | null;
  benefits: string | null;
  /** Who signed it for the business. */
  signerName: string | null;
  /** The candidate's message with their answer. */
  message: string | null;
};

export function offerLetterView(
  l: OfferLetterRow,
  now = new Date(),
): OfferLetterView {
  const language = letterLanguage(l.language);
  return {
    id: l.id,
    status: effectiveStatus(l, now),
    sentAt: l.created_at.toISOString(),
    expiresAt: l.expires_at.toISOString(),
    answeredAt: l.answered_at?.toISOString() ?? null,
    position: l.position,
    contractType: l.contract_type,
    startDate: l.start_date?.toISOString().slice(0, 10) ?? null,
    pay: payLabel(l.amount, l.currency, l.payment_flow, language),
    amount: l.amount == null ? null : Number(l.amount),
    currency: l.currency,
    paymentFlow: l.payment_flow,
    conditions: l.conditions,
    hours: l.hours,
    probation: l.probation,
    paidLeave: l.paid_leave,
    benefits: l.benefits,
    signerName: l.signer_name,
    message: l.answer_message,
  };
}

const COPY = {
  fr: {
    title: 'Proposition d’emploi',
    confidential: 'Confidentiel',
    subject: (position: string) =>
      `<strong>Objet :</strong> proposition d’emploi, ${position}`,
    to: 'À l’attention de',
    intro: (business: string, position: string) =>
      `${business} a le plaisir de vous proposer le poste de <strong>${position}</strong>, aux conditions suivantes.`,
    position: 'Poste',
    contract: 'Type de contrat',
    start: 'Date de début',
    pay: 'Rémunération',
    place: 'Lieu',
    hours: 'Horaires',
    benefits: 'Avantages',
    paidLeave: 'Congés payés',
    probation: 'Période d’essai',
    conditions: 'Conditions de la proposition',
    toAgree: 'À convenir',
    remote: 'En ligne',
    welcome: 'Nous serions heureux de vous compter parmi nous.',
    for: (business: string) => `Pour ${business},`,
    until: (date: string) =>
      `Cette proposition est valable jusqu’au ${date}. Vous pouvez l’accepter ou la refuser depuis le suivi de votre candidature :`,
    notContract: (business: string) =>
      `Cette proposition ne constitue pas un contrat de travail. Le contrat sera établi entre vous et ${business}.`,
    accepted: (date: string) => `Acceptée en ligne le ${date}.`,
    declined: (date: string) => `Refusée en ligne le ${date}.`,
    footer: 'Proposition d’emploi',
  },
  en: {
    title: 'Job offer',
    confidential: 'Confidential',
    subject: (position: string) =>
      `<strong>Subject:</strong> job offer, ${position}`,
    to: 'For',
    intro: (business: string, position: string) =>
      `${business} is pleased to offer you the position of <strong>${position}</strong>, on the following terms.`,
    position: 'Position',
    contract: 'Contract type',
    start: 'Start date',
    pay: 'Pay',
    place: 'Location',
    hours: 'Working hours',
    benefits: 'Benefits',
    paidLeave: 'Paid leave',
    probation: 'Probation period',
    conditions: 'Conditions of this offer',
    toAgree: 'To be agreed',
    remote: 'Remote',
    welcome: 'We look forward to welcoming you to the team.',
    for: (business: string) => `For ${business},`,
    until: (date: string) =>
      `This offer is valid until ${date}. You can accept or decline it from your application page:`,
    notContract: (business: string) =>
      `This offer is not an employment contract. The contract will be drawn up between you and ${business}.`,
    accepted: (date: string) => `Accepted online on ${date}.`,
    declined: (date: string) => `Declined online on ${date}.`,
    footer: 'Job offer',
  },
} as const;

export function offerLetterFooter(language: MailLanguage): string {
  return COPY[language].footer;
}

/** The letter as an A4 page, for `htmlToPdf`. Everything typed is escaped. */
export function offerLetterHtml(args: {
  letter: OfferLetterRow;
  businessName: string;
  logoUrl: string | null;
  candidateName: string;
  /** The offer's address; null for a remote job. */
  location: string | null;
  statusUrl: string | null;
}): string {
  const { letter: l } = args;
  const language = letterLanguage(l.language);
  const t = COPY[language];
  const business = escapeHtml(args.businessName);
  const pay = payLabel(l.amount, l.currency, l.payment_flow, language);
  // The terms in the order offer letters give them; a term not stated is
  // left out, but the start and the pay say « à convenir ».
  const stated = (label: string, value: string | null) =>
    value?.trim()
      ? ([[label, escapeHtml(value.trim())]] as [string, string][])
      : [];
  const rows: [string, string][] = [
    [t.position, escapeHtml(l.position)],
    [t.contract, escapeHtml(contractLabel(l.contract_type, language))],
    [t.place, args.location ? escapeHtml(args.location) : t.remote],
    [t.start, l.start_date ? letterDate(l.start_date, language) : t.toAgree],
    ...stated(t.hours, l.hours),
    [t.pay, pay ? escapeHtml(pay) : t.toAgree],
    ...stated(t.benefits, l.benefits),
    ...stated(t.paidLeave, l.paid_leave),
    ...stated(t.probation, l.probation),
  ];
  const status = effectiveStatus(l);
  const answered =
    l.answered_at && status === OfferLetterStatus.ACCEPTED
      ? t.accepted(letterDate(l.answered_at, language, 'Africa/Brazzaville'))
      : l.answered_at && status === OfferLetterStatus.DECLINED
        ? t.declined(letterDate(l.answered_at, language, 'Africa/Brazzaville'))
        : null;
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8" />
<style>
  @page { size: A4; }
  body { font-family: Helvetica, Arial, sans-serif; color: #1d2421; font-size: 12pt; line-height: 1.5; margin: 0; }
  header { display: flex; align-items: center; gap: 14px; margin-bottom: 28px; }
  header .confidential { margin-left: auto; font-size: 9pt; letter-spacing: .12em; text-transform: uppercase; color: #6b7570; }
  header img { width: 56px; height: 56px; border-radius: 12px; object-fit: cover; }
  header .name { font-size: 15pt; font-weight: 700; }
  h1 { font-size: 20pt; margin: 0 0 6px; }
  .date { color: #6b7570; margin-bottom: 22px; }
  table { width: 100%; border-collapse: collapse; margin: 18px 0; }
  th { text-align: left; width: 34%; color: #6b7570; font-weight: 400; padding: 8px 12px 8px 0; vertical-align: top; }
  td { padding: 8px 0; font-weight: 600; vertical-align: top; white-space: pre-wrap; }
  .sign { margin: 22px 0; }
  tr + tr th, tr + tr td { border-top: 1px solid #e6e9e7; }
  .conditions { white-space: pre-wrap; margin: 6px 0 18px; }
  .small { color: #6b7570; font-size: 10pt; }
  .answer { margin-top: 18px; padding: 10px 14px; background: #eef7d4; border-radius: 8px; font-weight: 600; }
  a { color: #1d2421; word-break: break-all; }
</style>
</head>
<body>
  <header>
    ${args.logoUrl ? `<img src="${escapeHtml(args.logoUrl)}" alt="" />` : ''}
    <div class="name">${business}</div>
    <div class="confidential">${t.confidential}</div>
  </header>
  <h1>${t.title}</h1>
  <div class="date">${letterDate(l.created_at, language, 'Africa/Brazzaville')}</div>
  <p>${t.to} <strong>${escapeHtml(args.candidateName)}</strong></p>
  <p>${t.subject(escapeHtml(l.position))}</p>
  <p>${t.intro(business, escapeHtml(l.position))}</p>
  <table>
    ${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('\n    ')}
  </table>
  ${
    l.conditions
      ? `<p><strong>${t.conditions}</strong></p><div class="conditions">${escapeHtml(l.conditions)}</div>`
      : ''
  }
  ${
    answered
      ? `<div class="answer">${answered}</div>`
      : `<p>${t.until(letterDate(l.expires_at, language, 'Africa/Brazzaville'))}${
          args.statusUrl
            ? `<br /><a href="${escapeHtml(args.statusUrl)}">${escapeHtml(args.statusUrl)}</a>`
            : ''
        }</p>`
  }
  <p>${t.welcome}</p>
  <p class="sign">${t.for(business)}${
    l.signer_name ? `<br /><strong>${escapeHtml(l.signer_name)}</strong>` : ''
  }</p>
  <p class="small">${t.notContract(business)}</p>
</body>
</html>`;
}
