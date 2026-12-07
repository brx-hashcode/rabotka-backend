import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { MailboxCrypto } from '../mailbox-crypto';
import { cvKind, isCvAttachment, senderName } from '../cv-attachments';
import { MailboxService } from '../mailbox.service';
import {
  MailboxAuthError,
  MailboxUnreachableError,
} from '../providers/mail-provider';
import { minimalDocx } from '../../../../common/utils/__tests__/zip-fixture';

const KEY = randomBytes(32).toString('base64');

/** Redis as the failed-logins counter uses it. */
function counterRedis() {
  const data = new Map<string, number>();
  const multi = () => {
    const ops: string[] = [];
    const chain = {
      incr: (k: string) => {
        ops.push(k);
        return chain;
      },
      expire: () => chain,
      exec: () => {
        for (const k of ops) data.set(k, (data.get(k) ?? 0) + 1);
        return Promise.resolve([]);
      },
    };
    return chain;
  };
  return {
    data,
    get: jest.fn((k: string) =>
      Promise.resolve(data.has(k) ? String(data.get(k)) : null),
    ),
    multi: jest.fn(multi),
  };
}

describe('MailboxCrypto', () => {
  it('opens what it sealed, and nothing altered', () => {
    const c = new MailboxCrypto(KEY);
    const sealed = c.seal('1//refresh-token');
    expect(sealed).not.toContain('refresh');
    expect(c.open(sealed)).toBe('1//refresh-token');
    // Two seals of the same token differ (fresh iv).
    expect(c.seal('x')).not.toBe(c.seal('x'));

    const [iv, tag, data] = sealed.split('.');
    const flipped = Buffer.from(data, 'base64url');
    flipped[0] ^= 1;
    expect(() =>
      c.open([iv, tag, flipped.toString('base64url')].join('.')),
    ).toThrow();
    expect(() =>
      new MailboxCrypto(randomBytes(32).toString('base64')).open(sealed),
    ).toThrow();
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => new MailboxCrypto('c2hvcnQ=')).toThrow(/32 bytes/);
  });
});

describe('CV attachments', () => {
  it('keeps the types an analysis reads', () => {
    expect(cvKind('CV Awa.PDF')).toBe('pdf');
    expect(cvKind('cv.docx')).toBe('word');
    expect(cvKind('scan.jpeg')).toBe('photo');
    expect(cvKind('cv.doc')).toBeNull();
    expect(cvKind('notes.txt')).toBeNull();
  });

  it('leaves out signatures and logos', () => {
    expect(isCvAttachment({ name: 'cv.pdf', size: 12_000 })).toBe(true);
    expect(isCvAttachment({ name: 'logo.png', size: 8_000 })).toBe(false);
    expect(
      isCvAttachment({ name: 'scan.jpg', size: 400_000, inline: true }),
    ).toBe(false);
    expect(isCvAttachment({ name: 'scan.jpg', size: 400_000 })).toBe(true);
    expect(isCvAttachment({ name: 'cv.pdf', size: 0 })).toBe(false);
  });

  it('shows a sender by name, never by address', () => {
    expect(senderName('"Awa Mbemba" <awa@example.com>')).toBe('Awa Mbemba');
    expect(senderName('Jean <jean@example.com>')).toBe('Jean');
    expect(senderName('<jean.k@example.com>')).toBe('jean.k');
    expect(senderName('jean.k@example.com')).toBe('jean.k');
    expect(senderName(undefined)).toBe('');
  });
});

describe('MailboxService', () => {
  const crypto = new MailboxCrypto(KEY);
  /** The account holder: no member in the token. */
  const HOLDER = { profileId: 'p-1' };
  /** A Recruteur of the same business. */
  const RECRUITER = { profileId: 'p-1', memberId: 'm-2' };
  const gmailServer = {
    host: 'imap.gmail.com',
    port: 993,
    service: 'gmail',
    appPassword: true,
  };
  const companyServers = [
    {
      host: 'imap.entreprise.cg',
      port: 993,
      service: null,
      appPassword: false,
    },
    {
      host: 'mail.entreprise.cg',
      port: 993,
      service: null,
      appPassword: false,
    },
  ];

  function make(env: Record<string, string | undefined> = {}) {
    const config = {
      get: (k: string) => ({ MAILBOX_TOKEN_KEY: KEY, ...env })[k],
    };
    const prisma: any = {
      businessMailbox: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
        upsert: jest.fn().mockResolvedValue({ id: 'mb-new' }),
        update: jest.fn(),
        delete: jest.fn(),
      },
      businessMember: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ role: 'RECRUITER' }),
      },
    };
    const subscriptions: any = {
      businessOf: jest.fn().mockResolvedValue('biz-1'),
      entitlements: jest.fn().mockResolvedValue({ mailboxesLimit: 3 }),
    };
    const redis = counterRedis();
    const service = new MailboxService(
      prisma,
      subscriptions,
      config as any,
      redis as any,
    );
    const reader = {
      verify: jest.fn().mockResolvedValue(undefined),
      listCvMails: jest.fn(),
      attachment: jest.fn(),
    };
    service.reader = reader;
    service.discover = jest.fn().mockResolvedValue({
      kind: 'servers',
      servers: companyServers,
    });
    return { service, prisma, subscriptions, reader, redis };
  }

  const box = (over: Record<string, unknown> = {}) => ({
    id: 'mb-1',
    business_id: 'biz-1',
    provider: 'IMAP',
    email: 'rh@entreprise.cg',
    person: 'holder',
    shared: false,
    imap_host: 'imap.entreprise.cg',
    imap_port: 993,
    secret_enc: crypto.seal('app-password'),
    refresh_token_enc: null,
    expired_at: null,
    ...over,
  });

  const codeOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      if (err instanceof HttpException) {
        return {
          status: err.getStatus(),
          code: (err.getResponse() as { code?: string }).code,
        };
      }
      throw err;
    }
    throw new Error('did not throw');
  };

  it('is offered only with the key that seals passwords', async () => {
    expect(make().service.available).toBe(true);
    expect(make({ MAILBOX_TOKEN_KEY: undefined }).service.available).toBe(
      false,
    );
    expect(make({ MAILBOX_TOKEN_KEY: 'c2hvcnQ=' }).service.available).toBe(
      false,
    );
    await expect(
      make({ MAILBOX_TOKEN_KEY: undefined }).service.connect(HOLDER, {
        email: 'rh@entreprise.cg',
        password: 'x',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('lists mailboxes without any secret, Gmail ones as to reconnect', async () => {
    const { service, prisma, subscriptions } = make();
    prisma.businessMailbox.findMany.mockResolvedValue([
      {
        id: 'mb-1',
        provider: 'IMAP',
        email: 'rh@entreprise.cg',
        person: 'holder',
        shared: false,
        imap_host: 'imap.entreprise.cg',
        created_at: new Date(0),
        expired_at: null,
      },
      {
        id: 'mb-2',
        provider: 'GMAIL',
        email: 'rh@gmail.com',
        person: 'holder',
        shared: false,
        imap_host: null,
        created_at: new Date(0),
        expired_at: null,
      },
    ]);
    const r = await service.list(HOLDER);
    expect(r.available).toBe(true);
    expect(r.limit).toBe(3);
    expect(r.mailboxes).toEqual([
      {
        id: 'mb-1',
        provider: 'imap',
        email: 'rh@entreprise.cg',
        server: 'imap.entreprise.cg',
        connectedAt: new Date(0),
        expired: false,
        mine: true,
        shared: false,
        canRead: true,
        connectedBy: null,
        canDisconnect: true,
      },
      {
        id: 'mb-2',
        provider: 'gmail',
        email: 'rh@gmail.com',
        server: null,
        connectedAt: new Date(0),
        expired: true,
        mine: true,
        shared: false,
        canRead: true,
        connectedBy: null,
        canDisconnect: true,
      },
    ]);
    // The plan decides; null is unlimited.
    subscriptions.entitlements.mockResolvedValue({ mailboxesLimit: null });
    expect((await service.list(HOLDER)).limit).toBeNull();
    const select = prisma.businessMailbox.findMany.mock.calls[0][0].select;
    expect(select.secret_enc).toBeUndefined();
    expect(select.refresh_token_enc).toBeUndefined();
  });

  it('checks the password, then keeps it sealed, on the server that answered', async () => {
    const { service, prisma, reader } = make();
    // imap.<domain> does not answer, mail.<domain> does.
    reader.verify
      .mockRejectedValueOnce(
        new MailboxUnreachableError('unreachable', 'ENOTFOUND'),
      )
      .mockResolvedValueOnce(undefined);
    const r = await service.connect(HOLDER, {
      email: ' RH@Entreprise.cg ',
      password: 'pass word',
    });
    expect(r).toEqual({
      id: 'mb-new',
      email: 'rh@entreprise.cg',
      server: 'mail.entreprise.cg',
    });
    expect(reader.verify).toHaveBeenLastCalledWith({
      host: 'mail.entreprise.cg',
      port: 993,
      email: 'rh@entreprise.cg',
      password: 'pass word',
    });
    const up = prisma.businessMailbox.upsert.mock.calls[0][0];
    expect(up.where).toEqual({
      business_id_provider_email: {
        business_id: 'biz-1',
        provider: 'IMAP',
        email: 'rh@entreprise.cg',
      },
    });
    expect(up.create).toMatchObject({
      imap_host: 'mail.entreprise.cg',
      imap_port: 993,
      expired_at: null,
    });
    expect(JSON.stringify(up)).not.toContain('pass word');
    expect(crypto.open(up.create.secret_enc)).toBe('pass word');
    // Reconnecting the same address clears its expiry and drops OAuth leftovers.
    expect(up.update).toMatchObject({
      expired_at: null,
      refresh_token_enc: null,
    });
  });

  it('keeps the other mailboxes, and retires a Gmail one from before', async () => {
    const { service, prisma } = make();
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('', { status: 200 }));
    prisma.businessMailbox.findMany.mockResolvedValue([
      box({
        id: 'mb-old',
        provider: 'GMAIL',
        refresh_token_enc: crypto.seal('1//refresh'),
        secret_enc: null,
      }),
    ]);
    await service.connect(HOLDER, { email: 'rh@entreprise.cg', password: 'x' });
    expect(prisma.businessMailbox.findMany).toHaveBeenCalledWith({
      where: { business_id: 'biz-1', provider: 'GMAIL' },
    });
    expect(fetchMock.mock.calls[0][0] as string).toBe(
      'https://oauth2.googleapis.com/revoke?token=1%2F%2Frefresh',
    );
    expect(prisma.businessMailbox.delete).toHaveBeenCalledTimes(1);
    expect(prisma.businessMailbox.delete).toHaveBeenCalledWith({
      where: { id: 'mb-old' },
    });
    fetchMock.mockRestore();
  });

  it('connects as many mailboxes as the plan allows, the same address again always', async () => {
    const { service, prisma, reader, subscriptions } = make();
    prisma.businessMailbox.count.mockResolvedValue(3);
    await expect(
      service.connect(HOLDER, { email: 'rh4@entreprise.cg', password: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'MAILBOX_LIMIT' } });
    expect(reader.verify).not.toHaveBeenCalled();
    expect(prisma.businessMailbox.count).toHaveBeenCalledWith({
      where: { business_id: 'biz-1', provider: 'IMAP' },
    });

    // Its own address again: a new password, not a new mailbox.
    prisma.businessMailbox.findFirst.mockResolvedValue({ person: 'holder' });
    await expect(
      service.connect(HOLDER, { email: 'rh@entreprise.cg', password: 'x' }),
    ).resolves.toMatchObject({ email: 'rh@entreprise.cg' });

    // Not in the plan; unlimited.
    prisma.businessMailbox.findFirst.mockResolvedValue(null);
    subscriptions.entitlements.mockResolvedValue({ mailboxesLimit: 0 });
    await expect(
      service.connect(HOLDER, { email: 'rh4@entreprise.cg', password: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'MAILBOX_NOT_INCLUDED' } });
    subscriptions.entitlements.mockResolvedValue({ mailboxesLimit: null });
    prisma.businessMailbox.count.mockResolvedValue(40);
    await expect(
      service.connect(HOLDER, { email: 'rh4@entreprise.cg', password: 'x' }),
    ).resolves.toMatchObject({ email: 'rh4@entreprise.cg' });
  });

  it('shares a mailbox with the team, but not with its Évaluateurs', async () => {
    const { service, prisma, reader } = make();
    // Its person shares it.
    prisma.businessMailbox.findFirst.mockResolvedValueOnce(box());
    await expect(service.share(HOLDER, 'mb-1', true)).resolves.toEqual({
      id: 'mb-1',
      shared: true,
    });
    expect(prisma.businessMailbox.update).toHaveBeenCalledWith({
      where: { id: 'mb-1' },
      data: { shared: true },
    });

    // A Recruteur reads it, lists it as readable, imports from it.
    prisma.businessMailbox.findFirst.mockResolvedValue(box({ shared: true }));
    reader.listCvMails.mockResolvedValue({ mails: [], next: null });
    await expect(service.mails(RECRUITER, 'mb-1')).resolves.toEqual({
      mails: [],
      next: null,
    });
    prisma.businessMailbox.findMany.mockResolvedValue([
      { ...box({ shared: true }), created_at: new Date(0) },
    ]);
    expect((await service.list(RECRUITER)).mailboxes[0]).toMatchObject({
      mine: false,
      shared: true,
      canRead: true,
      canDisconnect: false,
    });
    reader.attachment.mockResolvedValue({
      name: 'CV.pdf',
      mime: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7'),
    });
    await expect(
      service.download(RECRUITER, [
        { mailboxId: 'mb-1', messageId: '7:1', attachmentId: '2' },
      ]),
    ).resolves.toHaveLength(1);

    // An Évaluateur does not; nor does a member removed from the team.
    for (const member of [{ role: 'REVIEWER' }, null]) {
      prisma.businessMember.findFirst.mockResolvedValue(member);
      await expect(service.mails(RECRUITER, 'mb-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect((await service.list(RECRUITER)).mailboxes[0].canRead).toBe(false);
    }

    // A first connection is private unless asked; a reconnection keeps it.
    prisma.businessMailbox.findFirst.mockResolvedValue(null);
    await service.connect(HOLDER, { email: 'a@entreprise.cg', password: 'x' });
    await service.connect(HOLDER, {
      email: 'b@entreprise.cg',
      password: 'x',
      shared: true,
    });
    const [first, second] = prisma.businessMailbox.upsert.mock.calls.map(
      (c: any[]) => c[0],
    );
    expect(first.create.shared).toBeUndefined();
    expect(first.update.shared).toBeUndefined();
    expect(second.create.shared).toBe(true);
  });

  it('keeps a mailbox to the person who connected it', async () => {
    const { service, prisma, reader } = make();
    // A Recruteur connects its own: stored as its member id.
    await service.connect(RECRUITER, {
      email: 'awa@entreprise.cg',
      password: 'x',
    });
    expect(prisma.businessMailbox.upsert.mock.calls[0][0].create.person).toBe(
      'm-2',
    );

    // Someone else's address cannot be taken over, even with its password.
    prisma.businessMailbox.findFirst.mockResolvedValueOnce({
      person: 'holder',
    });
    expect(
      await codeOf(
        service.connect(RECRUITER, {
          email: 'rh@entreprise.cg',
          password: 'x',
        }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_TAKEN' });

    // The holder's mailbox: listed to the Recruteur with its name, never read.
    prisma.businessMailbox.findFirst.mockResolvedValue(box());
    await expect(service.mails(RECRUITER, 'mb-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.preview(RECRUITER, 'mb-1', '7:1', '2'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    prisma.businessMailbox.findMany.mockResolvedValue([box()]);
    await expect(
      service.download(RECRUITER, [
        { mailboxId: 'mb-1', messageId: '7:1', attachmentId: '2' },
      ]),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.disconnect(RECRUITER, 'mb-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(reader.listCvMails).not.toHaveBeenCalled();
    expect(reader.attachment).not.toHaveBeenCalled();
    expect(prisma.businessMailbox.delete).not.toHaveBeenCalled();

    prisma.businessMailbox.findMany.mockResolvedValue([
      { ...box(), created_at: new Date(0) },
    ]);
    prisma.businessMember.findMany.mockResolvedValue([
      { id: 'm-1', name: 'Jean Luc', is_owner: true },
    ]);
    const [listed] = (await service.list(RECRUITER)).mailboxes;
    expect(listed).toMatchObject({
      mine: false,
      canRead: false,
      connectedBy: 'Jean Luc',
      canDisconnect: false,
    });
    // Nor shared by anyone but its person.
    prisma.businessMailbox.findFirst.mockResolvedValueOnce(box());
    await expect(service.share(RECRUITER, 'mb-1', true)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // An Administrateur may disconnect it, still not read it.
    prisma.businessMember.findFirst.mockResolvedValue({ role: 'ADMIN' });
    expect((await service.list(RECRUITER)).mailboxes[0].canDisconnect).toBe(
      true,
    );
    await expect(service.disconnect(RECRUITER, 'mb-1')).resolves.toEqual({
      ok: true,
    });
    await expect(service.mails(RECRUITER, 'mb-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('explains a refused password, and an app password where one is needed', async () => {
    const { service, reader } = make();
    reader.verify.mockRejectedValue(
      new MailboxAuthError('Invalid credentials'),
    );
    expect(
      await codeOf(
        service.connect(HOLDER, { email: 'rh@entreprise.cg', password: 'x' }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_AUTH' });

    (service.discover as jest.Mock).mockResolvedValue({
      kind: 'servers',
      servers: [gmailServer],
    });
    expect(
      await codeOf(
        service.connect(HOLDER, { email: 'awa@gmail.com', password: 'x' }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_APP_PASSWORD' });
  });

  it('stops trying after 10 refused passwords in an hour', async () => {
    const { service, reader, redis } = make();
    reader.verify.mockRejectedValue(new MailboxAuthError());
    for (let i = 0; i < 10; i++) {
      await codeOf(
        service.connect(HOLDER, {
          email: 'rh@entreprise.cg',
          password: `x${i}`,
        }),
      );
    }
    expect(redis.data.get('mailbox:failed-logins:biz-1')).toBe(10);
    reader.verify.mockClear();
    expect(
      await codeOf(
        service.connect(HOLDER, {
          email: 'rh@entreprise.cg',
          password: 'right',
        }),
      ),
    ).toEqual({ status: 429, code: 'MAILBOX_TOO_MANY_ATTEMPTS' });
    expect(reader.verify).not.toHaveBeenCalled();
  });

  it('reads the servers of the host the business picked', async () => {
    const { service, reader } = make();
    service.hostServers = jest.fn().mockResolvedValue({
      kind: 'servers',
      servers: [gmailServer],
    });
    await service.connect(HOLDER, {
      email: 'rh@entreprise.cg',
      password: 'abcdefghijklmnop',
      provider: 'google',
    });
    expect(service.hostServers).toHaveBeenCalledWith(
      'google',
      'rh@entreprise.cg',
    );
    expect(service.discover).not.toHaveBeenCalled();
    expect(reader.verify).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'imap.gmail.com' }),
    );
  });

  it('says why a mailbox cannot be connected', async () => {
    const { service, reader } = make();
    (service.discover as jest.Mock).mockResolvedValueOnce({
      kind: 'unsupported',
      service: 'microsoft',
    });
    expect(
      await codeOf(
        service.connect(HOLDER, { email: 'a@outlook.com', password: 'x' }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_MICROSOFT' });

    reader.verify.mockRejectedValue(
      new MailboxUnreachableError('unreachable', 'timeout'),
    );
    expect(
      await codeOf(
        service.connect(HOLDER, { email: 'rh@entreprise.cg', password: 'x' }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_SERVER_NOT_FOUND' });
    expect(
      await codeOf(
        service.connect(HOLDER, {
          email: 'rh@entreprise.cg',
          password: 'x',
          host: 'mail.hebergeur.cg',
          port: 143,
        }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_UNREACHABLE' });
    expect(reader.verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ host: 'mail.hebergeur.cg', port: 143 }),
    );

    reader.verify.mockRejectedValue(
      new MailboxUnreachableError('insecure', 'cert'),
    );
    expect(
      await codeOf(
        service.connect(HOLDER, { email: 'rh@entreprise.cg', password: 'x' }),
      ),
    ).toEqual({ status: 422, code: 'MAILBOX_INSECURE' });

    await expect(
      service.connect(HOLDER, {
        email: 'rh@entreprise.cg',
        password: 'x',
        host: 'http://x',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reads only its own mailboxes', async () => {
    const { service, prisma } = make();
    prisma.businessMailbox.findFirst.mockResolvedValue(null);
    await expect(service.mails(HOLDER, 'mb-x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.businessMailbox.findFirst).toHaveBeenCalledWith({
      where: { id: 'mb-x', business_id: 'biz-1' },
    });
    prisma.businessMailbox.findMany.mockResolvedValue([]);
    await expect(
      service.download(HOLDER, [
        { mailboxId: 'mb-x', messageId: 'm', attachmentId: 'a' },
      ]),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads with the opened password', async () => {
    const { service, prisma, reader } = make();
    prisma.businessMailbox.findFirst.mockResolvedValue(box());
    reader.listCvMails.mockResolvedValue({ mails: [], next: null });
    await service.mails(HOLDER, 'mb-1', 'comptable', '7:12');
    expect(reader.listCvMails).toHaveBeenCalledWith(
      {
        host: 'imap.entreprise.cg',
        port: 993,
        email: 'rh@entreprise.cg',
        password: 'app-password',
      },
      { q: 'comptable', page: '7:12' },
    );
    expect(prisma.businessMailbox.update).toHaveBeenCalledWith({
      where: { id: 'mb-1' },
      data: { last_used_at: expect.any(Date) },
    });
  });

  it('reads the ticked attachments into files', async () => {
    const { service, prisma, reader } = make();
    prisma.businessMailbox.findMany.mockResolvedValue([box()]);
    reader.attachment.mockResolvedValue({
      name: 'CV Awa.pdf',
      mime: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7'),
    });
    const files = await service.download(HOLDER, [
      { mailboxId: 'mb-1', messageId: '7:40', attachmentId: '2' },
    ]);
    expect(reader.attachment).toHaveBeenCalledWith(
      expect.objectContaining({ password: 'app-password' }),
      '7:40',
      '2',
    );
    expect(files).toEqual([
      {
        originalname: 'CV Awa.pdf',
        mimetype: 'application/pdf',
        size: 8,
        buffer: Buffer.from('%PDF-1.7'),
      },
    ]);
  });

  it('previews a PDF, a Word file or a photo, by its bytes, and nothing else', async () => {
    const { service, prisma, reader } = make();
    prisma.businessMailbox.findFirst.mockResolvedValue(box());
    reader.attachment.mockResolvedValue({
      name: 'CV Awa.pdf',
      mime: 'application/octet-stream',
      buffer: Buffer.from('%PDF-1.7 a real enough cv'),
    });
    await expect(
      service.preview(HOLDER, 'mb-1', '7:1', '2'),
    ).resolves.toMatchObject({
      name: 'CV Awa.pdf',
      type: 'application/pdf',
    });
    reader.attachment.mockResolvedValue({
      name: 'cv.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: minimalDocx(),
    });
    await expect(
      service.preview(HOLDER, 'mb-1', '7:1', '3'),
    ).resolves.toMatchObject({ name: 'cv.docx' });
    reader.attachment.mockResolvedValue({
      name: 'cv.pdf',
      mime: 'application/pdf',
      buffer: Buffer.from('<html><script>alert(1)</script>'),
    });
    await expect(
      service.preview(HOLDER, 'mb-1', '7:1', '4'),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
    reader.attachment.mockRejectedValue(new Error('Attachment not found'));
    await expect(
      service.preview(HOLDER, 'mb-1', '7:1', '9'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('takes at most 5 attachments', async () => {
    const { service } = make();
    const ref = { mailboxId: 'mb-1', messageId: 'm', attachmentId: 'a' };
    await expect(
      service.download(HOLDER, Array(6).fill(ref)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('asks to reconnect when the password is refused, and remembers it', async () => {
    const { service, prisma, reader } = make();
    prisma.businessMailbox.findFirst.mockResolvedValue(box());
    reader.listCvMails.mockRejectedValue(new MailboxAuthError());
    await expect(service.mails(HOLDER, 'mb-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.businessMailbox.update).toHaveBeenCalledWith({
      where: { id: 'mb-1' },
      data: { expired_at: expect.any(Date) },
    });

    // Expired, or a Gmail connection from before: not read at all.
    reader.listCvMails.mockClear();
    for (const over of [
      { expired_at: new Date() },
      { provider: 'GMAIL', secret_enc: null },
    ]) {
      prisma.businessMailbox.findFirst.mockResolvedValue(box(over));
      await expect(service.mails(HOLDER, 'mb-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    }
    expect(reader.listCvMails).not.toHaveBeenCalled();
  });

  it('says a server that does not answer is down for now, not expired', async () => {
    const { service, prisma, reader } = make();
    prisma.businessMailbox.findFirst.mockResolvedValue(box());
    reader.listCvMails.mockRejectedValue(
      new MailboxUnreachableError('unreachable', 'timeout'),
    );
    await expect(service.mails(HOLDER, 'mb-1')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(prisma.businessMailbox.update).not.toHaveBeenCalled();
  });

  it('forgets a disconnected mailbox, its password with it', async () => {
    const { service, prisma } = make();
    prisma.businessMailbox.findFirst.mockResolvedValue(box());
    await expect(service.disconnect(HOLDER, 'mb-1')).resolves.toEqual({
      ok: true,
    });
    expect(prisma.businessMailbox.delete).toHaveBeenCalledWith({
      where: { id: 'mb-1' },
    });
  });
});
