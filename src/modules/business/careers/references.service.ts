import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ExternalApplicationOrigin,
  Prisma,
  ReferenceRehire,
  ReferenceStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { LayoutService } from '../../mail/layout.service';
import { MailService } from '../../mail/mail.service';
import {
  externalApplicationSubject,
  offerLanguage,
  refereeEmail,
  referencesAskedEmail,
} from '../../mail/templates/external-application';
import { notifyProfile } from '../../profile-notification/profile-notification.events';
import { SystemConfigService } from '../../system-config/system-config.service';
import { referenceOfToken, referenceUrl } from './reference-link';
import {
  businessReferenceView,
  candidateReferenceView,
  cleanAnswers,
  cleanQuestions,
  cleanReferees,
  defaultReferenceQuestions,
  effectiveReferenceStatus,
  REFERENCE_SELECT,
  referenceSummary,
  REFERENCES_MAX,
  REFERENCES_OPEN,
  type RefereeInput,
} from './references';
import { applicationOfStatusToken, statusUrl } from './status-link';

const DAY_MS = 24 * 60 * 60 * 1000;

const APPLICATION_SELECT = {
  id: true,
  origin: true,
  status: true,
  email: true,
  first_name: true,
  last_name: true,
  job_offer_id: true,
  job_offer: {
    select: {
      title: true,
      description: true,
      deleted_at: true,
      employer_id: true,
    },
  },
} satisfies Prisma.ExternalApplicationSelect;

type Application = Prisma.ExternalApplicationGetPayload<{
  select: typeof APPLICATION_SELECT;
}>;

const fullName = (a: { first_name: string; last_name: string }) =>
  `${a.first_name} ${a.last_name}`.trim();

/**
 * « Demander des références » (ATS plan, item 3), for careers-page
 * candidates: the business asks for 1 to 3 referees; the candidate names
 * them on their status page; each referee answers « Retravailleriez-vous
 * avec… ? » and the recruiter's own questions (worded when asking) by
 * link, with one reminder, until the request lapses. The answers are the
 * business's only — the candidate sees who answered, never what — and they
 * are shown, not scored.
 */
@Injectable()
export class ReferencesService {
  private readonly logger = new Logger(ReferencesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    private readonly events: EventEmitter2,
    private readonly config: SystemConfigService,
  ) {}

  // ---------------------------------------------------------------------------
  // Business side
  // ---------------------------------------------------------------------------

  async forBusiness(profileId: string, applicationId: string) {
    const a = await this.owned(profileId, applicationId);
    const request = await this.request(a.id);
    const rows = request?.references ?? [];
    return {
      request: request
        ? {
            count: request.count,
            askedAt: request.created_at.toISOString(),
            questions: request.questions,
          }
        : null,
      /** What the dialog starts from, before anything is asked. */
      defaultQuestions: defaultReferenceQuestions(offerLanguage(a.job_offer)),
      references: rows.map((r) => businessReferenceView(r)),
      summary: request ? referenceSummary(rows, request.count) : null,
      /** Why « Demander des références » is unavailable; null: it is. */
      blocked: this.whyNot(a),
    };
  }

  /**
   * « Demander des références »: how many (1 to 3), and the free questions
   * (the offer language's defaults when none are given). Asking again changes
   * the number, never below the referees already named; the questions change
   * only until someone is named, so every referee answers the same ones. The
   * candidate is told each time by e-mail, with their status page's link.
   */
  async ask(
    profileId: string,
    applicationId: string,
    count: number,
    questions?: string[],
  ) {
    const a = await this.owned(profileId, applicationId);
    const blocked = this.whyNot(a);
    if (blocked) throw new BadRequestException(blocked);
    if (!Number.isInteger(count) || count < 1 || count > REFERENCES_MAX) {
      throw new BadRequestException(
        `Demandez entre 1 et ${REFERENCES_MAX} références.`,
      );
    }
    const existing = await this.request(a.id);
    const named = (existing?.references ?? []).filter(
      (r) => r.status !== ReferenceStatus.CANCELLED,
    ).length;
    if (count < named) {
      throw new BadRequestException(
        `Le candidat a déjà indiqué ${named} référence${named > 1 ? 's' : ''}.`,
      );
    }
    const asked =
      questions === undefined ? undefined : cleanQuestions(questions);
    if (
      existing &&
      named > 0 &&
      asked !== undefined &&
      asked.join('\n') !== existing.questions.join('\n')
    ) {
      throw new BadRequestException(
        'Les questions ne changent plus une fois qu’une référence est indiquée.',
      );
    }
    await this.prisma.referenceRequest.upsert({
      where: { external_application_id: a.id },
      create: {
        external_application_id: a.id,
        count,
        questions:
          asked ?? defaultReferenceQuestions(offerLanguage(a.job_offer)),
      },
      update: { count, ...(asked !== undefined ? { questions: asked } : {}) },
    });

    const url = statusUrl({ id: a.id, origin: a.origin });
    if (url && a.email && count > named) {
      const business = await this.businessOf(a);
      const language = offerLanguage(a.job_offer);
      const subject = externalApplicationSubject.referencesAsked(
        business.name,
        language,
      );
      try {
        await this.mail.sendMail({
          to: a.email,
          subject,
          html: await this.layout.wrap(
            referencesAskedEmail({
              firstName: a.first_name,
              businessName: business.name,
              jobTitle: a.job_offer.title,
              count: count - named,
              url,
              language,
            }),
            { previewText: subject, product: 'business', language },
          ),
        });
      } catch (err) {
        this.logger.warn(`References request mail failed: ${String(err)}`);
      }
    }
    return this.forBusiness(profileId, a.id);
  }

  // ---------------------------------------------------------------------------
  // Candidate side (their status page)
  // ---------------------------------------------------------------------------

  /** The status page's card; null: nothing asked. Never the answers. */
  async forCandidate(applicationId: string, open: boolean) {
    const request = await this.request(applicationId);
    if (!request) return null;
    const named = request.references.filter(
      (r) => r.status !== ReferenceStatus.CANCELLED,
    );
    const room = Math.max(0, request.count - named.length);
    return {
      asked: request.count,
      references: named.map((r) => candidateReferenceView(r)),
      /** How many more they may name now; 0 once the application ended. */
      room: open ? room : 0,
    };
  }

  /** The candidate names referees; each gets the form by e-mail at once. */
  async add(token: string, referees: RefereeInput[]) {
    const a = await this.byStatusToken(token);
    const open = REFERENCES_OPEN.includes(a.status);
    const request = await this.request(a.id);
    if (!request || !open) {
      throw new BadRequestException(
        'Aucune référence n’est demandée pour cette candidature.',
      );
    }
    const named = request.references.filter(
      (r) => r.status !== ReferenceStatus.CANCELLED,
    );
    const clean = cleanReferees(referees, {
      room: request.count - named.length,
      candidateEmail: a.email,
      taken: named.map((r) => r.email),
    });
    const { expiry } = await this.config.getReferenceDays();
    const expiresAt = new Date(Date.now() + expiry * DAY_MS);
    const created = await this.prisma.$transaction(
      clean.map((r) =>
        this.prisma.reference.create({
          data: {
            request_id: request.id,
            name: r.name,
            email: r.email,
            relationship: r.relationship,
            company: r.company ?? null,
            expires_at: expiresAt,
          },
          select: { id: true, name: true, email: true, expires_at: true },
        }),
      ),
    );
    const business = await this.businessOf(a);
    for (const r of created) await this.mailReferee(a, business.name, r, false);
    this.logger.log(
      `${created.length} referee(s) named for outside application ${a.id}`,
    );
    return this.forCandidate(a.id, open);
  }

  // ---------------------------------------------------------------------------
  // Referee side (their link)
  // ---------------------------------------------------------------------------

  async forReferee(token: string) {
    const { reference, application: a } = await this.byReferenceToken(token);
    const business = await this.businessOf(a);
    const status = effectiveReferenceStatus(reference);
    return {
      refereeName: reference.name,
      relationship: reference.relationship,
      /** The free questions, after « Retravailleriez-vous avec… ? ». */
      questions: reference.request.questions,
      candidateName: fullName(a),
      jobTitle: a.job_offer.title,
      business: { name: business.name, logoUrl: business.logoUrl },
      language: offerLanguage(a.job_offer),
      /** OPEN: the form; DONE: answered or declined; CLOSED: too late. */
      state:
        status === ReferenceStatus.REQUESTED &&
        REFERENCES_OPEN.includes(a.status)
          ? ('OPEN' as const)
          : status === ReferenceStatus.ANSWERED ||
              status === ReferenceStatus.DECLINED
            ? ('DONE' as const)
            : ('CLOSED' as const),
    };
  }

  /** `answers`: one per free question, in order; an empty one is skipped. */
  async answer(
    token: string,
    input: { rehire: ReferenceRehire; answers?: string[] },
  ) {
    await this.close(token, (questions) => ({
      status: ReferenceStatus.ANSWERED,
      rehire: input.rehire,
      answers: cleanAnswers(questions, input.answers ?? []),
    }));
    return this.forReferee(token);
  }

  /** « Je ne connais pas cette personne » / « Je préfère ne pas répondre ». */
  async decline(token: string) {
    await this.close(token, () => ({ status: ReferenceStatus.DECLINED }));
    return this.forReferee(token);
  }

  // ---------------------------------------------------------------------------
  // Hourly sweep
  // ---------------------------------------------------------------------------

  /**
   * Waiting references whose application ended: CANCELLED. Past their date:
   * EXPIRED. Halfway, unreminded: one reminder. Returns how many reminded.
   */
  async sweep(now = new Date()): Promise<number> {
    await this.prisma.reference.updateMany({
      where: {
        status: ReferenceStatus.REQUESTED,
        request: {
          external_application: { status: { notIn: REFERENCES_OPEN } },
        },
      },
      data: { status: ReferenceStatus.CANCELLED },
    });
    await this.prisma.reference.updateMany({
      where: { status: ReferenceStatus.REQUESTED, expires_at: { lte: now } },
      data: { status: ReferenceStatus.EXPIRED },
    });
    const { reminder } = await this.config.getReferenceDays();
    const due = await this.prisma.reference.findMany({
      where: {
        status: ReferenceStatus.REQUESTED,
        reminded_at: null,
        created_at: { lte: new Date(now.getTime() - reminder * DAY_MS) },
        expires_at: { gt: now },
      },
      select: {
        id: true,
        name: true,
        email: true,
        expires_at: true,
        request: {
          select: { external_application: { select: APPLICATION_SELECT } },
        },
      },
      take: 200,
    });
    let reminded = 0;
    for (const r of due) {
      // Claimed first: a second run never sends it twice.
      const { count } = await this.prisma.reference.updateMany({
        where: { id: r.id, reminded_at: null },
        data: { reminded_at: now },
      });
      if (count === 0) continue;
      const a = r.request.external_application;
      const business = await this.businessOf(a);
      await this.mailReferee(a, business.name, r, true);
      reminded++;
    }
    return reminded;
  }

  // ---------------------------------------------------------------------------

  private whyNot(a: Application): string | null {
    if (a.origin !== ExternalApplicationOrigin.CAREERS || !a.email) {
      return 'Les références se demandent aux candidats qui ont postulé depuis votre page carrières.';
    }
    if (!REFERENCES_OPEN.includes(a.status)) {
      return 'Cette candidature n’est plus en cours.';
    }
    if (a.job_offer.deleted_at) return 'Cette offre a été supprimée.';
    return null;
  }

  private async close(
    token: string,
    /** What to record, given the free questions the referee was asked. */
    dataFor: (questions: string[]) => Prisma.ReferenceUpdateManyMutationInput,
  ) {
    const { reference, application: a } = await this.byReferenceToken(token);
    if (!REFERENCES_OPEN.includes(a.status)) {
      throw new BadRequestException(
        'Cette candidature est close : votre réponse n’est plus nécessaire. Merci !',
      );
    }
    const data = dataFor(reference.request.questions);
    const { count } = await this.prisma.reference.updateMany({
      where: {
        id: reference.id,
        status: ReferenceStatus.REQUESTED,
        expires_at: { gt: new Date() },
      },
      data: { ...data, answered_at: new Date() },
    });
    if (count === 0) {
      throw new BadRequestException('Cette demande n’attend plus de réponse.');
    }
    notifyProfile(this.events, {
      recipientId: a.job_offer.employer_id,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'REFERENCE_ANSWERED',
        referenceId: reference.id,
        applicationId: a.id,
        jobOfferId: a.job_offer_id,
        jobTitle: a.job_offer.title,
        workerName: fullName(a),
        refereeName: reference.name,
        result:
          data.status === ReferenceStatus.ANSWERED ? 'ANSWERED' : 'DECLINED',
      },
    });
  }

  private async mailReferee(
    a: Application,
    businessName: string,
    r: { id: string; name: string; email: string; expires_at: Date },
    reminder: boolean,
  ) {
    const language = offerLanguage(a.job_offer);
    const subject = externalApplicationSubject.referee(
      fullName(a),
      reminder,
      language,
    );
    try {
      await this.mail.sendMail({
        to: r.email,
        subject,
        html: await this.layout.wrap(
          refereeEmail({
            refereeName: r.name,
            candidateName: fullName(a),
            businessName,
            jobTitle: a.job_offer.title,
            url: referenceUrl(r.id),
            expiresAt: r.expires_at,
            reminder,
            language,
          }),
          { previewText: subject, product: 'business', language },
        ),
      });
    } catch (err) {
      this.logger.warn(`Referee mail failed (${r.id}): ${String(err)}`);
    }
  }

  private async businessOf(a: Application) {
    const b = await this.prisma.business.findUnique({
      where: { profile_id: a.job_offer.employer_id },
      select: { name: true, profile: { select: { avatar_url: true } } },
    });
    return { name: b?.name ?? '', logoUrl: b?.profile.avatar_url ?? null };
  }

  private request(applicationId: string) {
    return this.prisma.referenceRequest.findUnique({
      where: { external_application_id: applicationId },
      select: {
        id: true,
        count: true,
        questions: true,
        created_at: true,
        references: {
          select: REFERENCE_SELECT,
          orderBy: { created_at: 'asc' },
        },
      },
    });
  }

  private async owned(profileId: string, applicationId: string) {
    const a = await this.prisma.externalApplication.findFirst({
      where: { id: applicationId, job_offer: { employer_id: profileId } },
      select: APPLICATION_SELECT,
    });
    if (!a) throw new NotFoundException('Candidature introuvable.');
    return a;
  }

  private async byStatusToken(token: string) {
    const id = applicationOfStatusToken(token);
    const a = id
      ? await this.prisma.externalApplication.findUnique({
          where: { id },
          select: APPLICATION_SELECT,
        })
      : null;
    if (
      !a ||
      a.origin !== ExternalApplicationOrigin.CAREERS ||
      a.job_offer.deleted_at
    ) {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    return a;
  }

  private async byReferenceToken(token: string) {
    const id = referenceOfToken(token);
    const reference = id
      ? await this.prisma.reference.findUnique({
          where: { id },
          select: {
            ...REFERENCE_SELECT,
            request: {
              select: {
                questions: true,
                external_application: { select: APPLICATION_SELECT },
              },
            },
          },
        })
      : null;
    if (
      !reference ||
      reference.request.external_application.job_offer.deleted_at
    ) {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    return { reference, application: reference.request.external_application };
  }
}
