import { foldText } from '../shared/text';

/**
 * Rabotka Business — the recruiting space (ATS) for organisations.
 *
 * It lives on its own site, with its own accounts: e-mail and a one-time code,
 * never WhatsApp. So it is the one place VoVa sends people OUTSIDE the app,
 * and the one address it may write:
 * - the prompts allow it, and only it (`BUSINESS_RULE_FR`);
 * - the guard keeps it while stripping every other link (`stripUrls`);
 * - a reply that names it carries no WhatsApp signup card — that card opens a
 *   worker or employer account, the wrong door for a company
 *   (`pointsToBusiness`).
 *
 * Before this, VoVa answered « Rabotka n'est pas un ATS » — the corpus had no
 * article on Business and the prompt asserted Rabotka had no CVs at all.
 */
export const BUSINESS_ADDRESS = 'business.rabotka.work';

/**
 * The demo request form (rabotka-business `(marketing)/demo`): the one path
 * the guard keeps on the address. Asked « je souhaite une démo », VoVa had
 * nothing to point at but the signup.
 */
export const BUSINESS_DEMO_PATH = '/demo';

/**
 * Who goes where, decided with the product: by NEED, not by the size of the
 * structure. Recruiting staff → Business, even for a small company; a one-off
 * mission → the app, even for a company.
 */
export const BUSINESS_RULE_FR =
  "Rabotka Business est l'espace de recrutement de Rabotka pour les organisations — son ATS, son logiciel de recrutement : offres d'emploi, candidatures, analyse de CV, entretiens, recrutement en équipe. " +
  "Quand quelqu'un veut recruter du personnel pour une organisation (CDI, CDD, stage, trier des CV, organiser des entretiens, recruter à plusieurs), ou demande si Rabotka a un ATS ou un outil de recrutement pour les entreprises, réponds oui, présente Rabotka Business à partir de la documentation, et donne son adresse : " +
  `${BUSINESS_ADDRESS} — ou ${BUSINESS_ADDRESS}${BUSINESS_DEMO_PATH} pour demander une démo. Ce sont les SEULES adresses web que tu peux écrire, et seulement dans ce cas. ` +
  'Le compte entreprise se crée sur ce site, avec une adresse e-mail — jamais sur WhatsApp. ' +
  "Une mission ponctuelle (une réparation, un ménage, une livraison, un coup de main) reste dans l'application, même pour une entreprise.";

/** Whether a reply sends the person to Rabotka Business. */
export function pointsToBusiness(reply: string): boolean {
  // Folding turns the dots into spaces, on both sides alike.
  return foldText(reply).includes(foldText(BUSINESS_ADDRESS));
}
