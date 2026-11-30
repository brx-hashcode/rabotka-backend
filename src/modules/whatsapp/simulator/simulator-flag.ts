/**
 * The WhatsApp simulator: on develop, every outgoing WhatsApp (sign-in codes,
 * bot replies, notifications) is captured instead of sent, and an admin can
 * write « as » a number from Settings › WhatsApp simulator.
 *
 * On only with `WHATSAPP_SIMULATOR=true`, and NEVER when `IS_PROD=true`, even
 * if the variable leaks into production. Not keyed on NODE_ENV: the develop
 * server runs with NODE_ENV=production.
 */
export function whatsappSimulatorEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.WHATSAPP_SIMULATOR === 'true' && env.IS_PROD !== 'true';
}
