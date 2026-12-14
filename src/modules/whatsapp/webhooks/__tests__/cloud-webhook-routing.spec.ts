import { splitCloudWebhook } from '../cloud-webhook-routing';

const message = (id: string) => ({
  from: '242061',
  id,
  timestamp: '1',
  type: 'text',
  text: { body: 'Bonjour' },
});

describe('splitCloudWebhook', () => {
  it('keeps Rabotka’s own number, and a change that names no number, for the bot', () => {
    const { own, foreign } = splitCloudWebhook(
      {
        entry: [
          {
            id: 'waba-own',
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: 'own' },
                  messages: [message('a')],
                },
              },
              { field: 'messages', value: { messages: [message('b')] } },
            ],
          },
        ],
      },
      'own',
    );
    expect(foreign).toEqual([]);
    expect(own.entry?.[0].changes).toHaveLength(2);
  });

  it('hands a business’s number and every other field to the foreign handlers', () => {
    const { own, foreign } = splitCloudWebhook(
      {
        entry: [
          {
            id: 'waba-biz',
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: 'biz' },
                  messages: [message('c')],
                },
              },
              {
                field: 'account_update',
                value: { event: 'PARTNER_REMOVED' },
              },
              {
                field: 'smb_message_echoes',
                value: { metadata: { phone_number_id: 'own' } },
              },
            ],
          },
          {
            id: 'waba-own',
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: 'own' },
                  messages: [message('d')],
                },
              },
            ],
          },
        ],
      } as never,
      'own',
    );
    expect(foreign.map((f) => [f.wabaId, f.field])).toEqual([
      ['waba-biz', 'messages'],
      ['waba-biz', 'account_update'],
      ['waba-biz', 'smb_message_echoes'],
    ]);
    // Only the own entry is left, with only its own change.
    expect(own.entry).toHaveLength(1);
    expect(own.entry?.[0].id).toBe('waba-own');
    expect(own.entry?.[0].changes?.[0].value.messages?.[0].id).toBe('d');
  });
});
