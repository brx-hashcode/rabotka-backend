import type { EmploymentType } from '@prisma/client';
import {
  EMPLOYMENT_LABEL,
  EMPLOYMENT_LABEL_EN,
} from '../../job-offer/utils/employment-type.util';
import { emailButton, escapeHtml, type MailLanguage } from './layout';

/**
 * « Recevoir les nouvelles offres » on a careers page: the confirmation, then
 * a digest at most once a day. Written in the business's language.
 */

/** Offers listed in one digest; the rest are a link away. */
export const DIGEST_MAX_LISTED = 10;

export type DigestOffer = {
  title: string;
  url: string;
  employmentType: EmploymentType;
  isRemote: boolean;
  city: string | null;
  countryName: string | null;
};

const MUTED = 'color:#6b7570;font-size:14px;';

export function alertConfirmSubject(
  businessName: string,
  language: MailLanguage,
): string {
  return language === 'en'
    ? `Confirm: new jobs at ${businessName}`
    : `Confirmez : les nouvelles offres de ${businessName}`;
}

export function alertConfirmEmail(args: {
  businessName: string;
  /** The métier chosen, or null for every offer. */
  categoryName: string | null;
  confirmUrl: string;
  language: MailLanguage;
}): string {
  const name = escapeHtml(args.businessName);
  if (args.language === 'en') {
    const which = args.categoryName
      ? ` in <strong>${escapeHtml(args.categoryName)}</strong>`
      : '';
    return `
    <p>Hello,</p>
    <p>
      You asked to receive the new jobs${which} at <strong>${name}</strong>
      by e-mail. Confirm with the button below: nothing is sent before.
    </p>
    ${emailButton(args.confirmUrl, 'Confirm')}
    <p style="${MUTED}">
      At most one e-mail a day, only when there is something new. Every
      e-mail has a link to stop them.
    </p>
    <p style="${MUTED}">If you did not ask for this, ignore this e-mail: you will receive nothing.</p>
  `;
  }
  const which = args.categoryName
    ? ` en <strong>${escapeHtml(args.categoryName)}</strong>`
    : '';
  return `
    <p>Bonjour,</p>
    <p>
      Vous avez demandé à recevoir par e-mail les nouvelles offres${which} de
      <strong>${name}</strong>. Confirmez avec le bouton ci-dessous : rien
      n’est envoyé avant.
    </p>
    ${emailButton(args.confirmUrl, 'Confirmer')}
    <p style="${MUTED}">
      Un e-mail par jour au plus, seulement quand il y a du nouveau. Chaque
      e-mail contient un lien pour ne plus les recevoir.
    </p>
    <p style="${MUTED}">Si vous n’avez rien demandé, ignorez ce message : vous ne recevrez rien.</p>
  `;
}

export function alertDigestSubject(
  businessName: string,
  offers: Pick<DigestOffer, 'title'>[],
  language: MailLanguage,
): string {
  if (offers.length === 1) {
    return language === 'en'
      ? `${businessName} is hiring: ${offers[0].title}`
      : `${businessName} recrute : ${offers[0].title}`;
  }
  return language === 'en'
    ? `${businessName}: ${offers.length} new jobs`
    : `${businessName} : ${offers.length} nouvelles offres`;
}

function place(o: DigestOffer, language: MailLanguage): string {
  if (o.isRemote) return language === 'en' ? 'Remote' : 'À distance';
  return [o.city, o.countryName].filter(Boolean).join(', ');
}

export function alertDigestEmail(args: {
  businessName: string;
  /** Newest first; only the first DIGEST_MAX_LISTED are listed. */
  offers: DigestOffer[];
  careersUrl: string;
  stopUrl: string;
  language: MailLanguage;
}): string {
  const en = args.language === 'en';
  const labels = en ? EMPLOYMENT_LABEL_EN : EMPLOYMENT_LABEL;
  const listed = args.offers.slice(0, DIGEST_MAX_LISTED);
  const more = args.offers.length - listed.length;
  const name = escapeHtml(args.businessName);
  const items = listed
    .map((o) => {
      const meta = [place(o, args.language), labels[o.employmentType]]
        .filter(Boolean)
        .join(' · ');
      return `
      <tr>
        <td style="padding:12px 0;border-bottom:1px solid #eef0ee;">
          <a href="${escapeHtml(o.url)}" style="font-weight:600;font-size:16px;color:#1d2420;text-decoration:none;">${escapeHtml(o.title)}</a>
          ${meta ? `<div style="${MUTED}margin-top:2px;">${escapeHtml(meta)}</div>` : ''}
        </td>
      </tr>`;
    })
    .join('');
  const intro =
    args.offers.length === 1
      ? en
        ? `<strong>${name}</strong> has published a new job.`
        : `<strong>${name}</strong> a publié une nouvelle offre.`
      : en
        ? `<strong>${name}</strong> has published ${args.offers.length} new jobs.`
        : `<strong>${name}</strong> a publié ${args.offers.length} nouvelles offres.`;
  const moreLine =
    more > 0
      ? `<p style="${MUTED}">${
          en
            ? `And ${more} more on its careers page.`
            : `Et ${more} autre${more > 1 ? 's' : ''} sur sa page carrières.`
        }</p>`
      : '';
  return `
    <p>${en ? 'Hello,' : 'Bonjour,'}</p>
    <p>${intro}</p>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${items}</table>
    ${moreLine}
    ${emailButton(args.careersUrl, en ? 'See all its jobs' : 'Voir toutes ses offres')}
    <p style="${MUTED}">
      ${
        en
          ? `You get this e-mail because you asked for ${name}’s new jobs.`
          : `Vous recevez cet e-mail car vous avez demandé les nouvelles offres de ${name}.`
      }
      <a href="${escapeHtml(args.stopUrl)}">${en ? 'Stop these e-mails' : 'Ne plus recevoir ces e-mails'}</a>
    </p>
  `;
}
