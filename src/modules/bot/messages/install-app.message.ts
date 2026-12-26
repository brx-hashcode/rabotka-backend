/** The client app's page with the steps for the phone that opens it. */
export const INSTALL_APP_URL = 'https://www.rabotka.work/install';

/**
 * Sent after sign-up. The `installApp` template carries the same words, so
 * changing them here means submitting a new version to Meta.
 */
export function installAppText(firstName: string): string {
  return [
    `Bonjour ${firstName}, installez Rabotka sur votre téléphone pour retrouver vos offres et vos messages depuis l'écran d'accueil, et recevoir les notifications.`,
    '',
    `Suivez les étapes ici : ${INSTALL_APP_URL}`,
  ].join('\n');
}
