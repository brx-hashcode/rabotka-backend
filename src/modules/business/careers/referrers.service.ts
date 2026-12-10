import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ExternalApplicationStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { newReferrerCode, referrerSource } from './referral';

export type ReferrerView = {
  id: string;
  name: string;
  /** The `?source=` of their links. */
  source: string;
  /** Applications their links brought, and those retained. */
  candidates: number;
  hired: number;
  createdAt: string;
  /** Set once « Retirer » took them off the list. */
  removedAt: string | null;
};

type ReferrerRow = {
  id: string;
  name: string;
  code: string;
  created_at: Date;
  archived_at: Date | null;
};

const ROW = {
  id: true,
  name: true,
  code: true,
  created_at: true,
  archived_at: true,
} as const;

/**
 * « Liens de cooptation »: the employees a business lets share its offers
 * with their own link. They have no account; a member adds them by name.
 */
@Injectable()
export class ReferrersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Those still on the list, newest first, with what their links brought. */
  async list(profileId: string): Promise<ReferrerView[]> {
    const businessId = await this.businessOf(profileId);
    const referrers = await this.prisma.businessReferrer.findMany({
      where: { business_id: businessId, archived_at: null },
      orderBy: { created_at: 'desc' },
      select: ROW,
    });
    return this.views(referrers);
  }

  async create(profileId: string, name: string): Promise<ReferrerView> {
    const businessId = await this.businessOf(profileId);
    // A code is drawn at random: a clash is rare, and simply drawn again.
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await this.prisma.businessReferrer.create({
          data: { business_id: businessId, name, code: newReferrerCode() },
          select: ROW,
        });
        return toView(r, 0, 0);
      } catch (err) {
        const clash =
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002';
        if (!clash || attempt >= 4) throw err;
      }
    }
  }

  /** The referrer as renamed. */
  async rename(
    profileId: string,
    id: string,
    name: string,
  ): Promise<ReferrerView> {
    const r = await this.prisma.businessReferrer.update({
      where: { id: await this.ownId(profileId, id) },
      data: { name },
      select: ROW,
    });
    return (await this.views([r]))[0];
  }

  /**
   * « Retirer »: their links stop naming them (the candidates they bring
   * still count as cooptation), and the candidates they brought keep their
   * name. The code is never given to anyone else. Returns them as removed.
   */
  async remove(profileId: string, id: string): Promise<ReferrerView> {
    const r = await this.prisma.businessReferrer.update({
      where: { id: await this.ownId(profileId, id) },
      data: { archived_at: new Date() },
      select: ROW,
    });
    return (await this.views([r]))[0];
  }

  /** With what their links brought: applications, and those retained. */
  private async views(referrers: ReferrerRow[]): Promise<ReferrerView[]> {
    if (referrers.length === 0) return [];
    const counts = await this.prisma.externalApplication.groupBy({
      by: ['referrer_id', 'status'],
      where: { referrer_id: { in: referrers.map((r) => r.id) } },
      _count: { _all: true },
    });
    return referrers.map((r) => {
      const mine = counts.filter((c) => c.referrer_id === r.id);
      return toView(
        r,
        mine.reduce((n, c) => n + c._count._all, 0),
        mine
          .filter((c) => c.status === ExternalApplicationStatus.RETAINED)
          .reduce((n, c) => n + c._count._all, 0),
      );
    });
  }

  private async ownId(profileId: string, id: string): Promise<string> {
    const businessId = await this.businessOf(profileId);
    const r = await this.prisma.businessReferrer.findFirst({
      where: { id, business_id: businessId, archived_at: null },
      select: { id: true },
    });
    if (!r)
      throw new NotFoundException('Cette personne n’est plus dans la liste.');
    return r.id;
  }

  private async businessOf(profileId: string): Promise<string> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { is_business: true, business: { select: { id: true } } },
    });
    if (!profile?.is_business || !profile.business) {
      throw new ForbiddenException('Réservé aux organisations.');
    }
    return profile.business.id;
  }
}

function toView(
  r: ReferrerRow,
  candidates: number,
  hired: number,
): ReferrerView {
  return {
    id: r.id,
    name: r.name,
    source: referrerSource(r.code),
    candidates,
    hired,
    createdAt: r.created_at.toISOString(),
    removedAt: r.archived_at?.toISOString() ?? null,
  };
}
