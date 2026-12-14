import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MailboxCrypto } from '../../mailbox/mailbox-crypto';
import { GraphError, isMetaMediaUrl } from '../meta-graph.client';
import { fileNameOf, receivedCvFiles } from '../whatsapp-cv-files';
import {
  WHATSAPP_CV_IMPORT_OPEN,
  WhatsappNumbersService,
  webhookCallback,
} from '../whatsapp-numbers.service';

const KEY = randomBytes(32).toString('base64');
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');

const ENV = {
  MAILBOX_TOKEN_KEY: KEY,
  WHATSAPP_PROVIDER: 'cloud',
  WHATSAPP_CLOUD_APP_ID: 'app-1',
  WHATSAPP_CLOUD_APP_SECRET: 'secret',
  WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: 'config-1',
};

function codeOf(err: unknown): string | undefined {
  if (!(err instanceof HttpException)) return undefined;
  return (err.getResponse() as { code?: string }).code;
}

async function expectCode(promise: Promise<unknown>, code: string) {
  const err: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(codeOf(err)).toBe(code);
}

describe('receivedCvFiles', () => {
  const value = (messages: unknown[]) =>
    ({
      contacts: [{ wa_id: '242061', profile: { name: ' Julie M. ' } }],
      messages,
    }) as never;

  it('keeps PDF and Word documents and photos, with the sender’s name only', () => {
    const files = receivedCvFiles(
      value([
        {
          id: 'w1',
          from: '242061',
          timestamp: '1765440000',
          type: 'document',
          document: {
            id: 'm1',
            filename: 'CV Julie.pdf',
            mime_type: 'application/pdf',
            caption: 'Mon CV',
          },
        },
        {
          id: 'w2',
          from: '242061',
          timestamp: '1765440000',
          type: 'document',
          document: { id: 'm2', filename: 'cv.docx', mime_type: DOCX },
        },
        {
          id: 'w3',
          from: '242061',
          timestamp: '1765440000',
          type: 'image',
          image: { id: 'm3', mime_type: 'image/jpeg' },
        },
      ]),
    );
    expect(files.map((f) => [f.wamid, f.kind, f.mediaId])).toEqual([
      ['w1', 'document', 'm1'],
      ['w2', 'document', 'm2'],
      ['w3', 'image', 'm3'],
    ]);
    expect(files[0]).toMatchObject({
      senderName: 'Julie M.',
      caption: 'Mon CV',
      filename: 'CV Julie.pdf',
    });
    expect(files[0].receivedAt.toISOString()).toBe('2025-12-11T08:00:00.000Z');
    expect(JSON.stringify(files)).not.toContain('242061');
  });

  it('leaves out text, voice notes, stickers, videos and other documents', () => {
    const files = receivedCvFiles(
      value([
        {
          id: 'a',
          from: '1',
          timestamp: '1',
          type: 'text',
          text: { body: 'x' },
        },
        {
          id: 'b',
          from: '1',
          timestamp: '1',
          type: 'audio',
          audio: { id: 'm' },
        },
        { id: 'c', from: '1', timestamp: '1', type: 'sticker' },
        {
          id: 'd',
          from: '1',
          timestamp: '1',
          type: 'video',
          video: { id: 'm' },
        },
        {
          id: 'e',
          from: '1',
          timestamp: '1',
          type: 'document',
          document: {
            id: 'm',
            filename: 'tarifs.xlsx',
            mime_type: 'application/vnd.ms-excel',
          },
        },
        {
          id: 'f',
          from: '1',
          timestamp: '1',
          type: 'image',
          image: { id: 'm', mime_type: 'image/gif' },
        },
      ]),
    );
    expect(files).toEqual([]);
  });
});

describe('fileNameOf', () => {
  const at = new Date('2026-12-11T10:00:00Z');
  it('keeps a document’s own name, without a path', () => {
    expect(
      fileNameOf({
        kind: 'document',
        filename: '../../etc/CV.pdf',
        mime: 'application/pdf',
        sender_name: null,
        received_at: at,
      }),
    ).toBe('CV.pdf');
  });
  it('names a photo after its sender and day', () => {
    expect(
      fileNameOf({
        kind: 'image',
        filename: null,
        mime: 'image/png',
        sender_name: 'Julie',
        received_at: at,
      }),
    ).toBe('Julie – WhatsApp 2026-12-11.png');
  });
});

describe('isMetaMediaUrl', () => {
  it('accepts only Meta’s media hosts over https', () => {
    expect(
      isMetaMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/x'),
    ).toBe(true);
    expect(isMetaMediaUrl('http://lookaside.fbsbx.com/x')).toBe(false);
    expect(isMetaMediaUrl('https://fbsbx.com.evil.test/x')).toBe(false);
    expect(isMetaMediaUrl('https://169.254.169.254/latest')).toBe(false);
    expect(isMetaMediaUrl('not a url')).toBe(false);
  });
});

describe('WhatsappNumbersService', () => {
  const crypto = new MailboxCrypto(KEY);

  function make(env: Record<string, string | undefined> = ENV) {
    const config = { get: (k: string) => env[k] };
    const prisma: any = {
      businessWhatsappNumber: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        upsert: jest.fn().mockResolvedValue({ id: 'n-new' }),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        delete: jest.fn(),
      },
      whatsappCvFile: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        updateMany: jest.fn(),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      businessMember: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ role: 'RECRUITER' }),
      },
    };
    const subscriptions: any = {
      businessOf: jest.fn().mockResolvedValue('biz-1'),
      entitlements: jest.fn().mockResolvedValue({ whatsappNumbersLimit: 1 }),
    };
    const service = new WhatsappNumbersService(
      prisma,
      subscriptions,
      config as any,
    );
    const graph = {
      exchangeCode: jest.fn().mockResolvedValue('biz-token'),
      phoneNumbers: jest.fn().mockResolvedValue([
        {
          id: 'pn-1',
          displayPhone: '+242 06 000 00 01',
          verifiedName: 'Acme',
        },
      ]),
      subscribeApp: jest.fn().mockResolvedValue(undefined),
      unsubscribeApp: jest.fn().mockResolvedValue(undefined),
      getMedia: jest.fn().mockResolvedValue({
        url: 'https://lookaside.fbsbx.com/m',
        mime: 'application/pdf',
        size: PDF.length,
      }),
      download: jest.fn().mockResolvedValue(PDF),
    };
    if (service.graph) service.graph = graph as never;
    // The import's behaviour once open; `closed` below covers the switch.
    service.open = true;
    return { service, prisma, subscriptions, graph };
  }

  const number = (over: Record<string, unknown> = {}) => ({
    id: 'n-1',
    business_id: 'biz-1',
    person: 'holder',
    shared: false,
    waba_id: 'waba-1',
    phone_number_id: 'pn-1',
    display_phone: '+242 06 000 00 01',
    verified_name: 'Acme',
    token_enc: crypto.seal('biz-token'),
    expired_at: null,
    disconnected_at: null,
    created_at: new Date(),
    ...over,
  });

  const file = (over: Record<string, unknown> = {}) => ({
    id: 'f-1',
    number_id: 'n-1',
    wamid: 'w1',
    media_id: 'm1',
    kind: 'document',
    mime: 'application/pdf',
    filename: 'CV.pdf',
    caption: null,
    sender_name: 'Julie',
    received_at: new Date(),
    expires_at: new Date(Date.now() + 86_400_000),
    imported_at: null,
    number: number(),
    ...over,
  });

  describe('closed', () => {
    it('is closed for now: hidden, refused, nothing recorded', async () => {
      expect(WHATSAPP_CV_IMPORT_OPEN).toBe(false);
      const { service, prisma } = make();
      service.open = false;
      prisma.businessWhatsappNumber.findMany.mockResolvedValue([number()]);
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(number());
      prisma.businessWhatsappNumber.findUnique.mockResolvedValue(number());

      expect(service.available).toBe(false);
      expect(await service.list({ profileId: 'p' })).toMatchObject({
        available: false,
        appId: null,
        configId: null,
      });
      await expect(
        service.connect(
          { profileId: 'p' },
          { code: 'c', wabaId: 'waba-1', phoneNumberId: 'pn-1' },
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        service.files({ profileId: 'p' }, 'n-1'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        service.preview({ profileId: 'p' }, 'n-1', 'f-1'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        service.download({ profileId: 'p' }, [{ fileId: 'f-1' }]),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      // An analysis without WhatsApp files is not affected.
      await expect(service.download({ profileId: 'p' }, [])).resolves.toEqual(
        [],
      );

      await service.onForeignChanges([
        {
          field: 'messages',
          value: {
            metadata: { phone_number_id: 'pn-1' },
            messages: [
              {
                id: 'w1',
                from: '242060000002',
                timestamp: '1765000000',
                type: 'document',
                document: {
                  id: 'm1',
                  mime_type: 'application/pdf',
                  filename: 'CV.pdf',
                },
              },
            ],
          },
        } as never,
      ]);
      expect(prisma.whatsappCvFile.createMany).not.toHaveBeenCalled();
    });
  });

  describe('availability', () => {
    it('needs the sealing key, the app and the Embedded Signup config', async () => {
      expect(make().service.available).toBe(true);
      for (const missing of [
        'MAILBOX_TOKEN_KEY',
        'WHATSAPP_CLOUD_APP_ID',
        'WHATSAPP_CLOUD_APP_SECRET',
        'WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID',
      ]) {
        expect(make({ ...ENV, [missing]: '' }).service.available).toBe(false);
      }
      // Twilio sending Rabotka's own messages changes nothing here.
      expect(
        make({ ...ENV, WHATSAPP_PROVIDER: 'twilio' }).service.available,
      ).toBe(true);

      const { service } = make({ ...ENV, WHATSAPP_CLOUD_APP_ID: '' });
      const listed = await service.list({ profileId: 'p' });
      expect(listed).toMatchObject({
        available: false,
        appId: null,
        configId: null,
      });
      await expect(
        service.connect(
          { profileId: 'p' },
          {
            code: 'c',
            wabaId: 'waba-1',
            phoneNumberId: 'pn-1',
          },
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('lists what Embedded Signup needs, and never a token', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findMany.mockResolvedValue([number()]);
      const listed = await service.list({ profileId: 'p' });
      expect(listed).toMatchObject({
        available: true,
        limit: 1,
        appId: 'app-1',
        configId: 'config-1',
        numbers: [
          {
            id: 'n-1',
            displayPhone: '+242 06 000 00 01',
            mine: true,
            canRead: true,
            canDisconnect: true,
            expired: false,
          },
        ],
      });
      expect(JSON.stringify(listed)).not.toContain('token');
    });
  });

  describe('connect', () => {
    const input = { code: 'code-1', wabaId: 'waba-1', phoneNumberId: 'pn-1' };

    it('has Meta send the account webhooks to this server', async () => {
      const { service, graph } = make({
        ...ENV,
        API_DOMAIN: 'api.example.test',
        WHATSAPP_CLOUD_VERIFY_TOKEN: 'verify-1',
      });
      await service.connect({ profileId: 'p' }, input);
      expect(graph.subscribeApp).toHaveBeenCalledWith('waba-1', 'biz-token', {
        url: 'https://api.example.test/api/v1/webhooks/whatsapp/cloud',
        verifyToken: 'verify-1',
      });
    });

    it('exchanges the code, checks the number, subscribes, and seals the token', async () => {
      const { service, prisma, graph } = make();
      const result = await service.connect({ profileId: 'p' }, input);
      expect(result).toEqual({
        id: 'n-new',
        displayPhone: '+242 06 000 00 01',
        verifiedName: 'Acme',
      });
      expect(graph.exchangeCode).toHaveBeenCalledWith('code-1');
      expect(graph.phoneNumbers).toHaveBeenCalledWith('waba-1', 'biz-token');
      expect(graph.subscribeApp).toHaveBeenCalledWith(
        'waba-1',
        'biz-token',
        undefined,
      );
      const call = prisma.businessWhatsappNumber.upsert.mock.calls[0][0];
      expect(call.create).toMatchObject({
        business_id: 'biz-1',
        person: 'holder',
        phone_number_id: 'pn-1',
        waba_id: 'waba-1',
      });
      expect(call.create.token_enc).not.toContain('biz-token');
      expect(crypto.open(call.create.token_enc)).toBe('biz-token');
    });

    it('refuses past the plan’s limit, or when the plan has none, before asking Meta', async () => {
      const { service, prisma, subscriptions, graph } = make();
      prisma.businessWhatsappNumber.count.mockResolvedValue(1);
      await expectCode(
        service.connect({ profileId: 'p' }, input),
        'WHATSAPP_LIMIT',
      );
      subscriptions.entitlements.mockResolvedValue({ whatsappNumbersLimit: 0 });
      await expectCode(
        service.connect({ profileId: 'p' }, input),
        'WHATSAPP_NOT_INCLUDED',
      );
      expect(graph.exchangeCode).not.toHaveBeenCalled();
    });

    it('refuses a number another business or team member connected', async () => {
      const { service, prisma, graph } = make();
      prisma.businessWhatsappNumber.findUnique.mockResolvedValue({
        business_id: 'biz-2',
        person: 'holder',
      });
      await expectCode(
        service.connect({ profileId: 'p' }, input),
        'WHATSAPP_TAKEN',
      );
      prisma.businessWhatsappNumber.findUnique.mockResolvedValue({
        business_id: 'biz-1',
        person: 'member-2',
      });
      await expectCode(
        service.connect({ profileId: 'p' }, input),
        'WHATSAPP_TAKEN',
      );
      expect(graph.exchangeCode).not.toHaveBeenCalled();
    });

    it('reconnects its own number without counting it against the limit', async () => {
      const { service, prisma, subscriptions } = make();
      prisma.businessWhatsappNumber.findUnique.mockResolvedValue({
        business_id: 'biz-1',
        person: 'holder',
      });
      subscriptions.entitlements.mockResolvedValue({ whatsappNumbersLimit: 0 });
      await service.connect({ profileId: 'p' }, input);
      const call = prisma.businessWhatsappNumber.upsert.mock.calls[0][0];
      expect(call.update).toMatchObject({
        expired_at: null,
        disconnected_at: null,
      });
      expect(call.update).not.toHaveProperty('shared');
    });

    it('refuses a number that is not in the chosen account, and a failed exchange', async () => {
      const { service, graph, prisma } = make();
      graph.phoneNumbers.mockResolvedValue([
        { id: 'other', displayPhone: 'x', verifiedName: null },
      ]);
      await expectCode(
        service.connect({ profileId: 'p' }, input),
        'WHATSAPP_NUMBER_MISMATCH',
      );
      graph.exchangeCode.mockRejectedValue(
        new GraphError('bad code', 400, 100),
      );
      await expectCode(
        service.connect({ profileId: 'p' }, input),
        'WHATSAPP_SIGNUP_FAILED',
      );
      expect(graph.subscribeApp).not.toHaveBeenCalled();
      expect(prisma.businessWhatsappNumber.upsert).not.toHaveBeenCalled();
    });
  });

  describe('webhooks', () => {
    const messages = (phoneNumberId: string) => ({
      wabaId: 'waba-1',
      field: 'messages',
      value: {
        metadata: { phone_number_id: phoneNumberId },
        contacts: [{ wa_id: '242061', profile: { name: 'Julie' } }],
        messages: [
          {
            id: 'w1',
            from: '242061',
            timestamp: '1765440000',
            type: 'document',
            document: {
              id: 'm1',
              filename: 'CV.pdf',
              mime_type: 'application/pdf',
            },
          },
          {
            id: 'w2',
            from: '242061',
            timestamp: '1765440000',
            type: 'text',
            text: { body: 'Bonjour' },
          },
        ],
      },
    });

    it('records the CVs a connected number receives, once, for 30 days', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findUnique.mockResolvedValue({
        id: 'n-1',
        disconnected_at: null,
      });
      await service.onForeignChanges([messages('pn-1')]);
      const call = prisma.whatsappCvFile.createMany.mock.calls[0][0];
      expect(call.skipDuplicates).toBe(true);
      expect(call.data).toHaveLength(1);
      expect(call.data[0]).toMatchObject({
        number_id: 'n-1',
        wamid: 'w1',
        media_id: 'm1',
        sender_name: 'Julie',
      });
      const days =
        (call.data[0].expires_at.getTime() -
          call.data[0].received_at.getTime()) /
        86_400_000;
      expect(days).toBe(30);
    });

    it('drops what a number nobody connected (or a disconnected one) receives', async () => {
      const { service, prisma } = make();
      await service.onForeignChanges([messages('pn-unknown')]);
      prisma.businessWhatsappNumber.findUnique.mockResolvedValue({
        id: 'n-1',
        disconnected_at: new Date(),
      });
      await service.onForeignChanges([messages('pn-1')]);
      expect(prisma.whatsappCvFile.createMany).not.toHaveBeenCalled();
    });

    it('marks an account’s numbers disconnected when it removes Rabotka', async () => {
      const { service, prisma } = make();
      await service.onForeignChanges([
        {
          wabaId: 'waba-1',
          field: 'account_update',
          value: { event: 'PARTNER_REMOVED', waba_info: { waba_id: 'waba-9' } },
        },
        {
          wabaId: 'waba-1',
          field: 'account_update',
          value: { event: 'VERIFIED_ACCOUNT' },
        },
      ]);
      expect(prisma.businessWhatsappNumber.updateMany).toHaveBeenCalledTimes(1);
      expect(
        prisma.businessWhatsappNumber.updateMany.mock.calls[0][0].where,
      ).toEqual({ waba_id: 'waba-9', disconnected_at: null });
    });

    it('never throws back at the webhook', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findUnique.mockRejectedValue(
        new Error('db down'),
      );
      await expect(
        service.onForeignChanges([messages('pn-1') as never]),
      ).resolves.toBeUndefined();
    });
  });

  describe('files', () => {
    it('lists a number’s unexpired files with names, by page', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(number());
      prisma.whatsappCvFile.findMany.mockResolvedValue(
        Array.from({ length: 16 }, (_, i) => file({ id: `f-${i}` })),
      );
      const page = await service.files({ profileId: 'p' }, 'n-1');
      expect(page.files).toHaveLength(15);
      expect(page.next).toBe('15');
      expect(page.files[0]).toMatchObject({
        name: 'CV.pdf',
        fromName: 'Julie',
      });
      expect(
        prisma.whatsappCvFile.findMany.mock.calls[0][0].where.expires_at.gt,
      ).toBeInstanceOf(Date);
    });

    it('keeps a private number’s files from the rest of the team', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(number());
      await expect(
        service.files({ profileId: 'p', memberId: 'member-2' }, 'n-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(
        number({ shared: true }),
      );
      await expect(
        service.files({ profileId: 'p', memberId: 'member-2' }, 'n-1'),
      ).resolves.toBeDefined();
      prisma.businessMember.findFirst.mockResolvedValue({ role: 'REVIEWER' });
      await expect(
        service.files({ profileId: 'p', memberId: 'member-2' }, 'n-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('reads ticked files from Meta with the number’s token, and marks them imported', async () => {
      const { service, prisma, graph } = make();
      prisma.whatsappCvFile.findMany.mockResolvedValue([file()]);
      const uploads = await service.download({ profileId: 'p' }, [
        { fileId: 'f-1' },
      ]);
      expect(uploads).toEqual([
        {
          originalname: 'CV.pdf',
          mimetype: 'application/pdf',
          size: PDF.length,
          buffer: PDF,
        },
      ]);
      expect(graph.getMedia).toHaveBeenCalledWith('m1', 'pn-1', 'biz-token');
      expect(graph.download).toHaveBeenCalledWith(
        'https://lookaside.fbsbx.com/m',
        'biz-token',
        10 * 1024 * 1024,
      );
      expect(prisma.whatsappCvFile.updateMany).toHaveBeenCalled();
      // Only the caller's business.
      expect(
        prisma.whatsappCvFile.findMany.mock.calls[0][0].where.number,
      ).toEqual({
        business_id: 'biz-1',
      });
    });

    it('refuses more than five, a missing one, an expired one and a file too large', async () => {
      const { service, prisma, graph } = make();
      await expect(
        service.download(
          { profileId: 'p' },
          Array.from({ length: 6 }, (_, i) => ({ fileId: `f-${i}` })),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.download({ profileId: 'p' }, [{ fileId: 'f-1' }]),
      ).rejects.toBeInstanceOf(NotFoundException);

      prisma.whatsappCvFile.findMany.mockResolvedValue([
        file({ expires_at: new Date(Date.now() - 1000) }),
      ]);
      await expect(
        service.download({ profileId: 'p' }, [{ fileId: 'f-1' }]),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.whatsappCvFile.findMany.mockResolvedValue([file()]);
      graph.getMedia.mockResolvedValue({
        url: 'https://lookaside.fbsbx.com/m',
        mime: 'application/pdf',
        size: 20 * 1024 * 1024,
      });
      await expect(
        service.download({ profileId: 'p' }, [{ fileId: 'f-1' }]),
      ).rejects.toThrow('trop lourd');
      expect(graph.download).not.toHaveBeenCalled();
    });

    it('marks the number expired when Meta refuses its token', async () => {
      const { service, prisma, graph } = make();
      prisma.whatsappCvFile.findMany.mockResolvedValue([file()]);
      graph.getMedia.mockRejectedValue(new GraphError('expired', 401, 190));
      await expect(
        service.download({ profileId: 'p' }, [{ fileId: 'f-1' }]),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.businessWhatsappNumber.update).toHaveBeenCalledWith({
        where: { id: 'n-1' },
        data: { expired_at: expect.any(Date) },
      });
    });

    it('previews a PDF by its bytes', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(number());
      prisma.whatsappCvFile.findFirst.mockResolvedValue(file());
      const shown = await service.preview({ profileId: 'p' }, 'n-1', 'f-1');
      expect(shown.type).toBe('application/pdf');
      expect(shown.name).toBe('CV.pdf');
    });
  });

  describe('disconnect', () => {
    it('unsubscribes the account when it was its last number, then forgets it', async () => {
      const { service, prisma, graph } = make();
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(number());
      await expect(
        service.disconnect({ profileId: 'p' }, 'n-1'),
      ).resolves.toEqual({
        ok: true,
      });
      expect(graph.unsubscribeApp).toHaveBeenCalledWith('waba-1', 'biz-token');
      expect(prisma.businessWhatsappNumber.delete).toHaveBeenCalledWith({
        where: { id: 'n-1' },
      });
    });

    it('lets only its person, the holder and the Administrateurs disconnect it', async () => {
      const { service, prisma } = make();
      prisma.businessWhatsappNumber.findFirst.mockResolvedValue(
        number({ person: 'member-1' }),
      );
      await expect(
        service.disconnect({ profileId: 'p', memberId: 'member-2' }, 'n-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      prisma.businessMember.findFirst.mockResolvedValue({ role: 'ADMIN' });
      await expect(
        service.disconnect({ profileId: 'p', memberId: 'member-2' }, 'n-1'),
      ).resolves.toEqual({ ok: true });
    });
  });

  it('forgets the references Meta no longer serves', async () => {
    const { service, prisma } = make();
    prisma.whatsappCvFile.deleteMany.mockResolvedValue({ count: 3 });
    await expect(service.sweep()).resolves.toBe(3);
    expect(
      prisma.whatsappCvFile.deleteMany.mock.calls[0][0].where.expires_at.lte,
    ).toBeInstanceOf(Date);
  });
});

describe('webhookCallback', () => {
  it('prefers the explicit address, else the API domain', () => {
    expect(
      webhookCallback(
        'https://t.example/api/v1/webhooks/whatsapp/cloud',
        'api.example',
        'v',
      ),
    ).toEqual({
      url: 'https://t.example/api/v1/webhooks/whatsapp/cloud',
      verifyToken: 'v',
    });
    expect(webhookCallback(null, 'api.example', 'v')).toEqual({
      url: 'https://api.example/api/v1/webhooks/whatsapp/cloud',
      verifyToken: 'v',
    });
  });

  it('keeps the app callback without an https address or a verify token', () => {
    expect(webhookCallback(null, null, 'v')).toBeNull();
    expect(webhookCallback(null, 'api.example', null)).toBeNull();
    expect(webhookCallback('http://localhost:5500/x', null, 'v')).toBeNull();
  });
});
