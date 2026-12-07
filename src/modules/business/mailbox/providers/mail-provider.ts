/** One attachment of a listed mail, enough to tick it and fetch it later. */
export type MailAttachment = {
  /** The MIME part number in its mail (`2`, `1.2`…). */
  id: string;
  name: string;
  size: number;
  mime: string;
};

/** A mail with at least one CV attachment, as the business sees it. */
export type CvMail = {
  /** `<uidValidity>:<uid>` in the folder the mailbox is read from. */
  id: string;
  /** The sender's name, never the address. */
  fromName: string;
  subject: string;
  date: string;
  attachments: MailAttachment[];
};

/** Where and how a mailbox is read. The password is only ever held in memory. */
export type MailAccount = {
  host: string;
  port: number;
  email: string;
  password: string;
};

/** The server refused the password: the mailbox must be connected again. */
export class MailboxAuthError extends Error {
  constructor(
    message = 'Mailbox authorization refused',
    /** The server asks for an application password (Gmail, Yahoo, iCloud…). */
    readonly appPassword = false,
  ) {
    super(message);
    this.name = 'MailboxAuthError';
  }
}

/**
 * The server could not be reached or talked to safely: no answer, no TLS, a
 * certificate that does not match, an internal address, IMAP turned off.
 */
export type UnreachableReason =
  'unreachable' | 'insecure' | 'private_address' | 'imap_disabled';

export class MailboxUnreachableError extends Error {
  constructor(
    readonly reason: UnreachableReason,
    detail: string,
  ) {
    super(`${reason}: ${detail}`);
    this.name = 'MailboxUnreachableError';
  }
}

/** A mail service the CVs are read from. */
export interface MailReader {
  /** Logs in once, to check the address and password before keeping them. */
  verify(account: MailAccount): Promise<void>;
  listCvMails(
    account: MailAccount,
    opts: { q?: string; page?: string },
  ): Promise<{ mails: CvMail[]; next: string | null }>;
  attachment(
    account: MailAccount,
    messageId: string,
    attachmentId: string,
  ): Promise<{ name: string; mime: string; buffer: Buffer }>;
}
