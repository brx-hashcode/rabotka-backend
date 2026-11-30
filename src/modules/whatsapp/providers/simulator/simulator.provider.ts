import { Logger } from '@nestjs/common';
import { WHATSAPP_TEMPLATES } from '../../../../common/constants/whatsapp-templates';
import type { ProviderCapabilities } from '../../contracts/capabilities';
import type { InboundEvent } from '../../contracts/inbound.types';
import type {
  CarouselPayload,
  E164,
  FlowPayload,
  InteractiveButtonsPayload,
  InteractiveCtaPayload,
  InteractiveListPayload,
  OutboundLocation,
  OutboundMedia,
  SendResult,
  TemplateKey,
  TemplateParams,
} from '../../contracts/messages.types';
import type { WhatsappProvider } from '../../contracts/whatsapp-provider.interface';
import type {
  SimEntry,
  WhatsappSimulatorStore,
} from '../../simulator/simulator.store';

/**
 * The develop-only provider: nothing leaves the server. Every message the
 * platform would send is written to the simulator's conversations instead,
 * where Settings › WhatsApp simulator shows it — sign-in codes included.
 *
 * Everything above the provider runs as in production (queues, logging, the
 * duplicate guards, the business-recipient skip): only the last hop changes.
 * Capabilities are Cloud's, so the platform builds the same messages it would
 * send there (CTA cards rather than their text fallbacks).
 */
export class SimulatorProvider implements WhatsappProvider {
  readonly name = 'sim' as const;
  readonly capabilities: ProviderCapabilities = {
    // Nothing to acknowledge: no phone reads these.
    typingIndicator: false,
    readReceipts: false,
    interactiveButtons: true,
    interactiveList: true,
    interactiveCta: true,
    carousel: false,
    flows: true,
    location: true,
    reactions: true,
    freeformOutsideWindow: false,
    templateDocumentHeader: true,
  };

  private readonly logger = new Logger('WhatsAppSimulator');

  constructor(private readonly store: WhatsappSimulatorStore) {}

  isConfigured(): boolean {
    return true;
  }

  sendText(to: E164, body: string): Promise<SendResult> {
    return this.capture(to, { kind: 'text', text: body });
  }

  sendTemplate<K extends TemplateKey>(
    to: E164,
    template: K,
    params: TemplateParams<K>,
  ): Promise<SendResult> {
    const variables = (
      WHATSAPP_TEMPLATES[template].variables as (p: unknown) => unknown
    )(params) as Record<string, string>;
    return this.sendTemplateWithVariables(to, template, variables);
  }

  sendTemplateWithVariables(
    to: E164,
    template: TemplateKey,
    variables: Record<string, string>,
  ): Promise<SendResult> {
    const isCode = WHATSAPP_TEMPLATES[template].category === 'AUTHENTICATION';
    return this.capture(to, {
      kind: 'template',
      template: { key: template, variables },
      ...(isCode ? { otpCode: variables['1'] } : {}),
    });
  }

  sendMedia(to: E164, media: OutboundMedia): Promise<SendResult> {
    return this.capture(to, {
      kind: 'media',
      media: { url: media.url, caption: media.caption },
    });
  }

  sendInteractiveCta(
    to: E164,
    payload: InteractiveCtaPayload,
  ): Promise<SendResult> {
    return this.capture(to, {
      kind: 'cta',
      cta: { body: payload.body, button: payload.buttonText, url: payload.url },
    });
  }

  sendInteractiveButtons(
    to: E164,
    payload: InteractiveButtonsPayload,
  ): Promise<SendResult> {
    const buttons = payload.buttons.map((b) => `[${b.title}]`).join(' ');
    return this.capture(to, {
      kind: 'text',
      text: `${payload.body}\n\n${buttons}`,
    });
  }

  sendInteractiveList(
    to: E164,
    payload: InteractiveListPayload,
  ): Promise<SendResult> {
    const rows = payload.sections
      .flatMap((s) => s.rows.map((r) => `• ${r.title}`))
      .join('\n');
    return this.capture(to, {
      kind: 'text',
      text: `${payload.body}\n\n${rows}`,
    });
  }

  sendCarousel(to: E164, payload: CarouselPayload): Promise<SendResult> {
    const cards = payload.cards.map((c) => `• ${c.body}`).join('\n');
    return this.capture(to, {
      kind: 'text',
      text: `${payload.body}\n\n${cards}`,
    });
  }

  sendLocation(to: E164, location: OutboundLocation): Promise<SendResult> {
    const where = [location.name, location.address].filter(Boolean).join(', ');
    return this.capture(to, {
      kind: 'other',
      text: `📍 ${where || `${location.latitude}, ${location.longitude}`}`,
    });
  }

  sendReaction(to: E164, _target: string, emoji: string): Promise<SendResult> {
    return this.capture(to, { kind: 'other', text: `Réaction : ${emoji}` });
  }

  sendFlow(to: E164, payload: FlowPayload): Promise<SendResult> {
    return this.capture(to, {
      kind: 'other',
      text: `${payload.body}\n\n[Formulaire : ${payload.flowCta}]`,
    });
  }

  async markAsRead(): Promise<void> {}

  async sendTypingIndicator(): Promise<void> {}

  /** Nothing reaches the simulator by webhook: messages are typed in the admin. */
  parseInboundWebhook(): Promise<InboundEvent[]> {
    return Promise.resolve([]);
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  private async capture(
    to: E164,
    entry: Omit<SimEntry, 'id' | 'at' | 'direction'>,
  ): Promise<SendResult> {
    const saved = await this.store.record(to, { ...entry, direction: 'out' });
    this.logger.debug(`Captured ${entry.kind} for ${to}`);
    return { providerMessageId: `sim-${saved.id}`, provider: 'sim' };
  }
}
