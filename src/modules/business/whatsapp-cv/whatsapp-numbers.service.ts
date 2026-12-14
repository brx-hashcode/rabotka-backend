import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import type { BusinessWhatsappNumber, WhatsappCvFile } from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import {
  FOREIGN_CLOUD_CHANGES,
  type ForeignCloudChange,
} from '../../whatsapp/webhooks/cloud-webhook-routing';
import type { CvUpload } from '../cv-screening/cv-screening.service';
import { cvFileType } from '../cv-screening/cv-files';
import { personOf } from '../linkedin/linkedin.service';
import { MailboxCrypto } from '../mailbox/mailbox-crypto';
import type { MailboxCaller } from '../mailbox/mailbox.service';
import { BusinessSubscriptionService } from '../subscription/business-subscription.service';
import {
  mayManageOthers,
  mayRead,
  teamNames,
  teamRoleOf,
} from '../team-access';
import { GraphError, MetaGraphClient } from './meta-graph.client';
import {
  fileNameOf,
  MAX_WHATSAPP_FILE_BYTES,
  MAX_WHATSAPP_FILES,
  receivedCvFiles,
  WHATSAPP_MEDIA_DAYS,
} from './whatsapp-cv-files';

/** What the page sends once Embedded Signup is done. */
export type ConnectWhatsappNumber = {
  code: string;
  wabaId: string;
  phoneNumberId: string;
  shared?: boolean;
};

/** One file ticked in a WhatsApp number's list, to read into an analysis. */
export type WhatsappFileRef = { fileId: string };

/** Files listed per page. */
const PAGE_SIZE = 15;

/**
 * `account_update` events after which Meta no longer sends this account's
 * messages to Rabotka: the business removed it in the WhatsApp app, or the
 * account is gone.
 */
const OFFBOARDING_EVENTS = new Set([
  'PARTNER_REMOVED',
  'PARTNER_APP_UNINSTALLED',
  'ACCOUNT_DELETED',
  'ACCOUNT_OFFBOARDED',
]);

/**
 * Closed on 2026-12-13 at the user's request: the import is hidden from every
 * business (no card, no « depuis WhatsApp » in the CV pickers, nothing
 * recorded from the webhooks) but its code and tables stay. Set to true to
 * open it again.
 */
export const WHATSAPP_CV_IMPORT_OPEN = false;

const CLOSED_MESSAGE =
  'L’import de CV depuis WhatsApp n’est pas disponible pour le moment.';

export const NOT_YOURS =
  'Ce numéro WhatsApp n’est pas partagé avec l’équipe : seule la personne qui l’a connecté peut voir ses CV.';

export const RECONNECT_MESSAGE =
  'WhatsApp ne donne plus accès à ce numéro : connectez-le de nouveau.';

/** Why a connection was refused, for the portal to explain (`code`). */
export const CONNECT_ERRORS = {
  WHATSAPP_SIGNUP_FAILED:
    'La connexion avec WhatsApp n’a pas abouti. Recommencez depuis le début.',
  WHATSAPP_NUMBER_MISMATCH:
    'Ce numéro ne fait pas partie du compte WhatsApp Business choisi.',
  WHATSAPP_LIMIT:
    'Votre formule ne permet pas d’autre numéro WhatsApp : déconnectez-en un ou changez de formule.',
  WHATSAPP_NOT_INCLUDED:
    'Votre formule n’inclut pas l’import de CV depuis WhatsApp.',
  WHATSAPP_TAKEN:
    'Ce numéro est déjà connecté à Rabotka par une autre personne ou une autre entreprise.',
} as const;
export type WhatsappConnectErrorCode = keyof typeof CONNECT_ERRORS;

function connectError(code: WhatsappConnectErrorCode): HttpException {
  return new HttpException({ message: CONNECT_ERRORS[code], code }, 422);
}

/**
 * Where Meta sends a connected business's webhooks: this server's own Cloud
 * webhook, so that the server where a number was connected is the one that
 * hears it (develop, production or a developer's tunnel; Meta's app has one
 * callback for all of them). `WHATSAPP_CV_WEBHOOK_URL` wins, else it is made
 * from `API_DOMAIN`; neither, or no verify token: the app's callback.
 */
export function webhookCallback(
  explicit: string | null,
  apiDomain: string | null,
  verifyToken: string | null,
): { url: string; verifyToken: string } | null {
  if (!verifyToken) return null;
  const url =
    explicit ??
    (apiDomain ? `https://${apiDomain}/api/v1/webhooks/whatsapp/cloud` : null);
  return url?.startsWith('https://') ? { url, verifyToken } : null;
}

/**
 * The WhatsApp Business numbers a business linked to Rabotka (Meta
 * coexistence) to import the CVs it receives.
 *
 * Rabotka only lists the PDF, Word files and photos a number receives, as
 * references to Meta's copy, and fetches one when it is previewed or put into
 * an analysis. It never sends a message, a read receipt or a reply on a
 * business's number: the recruiter keeps the app and the conversations.
 */
@Injectable()
export class WhatsappNumbersService {
  private readonly logger = new Logger(WhatsappNumbersService.name);
  private readonly crypto: MailboxCrypto | null = null;
  private readonly appId: string | null;
  private readonly configId: string | null;
  /** Where Meta sends a connected account's webhooks; null: the app's own. */
  private readonly callback: { url: string; verifyToken: string } | null;
  /** Replaced in the tests. */
  graph: MetaGraphClient | null = null;
  /** WHATSAPP_CV_IMPORT_OPEN; replaced in the tests. */
  open = WHATSAPP_CV_IMPORT_OPEN;

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: BusinessSubscriptionService,
    config: ConfigService,
  ) {
    const value = (key: string) => config.get<string>(key)?.trim() || null;
    const key = value('MAILBOX_TOKEN_KEY');
    try {
      if (key) this.crypto = new MailboxCrypto(key);
    } catch (err) {
      // A bad key turns the feature off; it must not stop the API from booting.
      this.logger.error(`WhatsApp CV import disabled: ${String(err)}`);
    }
    this.appId = value('WHATSAPP_CLOUD_APP_ID');
    this.configId = value('WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID');
    this.callback = webhookCallback(
      value('WHATSAPP_CV_WEBHOOK_URL'),
      value('API_DOMAIN'),
      value('WHATSAPP_CLOUD_VERIFY_TOKEN'),
    );
    const secret = value('WHATSAPP_CLOUD_APP_SECRET');
    // Whichever provider sends Rabotka's own messages: the Cloud webhook
    // verifies and hands over a business's number with the app secret alone.
    if (this.appId && secret) {
      this.graph = new MetaGraphClient(
        value('WHATSAPP_CLOUD_API_VERSION') ?? 'v25.0',
        this.appId,
        secret,
      );
    }
  }

  /** Whether a number can be connected: the import is open, Meta's app and the sealing key are set. */
  get available(): boolean {
    return Boolean(
      this.open && this.crypto && this.graph && this.appId && this.configId,
    );
  }

  private mustBeOpen(): void {
    if (!this.open) throw new ServiceUnavailableException(CLOSED_MESSAGE);
  }

  // ── Connections ──────────────────────────────────────────────────────

  /**
   * Every number of the business, with who connected it, and what the page
   * needs to open Embedded Signup (`appId`, `configId`: public values, sent
   * from here so the page needs no build-time configuration).
   */
  async list(caller: MailboxCaller) {
    const businessId = await this.businessId(caller.profileId);
    const person = personOf(caller.memberId);
    const [rows, role, entitlements] = await Promise.all([
      this.prisma.businessWhatsappNumber.findMany({
        where: { business_id: businessId },
        orderBy: { created_at: 'asc' },
      }),
      teamRoleOf(this.prisma, businessId, caller.memberId),
      this.subscriptions.entitlements(businessId),
    ]);
    const names = await teamNames(
      this.prisma,
      businessId,
      rows.map((r) => r.person),
    );
    const available = this.available;
    return {
      available,
      limit: entitlements.whatsappNumbersLimit,
      appId: available ? this.appId : null,
      configId: available ? this.configId : null,
      numbers: rows.map((r) => {
        const mine = r.person === person;
        return {
          id: r.id,
          displayPhone: r.display_phone,
          verifiedName: r.verified_name,
          connectedAt: r.created_at,
          expired: r.expired_at !== null || r.disconnected_at !== null,
          mine,
          shared: r.shared,
          canRead: mayRead(r, person, role),
          connectedBy: mine ? null : (names.get(r.person) ?? null),
          canDisconnect: mine || mayManageOthers(role),
        };
      }),
    };
  }

  /**
   * Connects the number chosen in Embedded Signup: the code exchanged for the
   * business's token, the number checked to be in its account, and Rabotka
   * subscribed to the account's webhooks. Connecting the same number again
   * (after « Reconnecter ») replaces its token.
   */
  async connect(caller: MailboxCaller, input: ConnectWhatsappNumber) {
    const crypto = this.crypto;
    const graph = this.graph;
    if (!crypto || !graph || !this.available) {
      throw new ServiceUnavailableException(
        'La connexion d’un numéro WhatsApp n’est pas disponible pour le moment.',
      );
    }
    const businessId = await this.businessId(caller.profileId);
    const person = personOf(caller.memberId);

    // Checked before anything is asked of Meta.
    const same = await this.prisma.businessWhatsappNumber.findUnique({
      where: { phone_number_id: input.phoneNumberId },
      select: { business_id: true, person: true },
    });
    if (same && (same.business_id !== businessId || same.person !== person)) {
      throw connectError('WHATSAPP_TAKEN');
    }
    if (!same) {
      const { whatsappNumbersLimit: limit } =
        await this.subscriptions.entitlements(businessId);
      if (limit === 0) throw connectError('WHATSAPP_NOT_INCLUDED');
      const count = await this.prisma.businessWhatsappNumber.count({
        where: { business_id: businessId },
      });
      if (limit !== null && count >= limit)
        throw connectError('WHATSAPP_LIMIT');
    }

    let token: string;
    try {
      token = await graph.exchangeCode(input.code);
    } catch (err) {
      this.logger.warn(`Embedded Signup code exchange failed: ${String(err)}`);
      throw connectError('WHATSAPP_SIGNUP_FAILED');
    }

    let number;
    try {
      const numbers = await graph.phoneNumbers(input.wabaId, token);
      number = numbers.find((n) => n.id === input.phoneNumberId);
    } catch (err) {
      this.logger.warn(`Listing the WABA's numbers failed: ${String(err)}`);
      throw connectError('WHATSAPP_SIGNUP_FAILED');
    }
    if (!number) throw connectError('WHATSAPP_NUMBER_MISMATCH');

    try {
      await graph.subscribeApp(input.wabaId, token, this.callback ?? undefined);
    } catch (err) {
      this.logger.warn(`Subscribing to the WABA failed: ${String(err)}`);
      throw connectError('WHATSAPP_SIGNUP_FAILED');
    }

    const data = {
      connected_by_profile_id: caller.profileId,
      // Left out on a reconnection: it stays as it was.
      ...(input.shared === undefined ? {} : { shared: input.shared }),
      waba_id: input.wabaId,
      display_phone: number.displayPhone,
      verified_name: number.verifiedName,
      token_enc: crypto.seal(token),
      expired_at: null,
      disconnected_at: null,
    };
    const row = await this.prisma.businessWhatsappNumber.upsert({
      where: { phone_number_id: input.phoneNumberId },
      create: {
        business_id: businessId,
        person,
        phone_number_id: input.phoneNumberId,
        ...data,
      },
      update: data,
      select: { id: true },
    });
    return {
      id: row.id,
      displayPhone: number.displayPhone,
      verifiedName: number.verifiedName,
    };
  }

  /** Shares a number's CVs with the team, or not: by whoever connected it. */
  async share(caller: MailboxCaller, id: string, shared: boolean) {
    const businessId = await this.businessId(caller.profileId);
    const row = await this.prisma.businessWhatsappNumber.findFirst({
      where: { id, business_id: businessId },
      select: { id: true, person: true },
    });
    if (!row) throw new NotFoundException('Numéro WhatsApp introuvable.');
    if (row.person !== personOf(caller.memberId)) {
      throw new ForbiddenException(
        'Seule la personne qui a connecté ce numéro peut le partager.',
      );
    }
    await this.prisma.businessWhatsappNumber.update({
      where: { id: row.id },
      data: { shared },
    });
    return { id: row.id, shared };
  }

  /**
   * By whoever connected it, the account holder or an Administrateur. Rabotka
   * stops receiving the account's webhooks (unless another of its numbers is
   * still connected), and the files listed are forgotten.
   */
  async disconnect(caller: MailboxCaller, id: string) {
    const businessId = await this.businessId(caller.profileId);
    const row = await this.prisma.businessWhatsappNumber.findFirst({
      where: { id, business_id: businessId },
    });
    if (!row) throw new NotFoundException('Numéro WhatsApp introuvable.');
    if (row.person !== personOf(caller.memberId)) {
      const role = await teamRoleOf(this.prisma, businessId, caller.memberId);
      if (!mayManageOthers(role)) {
        throw new ForbiddenException(
          'Seuls la personne qui l’a connecté, le titulaire du compte et les administrateurs peuvent déconnecter ce numéro.',
        );
      }
    }
    const others = await this.prisma.businessWhatsappNumber.count({
      where: { waba_id: row.waba_id, id: { not: row.id } },
    });
    if (others === 0 && this.graph && this.crypto && !row.disconnected_at) {
      try {
        await this.graph.unsubscribeApp(
          row.waba_id,
          this.crypto.open(row.token_enc),
        );
      } catch (err) {
        // The row goes anyway: webhooks for an unknown number are dropped.
        this.logger.warn(
          `Unsubscribing from WABA of number ${row.id} failed: ${String(err)}`,
        );
      }
    }
    await this.prisma.businessWhatsappNumber.delete({ where: { id: row.id } });
    return { ok: true };
  }

  // ── Files ────────────────────────────────────────────────────────────

  /** The CVs a number received in the last 30 days, newest first. */
  async files(caller: MailboxCaller, id: string, page?: string) {
    this.mustBeOpen();
    const row = await this.owned(caller, id);
    const skip = Math.max(0, Math.min(Number(page) || 0, 10_000));
    const files = await this.prisma.whatsappCvFile.findMany({
      where: { number_id: row.id, expires_at: { gt: new Date() } },
      orderBy: [{ received_at: 'desc' }, { id: 'desc' }],
      skip,
      take: PAGE_SIZE + 1,
    });
    const more = files.length > PAGE_SIZE;
    return {
      files: files.slice(0, PAGE_SIZE).map((f) => ({
        id: f.id,
        kind: f.kind,
        name: fileNameOf(f),
        mime: f.mime,
        caption: f.caption,
        fromName: f.sender_name,
        receivedAt: f.received_at,
        imported: f.imported_at !== null,
      })),
      next: more ? String(skip + PAGE_SIZE) : null,
    };
  }

  /** One file, to look at before ticking it: fetched from Meta, never stored. */
  async preview(caller: MailboxCaller, id: string, fileId: string) {
    this.mustBeOpen();
    const row = await this.owned(caller, id);
    const file = await this.prisma.whatsappCvFile.findFirst({
      where: { id: fileId, number_id: row.id },
    });
    if (!file || file.expires_at <= new Date()) {
      throw new NotFoundException('Ce fichier n’est plus disponible.');
    }
    const buffer = await this.fetch(row, file).catch((err: unknown) => {
      if (err instanceof HttpException) throw err;
      this.logger.warn(`WhatsApp file preview failed: ${String(err)}`);
      throw new NotFoundException('Ce fichier n’a pas pu être lu.');
    });
    if (buffer.length > MAX_WHATSAPP_FILE_BYTES) {
      throw new BadRequestException('Fichier trop lourd pour un aperçu.');
    }
    const type = cvFileType(buffer, file.mime ?? '');
    if (!type) {
      throw new UnsupportedMediaTypeException(
        'L’aperçu est disponible pour les PDF, les fichiers Word et les photos.',
      );
    }
    return { name: fileNameOf(file), type, buffer };
  }

  /** The ticked files, read into files for an analysis or an offer. */
  async download(
    caller: MailboxCaller,
    refs: WhatsappFileRef[],
  ): Promise<CvUpload[]> {
    if (refs.length === 0) return [];
    this.mustBeOpen();
    if (refs.length > MAX_WHATSAPP_FILES) {
      throw new BadRequestException(
        `${MAX_WHATSAPP_FILES} CV au plus depuis WhatsApp.`,
      );
    }
    const businessId = await this.businessId(caller.profileId);
    const ids = [...new Set(refs.map((r) => r.fileId))];
    const files = await this.prisma.whatsappCvFile.findMany({
      where: { id: { in: ids }, number: { business_id: businessId } },
      include: { number: true },
    });
    if (files.length !== ids.length) {
      throw new NotFoundException('Fichier WhatsApp introuvable.');
    }
    const person = personOf(caller.memberId);
    if (files.some((f) => f.number.person !== person)) {
      const role = await teamRoleOf(this.prisma, businessId, caller.memberId);
      if (files.some((f) => !mayRead(f.number, person, role))) {
        throw new ForbiddenException(NOT_YOURS);
      }
    }
    const now = new Date();
    if (files.some((f) => f.expires_at <= now)) {
      throw new BadRequestException(
        'Un fichier reçu sur WhatsApp n’est plus disponible (plus de 30 jours) : retirez-le.',
      );
    }
    const byId = new Map(files.map((f) => [f.id, f]));

    const uploads: CvUpload[] = [];
    for (const ref of refs) {
      const file = byId.get(ref.fileId)!;
      const buffer = await this.fetch(file.number, file).catch(
        (err: unknown) => {
          if (err instanceof HttpException) throw err;
          this.logger.warn(`WhatsApp file read failed: ${String(err)}`);
          throw new BadRequestException(
            'Un fichier n’a pas pu être lu depuis WhatsApp. Réessayez ou retirez-le.',
          );
        },
      );
      const name = fileNameOf(file);
      if (buffer.length > MAX_WHATSAPP_FILE_BYTES) {
        throw new BadRequestException(
          `« ${name} » est trop lourd pour être analysé.`,
        );
      }
      uploads.push({
        originalname: name,
        mimetype: file.mime ?? 'application/octet-stream',
        size: buffer.length,
        buffer,
      });
    }
    await this.prisma.whatsappCvFile.updateMany({
      where: { id: { in: ids }, imported_at: null },
      data: { imported_at: now },
    });
    return uploads;
  }

  /**
   * A file's bytes, from Meta, with the number's token. A refused token marks
   * the number expired and asks the business to connect it again.
   */
  private async fetch(
    row: BusinessWhatsappNumber,
    file: WhatsappCvFile,
  ): Promise<Buffer> {
    const crypto = this.crypto;
    const graph = this.graph;
    if (!crypto || !graph) {
      throw new ServiceUnavailableException(
        'Les CV reçus sur WhatsApp ne peuvent pas être lus pour le moment.',
      );
    }
    if (row.expired_at || row.disconnected_at) {
      throw new ConflictException(RECONNECT_MESSAGE);
    }
    const token = crypto.open(row.token_enc);
    try {
      const media = await graph.getMedia(
        file.media_id,
        row.phone_number_id,
        token,
      );
      if (media.size !== null && media.size > MAX_WHATSAPP_FILE_BYTES) {
        return Buffer.alloc(MAX_WHATSAPP_FILE_BYTES + 1);
      }
      const buffer = await graph.download(
        media.url,
        token,
        MAX_WHATSAPP_FILE_BYTES,
      );
      await this.prisma.businessWhatsappNumber.update({
        where: { id: row.id },
        data: { last_used_at: new Date() },
      });
      return buffer;
    } catch (err) {
      if (err instanceof GraphError && err.tokenRefused) {
        await this.prisma.businessWhatsappNumber.update({
          where: { id: row.id },
          data: { expired_at: new Date() },
        });
        throw new ConflictException(RECONNECT_MESSAGE);
      }
      throw err;
    }
  }

  /** A number the caller may read: its own, or one shared with the team. */
  private async owned(caller: MailboxCaller, id: string) {
    const businessId = await this.businessId(caller.profileId);
    const row = await this.prisma.businessWhatsappNumber.findFirst({
      where: { id, business_id: businessId },
    });
    if (!row) throw new NotFoundException('Numéro WhatsApp introuvable.');
    const person = personOf(caller.memberId);
    if (
      row.person !== person &&
      !mayRead(
        row,
        person,
        await teamRoleOf(this.prisma, businessId, caller.memberId),
      )
    ) {
      throw new ForbiddenException(NOT_YOURS);
    }
    return row;
  }

  private async businessId(profileId: string): Promise<string> {
    const id = await this.subscriptions.businessOf(profileId);
    if (!id)
      throw new ForbiddenException('Espace réservé aux comptes entreprise.');
    return id;
  }

  // ── Webhooks (from the Cloud webhook, for numbers other than Rabotka's) ──

  /**
   * What Meta sent for businesses' numbers: the CVs received are recorded (as
   * references), an account that removed Rabotka is marked disconnected.
   * Anything else, or a number nobody connected, is dropped. Never answered,
   * never marked read.
   */
  @OnEvent(FOREIGN_CLOUD_CHANGES)
  async onForeignChanges(changes: ForeignCloudChange[]): Promise<void> {
    for (const change of changes) {
      try {
        if (change.field === 'messages') await this.record(change);
        else if (change.field === 'account_update')
          await this.accountUpdate(change);
      } catch (err) {
        this.logger.error(
          `WhatsApp CV import: a ${change.field} change failed: ${String(err)}`,
        );
      }
    }
  }

  private async record(change: ForeignCloudChange): Promise<number> {
    // Closed: nothing a business's number receives is kept.
    if (!this.open) return 0;
    const phoneNumberId = change.value.metadata?.phone_number_id;
    if (!phoneNumberId || !change.value.messages?.length) return 0;
    const row = await this.prisma.businessWhatsappNumber.findUnique({
      where: { phone_number_id: phoneNumberId },
      select: { id: true, disconnected_at: true },
    });
    if (!row || row.disconnected_at) {
      // No phone number in the log: only Meta's id, cut short.
      this.logger.warn(
        `Cloud webhook for a number not connected (…${phoneNumberId.slice(-4)}): dropped`,
      );
      return 0;
    }
    const files = receivedCvFiles(change.value);
    if (files.length === 0) return 0;
    const result = await this.prisma.whatsappCvFile.createMany({
      data: files.map((f) => ({
        number_id: row.id,
        wamid: f.wamid,
        media_id: f.mediaId,
        kind: f.kind,
        mime: f.mime,
        filename: f.filename,
        caption: f.caption,
        sender_name: f.senderName,
        received_at: f.receivedAt,
        expires_at: new Date(
          f.receivedAt.getTime() + WHATSAPP_MEDIA_DAYS * 24 * 3600 * 1000,
        ),
      })),
      // Meta sends a webhook again when unsure it arrived.
      skipDuplicates: true,
    });
    return result.count;
  }

  private async accountUpdate(change: ForeignCloudChange): Promise<void> {
    const value = change.value as {
      event?: unknown;
      waba_info?: { waba_id?: unknown };
    };
    const event = typeof value.event === 'string' ? value.event : '';
    if (!OFFBOARDING_EVENTS.has(event)) return;
    const wabaId =
      typeof value.waba_info?.waba_id === 'string'
        ? value.waba_info.waba_id
        : change.wabaId;
    const { count } = await this.prisma.businessWhatsappNumber.updateMany({
      where: { waba_id: wabaId, disconnected_at: null },
      data: { disconnected_at: new Date() },
    });
    if (count > 0) {
      this.logger.log(
        `WhatsApp account …${wabaId.slice(-4)} removed Rabotka (${event}): ${count} number(s) disconnected`,
      );
    }
  }

  /** The references Meta no longer serves (30 days): forgotten, hourly. */
  async sweep(): Promise<number> {
    const { count } = await this.prisma.whatsappCvFile.deleteMany({
      where: { expires_at: { lte: new Date() } },
    });
    return count;
  }
}
