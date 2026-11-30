import { Logger, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  WHATSAPP_PROVIDER,
  type ProviderName,
  type WhatsappProvider,
} from './contracts';
import {
  WHATSAPP_TEMPLATES,
  findTemplateBindingProblems,
} from '../../common/constants/whatsapp-templates';
import { parseWhatsappConfig } from './whatsapp.config';
import { TwilioProvider } from './providers/twilio/twilio.provider';
import { CloudProvider } from './providers/cloud/cloud.provider';
import { SimulatorProvider } from './providers/simulator/simulator.provider';
import { WhatsappSimulatorStore } from './simulator/simulator.store';
import { whatsappSimulatorEnabled } from './simulator/simulator-flag';

/**
 * Resolves the active provider once, at boot, from validated config.
 *
 * Both providers are registered as classes; only this factory decides which one
 * answers the `WHATSAPP_PROVIDER` token. Nothing else in the application may
 * inject a concrete provider — that is what makes the switch a single
 * environment variable rather than a code change.
 */
export function createWhatsappProvider(
  config: ConfigService,
  twilio: TwilioProvider,
  simulatorStore: WhatsappSimulatorStore,
): WhatsappProvider {
  const logger = new Logger('WhatsAppProvider');

  // Develop only: nothing is sent, everything is captured for the admin's
  // Settings › WhatsApp simulator. Checked before the provider config, which
  // a develop server running the simulator need not have.
  if (whatsappSimulatorEnabled()) {
    logger.warn(
      'WhatsApp provider: SIMULATOR — no WhatsApp is sent; see Settings › WhatsApp simulator',
    );
    return new SimulatorProvider(simulatorStore);
  }

  const resolved = parseWhatsappConfig(process.env);

  assertTemplateBindings(resolved.provider, logger);

  if (resolved.provider === 'cloud') {
    const cloud = new CloudProvider(resolved);
    // Phone number id and API version only — never the token, not even
    // truncated. The WABA id is equally not needed to diagnose a send.
    logger.log(
      `WhatsApp provider: cloud (api=${resolved.apiVersion}, phoneNumberId=${resolved.phoneNumberId})`,
    );
    return cloud;
  }

  logger.log(
    `WhatsApp provider: twilio (configured=${twilio.isConfigured()}, from=${config.get<string>('TWILIO_WHATSAPP_FROM') ?? 'unset'})`,
  );
  return twilio;
}

/**
 * Refuse to boot if any template cannot be sent on the active provider.
 *
 * The env overrides are the reason this exists: `TPL_KYC_APPROVED=` in a
 * deployment resolves to an empty string, and an empty SID is a send that
 * silently does nothing. Failing here surfaces it on the deploy that introduced
 * it rather than the first time that notification fires.
 *
 * Only the ACTIVE provider is checked — a blank Cloud name must not block a
 * deploy that is still running on Twilio.
 */
export function assertTemplateBindings(
  // A real provider: the simulator sends no template and binds nothing.
  provider: Exclude<ProviderName, 'sim'>,
  logger: Logger,
): void {
  const problems = findTemplateBindingProblems(provider);
  if (problems.length === 0) {
    logger.log(
      `Template registry: all ${Object.keys(WHATSAPP_TEMPLATES).length} templates bound for "${provider}"`,
    );
    return;
  }
  const detail = problems.map((p) => `  - ${p.key}: ${p.problem}`).join('\n');
  throw new Error(
    `WhatsApp template registry is not usable with WHATSAPP_PROVIDER="${provider}":\n${detail}`,
  );
}

export const whatsappProviderFactory: Provider = {
  provide: WHATSAPP_PROVIDER,
  useFactory: createWhatsappProvider,
  inject: [ConfigService, TwilioProvider, WhatsappSimulatorStore],
};
