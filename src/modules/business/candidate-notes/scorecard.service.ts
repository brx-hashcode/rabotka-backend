import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';

import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { writtenIn } from '../output-language';
import type { TeamActor } from '../team/team.service';
import {
  CandidateNotesService,
  type ApplicationKind,
  type Target,
} from './candidate-notes.service';
import {
  cleanLabel,
  initialCriteria,
  MAX_CRITERIA,
  MIN_CRITERIA,
  ratingsForReport,
  RATING_COMMENT_MAX,
  scorecardView,
  type Rater,
  type ScorecardView,
} from './scorecard';

export type CriterionView = { id: string; label: string };

/** A candidate's scorecard as you see it, with the offer whose criteria it uses. */
export type ScorecardResponse = ScorecardView & { offerId: string };

const author = { select: { id: true, name: true, role: true } } as const;

/**
 * « Grille d'entretien »: the criteria of an offer, and each member's 1–5 on
 * a candidate. Business-only, like the notes and opinions: never on a
 * candidate-facing path.
 */
@Injectable()
export class ScorecardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notes: CandidateNotesService,
  ) {}

  // ── Criteria ─────────────────────────────────────────────────────────

  /** The offer's criteria, in order; made from its CV grid (or defaults) the first time. */
  async criteria(actor: TeamActor, offerId: string): Promise<CriterionView[]> {
    await this.ownOffer(actor, offerId);
    return this.currentCriteria(offerId);
  }

  /**
   * « Modifier les critères »: the list as it should now be. A criterion kept
   * keeps its id (and its ratings); one taken off is archived when rated,
   * deleted otherwise. Returns the new list.
   */
  async setCriteria(
    actor: TeamActor,
    offerId: string,
    wanted: { id?: string | null; label: string }[],
  ): Promise<CriterionView[]> {
    await this.ownOffer(actor, offerId);
    const list = wanted.map((c) => ({
      id: c.id ?? null,
      label: cleanLabel(c.label),
    }));
    if (list.length < MIN_CRITERIA || list.length > MAX_CRITERIA) {
      throw new BadRequestException(
        `Une grille compte de ${MIN_CRITERIA} à ${MAX_CRITERIA} critères.`,
      );
    }
    if (list.some((c) => c.label.length < 2)) {
      throw new BadRequestException('Chaque critère a besoin d’un intitulé.');
    }
    const lower = list.map((c) => c.label.toLowerCase());
    if (new Set(lower).size !== lower.length) {
      throw new BadRequestException('Deux critères portent le même intitulé.');
    }
    const existing = await this.currentCriteria(offerId);
    const known = new Set(existing.map((c) => c.id));
    if (list.some((c) => c.id && !known.has(c.id))) {
      throw new BadRequestException(
        'Un critère a changé entre-temps : rechargez la page.',
      );
    }
    const kept = new Set(list.flatMap((c) => (c.id ? [c.id] : [])));
    const dropped = existing.filter((c) => !kept.has(c.id)).map((c) => c.id);
    await this.prisma.$transaction(async (tx) => {
      if (dropped.length) {
        const rated = new Set(
          (
            await tx.criterionRating.findMany({
              where: { criterion_id: { in: dropped } },
              select: { criterion_id: true },
              distinct: ['criterion_id'],
            })
          ).map((r) => r.criterion_id),
        );
        const archive = dropped.filter((id) => rated.has(id));
        const remove = dropped.filter((id) => !rated.has(id));
        if (archive.length) {
          await tx.offerCriterion.updateMany({
            where: { id: { in: archive } },
            data: { archived_at: new Date() },
          });
        }
        if (remove.length) {
          await tx.offerCriterion.deleteMany({ where: { id: { in: remove } } });
        }
      }
      for (const [position, c] of list.entries()) {
        if (c.id) {
          await tx.offerCriterion.update({
            where: { id: c.id },
            data: { label: c.label, position },
          });
        } else {
          await tx.offerCriterion.create({
            data: { job_offer_id: offerId, label: c.label, position },
          });
        }
      }
    });
    return this.currentCriteria(offerId);
  }

  // ── Ratings ──────────────────────────────────────────────────────────

  async scorecard(
    actor: TeamActor,
    kind: ApplicationKind,
    id: string,
  ): Promise<ScorecardResponse> {
    const target = await this.notes.target(actor, kind, id);
    return this.view(actor, target);
  }

  /**
   * Your ratings: each given criterion set to 1–5 (with an optional comment),
   * or taken back with `rating: null`. Returns the scorecard as you now see
   * it — the team's ratings once you have rated every criterion.
   */
  async rate(
    actor: TeamActor,
    kind: ApplicationKind,
    id: string,
    ratings: {
      criterionId: string;
      rating: number | null;
      comment?: string | null;
    }[],
  ): Promise<ScorecardResponse> {
    const target = await this.notes.target(actor, kind, id);
    const criteria = await this.currentCriteria(target.jobOfferId);
    const ids = new Set(criteria.map((c) => c.id));
    if (ratings.some((r) => !ids.has(r.criterionId))) {
      throw new BadRequestException(
        'Ce critère n’est plus dans la grille : rechargez la page.',
      );
    }
    for (const r of ratings) {
      const where = {
        member_id: actor.member.id,
        criterion_id: r.criterionId,
        ...target.where,
      };
      if (r.rating === null) {
        await this.prisma.criterionRating.deleteMany({ where });
        continue;
      }
      const comment = r.comment?.trim().slice(0, RATING_COMMENT_MAX) || null;
      const done = await this.prisma.criterionRating.updateMany({
        where,
        data: { rating: r.rating, comment },
      });
      if (done.count > 0) continue;
      try {
        await this.prisma.criterionRating.create({
          data: {
            ...where,
            business_id: actor.businessId,
            rating: r.rating,
            comment,
          },
        });
      } catch (err) {
        // Two saves at once: the other one made the row; this one updates it.
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          await this.prisma.criterionRating.updateMany({
            where,
            data: { rating: r.rating, comment },
          });
        } else {
          throw err;
        }
      }
    }
    return this.view(actor, target);
  }

  // ── Inside ───────────────────────────────────────────────────────────

  private async view(
    actor: TeamActor,
    target: Target,
  ): Promise<ScorecardResponse> {
    const criteria = await this.currentCriteria(target.jobOfferId);
    const rows = await this.prisma.criterionRating.findMany({
      where: {
        ...target.where,
        criterion_id: { in: criteria.map((c) => c.id) },
      },
      include: { member: author },
    });
    const members = new Map<string, Rater>(
      rows.map((r) => [r.member_id, r.member]),
    );
    return {
      // « Modifier les critères » edits this offer's grid.
      offerId: target.jobOfferId,
      ...scorecardView(
        criteria,
        rows.map((r) => ({
          memberId: r.member_id,
          criterionId: r.criterion_id,
          rating: r.rating,
          comment: r.comment,
          at: r.updated_at,
        })),
        members,
        actor.member.id,
      ),
    };
  }

  /**
   * The current criteria, in order. An offer that never had any gets its
   * first ones here, once: a lock on the offer keeps two first visits from
   * both making them.
   */
  private async currentCriteria(offerId: string): Promise<CriterionView[]> {
    const read = () =>
      this.prisma.offerCriterion.findMany({
        where: { job_offer_id: offerId, archived_at: null },
        orderBy: { position: 'asc' },
        select: { id: true, label: true },
      });
    const current = await read();
    if (current.length > 0) return current;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`offer-criteria:${offerId}`}))`;
      // Ever had any (all taken off counts): the business chose that.
      if (
        (await tx.offerCriterion.count({ where: { job_offer_id: offerId } })) >
        0
      ) {
        return;
      }
      const [offer, grid] = await Promise.all([
        tx.jobOffer.findUniqueOrThrow({
          where: { id: offerId },
          select: { title: true, description: true },
        }),
        tx.cvGrid.findFirst({
          where: { offer_id: offerId },
          orderBy: { version: 'desc' },
          select: { items: true },
        }),
      ]);
      const labels = initialCriteria(
        grid?.items,
        writtenIn(offer.title, offer.description),
      );
      await tx.offerCriterion.createMany({
        data: labels.map((label, position) => ({
          job_offer_id: offerId,
          label,
          position,
        })),
      });
    });
    return read();
  }

  private async ownOffer(actor: TeamActor, offerId: string) {
    const offer = await this.prisma.jobOffer.findFirst({
      where: { id: offerId, employer_id: actor.profileId },
      select: { id: true },
    });
    if (!offer) throw new NotFoundException('Offre introuvable.');
  }
}

/**
 * The team's ratings of one candidate, as the AI interview report reads them:
 * average per current criterion of the offer, no names.
 */
export async function teamRatingsForReport(
  db: Pick<PrismaClient, 'offerCriterion' | 'criterionRating'>,
  jobOfferId: string,
  where: { application_id: string } | { external_application_id: string },
) {
  const criteria = await db.offerCriterion.findMany({
    where: { job_offer_id: jobOfferId, archived_at: null },
    orderBy: { position: 'asc' },
    select: { id: true, label: true },
  });
  if (criteria.length === 0) return [];
  const ratings = await db.criterionRating.findMany({
    where: { ...where, criterion_id: { in: criteria.map((c) => c.id) } },
    select: { criterion_id: true, rating: true },
  });
  return ratingsForReport(
    criteria,
    ratings.map((r) => ({ criterionId: r.criterion_id, rating: r.rating })),
  );
}
