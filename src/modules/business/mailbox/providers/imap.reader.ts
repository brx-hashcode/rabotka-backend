import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import {
  ImapFlow,
  type FetchMessageObject,
  type ImapFlowOptions,
  type MessageStructureObject,
  type SearchObject,
} from 'imapflow';
import { isPrivateAddress } from '../../../../common/utils/private-address.util';
import {
  isCvAttachment,
  MAIL_WINDOW_DAYS,
  senderName,
} from '../cv-attachments';
import { IMAPS_PORT, STARTTLS_PORT } from '../imap-servers';
import {
  MailboxAuthError,
  MailboxUnreachableError,
  type CvMail,
  type MailAccount,
  type MailAttachment,
  type MailReader,
} from './mail-provider';

const PAGE_SIZE = 15;
/** Mails looked at in one listing at most, when few of them carry a CV. */
const MAX_SCANNED = 300;
/** Mails fetched (envelope and structure) in one round trip. */
const FETCH_BATCH = 50;
/**
 * Outside Gmail the server cannot search by attachment: a mail under this
 * size holds no CV worth reading (a PDF CV alone is bigger).
 */
const MIN_CV_MAIL_BYTES = 20_000;
/** Larger than any plan accepts: the plan's own limit is checked by the analysis. */
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/**
 * The files a CV comes as, in Gmail's own search. A picture counts only in a
 * mail over 100 KB: the small ones are signatures and logos.
 */
const GMAIL_CV_QUERY =
  'has:attachment {filename:pdf filename:docx' +
  ['jpg', 'jpeg', 'png', 'webp']
    .map((e) => ` (filename:${e} larger:100K)`)
    .join('') +
  `} newer_than:${MAIL_WINDOW_DAYS}d`;

type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

/** Opens an IMAP session; replaced in the tests. */
export type ImapFactory = (options: ImapFlowOptions) => ImapFlow;

/**
 * Any mailbox, read over IMAP with its address and (application) password.
 * One short session per call: nothing stays connected between two calls, and
 * nothing read is kept.
 */
export class ImapMailReader implements MailReader {
  constructor(
    private readonly lookup: Lookup = (host) =>
      dns.lookup(host, { all: true, verbatim: true }),
    private readonly open: ImapFactory = (o) => new ImapFlow(o),
  ) {}

  async verify(account: MailAccount): Promise<void> {
    await this.session(account, () => Promise.resolve());
  }

  async listCvMails(
    account: MailAccount,
    opts: { q?: string; page?: string },
  ): Promise<{ mails: CvMail[]; next: string | null }> {
    return this.session(account, async (client) => {
      const box = await this.openFolder(client);
      const validity = box.uidValidity.toString();
      const below = cursorBelow(opts.page, validity);

      const gmail = client.capabilities.has('X-GM-EXT-1');
      const q = opts.q?.trim();
      const query: SearchObject = gmail
        ? { gmraw: [GMAIL_CV_QUERY, q].filter(Boolean).join(' ') }
        : {
            since: new Date(Date.now() - MAIL_WINDOW_DAYS * 86_400_000),
            larger: MIN_CV_MAIL_BYTES,
            ...(q ? { or: [{ subject: q }, { from: q }, { body: q }] } : {}),
          };
      const found = (await client.search(query, { uid: true })) || [];
      // Newest first: UIDs grow with arrival.
      const uids = found
        .filter((u) => below === null || u < below)
        .sort((a, b) => b - a);

      const mails: CvMail[] = [];
      let scanned = 0;
      let last: number | null = null;
      outer: for (
        let i = 0;
        i < uids.length && scanned < MAX_SCANNED;
        i += FETCH_BATCH
      ) {
        const batch = uids.slice(i, i + FETCH_BATCH);
        const fetched = await client.fetchAll(
          batch.join(','),
          {
            uid: true,
            envelope: true,
            bodyStructure: true,
            internalDate: true,
          },
          { uid: true },
        );
        fetched.sort((a, b) => b.uid - a.uid);
        for (const m of fetched) {
          scanned++;
          last = m.uid;
          const mail = toCvMail(m, validity);
          if (mail) mails.push(mail);
          if (mails.length >= PAGE_SIZE || scanned >= MAX_SCANNED) break outer;
        }
      }
      const more = last !== null && uids[uids.length - 1] < last;
      return { mails, next: more ? `${validity}:${last}` : null };
    });
  }

  async attachment(account: MailAccount, messageId: string, partId: string) {
    const [validity, uidText] = messageId.split(':');
    const uid = Number(uidText);
    if (!validity || !Number.isSafeInteger(uid) || uid <= 0) {
      throw new Error('Unknown message');
    }
    if (!/^\d+(\.\d+)*$/.test(partId)) throw new Error('Unknown part');
    return this.session(account, async (client) => {
      const box = await this.openFolder(client);
      // The folder was renumbered since the list: its ids mean other mails now.
      if (box.uidValidity.toString() !== validity) {
        throw new Error('Mailbox renumbered');
      }
      const m = await client.fetchOne(
        String(uid),
        { uid: true, bodyStructure: true },
        { uid: true },
      );
      if (!m || !m.bodyStructure) throw new Error('Message not found');
      const part = attachmentParts(m.bodyStructure).find(
        (p) => p.part === partId,
      );
      if (!part) throw new Error('Attachment not found');
      const file = await client.download(String(uid), partId, {
        uid: true,
        maxBytes: MAX_DOWNLOAD_BYTES + 1,
      });
      if (!file.content) throw new Error('Attachment not found');
      const chunks: Buffer[] = [];
      for await (const chunk of file.content) chunks.push(chunk as Buffer);
      return {
        name: part.name || 'cv',
        mime: part.mime,
        buffer: Buffer.concat(chunks),
      };
    });
  }

  /** « Tous les messages » when the server has one (Gmail), else the inbox. */
  private async openFolder(client: ImapFlow) {
    const folders = await client.list();
    const all = folders.find((f) => f.specialUse === '\\All');
    return client.mailboxOpen(all?.path ?? 'INBOX', { readOnly: true });
  }

  /**
   * Connects to an address checked to be public, right before connecting (a
   * name can be re-pointed at an internal address later), with the
   * certificate checked against the server's name.
   */
  private async session<T>(
    account: MailAccount,
    work: (client: ImapFlow) => Promise<T>,
  ): Promise<T> {
    const port = account.port;
    if (port !== IMAPS_PORT && port !== STARTTLS_PORT) {
      throw new MailboxUnreachableError('insecure', `port ${port}`);
    }
    const address = await this.publicAddress(account.host);
    const client = this.open({
      host: address,
      servername: account.host,
      port,
      secure: port === IMAPS_PORT,
      // On 143, TLS before the password, or no session at all.
      ...(port === STARTTLS_PORT ? { doSTARTTLS: true } : {}),
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      auth: { user: account.email, pass: account.password },
      clientInfo: { name: 'Rabotka' },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 60_000,
    });
    // A dropped connection emits `error`; unheard, it would crash the process.
    client.on('error', () => undefined);
    try {
      await client.connect();
    } catch (err) {
      client.close();
      throw loginFailure(err);
    }
    try {
      return await work(client);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }

  private async publicAddress(host: string): Promise<string> {
    if (isIP(host)) {
      if (isPrivateAddress(host)) {
        throw new MailboxUnreachableError('private_address', host);
      }
      return host;
    }
    let addresses: { address: string }[];
    try {
      addresses = await this.lookup(host);
    } catch {
      throw new MailboxUnreachableError(
        'unreachable',
        `no address for ${host}`,
      );
    }
    if (addresses.length === 0) {
      throw new MailboxUnreachableError(
        'unreachable',
        `no address for ${host}`,
      );
    }
    if (addresses.some((a) => isPrivateAddress(a.address))) {
      throw new MailboxUnreachableError('private_address', host);
    }
    return addresses[0].address;
  }
}

/** Why a login failed, as the business can act on it. */
export function loginFailure(err: unknown): Error {
  const e = (err ?? {}) as {
    authenticationFailed?: boolean;
    responseText?: string;
    response?: unknown;
    serverResponseCode?: string;
    code?: string;
    tlsFailed?: boolean;
    message?: string;
  };
  const text = [
    e.responseText,
    typeof e.response === 'string' ? e.response : '',
    e.message,
  ]
    .filter(Boolean)
    .join(' ');
  if (/imap (access )?(is )?(disabled|not enabled)|enable imap/i.test(text)) {
    return new MailboxUnreachableError('imap_disabled', text.slice(0, 200));
  }
  if (
    e.authenticationFailed ||
    e.serverResponseCode === 'AUTHENTICATIONFAILED'
  ) {
    return new MailboxAuthError(
      text.slice(0, 200),
      /application-specific password|app password|mot de passe d.application|webloginrequired/i.test(
        text,
      ),
    );
  }
  if (
    e.tlsFailed ||
    /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY|STARTTLS/i.test(
      `${e.code ?? ''} ${text}`,
    )
  ) {
    return new MailboxUnreachableError('insecure', text.slice(0, 200));
  }
  return new MailboxUnreachableError(
    'unreachable',
    `${e.code ?? ''} ${text}`.trim().slice(0, 200),
  );
}

/** The `page` cursor: list below this UID, if it is still the same folder. */
function cursorBelow(
  page: string | undefined,
  validity: string,
): number | null {
  if (!page) return null;
  const [v, uid] = page.split(':');
  const n = Number(uid);
  // Renumbered since: start again from the newest rather than skip mails.
  return v === validity && Number.isSafeInteger(n) && n > 0 ? n : null;
}

type Part = {
  part: string;
  name: string;
  size: number;
  mime: string;
  inline: boolean;
};

/** Every part with a file name, however deep the multiparts nest. */
export function attachmentParts(
  node: MessageStructureObject,
  out: Part[] = [],
  related = false,
): Part[] {
  const name =
    node.dispositionParameters?.filename ?? node.parameters?.name ?? '';
  if (name && !node.childNodes?.length) {
    const encoded = node.size ?? 0;
    out.push({
      // A mail that is only its attachment has the whole body as part 1.
      part: node.part ?? '1',
      name,
      // The size the server gives is encoded: base64 is a third larger.
      size:
        node.encoding?.toLowerCase() === 'base64'
          ? Math.floor((encoded * 3) / 4)
          : encoded,
      mime: node.type || 'application/octet-stream',
      // Shown inside the mail's text (a signature logo, a pasted
      // screenshot): said so, or part of the text's multipart/related.
      inline: node.disposition?.toLowerCase() === 'inline' || related,
    });
  }
  const isRelated = node.type?.toLowerCase() === 'multipart/related';
  for (const child of node.childNodes ?? [])
    attachmentParts(child, out, related || isRelated);
  return out;
}

function toCvMail(m: FetchMessageObject, validity: string): CvMail | null {
  if (!m.bodyStructure) return null;
  const attachments: MailAttachment[] = attachmentParts(m.bodyStructure)
    .filter((p) => isCvAttachment(p))
    .map((p) => ({ id: p.part, name: p.name, size: p.size, mime: p.mime }));
  if (attachments.length === 0) return null;
  const from = m.envelope?.from?.[0];
  const raw = m.internalDate ?? m.envelope?.date;
  const date = raw ? new Date(raw) : null;
  return {
    id: `${validity}:${m.uid}`,
    fromName: senderName(
      from?.name ? `"${from.name}" <${from.address ?? ''}>` : from?.address,
    ),
    subject: m.envelope?.subject ?? '',
    date: (date && !isNaN(date.getTime()) ? date : new Date(0)).toISOString(),
    attachments,
  };
}
