import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailProvider, type BusinessMailbox } from '@prisma/client';
import type Redis from 'ioredis';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { REDIS_CONNECTION } from '../../../common/services/redis/redis.constants';
import { BusinessSubscriptionService } from '../subscription/business-subscription.service';
import { personOf } from '../linkedin/linkedin.service';
import type { CvUpload } from '../cv-screening/cv-screening.service';
import { cvFileType } from '../cv-screening/cv-files';
import { MAX_MAIL_ATTACHMENTS } from './cv-attachments';
import { revokeGoogleToken } from './google-revoke';
import {
  cleanHost,
  discoverImap,
  domainOf,
  IMAPS_PORT,
  serversForHost,
  type ImapServer,
  type MailHost,
} from './imap-servers';
import { MailboxCrypto } from './mailbox-crypto';
import { ImapMailReader } from './providers/imap.reader';
import {
  MailboxAuthError,
  MailboxUnreachableError,
  type MailAccount,
  type MailReader,
} from './providers/mail-provider';

/** How a provider is named to the apps. */
export type ProviderSlug = 'imap' | 'gmail';

/** One CV ticked in a mail, to read into an analysis. */
export type MailAttachmentRef = {
  mailboxId: string;
  messageId: string;
  attachmentId: string;
};

/** What the business typed to connect a mailbox. */
export type ConnectMailbox = {
  email: string;
  password: string;
  /** Who hosts the mail (Google, Zoho, OVH…), when the business knows it. */
  provider?: MailHost;
  /** « Autre serveur »: the server, when it is not found from the address. */
  host?: string;
  port?: number;
  /** Shared with the team; left out, a new mailbox is private. */
  shared?: boolean;
};

/**
 * Who is calling: the business (its profile) and, for a team member, the
 * member. A mailbox is read by the person who connected it, and by the
 * team when that person shares it.
 */
export type MailboxCaller = { profileId: string; memberId?: string };

export const callerOf = (user: {
  profileId: string;
  memberId?: string;
}): MailboxCaller => ({ profileId: user.profileId, memberId: user.memberId });

/** Larger than any plan accepts: the plan's own limit is checked by the analysis. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/**
 * Refused logins a business may have in an hour: the connect form must not
 * become a way to try passwords against mail servers.
 */
const MAX_FAILED_LOGINS = 10;
const FAILED_LOGINS_TTL_S = 3600;

/** A mailbox someone else in the team connected and did not share. */
export const NOT_YOURS =
  'Cette messagerie n’est pas partagée avec l’équipe : seule la personne qui l’a connectée peut la lire.';

/** Who the caller is in the team: the account holder, or a member's role. */
type TeamRole = 'HOLDER' | 'ADMIN' | 'RECRUITER' | 'REVIEWER';

/**
 * Whether the caller reads a mailbox: its own, or one shared with the team
 * — but not as an Évaluateur, who runs no CV analysis.
 */
function mayRead(
  box: { person: string; shared: boolean },
  person: string,
  role: TeamRole | null,
): boolean {
  if (box.person === person) return true;
  return box.shared && role !== null && role !== 'REVIEWER';
}

export const RECONNECT_MESSAGE =
  'Votre messagerie refuse le mot de passe enregistré : connectez-la de nouveau.';

/** Why a connection was refused, for the portal to explain (`code`). */
export const CONNECT_ERRORS = {
  MAILBOX_AUTH: 'L’adresse ou le mot de passe est refusé par votre messagerie.',
  MAILBOX_APP_PASSWORD:
    'Votre messagerie demande un mot de passe d’application, pas votre mot de passe habituel.',
  MAILBOX_MICROSOFT:
    'Les messageries Outlook, Hotmail et Microsoft 365 ne peuvent pas être connectées.',
  MAILBOX_PROTON: 'Les messageries Proton ne peuvent pas être connectées.',
  MAILBOX_SERVER_NOT_FOUND:
    'Le serveur de votre messagerie n’a pas été trouvé : indiquez-le dans « Autre serveur ».',
  MAILBOX_UNREACHABLE:
    'Le serveur de votre messagerie ne répond pas. Vérifiez son adresse et son port.',
  MAILBOX_INSECURE:
    'Le serveur de votre messagerie n’offre pas de connexion sécurisée (TLS) valide.',
  MAILBOX_IMAP_DISABLED:
    'L’accès IMAP est désactivé : activez-le dans les réglages de votre messagerie.',
  MAILBOX_TOO_MANY_ATTEMPTS: 'Trop d’essais refusés. Réessayez dans une heure.',
  MAILBOX_LIMIT:
    'Votre formule ne permet pas d’autre messagerie : déconnectez-en une ou changez de formule.',
  MAILBOX_NOT_INCLUDED:
    'Votre formule n’inclut pas l’import de CV depuis une messagerie.',
  MAILBOX_TAKEN:
    'Cette adresse est déjà connectée par un autre membre de l’équipe.',
} as const;
export type ConnectErrorCode = keyof typeof CONNECT_ERRORS;

function connectError(code: ConnectErrorCode, status = 422): HttpException {
  return new HttpException({ message: CONNECT_ERRORS[code], code }, status);
}

/**
 * The mailboxes a business connected to pick CVs from its e-mails, read over
 * IMAP. Mails are read on demand and never stored; only the password is
 * kept, sealed.
 */
@Injectable()
export class MailboxService {
  private readonly logger = new Logger(MailboxService.name);
  private readonly crypto: MailboxCrypto | null;
  /** Replaced in the tests. */
  reader: MailReader = new ImapMailReader();
  /** Replaced in the tests. */
  discover = discoverImap;
  /** Replaced in the tests. */
  hostServers = serversForHost;

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: BusinessSubscriptionService,
    config: ConfigService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
  ) {
    this.crypto = null;
    const key = config.get<string>('MAILBOX_TOKEN_KEY');
    try {
      if (key) this.crypto = new MailboxCrypto(key);
    } catch (err) {
      // A bad key turns the feature off; it must not stop the API from booting.
      this.logger.error(`Mailboxes disabled: ${String(err)}`);
    }
  }

  /** Whether a mailbox can be connected: the key that seals passwords is set. */
  get available(): boolean {
    return Boolean(this.crypto);
  }

  // ── Connections ──────────────────────────────────────────────────────

  /**
   * Every mailbox of the business, with who connected it: that person reads
   * it (`mine`), and so does the team when it is `shared`; the account
   * holder and the Administrateurs may also disconnect the others. `limit`
   * is the plan's (null: unlimited).
   */
  async list(caller: MailboxCaller) {
    const businessId = await this.businessId(caller.profileId);
    const person = personOf(caller.memberId);
    const [rows, role, entitlements] = await Promise.all([
      this.prisma.businessMailbox.findMany({
        where: { business_id: businessId },
        orderBy: { created_at: 'asc' },
        select: {
          id: true,
          provider: true,
          email: true,
          person: true,
          shared: true,
          imap_host: true,
          created_at: true,
          expired_at: true,
        },
      }),
      this.roleOf(businessId, caller.memberId),
      this.subscriptions.entitlements(businessId),
    ]);
    const names = await this.names(
      businessId,
      rows.map((r) => r.person),
    );
    return {
      available: this.available,
      limit: entitlements.mailboxesLimit,
      mailboxes: rows.map((r) => {
        const mine = r.person === person;
        return {
          id: r.id,
          provider: slugOf(r.provider),
          email: r.email,
          server: r.imap_host,
          connectedAt: r.created_at,
          // A Gmail connection is no longer read: it must be connected again.
          expired: r.expired_at !== null || r.provider !== MailProvider.IMAP,
          mine,
          shared: r.shared,
          // Its own, or shared with the team: « Analyse de CV » opens it.
          canRead: mayRead(r, person, role),
          connectedBy: mine ? null : (names.get(r.person) ?? null),
          canDisconnect: mine || role === 'HOLDER' || role === 'ADMIN',
        };
      }),
    };
  }

  /** The names of the people who connected mailboxes (the holder's too). */
  private async names(businessId: string, persons: string[]) {
    const ids = persons.filter((p) => p !== personOf(undefined));
    const members = await this.prisma.businessMember.findMany({
      where: {
        business_id: businessId,
        OR: [{ id: { in: ids } }, { is_owner: true }],
      },
      select: { id: true, name: true, is_owner: true },
    });
    const names = new Map<string, string>();
    for (const m of members) {
      names.set(m.id, m.name);
      if (m.is_owner) names.set(personOf(undefined), m.name);
    }
    return names;
  }

  /** The caller in the team: the holder (no member), or its role; null when removed. */
  private async roleOf(
    businessId: string,
    memberId?: string,
  ): Promise<TeamRole | null> {
    if (!memberId) return 'HOLDER';
    const member = await this.prisma.businessMember.findFirst({
      where: { id: memberId, business_id: businessId, removed_at: null },
      select: { role: true },
    });
    return member?.role ?? null;
  }

  /**
   * Connects an address: its server found from the address (or given), the
   * password checked by logging in once, then kept sealed. Connecting the
   * same address again replaces its password.
   */
  async connect(caller: MailboxCaller, input: ConnectMailbox) {
    const crypto = this.crypto;
    if (!crypto) {
      throw new ServiceUnavailableException(
        'La connexion d’une messagerie n’est pas disponible pour le moment.',
      );
    }
    const businessId = await this.businessId(caller.profileId);
    const person = personOf(caller.memberId);
    const email = input.email.trim().toLowerCase();
    if (!domainOf(email)) throw new BadRequestException('Adresse invalide.');

    // Checked before any login: a full business spends no tries. The same
    // address again only replaces its password, and only for whoever
    // connected it.
    const same = await this.prisma.businessMailbox.findFirst({
      where: { business_id: businessId, provider: MailProvider.IMAP, email },
      select: { person: true },
    });
    if (same && same.person !== person) throw connectError('MAILBOX_TAKEN');
    if (!same) {
      const { mailboxesLimit: limit } =
        await this.subscriptions.entitlements(businessId);
      if (limit === 0) throw connectError('MAILBOX_NOT_INCLUDED');
      const count = await this.prisma.businessMailbox.count({
        where: { business_id: businessId, provider: MailProvider.IMAP },
      });
      if (limit !== null && count >= limit) throw connectError('MAILBOX_LIMIT');
    }

    const failures = `mailbox:failed-logins:${businessId}`;
    const tried = Number((await this.redis.get(failures)) ?? 0);
    if (tried >= MAX_FAILED_LOGINS) {
      throw connectError(
        'MAILBOX_TOO_MANY_ATTEMPTS',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const servers = await this.serversFor(email, input);
    const account = (s: ImapServer): MailAccount => ({
      host: s.host,
      port: s.port,
      email,
      password: input.password,
    });

    let chosen: ImapServer | null = null;
    let lastFailure: MailboxUnreachableError | null = null;
    for (const s of servers) {
      try {
        await this.reader.verify(account(s));
        chosen = s;
        break;
      } catch (err) {
        if (err instanceof MailboxAuthError) {
          await this.redis
            .multi()
            .incr(failures)
            .expire(failures, FAILED_LOGINS_TTL_S)
            .exec();
          throw connectError(
            err.appPassword || s.appPassword
              ? 'MAILBOX_APP_PASSWORD'
              : 'MAILBOX_AUTH',
          );
        }
        if (!(err instanceof MailboxUnreachableError)) throw err;
        lastFailure = err;
        this.logger.warn(`Mailbox server ${s.host}:${s.port}: ${err.message}`);
      }
    }
    if (!chosen) {
      if (lastFailure?.reason === 'imap_disabled')
        throw connectError('MAILBOX_IMAP_DISABLED');
      if (lastFailure?.reason === 'insecure')
        throw connectError('MAILBOX_INSECURE');
      // Found from the address but none answered: ask for the server.
      throw connectError(
        input.host ? 'MAILBOX_UNREACHABLE' : 'MAILBOX_SERVER_NOT_FOUND',
      );
    }

    const data = {
      connected_by_profile_id: caller.profileId,
      // Left out on a reconnection: it stays as it was.
      ...(input.shared === undefined ? {} : { shared: input.shared }),
      imap_host: chosen.host,
      imap_port: chosen.port,
      secret_enc: crypto.seal(input.password),
      refresh_token_enc: null,
      access_token_enc: null,
      access_expires_at: null,
      expired_at: null,
    };
    const row = await this.prisma.businessMailbox.upsert({
      where: {
        business_id_provider_email: {
          business_id: businessId,
          provider: MailProvider.IMAP,
          email,
        },
      },
      create: {
        business_id: businessId,
        provider: MailProvider.IMAP,
        email,
        person,
        ...data,
      },
      update: data,
      select: { id: true },
    });
    await this.retireGmail(businessId);
    return { id: row.id, email, server: chosen.host };
  }

  /** The servers to try: the one typed in « Autre serveur », or found. */
  private async serversFor(
    email: string,
    input: ConnectMailbox,
  ): Promise<ImapServer[]> {
    if (input.host) {
      const host = cleanHost(input.host);
      if (!host) throw new BadRequestException('Serveur invalide.');
      return [
        {
          host,
          port: input.port ?? IMAPS_PORT,
          service: null,
          appPassword: false,
        },
      ];
    }
    const found = input.provider
      ? await this.hostServers(input.provider, email)
      : await this.discover(email);
    if (found.kind === 'unsupported') {
      throw connectError(
        found.service === 'microsoft' ? 'MAILBOX_MICROSOFT' : 'MAILBOX_PROTON',
      );
    }
    if (found.servers.length === 0)
      throw connectError('MAILBOX_SERVER_NOT_FOUND');
    return found.servers;
  }

  /**
   * A business connecting over IMAP leaves its Gmail connection from before
   * behind: revoked and deleted (it can no longer be read).
   */
  private async retireGmail(businessId: string) {
    const old = await this.prisma.businessMailbox.findMany({
      where: { business_id: businessId, provider: MailProvider.GMAIL },
    });
    for (const box of old) await this.forget(box);
  }

  /**
   * Shares a mailbox with the team, or keeps it private: by the person who
   * connected it only, since it is their mail.
   */
  async share(caller: MailboxCaller, id: string, shared: boolean) {
    const businessId = await this.businessId(caller.profileId);
    const box = await this.prisma.businessMailbox.findFirst({
      where: { id, business_id: businessId },
      select: { id: true, person: true },
    });
    if (!box) throw new NotFoundException('Messagerie introuvable.');
    if (box.person !== personOf(caller.memberId)) {
      throw new ForbiddenException(
        'Seule la personne qui a connecté cette messagerie peut la partager.',
      );
    }
    await this.prisma.businessMailbox.update({
      where: { id: box.id },
      data: { shared },
    });
    return { id: box.id, shared };
  }

  /** By whoever connected it, the account holder or an Administrateur. */
  async disconnect(caller: MailboxCaller, id: string) {
    const businessId = await this.businessId(caller.profileId);
    const box = await this.prisma.businessMailbox.findFirst({
      where: { id, business_id: businessId },
    });
    if (!box) throw new NotFoundException('Messagerie introuvable.');
    if (box.person !== personOf(caller.memberId)) {
      const role = await this.roleOf(businessId, caller.memberId);
      if (role !== 'HOLDER' && role !== 'ADMIN') {
        throw new ForbiddenException(
          'Seuls la personne qui l’a connectée, le titulaire du compte et les administrateurs peuvent déconnecter cette messagerie.',
        );
      }
    }
    await this.forget(box);
    return { ok: true };
  }

  /**
   * Deletes a mailbox, its sealed password with it. A Gmail connection from
   * before IMAP has its token revoked at Google first.
   */
  private async forget(box: BusinessMailbox) {
    if (
      box.provider === MailProvider.GMAIL &&
      box.refresh_token_enc &&
      this.crypto
    ) {
      try {
        await revokeGoogleToken(this.crypto.open(box.refresh_token_enc));
      } catch (err) {
        this.logger.warn(`Revoking mailbox ${box.id} failed: ${String(err)}`);
      }
    }
    await this.prisma.businessMailbox.delete({ where: { id: box.id } });
  }

  // ── Reading ──────────────────────────────────────────────────────────

  /** The recent mails with a CV attached, newest first. */
  async mails(caller: MailboxCaller, id: string, q?: string, page?: string) {
    const box = await this.owned(caller, id);
    return this.withAccount(box, (account) =>
      this.reader.listCvMails(account, { q: q?.slice(0, 200), page }),
    );
  }

  /**
   * One attachment, to look at before ticking it: a PDF or a photo, by what
   * its bytes are. Read on demand like the list, never stored.
   */
  async preview(
    caller: MailboxCaller,
    id: string,
    messageId: string,
    attachmentId: string,
  ) {
    const box = await this.owned(caller, id);
    const file = await this.withAccount(box, (account) =>
      this.reader.attachment(account, messageId, attachmentId),
    ).catch((err: unknown) => {
      if (err instanceof HttpException) throw err;
      this.logger.warn(`Mail attachment preview failed: ${String(err)}`);
      throw new NotFoundException('Cette pièce jointe n’a pas pu être lue.');
    });
    if (file.buffer.length > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException('Fichier trop lourd pour un aperçu.');
    }
    // PDF, photo or Word, checked on the bytes: the business app draws a
    // .docx itself, in the page.
    const type = cvFileType(file.buffer, file.mime);
    if (!type) {
      throw new UnsupportedMediaTypeException(
        'L’aperçu est disponible pour les PDF, les fichiers Word et les photos.',
      );
    }
    return { name: file.name, type, buffer: file.buffer };
  }

  /** The ticked attachments, read into files for an analysis. */
  async download(
    caller: MailboxCaller,
    refs: MailAttachmentRef[],
  ): Promise<CvUpload[]> {
    if (refs.length === 0) return [];
    if (refs.length > MAX_MAIL_ATTACHMENTS) {
      throw new BadRequestException(
        `${MAX_MAIL_ATTACHMENTS} CV au plus depuis votre messagerie.`,
      );
    }
    const businessId = await this.businessId(caller.profileId);
    const ids = [...new Set(refs.map((r) => r.mailboxId))];
    const boxes = await this.prisma.businessMailbox.findMany({
      where: { id: { in: ids }, business_id: businessId },
    });
    if (boxes.length !== ids.length) {
      throw new NotFoundException('Messagerie introuvable.');
    }
    const person = personOf(caller.memberId);
    if (boxes.some((b) => b.person !== person)) {
      const role = await this.roleOf(businessId, caller.memberId);
      if (boxes.some((b) => !mayRead(b, person, role))) {
        throw new ForbiddenException(NOT_YOURS);
      }
    }
    const byId = new Map(boxes.map((b) => [b.id, b]));

    const files: CvUpload[] = [];
    for (const ref of refs) {
      const box = byId.get(ref.mailboxId)!;
      const file = await this.withAccount(box, (account) =>
        this.reader.attachment(account, ref.messageId, ref.attachmentId),
      ).catch((err: unknown) => {
        if (err instanceof HttpException) throw err;
        this.logger.warn(`Mail attachment read failed: ${String(err)}`);
        throw new BadRequestException(
          'Une pièce jointe n’a pas pu être lue depuis votre messagerie. Réessayez ou retirez-la.',
        );
      });
      if (file.buffer.length > MAX_ATTACHMENT_BYTES) {
        throw new BadRequestException(
          `« ${file.name} » est trop lourd pour être analysé.`,
        );
      }
      files.push({
        originalname: file.name,
        mimetype: file.mime,
        size: file.buffer.length,
        buffer: file.buffer,
      });
    }
    return files;
  }

  /**
   * Runs a call with the mailbox's address and password. A refused password
   * marks the mailbox expired and asks the business to connect it again.
   */
  private async withAccount<T>(
    box: BusinessMailbox,
    call: (account: MailAccount) => Promise<T>,
  ): Promise<T> {
    const crypto = this.crypto;
    if (!crypto) {
      throw new ServiceUnavailableException(
        'Cette messagerie ne peut pas être lue pour le moment.',
      );
    }
    if (
      box.expired_at ||
      box.provider !== MailProvider.IMAP ||
      !box.secret_enc ||
      !box.imap_host ||
      !box.imap_port
    ) {
      throw new ConflictException(RECONNECT_MESSAGE);
    }
    const account: MailAccount = {
      host: box.imap_host,
      port: box.imap_port,
      email: box.email,
      password: crypto.open(box.secret_enc),
    };
    try {
      const result = await call(account);
      await this.prisma.businessMailbox.update({
        where: { id: box.id },
        data: { last_used_at: new Date() },
      });
      return result;
    } catch (err) {
      if (err instanceof MailboxAuthError) {
        await this.prisma.businessMailbox.update({
          where: { id: box.id },
          data: { expired_at: new Date() },
        });
        throw new ConflictException(RECONNECT_MESSAGE);
      }
      if (err instanceof MailboxUnreachableError) {
        this.logger.warn(`Mailbox ${box.id} unreachable: ${err.message}`);
        throw new ServiceUnavailableException(
          'Votre messagerie ne répond pas pour le moment. Réessayez dans un instant.',
        );
      }
      throw err;
    }
  }

  /** A mailbox the caller may read: its own, or one shared with the team. */
  private async owned(caller: MailboxCaller, id: string) {
    const businessId = await this.businessId(caller.profileId);
    const box = await this.prisma.businessMailbox.findFirst({
      where: { id, business_id: businessId },
    });
    if (!box) throw new NotFoundException('Messagerie introuvable.');
    const person = personOf(caller.memberId);
    if (
      box.person !== person &&
      !mayRead(box, person, await this.roleOf(businessId, caller.memberId))
    ) {
      throw new ForbiddenException(NOT_YOURS);
    }
    return box;
  }

  private async businessId(profileId: string): Promise<string> {
    const id = await this.subscriptions.businessOf(profileId);
    if (!id)
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    return id;
  }
}

export function slugOf(provider: MailProvider): ProviderSlug {
  switch (provider) {
    case MailProvider.IMAP:
      return 'imap';
    case MailProvider.GMAIL:
      return 'gmail';
  }
}
