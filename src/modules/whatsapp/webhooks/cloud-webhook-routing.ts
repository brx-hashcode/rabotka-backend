import type {
  CloudChangeValue,
  CloudEntry,
  CloudWebhookBody,
} from '../providers/cloud/cloud.types';

/**
 * Rabotka's Meta app receives webhooks for more than its own number: the
 * WhatsApp Business numbers businesses link to import the CVs they receive
 * (coexistence) arrive at the same URL. Only Rabotka's own number may reach
 * the candidate bot; everything else is handed to whoever owns that number,
 * and never answered, acknowledged or logged as a conversation.
 */

/** Emitted (EventEmitter2) with `ForeignCloudChange[]` for what is not Rabotka's number. */
export const FOREIGN_CLOUD_CHANGES = 'whatsapp.cloud.foreign-changes';

/** A webhook change for another number or account than Rabotka's own. */
export type ForeignCloudChange = {
  /** `entry.id`: the WhatsApp Business Account the change is about. */
  wabaId: string;
  field: string;
  value: CloudChangeValue & Record<string, unknown>;
};

/**
 * Splits a webhook body: Rabotka's own messages and statuses, normalized as
 * before, and the rest.
 *
 * A `messages` change is Rabotka's when its `metadata.phone_number_id` is
 * Rabotka's, or when it names none (the shape the simulator and older tests
 * post). Every other field (`account_update`, `smb_message_echoes`,
 * `history`…) is not the bot's either: it went nowhere before, and now goes to
 * the foreign handlers, which ignore what they do not know.
 */
export function splitCloudWebhook(
  body: CloudWebhookBody,
  ownPhoneNumberId: string,
): { own: CloudWebhookBody; foreign: ForeignCloudChange[] } {
  const ownEntries: CloudEntry[] = [];
  const foreign: ForeignCloudChange[] = [];

  for (const entry of body.entry ?? []) {
    const mine: CloudEntry['changes'] = [];
    for (const change of entry.changes ?? []) {
      const phoneNumberId = change.value?.metadata?.phone_number_id;
      const isOwn =
        change.field === 'messages' &&
        (!phoneNumberId || phoneNumberId === ownPhoneNumberId);
      if (isOwn) {
        mine.push(change);
      } else {
        foreign.push({
          wabaId: entry.id,
          field: change.field,
          value: (change.value ?? {}) as ForeignCloudChange['value'],
        });
      }
    }
    if (mine.length > 0) ownEntries.push({ ...entry, changes: mine });
  }

  return { own: { ...body, entry: ownEntries }, foreign };
}
