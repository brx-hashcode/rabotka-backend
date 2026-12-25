import { escapeHtml } from './layout';
import { signOff, type EmailAudience } from '../audience';

export function accountSuspendedEmail(
  name: string,
  reason?: string,
  audience: EmailAudience = 'worker',
): string {
  const reasonBlock = reason
    ? `<p><strong>Motif :</strong> ${escapeHtml(reason)}</p>`
    : '';
  const account =
    audience === 'business' ? 'votre compte Rabotka Business' : 'votre compte';
  // A business writes to the footer's address (replies may reach nobody); the
  // others mostly use WhatsApp, which the shared wording leaves open.
  const contact =
    audience === 'business'
      ? "écrivez-nous à l'adresse ci-dessous."
      : 'contactez notre équipe.';

  return `
    <p>Bonjour ${escapeHtml(name)},</p>

    <p>
      Nous avons suspendu ${account}.
    </p>

    ${reasonBlock}

    <p>
      Si vous pensez qu'il s'agit d'une erreur, ${contact}
    </p>

    <p>${signOff(audience)}</p>
  `;
}
