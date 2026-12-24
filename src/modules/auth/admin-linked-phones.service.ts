import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { PHONE_LINK_DAYS } from './auth-cookie.util';
import { describeUserAgent, type QrRequester } from './qr-requester';

/** Enough for a few phones and tablets; past it, remove one first. */
export const MAX_LINKED_PHONES = 10;

export type LinkedPhoneView = {
  id: string;
  browser: string | null;
  os: string | null;
  country: string | null;
  city: string | null;
  linkedAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  /** The phone this request came from. */
  current: boolean;
};

export type ResolvedPhone = { phoneId: string; userId: string };

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Phones an admin linked to approve QR sign-ins on a computer.
 *
 * A phone is linked by one tap after signing in on it (email code, then the
 * code app), and stays linked for 90 days or until removed in My Profile. It
 * approves for its own admin only, and the computer still enters its code-app
 * code: a lost phone alone signs no one in, and removing it is immediate.
 */
@Injectable()
export class AdminLinkedPhonesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Links the phone the signed-in admin is using. Returns the cookie secret
   * (shown to nobody: it goes straight into an httpOnly cookie) and the list.
   */
  async link(
    userId: string,
    requester: QrRequester,
    currentToken?: string,
  ): Promise<{ token: string; phones: LinkedPhoneView[] }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totp_enabled: true },
    });
    if (!user?.totp_enabled) {
      throw new ForbiddenException(
        'Turn on two-step sign-in in your admin profile before linking a phone.',
      );
    }

    // Already linked from this phone: keep that link rather than stacking a second.
    const existing = currentToken ? await this.resolve(currentToken) : null;
    if (existing?.userId === userId) {
      return {
        token: currentToken!,
        phones: await this.list(userId, currentToken),
      };
    }

    await this.prisma.adminLinkedPhone.deleteMany({
      where: { user_id: userId, expires_at: { lte: new Date() } },
    });
    const count = await this.prisma.adminLinkedPhone.count({
      where: { user_id: userId },
    });
    if (count >= MAX_LINKED_PHONES) {
      throw new ConflictException(
        `You already have ${MAX_LINKED_PHONES} linked phones. Remove one in My Profile first.`,
      );
    }

    const token = randomBytes(32).toString('base64url');
    const { browser, os } = describeUserAgent(requester.userAgent);
    await this.prisma.adminLinkedPhone.create({
      data: {
        user_id: userId,
        token_hash: hashToken(token),
        browser,
        os,
        ip_address: requester.ip ?? null,
        country: requester.country ?? null,
        city: requester.city ?? null,
        expires_at: new Date(
          Date.now() + PHONE_LINK_DAYS * 24 * 60 * 60 * 1000,
        ),
      },
    });
    return { token, phones: await this.list(userId, token) };
  }

  async list(
    userId: string,
    currentToken?: string,
  ): Promise<LinkedPhoneView[]> {
    const currentHash = currentToken ? hashToken(currentToken) : null;
    const rows = await this.prisma.adminLinkedPhone.findMany({
      where: { user_id: userId, expires_at: { gt: new Date() } },
      orderBy: { created_at: 'desc' },
    });
    return rows.map((row) => ({
      id: row.id,
      browser: row.browser,
      os: row.os,
      country: row.country,
      city: row.city,
      linkedAt: row.created_at.toISOString(),
      lastUsedAt: row.last_used_at?.toISOString() ?? null,
      expiresAt: row.expires_at.toISOString(),
      current: row.token_hash === currentHash,
    }));
  }

  /** Unlinks one of the admin's phones, at once. Returns the list as it now is. */
  async remove(
    userId: string,
    phoneId: string,
    currentToken?: string,
  ): Promise<{ phones: LinkedPhoneView[]; removedCurrent: boolean }> {
    const row = await this.prisma.adminLinkedPhone.findFirst({
      where: { id: phoneId, user_id: userId },
      select: { id: true, token_hash: true },
    });
    if (!row) throw new NotFoundException('This phone is not linked.');
    await this.prisma.adminLinkedPhone.delete({ where: { id: row.id } });
    const removedCurrent =
      !!currentToken && row.token_hash === hashToken(currentToken);
    return { phones: await this.list(userId, currentToken), removedCurrent };
  }

  /**
   * The admin a phone's cookie belongs to, or null: unknown, expired, or an
   * account that is no longer an active admin.
   */
  async resolve(token: string | undefined): Promise<ResolvedPhone | null> {
    if (!token) return null;
    const row = await this.prisma.adminLinkedPhone.findUnique({
      where: { token_hash: hashToken(token) },
      select: {
        id: true,
        user_id: true,
        expires_at: true,
        user: { select: { is_active: true, deleted_at: true } },
      },
    });
    if (!row || row.expires_at <= new Date()) return null;
    if (!row.user.is_active || row.user.deleted_at) return null;
    return { phoneId: row.id, userId: row.user_id };
  }

  /** Stamped when the phone approves or refuses, for « last used » in the list. */
  async touch(phoneId: string): Promise<void> {
    await this.prisma.adminLinkedPhone
      .update({ where: { id: phoneId }, data: { last_used_at: new Date() } })
      .catch(() => undefined);
  }
}
