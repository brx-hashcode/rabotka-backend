import { Readable } from 'node:stream';
import {
  cleanHost,
  discoverImap,
  domainOf,
  serversForHost,
  knownService,
} from '../imap-servers';
import {
  attachmentParts,
  ImapMailReader,
  loginFailure,
} from '../providers/imap.reader';
import {
  MailboxAuthError,
  MailboxUnreachableError,
  type MailAccount,
} from '../providers/mail-provider';

const noMx = () => Promise.resolve([]);
const mx =
  (...hosts: string[]) =>
  () =>
    Promise.resolve(
      hosts.map((exchange, priority) => ({ exchange, priority })),
    );

describe('IMAP servers', () => {
  it('knows the personal addresses of the large services', async () => {
    expect(await discoverImap('awa@gmail.com', noMx)).toEqual({
      kind: 'servers',
      servers: [
        {
          host: 'imap.gmail.com',
          port: 993,
          service: 'gmail',
          appPassword: true,
        },
      ],
    });
    expect(knownService('a@yahoo.fr')).toMatchObject({
      host: 'imap.mail.yahoo.com',
      appPassword: true,
    });
    expect(knownService('a@icloud.com')).toMatchObject({ service: 'icloud' });
    expect(knownService('a@zoho.eu')).toMatchObject({ host: 'imap.zoho.eu' });
    expect(knownService('a@entreprise.cg')).toBeNull();
  });

  it('says Outlook and Proton cannot be read with a password', async () => {
    for (const email of ['a@outlook.com', 'a@hotmail.fr', 'a@live.com']) {
      expect(await discoverImap(email, noMx)).toEqual({
        kind: 'unsupported',
        service: 'microsoft',
      });
    }
    expect(
      await discoverImap(
        'rh@entreprise.cg',
        mx('entreprise-cg.mail.protection.outlook.com.'),
      ),
    ).toEqual({ kind: 'unsupported', service: 'microsoft' });
    expect(await discoverImap('a@proton.me', noMx)).toEqual({
      kind: 'unsupported',
      service: 'proton',
    });
  });

  it('reads a company domain by who receives its mail', async () => {
    const one = async (...hosts: string[]) => {
      const d = await discoverImap('rh@entreprise.cg', mx(...hosts));
      return d.kind === 'servers' ? d.servers[0] : d;
    };
    expect(await one('aspmx.l.google.com')).toMatchObject({
      host: 'imap.gmail.com',
      appPassword: true,
    });
    expect(await one('mx.zoho.com', 'mx2.zoho.com')).toMatchObject({
      host: 'imappro.zoho.com',
      service: 'zoho',
    });
    expect(await one('mx.zoho.eu')).toMatchObject({ host: 'imappro.zoho.eu' });
    expect(await one('mx1.mail.ovh.net')).toMatchObject({
      host: 'ssl0.ovh.net',
    });
    expect(await one('mx00.ionos.fr')).toMatchObject({ host: 'imap.ionos.fr' });
  });

  it('tries the domain’s own names, and never a stranger’s server', async () => {
    expect(
      await discoverImap('rh@entreprise.cg', mx('filter.antispam-vendor.net')),
    ).toEqual({
      kind: 'servers',
      servers: [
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
      ],
    });
    const failing = () => Promise.reject(new Error('ENOTFOUND'));
    expect(await discoverImap('rh@entreprise.cg', failing)).toMatchObject({
      kind: 'servers',
      servers: [{ host: 'imap.entreprise.cg' }, { host: 'mail.entreprise.cg' }],
    });
  });

  it('reads the host the business picked, regional by its MX', async () => {
    const host = async (
      h: Parameters<typeof serversForHost>[0],
      ...mxs: string[]
    ) => {
      const d = await serversForHost(h, 'rh@entreprise.cg', mx(...mxs));
      return d.kind === 'servers' ? d.servers.map((s) => s.host) : d;
    };
    expect(await host('google')).toEqual(['imap.gmail.com']);
    expect(await host('zoho')).toEqual(['imappro.zoho.com']);
    expect(await host('zoho', 'mx.zoho.eu')).toEqual(['imappro.zoho.eu']);
    expect(await host('ovh')).toEqual(['ssl0.ovh.net']);
    expect(await host('namecheap')).toEqual(['mail.privateemail.com']);
    expect(await host('ionos')).toEqual(['imap.ionos.fr']);
    expect(await host('ionos', 'mx00.ionos.de')).toEqual(['imap.ionos.de']);
    expect(await host('cpanel')).toEqual([
      'mail.entreprise.cg',
      'imap.entreprise.cg',
    ]);
    expect(await host('microsoft')).toEqual({
      kind: 'unsupported',
      service: 'microsoft',
    });
    const google = await serversForHost('google', 'rh@entreprise.cg', noMx);
    expect(google.kind === 'servers' && google.servers[0].appPassword).toBe(
      true,
    );
  });

  it('takes only real addresses and host names', () => {
    expect(domainOf('RH@Entreprise.CG')).toBe('entreprise.cg');
    expect(domainOf('nope')).toBeNull();
    expect(domainOf('a@localhost')).toBeNull();
    expect(cleanHost(' Mail.Entreprise.cg. ')).toBe('mail.entreprise.cg');
    expect(cleanHost('https://mail.entreprise.cg')).toBeNull();
    expect(cleanHost('mail.entreprise.cg:993')).toBeNull();
    expect(cleanHost('localhost')).toBeNull();
  });
});

describe('IMAP login failures', () => {
  it('tells a refused password from a missing app password', () => {
    const plain = loginFailure({
      authenticationFailed: true,
      responseText: 'Invalid credentials (Failure)',
    });
    expect(plain).toBeInstanceOf(MailboxAuthError);
    expect((plain as MailboxAuthError).appPassword).toBe(false);

    const gmail = loginFailure({
      authenticationFailed: true,
      responseText:
        '[ALERT] Application-specific password required: https://support.google.com/accounts/answer/185833 (Failure)',
    });
    expect((gmail as MailboxAuthError).appPassword).toBe(true);
  });

  it('tells IMAP turned off, a bad certificate and no answer apart', () => {
    expect(
      (
        loginFailure({
          responseText: 'IMAP access is disabled for this account',
        }) as MailboxUnreachableError
      ).reason,
    ).toBe('imap_disabled');
    expect(
      (
        loginFailure({
          code: 'ERR_TLS_CERT_ALTNAME_INVALID',
          message: 'Hostname/IP does not match',
        }) as MailboxUnreachableError
      ).reason,
    ).toBe('insecure');
    expect(
      (
        loginFailure({
          code: 'ETIMEDOUT',
          message: 'timeout',
        }) as MailboxUnreachableError
      ).reason,
    ).toBe('unreachable');
  });
});

describe('attachment parts', () => {
  it('finds nested files with their decoded size, and a mail that is only one', () => {
    const parts = attachmentParts({
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', size: 100 },
        {
          part: '2',
          type: 'multipart/related',
          childNodes: [
            {
              part: '2.1',
              type: 'image/png',
              size: 4000,
              encoding: 'base64',
              disposition: 'inline',
              dispositionParameters: { filename: 'logo.png' },
            },
          ],
        },
        {
          part: '3',
          type: 'application/pdf',
          size: 400_000,
          encoding: 'base64',
          disposition: 'attachment',
          dispositionParameters: { filename: 'CV Awa.pdf' },
        },
      ],
    });
    expect(parts).toEqual([
      {
        part: '2.1',
        name: 'logo.png',
        size: 3000,
        mime: 'image/png',
        inline: true,
      },
      {
        part: '3',
        name: 'CV Awa.pdf',
        size: 300_000,
        mime: 'application/pdf',
        inline: false,
      },
    ]);
    expect(
      attachmentParts({
        type: 'application/pdf',
        size: 80_000,
        parameters: { name: 'cv.pdf' },
      }),
    ).toEqual([
      {
        part: '1',
        name: 'cv.pdf',
        size: 80_000,
        mime: 'application/pdf',
        inline: false,
      },
    ]);
  });

  it('counts a picture inside the text (pasted, signature) as inline', () => {
    const parts = attachmentParts({
      type: 'multipart/mixed',
      childNodes: [
        {
          part: '1',
          type: 'multipart/related',
          childNodes: [
            { part: '1.1', type: 'text/html', size: 900 },
            {
              part: '1.2',
              type: 'image/png',
              size: 70_000,
              encoding: 'base64',
              disposition: 'attachment',
              dispositionParameters: { filename: 'image.png' },
            },
          ],
        },
        {
          part: '2',
          type: 'image/jpeg',
          size: 600_000,
          encoding: 'base64',
          disposition: 'attachment',
          dispositionParameters: { filename: 'cv-photo.jpg' },
        },
      ],
    });
    expect(parts.map((p) => [p.name, p.inline])).toEqual([
      ['image.png', true],
      ['cv-photo.jpg', false],
    ]);
  });
});

/** An IMAP server in memory: one folder, some mails. */
function fakeServer(opts: {
  gmail?: boolean;
  uids: number[];
  validity?: bigint;
  connectError?: unknown;
}) {
  const structure = (uid: number) =>
    uid % 2 === 0
      ? {
          type: 'multipart/mixed',
          childNodes: [
            { part: '1', type: 'text/plain', size: 10 },
            {
              part: '2',
              type: 'application/pdf',
              size: 80_000,
              disposition: 'attachment',
              dispositionParameters: { filename: `cv-${uid}.pdf` },
            },
          ],
        }
      : { part: '1', type: 'text/plain', size: 10 };
  const client = {
    options: undefined as unknown,
    capabilities: new Map(opts.gmail ? [['X-GM-EXT-1', true]] : []),
    on: jest.fn(),
    connect: jest.fn(() =>
      opts.connectError
        ? // imapflow rejects with plain objects carrying these fields too.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          Promise.reject(opts.connectError)
        : Promise.resolve(),
    ),
    logout: jest.fn().mockResolvedValue(undefined),
    close: jest.fn(),
    list: jest
      .fn()
      .mockResolvedValue(
        opts.gmail
          ? [
              { path: 'INBOX' },
              { path: '[Gmail]/Tous les messages', specialUse: '\\All' },
            ]
          : [{ path: 'INBOX', specialUse: '\\Inbox' }],
      ),
    mailboxOpen: jest
      .fn()
      .mockResolvedValue({ uidValidity: opts.validity ?? 7n }),
    search: jest.fn().mockResolvedValue(opts.uids),
    fetchAll: jest.fn((range: string) =>
      Promise.resolve(
        range.split(',').map((u) => ({
          uid: Number(u),
          envelope: {
            subject: `Candidature ${u}`,
            from: [{ name: 'Awa Mbemba', address: 'awa@exemple.cg' }],
          },
          internalDate: new Date('2026-12-01T10:00:00Z'),
          bodyStructure: structure(Number(u)),
        })),
      ),
    ),
    fetchOne: jest.fn((uid: string) =>
      Promise.resolve({
        uid: Number(uid),
        bodyStructure: structure(Number(uid)),
      }),
    ),
    download: jest.fn().mockResolvedValue({
      meta: {},
      content: Readable.from([Buffer.from('%PDF-1.7 ')]),
    }),
  };
  return client;
}

describe('ImapMailReader', () => {
  const account: MailAccount = {
    host: 'imap.entreprise.cg',
    port: 993,
    email: 'rh@entreprise.cg',
    password: 'secret',
  };
  const publicDns = () =>
    Promise.resolve([{ address: '203.0.113.10', family: 4 }]);
  const make = (server: ReturnType<typeof fakeServer>, lookup = publicDns) => {
    const opened: any[] = [];
    const reader = new ImapMailReader(lookup, (o) => {
      opened.push(o);
      return server as any;
    });
    return { reader, opened };
  };

  it('connects to the checked address, TLS verified against the name', async () => {
    const server = fakeServer({ uids: [] });
    const { reader, opened } = make(server);
    await reader.verify(account);
    expect(opened[0]).toMatchObject({
      host: '203.0.113.10',
      servername: 'imap.entreprise.cg',
      port: 993,
      secure: true,
      tls: { rejectUnauthorized: true },
      auth: { user: 'rh@entreprise.cg', pass: 'secret' },
      logger: false,
    });
    expect(server.logout).toHaveBeenCalled();

    await reader.verify({ ...account, port: 143 });
    expect(opened[1]).toMatchObject({ secure: false, doSTARTTLS: true });
  });

  it('refuses an internal address, before any connection', async () => {
    const server = fakeServer({ uids: [] });
    for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '::1']) {
      const { reader, opened } = make(server, () =>
        Promise.resolve([{ address, family: address.includes(':') ? 6 : 4 }]),
      );
      await expect(reader.verify(account)).rejects.toMatchObject({
        reason: 'private_address',
      });
      expect(opened).toHaveLength(0);
    }
    const { reader } = make(server);
    await expect(reader.verify({ ...account, port: 25 })).rejects.toMatchObject(
      {
        reason: 'insecure',
      },
    );
  });

  it('turns a refused login into an auth error', async () => {
    const server = fakeServer({
      uids: [],
      connectError: {
        authenticationFailed: true,
        responseText: 'Invalid credentials',
      },
    });
    const { reader } = make(server);
    await expect(reader.verify(account)).rejects.toBeInstanceOf(
      MailboxAuthError,
    );
    expect(server.close).toHaveBeenCalled();
  });

  it('lists the mails with a CV, newest first, a page at a time', async () => {
    const uids = Array.from({ length: 40 }, (_, i) => i + 1);
    const server = fakeServer({ uids });
    const { reader } = make(server);

    const first = await reader.listCvMails(account, {});
    // Even UIDs carry a CV: 15 of them, from 40 down to 12.
    expect(first.mails).toHaveLength(15);
    expect(first.mails[0]).toEqual({
      id: '7:40',
      fromName: 'Awa Mbemba',
      subject: 'Candidature 40',
      date: '2026-12-01T10:00:00.000Z',
      attachments: [
        { id: '2', name: 'cv-40.pdf', size: 80_000, mime: 'application/pdf' },
      ],
    });
    expect(first.next).toBe('7:12');
    // Outside Gmail: the window, and mails big enough to carry a file.
    expect(server.search.mock.calls[0][0]).toMatchObject({ larger: 20_000 });
    expect(server.search.mock.calls[0][0].since).toBeInstanceOf(Date);
    expect(server.mailboxOpen).toHaveBeenCalledWith('INBOX', {
      readOnly: true,
    });

    const second = await reader.listCvMails(account, { page: first.next! });
    expect(second.mails.map((m) => m.id)).toEqual(
      [10, 8, 6, 4, 2].map((u) => `7:${u}`),
    );
    expect(second.next).toBeNull();

    // A folder renumbered since: back to the newest, nothing skipped.
    const again = await reader.listCvMails(account, { page: '6:12' });
    expect(again.mails[0].id).toBe('7:40');
  });

  it('searches Gmail its own way, in « Tous les messages »', async () => {
    const server = fakeServer({ gmail: true, uids: [2] });
    const { reader } = make(server);
    await reader.listCvMails(account, { q: 'comptable' });
    expect(server.mailboxOpen).toHaveBeenCalledWith(
      '[Gmail]/Tous les messages',
      {
        readOnly: true,
      },
    );
    const query = server.search.mock.calls[0][0];
    expect(query.gmraw).toMatch(/^has:attachment .*newer_than:120d comptable$/);
    expect(query.since).toBeUndefined();
  });

  it('searches words in the subject, the sender and the text elsewhere', async () => {
    const server = fakeServer({ uids: [] });
    const { reader } = make(server);
    await reader.listCvMails(account, { q: 'comptable' });
    expect(server.search.mock.calls[0][0].or).toEqual([
      { subject: 'comptable' },
      { from: 'comptable' },
      { body: 'comptable' },
    ]);
  });

  it('downloads one part, only in the folder it was listed from', async () => {
    const server = fakeServer({ uids: [] });
    const { reader } = make(server);
    const file = await reader.attachment(account, '7:40', '2');
    expect(file).toEqual({
      name: 'cv-40.pdf',
      mime: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7 '),
    });
    expect(server.download).toHaveBeenCalledWith('40', '2', {
      uid: true,
      maxBytes: 10 * 1024 * 1024 + 1,
    });

    await expect(reader.attachment(account, '6:40', '2')).rejects.toThrow(
      /renumbered/,
    );
    await expect(reader.attachment(account, '7:40', '9')).rejects.toThrow(
      /not found/,
    );
    await expect(
      reader.attachment(account, '7:40', '2 BODY[]'),
    ).rejects.toThrow();
    await expect(reader.attachment(account, 'x', '2')).rejects.toThrow();
  });
});
