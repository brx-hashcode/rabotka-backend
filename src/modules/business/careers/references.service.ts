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
import { NotificationDispatcher } from '../../notification-dispatch/notification-dispatcher.service';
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
  RABOTKA_APPLICATION_OPEN,
  REFERENCE_SELECT,
  referenceSummary,
  REFERENCES_MAX,
  REFERENCES_OPEN,
  type RefereeInput,
} from './references';
import {
  applicationOfRabotkaToken,
  applicationOfStatusToken,
  rabotkaToken,
  statusUrl,
} from './status-link';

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

/** A Rabotka applicant's application: the worker, reached in the app and on WhatsApp. */
const RABOTKA_SELECT = {
  id: true,
  status: true,
  deleted_at: true,
  job_offer_id: true,
  worker: {
    select: {
      id: true,
      first_name: true,
      last_name: true,
      phone: true,
      email: true,
    },
  },
  job_offer: APPLICATION_SELECT.job_offer,
} satisfies Prisma.ApplicationSelect;

type RabotkaApplication = Prisma.ApplicationGetPayload<{
  select: typeof RABOTKA_SELECT;
}>;

/** Whose references: a careers-page candidate's, or a Rabotka applicant's. */
export type ReferencesKind = 'careers' | 'rabotka';

/** The two kinds of application, as a reference request sees them. */
type Candidate = {
  kind: ReferencesKind;
  id: string;
  firstName: string;
  lastName: string;
  /** Their own address: never one of their referees. */
  email: string | null;
  /** Where its application stands lets references be asked and answered. */
  open: boolean;
  /** Why it can never be asked (an imported CV, no address); null: it can. */
  unreachable: string | null;
  origin: ExternalApplicationOrigin | null;
  workerId: string | null;
  phone: string | null;
  job_offer_id: string;
  job_offer: Application['job_offer'];
};

function careersCandidate(a: Application): Candidate {
  return {
    kind: 'careers',
    id: a.id,
    firstName: a.first_name,
    lastName: a.last_name,
    email: a.email,
    open: REFERENCES_OPEN.includes(a.status),
    unreachable:
      a.origin !== ExternalApplicationOrigin.CAREERS || !a.email
        ? 'Les références se demandent aux candidats qui ont postulé depuis votre page carrières.'
        : null,
    origin: a.origin,
    workerId: null,
    phone: null,
    job_offer_id: a.job_offer_id,
    job_offer: a.job_offer,
  };
}

function rabotkaCandidate(a: RabotkaApplication): Candidate {
  return {
    kind: 'rabotka',
    id: a.id,
    firstName: a.worker.first_name,
    lastName: a.worker.last_name,
    email: a.worker.email,
    open: RABOTKA_APPLICATION_OPEN.includes(a.status) && !a.deleted_at,
    unreachable: null,
    origin: null,
    workerId: a.worker.id,
    phone: a.worker.phone,
    job_offer_id: a.job_offer_id,
    job_offer: a.job_offer,
  };
}

/** Either side of a request: the careers application's, or the Rabotka one's. */
function candidateOf(r: {
  external_application: Application | null;
  application: RabotkaApplication | null;
}): Candidate | null {
  if (r.external_application) return careersCandidate(r.external_application);
  if (r.application) return rabotkaCandidate(r.application);
  return null;
}

const ownerOf = (c: Pick<Candidate, 'kind' | 'id'>) =>
  c.kind === 'careers'
    ? { external_application_id: c.id }
    : { application_id: c.id };

const fullName = (c: { firstName: string; lastName: string }) =>
  `${c.firstName} ${c.lastName}`.trim();

/**
 * The app path where a Rabotka applicant names their referees
 * (rabotka-client). No leading slash: the WhatsApp button takes it so.
 */
export function rabotkaReferencesPath(applicationId: string): string {
  return `references/${rabotkaToken(applicationId)}`;
}

/**
 * The WhatsApp message, free-form inside the 24 h window: word for word the
 * `referencesAsked` template's body.
 */
export function referencesAskedWhatsApp(p: {
  firstName: string;
  businessName: string;
  jobTitle: string;
  count: number;
}) {
  return {
    body:
      `Bonjour ${p.firstName},\n\n` +
      `${p.businessName} vous demande ${referencesCount(p.count)} pour votre candidature « ${p.jobTitle} ».\n\n` +
      'Indiquez les personnes qui peuvent parler de votre travail : chacune recevra un court questionnaire par e-mail.',
    button: 'Indiquer mes références',
  };
}

export const referencesCount = (n: number) =>
  n === 1 ? '1 référence' : `${n} références`;

/**
 * « Demander des références » (ATS plan, item 3): the business asks a
 * candidate for 1 to 3 referees; a careers-page candidate names them on their
 * status page, a Rabotka applicant in the app (told there and on WhatsApp);
 * each referee answers « Retravailleriez-vous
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
    private readonly dispatcher?: NotificationDispatcher,
  ) {}

  // ---------------------------------------------------------------------------
  // Business side
  // ---------------------------------------------------------------------------

  async forBusiness(
    profileId: string,
    applicationId: string,
    kind: ReferencesKind = 'careers',
  ) {
    const a = await this.owned(profileId, applicationId, kind);
    const request = await this.request(a);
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
    kind: ReferencesKind = 'careers',
  ) {
    const a = await this.owned(profileId, applicationId, kind);
    const blocked = this.whyNot(a);
    if (blocked) throw new BadRequestException(blocked);
    if (!Number.isInteger(count) || count < 1 || count > REFERENCES_MAX) {
      throw new BadRequestException(
        `Demandez entre 1 et ${REFERENCES_MAX} références.`,
      );
    }
    const existing = await this.request(a);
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
      where: ownerOf(a),
      create: {
        ...ownerOf(a),
        count,
        questions:
          asked ?? defaultReferenceQuestions(offerLanguage(a.job_offer)),
      },
      update: { count, ...(asked !== undefined ? { questions: asked } : {}) },
    });

    if (a.kind === 'rabotka') {
      if (count > named) await this.tellWorker(a, count - named);
      return this.forBusiness(profileId, a.id, a.kind);
    }
    const url = a.origin ? statusUrl({ id: a.id, origin: a.origin }) : null;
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
              firstName: a.firstName,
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
    const request = await this.request({ kind: 'careers', id: applicationId });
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

  /**
   * A Rabotka applicant's screen in the app: who asks, how many, whom they
   * named and where each stands. Never the answers.
   */
  async forWorker(token: string) {
    const a = await this.byToken(token);
    if (a.kind !== 'rabotka') {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    const request = await this.request(a);
    if (!request) {
      throw new NotFoundException(
        'Aucune référence n’est demandée pour cette candidature.',
      );
    }
    const named = request.references.filter(
      (r) => r.status !== ReferenceStatus.CANCELLED,
    );
    return {
      business: await this.businessOf(a),
      jobTitle: a.job_offer.title,
      asked: request.count,
      references: named.map((r) => candidateReferenceView(r)),
      /** How many more they may name now; 0 once the application ended. */
      room: a.open ? Math.max(0, request.count - named.length) : 0,
      open: a.open,
    };
  }

  /** A Rabotka applicant names referees, from the app; the screen as it now is. */
  async addForWorker(token: string, referees: RefereeInput[]) {
    const a = await this.byToken(token);
    if (a.kind !== 'rabotka') {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    await this.add(token, referees);
    return this.forWorker(token);
  }

  /** The candidate names referees; each gets the form by e-mail at once. */
  async add(token: string, referees: RefereeInput[]) {
    const a = await this.byToken(token);
    const open = a.open;
    const request = await this.request(a);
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
      `${created.length} referee(s) named for ${a.kind === 'careers' ? 'outside' : 'Rabotka'} application ${a.id}`,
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
        status === ReferenceStatus.REQUESTED && a.open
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
          OR: [
            { external_application: { status: { notIn: REFERENCES_OPEN } } },
            {
              application: {
                OR: [
                  { status: { notIn: RABOTKA_APPLICATION_OPEN } },
                  { deleted_at: { not: null } },
                ],
              },
            },
          ],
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
          select: {
            external_application: { select: APPLICATION_SELECT },
            application: { select: RABOTKA_SELECT },
          },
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
      const a = candidateOf(r.request);
      if (!a) continue;
      const business = await this.businessOf(a);
      await this.mailReferee(a, business.name, r, true);
      reminded++;
    }
    return reminded;
  }

  // ---------------------------------------------------------------------------

  private whyNot(a: Candidate): string | null {
    if (a.unreachable) return a.unreachable;
    if (!a.open) {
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
    if (!a.open) {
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
    a: Candidate,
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

  /**
   * A Rabotka applicant: a notice in the app and a WhatsApp message, both
   * opening their referees screen. A failed WhatsApp is not a failed request:
   * the notice is there.
   */
  private async tellWorker(a: Candidate, count: number) {
    if (!a.workerId) return;
    const business = await this.businessOf(a);
    const path = rabotkaReferencesPath(a.id);
    notifyProfile(this.events, {
      recipientId: a.workerId,
      actorId: a.job_offer.employer_id,
      input: {
        type: 'REFERENCES_ASKED',
        applicationId: a.id,
        businessName: business.name,
        jobTitle: a.job_offer.title,
        count,
        path: `/${path}`,
      },
    });
    if (!a.phone || !this.dispatcher) return;
    const words = referencesAskedWhatsApp({
      firstName: a.firstName,
      businessName: business.name,
      jobTitle: a.job_offer.title,
      count,
    });
    try {
      await this.dispatcher.send({
        phone: a.phone,
        profileId: a.workerId,
        freeForm: { body: words.body, buttonText: words.button, path },
        template: {
          key: 'referencesAsked',
          params: {
            firstName: a.firstName,
            businessName: business.name,
            jobTitle: a.job_offer.title,
            count: referencesCount(count),
            path,
          },
        },
        body: words.body,
      });
    } catch (err) {
      this.logger.warn(
        `References WhatsApp for ${a.id} not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async businessOf(a: Pick<Candidate, 'job_offer'>) {
    const b = await this.prisma.business.findUnique({
      where: { profile_id: a.job_offer.employer_id },
      select: { name: true, profile: { select: { avatar_url: true } } },
    });
    return { name: b?.name ?? '', logoUrl: b?.profile.avatar_url ?? null };
  }

  private request(c: Pick<Candidate, 'kind' | 'id'>) {
    return this.prisma.referenceRequest.findUnique({
      where: ownerOf(c),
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

  private async owned(
    profileId: string,
    applicationId: string,
    kind: ReferencesKind,
  ): Promise<Candidate> {
    const where = {
      id: applicationId,
      job_offer: { employer_id: profileId },
    };
    const a =
      kind === 'careers'
        ? await this.prisma.externalApplication
            .findFirst({ where, select: APPLICATION_SELECT })
            .then((x) => x && careersCandidate(x))
        : await this.prisma.application
            .findFirst({
              where: { ...where, deleted_at: null },
              select: RABOTKA_SELECT,
            })
            .then((x) => x && rabotkaCandidate(x));
    if (!a) throw new NotFoundException('Candidature introuvable.');
    return a;
  }

  /** A careers status token, or a Rabotka applicant's link. */
  private async byToken(token: string): Promise<Candidate> {
    const careersId = applicationOfStatusToken(token);
    if (careersId) {
      const a = await this.prisma.externalApplication.findUnique({
        where: { id: careersId },
        select: APPLICATION_SELECT,
      });
      if (
        a &&
        a.origin === ExternalApplicationOrigin.CAREERS &&
        !a.job_offer.deleted_at
      ) {
        return careersCandidate(a);
      }
    }
    const rabotkaId = applicationOfRabotkaToken(token);
    if (rabotkaId) {
      const a = await this.prisma.application.findUnique({
        where: { id: rabotkaId },
        select: RABOTKA_SELECT,
      });
      if (a && !a.deleted_at && !a.job_offer.deleted_at) {
        return rabotkaCandidate(a);
      }
    }
    throw new NotFoundException('Ce lien n’est plus valable.');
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
                application: { select: RABOTKA_SELECT },
              },
            },
          },
        })
      : null;
    const a = reference ? candidateOf(reference.request) : null;
    if (!reference || !a || a.job_offer.deleted_at) {
      throw new NotFoundException('Ce lien n’est plus valable.');
    }
    return { reference, application: a };
  }
}
