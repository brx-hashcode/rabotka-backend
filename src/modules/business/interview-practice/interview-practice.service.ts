import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { BaseMessage } from '@langchain/core/messages';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import {
  InterviewPracticeStatus,
  PaymentMethod,
  PaymentRequestStatus,
  PaymentRequestType,
  PaymentStatus,
  PaymentType,
  Prisma,
  WalletTransactionType,
} from '@prisma/client';
import { randomInt } from 'crypto';
import type { DomainEvent } from '../../../common/events/domain/domain-event.catalog';
import { DomainEventBus } from '../../../common/events/domain/domain-event-bus.service';
import { formatOfferMoney } from '../../../common/services/fx/offer-currency';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { INTERVIEW_PRACTICE_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { generatePaymentReference } from '../../../common/utils/payment-reference';
import { AnswerTranscriptionService } from '../../answer-files/answer-transcription.service';
import { audioFileType, MAX_VOICE_BYTES } from '../../answer-files/audio-files';
import { answerSnippet } from '../cv-screening/lenient-answer';
import { MailService } from '../../mail/mail.service';
import { PaymentRequestService } from '../../payment-request/payment-request.service';
import { LlmService } from '../../rag/llm/llm.service';
import { LayoutService } from '../../mail/layout.service';
import { interviewPracticePriceFor } from '../../system-config/interview-practice-prices';
import { SystemConfigService } from '../../system-config/system-config.service';
import { WalletService } from '../../wallet/wallet.service';
import { interviewLanguage } from '../interview/interview-emails';
import { hashToken } from '../interview/interview.service';
import {
  practiceReceiptEmail,
  practiceReceiptSubject,
} from './practice-emails';
import {
  PRACTICE_RETENTION_DAYS,
  practiceAllowance,
  type PracticeAllowance,
} from './practice-allowance';
import {
  contentText,
  debriefMessages,
  fallbackReaction,
  parseDebrief,
  parseQuestions,
  parseReaction,
  PRACTICE_JSON_REMINDER,
  questionMessages,
  reactionMessages,
  type PracticeBrief,
  type PracticeDebrief,
  type PracticeLanguage,
  spokenDebrief,
} from './practice-prompts';
import { PracticeSpeechService } from './practice-speech.service';

/** One answer is two minutes at most; a little more for the recorder's lag. */
export const PRACTICE_MAX_SECONDS = 120;
const LLM_TIMEOUT_MS = 45_000;
/** A reaction is said between two questions: past this, a plain one is said. */
const REACTION_TIMEOUT_MS = 5_000;
/** A reaction is heard once, right after the answer; its audio then goes. */
const REACTION_AUDIO_SECONDS = 10 * 60;
/** Tries at writing a debrief before giving up. */
export const DEBRIEF_ATTEMPTS = 3;
/** Earlier sessions whose questions the AI is told not to ask again. */
const SESSIONS_REMEMBERED = 5;
/** An unpaid link is reused for this long rather than a new one made per tap. */
const PAY_LINK_REUSE_MS = 30 * 60_000;

const INTERVIEW = {
  id: true,
  status: true,
  starts_at: true,
  duration_minutes: true,
  ended_at: true,
  job_title: true,
  mode: true,
  candidate_name: true,
  candidate_email: true,
  business: {
    select: { name: true, profile: { select: { country_code: true } } },
  },
  offer: { select: { description: true, country_code: true } },
  application: {
    select: { worker: { select: { id: true, email: true } } },
  },
} satisfies Prisma.InterviewSelect;

export type PracticeInterviewRow = Prisma.InterviewGetPayload<{
  select: typeof INTERVIEW;
}>;

/** Who asks: the private link (no account), or the worker in the app. */
export type PracticeViewer =
  { kind: 'link' } | { kind: 'worker'; workerId: string };

type Price = { xaf: number; amount: number; currency: string; label: string };

/**
 * « S'entraîner à l'entretien »: a candidate practises their interview with
 * the AI, a few questions said aloud (system-config/practice-questions.ts), answers
 * recorded then transcribed, and a debrief. One free session per
 * invitation; more are bought at the offer's country's price (free where
 * none is set), always capped per day.
 *
 * The candidate's alone: nothing here is read by a business route, and the
 * business is never told a session took place.
 */
@Injectable()
export class InterviewPracticeService implements OnModuleInit {
  private readonly logger = new Logger(InterviewPracticeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly speech: PracticeSpeechService,
    private readonly transcription: AnswerTranscriptionService,
    private readonly systemConfig: SystemConfigService,
    private readonly payments: PaymentRequestService,
    private readonly wallets: WalletService,
    private readonly queues: QueueService,
    private readonly mail: MailService,
    private readonly layout: LayoutService,
    private readonly domainEvents: DomainEventBus,
  ) {}

  onModuleInit(): void {
    this.domainEvents.subscribe({
      consumer: 'interview-practice',
      events: ['payment.approved'],
      handle: (event) => this.onPaymentApproved(event),
    });
  }

  // ── Access ───────────────────────────────────────────────────────────

  /** The invitation behind a private link. */
  async byToken(token: string): Promise<PracticeInterviewRow> {
    const interview = await this.prisma.interview.findUnique({
      where: { token_hash: hashToken(token) },
      select: INTERVIEW,
    });
    if (!interview) {
      throw new NotFoundException(
        'Invitation introuvable ou remplacée par une plus récente.',
      );
    }
    return interview;
  }

  /** One of the worker's own interviews (an application of theirs). */
  async byWorker(id: string, workerId: string): Promise<PracticeInterviewRow> {
    const interview = await this.prisma.interview.findFirst({
      where: { id, application: { worker_id: workerId } },
      select: INTERVIEW,
    });
    if (!interview) throw new NotFoundException('Entretien introuvable');
    return interview;
  }

  // ── Reading ──────────────────────────────────────────────────────────

  /** What the practice card shows: what is left, the price, past sessions. */
  async state(interview: PracticeInterviewRow, viewer: PracticeViewer) {
    const [allowance, price, sessions] = await Promise.all([
      this.allowance(interview),
      this.price(interview),
      this.prisma.interviewPractice.findMany({
        where: { interview_id: interview.id },
        select: {
          id: true,
          created_at: true,
          status: true,
          score: true,
        },
        orderBy: { created_at: 'desc' },
      }),
    ]);
    const inProgress = sessions.find(
      (s) => s.status === InterviewPracticeStatus.IN_PROGRESS,
    );
    const wallet =
      viewer.kind === 'worker' && price
        ? await this.wallets
            .getProfileWalletBalance(viewer.workerId)
            .then((balance) => ({ enough: balance >= price.xaf }))
        : null;
    return {
      ...allowance,
      language: this.language(interview),
      // Of the next session: one paid for has its own number.
      questions: await this.systemConfig.getPracticeQuestions(allowance.paid),
      maxSeconds: PRACTICE_MAX_SECONDS,
      price: price && {
        amount: price.amount,
        currency: price.currency,
        label: price.label,
      },
      wallet,
      inProgressId: inProgress?.id ?? null,
      sessions: sessions.map((s) => ({
        id: s.id,
        createdAt: s.created_at,
        status: s.status,
        score: s.score,
      })),
    };
  }

  /** One session as the candidate sees it. */
  async view(interview: PracticeInterviewRow, practiceId: string) {
    const practice = await this.prisma.interviewPractice.findFirst({
      where: { id: practiceId, interview_id: interview.id },
      include: { answers: { orderBy: { index: 'asc' } } },
    });
    if (!practice) throw new NotFoundException('Séance introuvable');
    const questions = this.questionsOf(practice.questions);
    return {
      id: practice.id,
      status: practice.status,
      language: practice.language,
      createdAt: practice.created_at,
      finishedAt: practice.finished_at,
      questions: questions.map((text, index) => {
        const answer = practice.answers.find((a) => a.index === index);
        return {
          index,
          text,
          answer: answer
            ? { transcript: answer.transcript, seconds: answer.seconds }
            : null,
        };
      }),
      answered: practice.answers.length,
      debrief: (practice.debrief as PracticeDebrief | null) ?? null,
      /** WRITING while the debrief is being written, FAILED when it could not be. */
      debriefStatus: practice.debrief
        ? 'DONE'
        : practice.status === InterviewPracticeStatus.DONE
          ? practice.debrief_attempts >= DEBRIEF_ATTEMPTS
            ? 'FAILED'
            : 'WRITING'
          : null,
    };
  }

  /** A question said aloud (MP3), or 404 for the page to use its own voice. */
  async questionAudio(
    interview: PracticeInterviewRow,
    practiceId: string,
    index: number,
  ): Promise<Buffer> {
    const practice = await this.prisma.interviewPractice.findFirst({
      where: { id: practiceId, interview_id: interview.id },
      select: { id: true, questions: true },
    });
    const text = practice && this.questionsOf(practice.questions)[index];
    if (!practice || !text) throw new NotFoundException('Question introuvable');
    const audio = await this.speech.speak(`${practice.id}:${index}`, text);
    if (!audio) throw new NotFoundException('Pas de voix pour cette question');
    return audio;
  }

  /**
   * The reaction to an answer said aloud (MP3), made with the answer; 404
   * for the page to say the `reaction` text with its own voice.
   */
  async reactionAudio(
    interview: PracticeInterviewRow,
    practiceId: string,
    index: number,
  ): Promise<Buffer> {
    const practice = await this.prisma.interviewPractice.findFirst({
      where: { id: practiceId, interview_id: interview.id },
      select: { id: true },
    });
    const audio = practice
      ? await this.speech.cached(`${practice.id}:r${index}`)
      : null;
    if (!audio) throw new NotFoundException('Pas de voix pour cette réaction');
    return audio;
  }

  /** The debrief said aloud (MP3), or 404 for the page to use its own voice. */
  async debriefAudio(
    interview: PracticeInterviewRow,
    practiceId: string,
  ): Promise<Buffer> {
    const practice = await this.prisma.interviewPractice.findFirst({
      where: { id: practiceId, interview_id: interview.id },
      select: { id: true, language: true, debrief: true },
    });
    const debrief = practice?.debrief as PracticeDebrief | null | undefined;
    if (!practice || !debrief) throw new NotFoundException('Bilan introuvable');
    const audio = await this.speech.speak(
      `${practice.id}:debrief`,
      spokenDebrief(debrief, practice.language === 'en' ? 'en' : 'fr'),
    );
    if (!audio) throw new NotFoundException('Pas de voix pour ce bilan');
    return audio;
  }

  // ── A session ────────────────────────────────────────────────────────

  /** Starts a session: its questions are written for it, fresh. */
  async start(interview: PracticeInterviewRow) {
    const before = await this.allowance(interview);
    if (before.block === 'IN_PROGRESS') {
      const current = await this.inProgress(interview.id);
      if (current) return this.view(interview, current.id);
    }
    this.assertCanStart(before);

    const language = this.language(interview);
    // Introduced once (the first question answered): never asked again.
    const introduced = !!(await this.prisma.interviewPracticeAnswer.findFirst({
      where: {
        index: 0,
        transcript: { not: '' },
        practice: { interview_id: interview.id },
      },
      select: { id: true },
    }));
    // Read now: the session keeps this count even if the setting changes.
    const count = await this.systemConfig.getPracticeQuestions(before.paid);
    const questions = await this.writeQuestions(
      {
        ...this.brief(interview, language),
        introduced,
        asked: await this.askedBefore(interview.id),
      },
      count,
    );

    // Checked again under a lock: two taps, or two tabs, start one session.
    const id = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, interview.id);
      const again = await this.allowance(interview, tx);
      if (again.block === 'IN_PROGRESS') {
        return (await this.inProgress(interview.id, tx))!.id;
      }
      this.assertCanStart(again);
      const created = await tx.interviewPractice.create({
        data: {
          interview_id: interview.id,
          language,
          questions: questions.map((text) => ({ text })),
        },
        select: { id: true },
      });
      return created.id;
    });
    // The questions said aloud ahead, one after the other: none waits for its voice.
    void this.speakAhead(id, questions);
    return this.view(interview, id);
  }

  /** The questions of the invitation's latest sessions. */
  private async askedBefore(interviewId: string): Promise<string[]> {
    const sessions = await this.prisma.interviewPractice.findMany({
      where: { interview_id: interviewId },
      select: { questions: true },
      orderBy: { created_at: 'desc' },
      take: SESSIONS_REMEMBERED,
    });
    return sessions
      .flatMap((s) => this.questionsOf(s.questions))
      .filter(Boolean);
  }

  private async speakAhead(practiceId: string, questions: string[]) {
    for (const [index, text] of questions.entries()) {
      await this.speech.speak(`${practiceId}:${index}`, text);
    }
  }

  /** An answer, recorded: transcribed now, the recording dropped. */
  /**
   * `reaction`: what the recruiter says before the next question, null for
   * an answer already taken.
   */
  async answer(
    interview: PracticeInterviewRow,
    practiceId: string,
    index: number,
    file: Express.Multer.File | undefined,
    seconds: number,
  ) {
    const practice = await this.prisma.interviewPractice.findFirst({
      where: { id: practiceId, interview_id: interview.id },
      select: {
        id: true,
        status: true,
        language: true,
        questions: true,
        _count: { select: { answers: true } },
      },
    });
    if (!practice) throw new NotFoundException('Séance introuvable');
    if (practice.status !== InterviewPracticeStatus.IN_PROGRESS) {
      throw new ConflictException('Cette séance est terminée.');
    }
    if (index !== practice._count.answers) {
      // Already answered (a retry): the session as it is now.
      if (index < practice._count.answers)
        return { ...(await this.view(interview, practiceId)), reaction: null };
      throw new BadRequestException('Répondez aux questions dans l’ordre.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('Enregistrez votre réponse.');
    }
    if (file.size > MAX_VOICE_BYTES) {
      throw new BadRequestException('Cet enregistrement dépasse 8 Mo.');
    }
    const type = audioFileType(file.buffer);
    if (!type) {
      throw new BadRequestException(
        'Ce fichier n’est pas un enregistrement audio.',
      );
    }

    let transcript: string;
    try {
      transcript = await this.transcription.transcribe(file.buffer, type);
    } catch (err) {
      this.logger.warn(
        `Practice answer not transcribed (${practiceId}#${index}): ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException(
        'Votre réponse n’a pas pu être transcrite. Réessayez.',
      );
    }

    const count = this.questionsOf(practice.questions).length;
    const last = index === count - 1;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.interviewPracticeAnswer.create({
          data: {
            practice_id: practiceId,
            index,
            transcript: transcript.slice(0, 4000),
            seconds: Math.max(
              0,
              Math.min(PRACTICE_MAX_SECONDS, Math.round(seconds) || 0),
            ),
          },
        });
        if (last) {
          await tx.interviewPractice.update({
            where: { id: practiceId },
            data: {
              status: InterviewPracticeStatus.DONE,
              finished_at: new Date(),
            },
          });
        }
      });
    } catch (err) {
      // The same answer sent twice: the first one stays.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return { ...(await this.view(interview, practiceId)), reaction: null };
      }
      throw err;
    }
    if (last) {
      await this.queues
        .addJob(
          INTERVIEW_PRACTICE_QUEUE,
          { practiceId },
          { jobId: `debrief-${practiceId}` },
        )
        .catch((err: unknown) =>
          this.logger.warn(
            `Debrief not queued for ${practiceId}: ${String(err)}`,
          ),
        );
      await this.speech.forget(practiceId, count);
    }
    const reaction = await this.react(
      interview,
      practice,
      index,
      transcript,
      last,
    );
    return { ...(await this.view(interview, practiceId)), reaction };
  }

  /**
   * What the recruiter says to an answer before the next question (« Merci,
   * c'est très clair. »), said aloud ahead: written by the AI, or a plain one
   * when it is slow or fails.
   */
  private async react(
    interview: PracticeInterviewRow,
    practice: { id: string; language: string; questions: Prisma.JsonValue },
    index: number,
    transcript: string,
    last: boolean,
  ): Promise<string> {
    const language: PracticeLanguage = practice.language === 'en' ? 'en' : 'fr';
    const plain = fallbackReaction(transcript, index, last, language);
    const question = this.questionsOf(practice.questions)[index] ?? '';
    const said =
      transcript.trim().split(/\s+/).length < 3
        ? plain
        : await this.llm
            .invoke(
              reactionMessages(
                this.brief(interview, language),
                question,
                transcript,
                last,
              ),
              {
                tier: 'cheap',
                timeoutMs: REACTION_TIMEOUT_MS,
                correlationId: 'practice-reaction',
              },
            )
            .then((r) => parseReaction(contentText(r.output.content)) ?? plain)
            .catch((err: unknown) => {
              this.logger.warn(
                `Practice reaction failed (${practice.id}#${index}): ${String(err)}`,
              );
              return plain;
            });
    await this.speech.speak(
      `${practice.id}:r${index}`,
      said,
      REACTION_AUDIO_SECONDS,
    );
    return said;
  }

  // ── Buying a session ─────────────────────────────────────────────────

  /**
   * A mobile-money link for one more session: without an account from the
   * invitation link (the receipt goes to the invitation's address), or a
   * worker's own. Only when the free one is used and none is left.
   */
  async buy(interview: PracticeInterviewRow, viewer: PracticeViewer) {
    const price = await this.assertMustPay(interview);
    const payerId = viewer.kind === 'worker' ? viewer.workerId : null;

    const pending = await this.prisma.paymentRequest.findFirst({
      where: {
        interview_id: interview.id,
        request_type: PaymentRequestType.INTERVIEW_PRACTICE,
        profile_id: payerId,
        status: {
          in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.REJECTED],
        },
        amount: price.xaf,
        created_at: { gte: new Date(Date.now() - PAY_LINK_REUSE_MS) },
        deleted_at: null,
      },
      select: { token: true },
      orderBy: { created_at: 'desc' },
    });
    if (pending) return { payToken: pending.token };

    const language = this.language(interview);
    const payToken = await this.payments.createPaymentUrl(
      payerId,
      price.xaf,
      language === 'en'
        ? `Interview practice — ${interview.job_title}`
        : `Entraînement à l’entretien — ${interview.job_title}`,
      PaymentRequestType.INTERVIEW_PRACTICE,
      {
        interviewId: interview.id,
        payerEmail: payerId ? null : this.candidateEmail(interview),
        urlFor: (token) => token,
      },
    );
    return { payToken };
  }

  /** A worker pays one more session from their wallet, at once. */
  async buyWithWallet(interview: PracticeInterviewRow, workerId: string) {
    const price = await this.assertMustPay(interview);
    const [profileWallet, systemWallet] = await Promise.all([
      this.wallets.getOrCreateProfileWallet(workerId),
      this.wallets.getOrCreateSystemWallet(),
    ]);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, interview.id);
      // Bought meanwhile (another tap, a mobile-money payment): nothing more.
      if ((await this.allowance(interview, tx)).block !== 'PAY') return;
      const debited = await tx.wallet.updateMany({
        where: { id: profileWallet.id, balance: { gte: price.xaf } },
        data: { balance: { decrement: price.xaf } },
      });
      if (debited.count === 0) {
        throw new BadRequestException(
          'Solde insuffisant dans votre portefeuille',
        );
      }
      const purchase = await tx.interviewPracticePurchase.create({
        data: {
          interview_id: interview.id,
          amount: price.xaf,
          method: PaymentMethod.WALLET,
        },
      });
      await tx.walletTransaction.create({
        data: {
          wallet_id: profileWallet.id,
          type: WalletTransactionType.INTERVIEW_PRACTICE_DEBIT,
          amount: price.xaf,
          reference_type: 'interview_practice_purchase',
          reference_id: purchase.id,
        },
      });
      await tx.wallet.update({
        where: { id: systemWallet.id },
        data: { balance: { increment: price.xaf } },
      });
      await tx.walletTransaction.create({
        data: {
          wallet_id: systemWallet.id,
          type: WalletTransactionType.INTERVIEW_PRACTICE_PAYMENT,
          amount: price.xaf,
          reference_type: 'interview_practice_purchase',
          reference_id: purchase.id,
        },
      });
      await tx.payment.create({
        data: {
          type: PaymentType.INTERVIEW_PRACTICE,
          profile_id: workerId,
          amount: price.xaf,
          payment_method: PaymentMethod.WALLET,
          transaction_id: generatePaymentReference(),
          status: PaymentStatus.COMPLETED,
          paid_at: new Date(),
          description: `Entraînement à l’entretien — ${interview.job_title}`,
        },
      });
    });
    return this.state(interview, { kind: 'worker', workerId });
  }

  /**
   * A paid mobile-money link: one more session, once per payment (the
   * webhook and the poller may both report it). Without an account, the
   * receipt goes to the invitation's address.
   */
  async onPaymentApproved(
    event: DomainEvent<'payment.approved'>,
  ): Promise<void> {
    const { paymentRequestId, requestType } = event.payload;
    if (requestType !== PaymentRequestType.INTERVIEW_PRACTICE) return;
    const request = await this.prisma.paymentRequest.findUnique({
      where: { id: paymentRequestId },
      select: {
        id: true,
        status: true,
        amount: true,
        interview_id: true,
        profile_id: true,
        payer_email: true,
        charged_amount: true,
        charged_currency: true,
        payment_reference: true,
        updated_at: true,
      },
    });
    if (
      !request ||
      request.status !== PaymentRequestStatus.APPROVED ||
      !request.interview_id
    ) {
      this.logger.warn(
        `Payment request ${paymentRequestId} is not a paid practice session`,
      );
      return;
    }
    try {
      await this.prisma.interviewPracticePurchase.create({
        data: {
          interview_id: request.interview_id,
          payment_request_id: request.id,
          amount: request.amount ?? 0,
          method: PaymentMethod.MOBILE_MONEY,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return; // Already granted: this event was delivered again.
      }
      throw err;
    }
    if (!request.profile_id && request.payer_email) {
      await this.sendReceipt(request).catch((err: unknown) =>
        this.logger.warn(
          `Practice receipt not sent for ${request.id}: ${String(err)}`,
        ),
      );
    }
  }

  // ── The debrief, in the background ───────────────────────────────────

  /** Writes a finished session's debrief; false when there was nothing to do. */
  async writeDebrief(practiceId: string): Promise<boolean> {
    const claimed = await this.prisma.interviewPractice.updateMany({
      where: {
        id: practiceId,
        status: InterviewPracticeStatus.DONE,
        debrief: { equals: Prisma.DbNull },
        debrief_attempts: { lt: DEBRIEF_ATTEMPTS },
      },
      data: { debrief_attempts: { increment: 1 } },
    });
    if (claimed.count === 0) return false;
    const practice = await this.prisma.interviewPractice.findUnique({
      where: { id: practiceId },
      include: {
        answers: { orderBy: { index: 'asc' } },
        interview: { select: INTERVIEW },
      },
    });
    if (!practice) return false;
    const language = practice.language === 'en' ? 'en' : 'fr';
    const brief = this.brief(practice.interview, language);
    const questions = this.questionsOf(practice.questions);
    const messages = debriefMessages(brief, questions, practice.answers);
    const debrief = await this.askJson(
      messages,
      language,
      (raw) => parseDebrief(raw, questions.length),
      `practice-debrief:${practiceId}`,
    );
    if (!debrief) {
      this.logger.warn(`Practice debrief unreadable for ${practiceId}`);
      return false;
    }
    await this.prisma.interviewPractice.update({
      where: { id: practiceId },
      data: { debrief, score: debrief.score },
    });
    // Said aloud ahead, so the page can play it the moment the debrief shows.
    void this.speech
      .speak(`${practiceId}:debrief`, spokenDebrief(debrief, language))
      .catch(() => undefined);
    return true;
  }

  /** Debriefs that failed or were never queued, tried again; old sessions deleted. */
  async sweep(): Promise<{ debriefs: number; deleted: number }> {
    const stale = await this.prisma.interviewPractice.findMany({
      where: {
        status: InterviewPracticeStatus.DONE,
        debrief: { equals: Prisma.DbNull },
        debrief_attempts: { lt: DEBRIEF_ATTEMPTS },
        finished_at: { lt: new Date(Date.now() - 2 * 60_000) },
      },
      select: { id: true },
      take: 10,
    });
    let debriefs = 0;
    for (const p of stale) {
      if (await this.writeDebrief(p.id).catch(() => false)) debriefs++;
    }
    const cutoff = new Date(
      Date.now() - PRACTICE_RETENTION_DAYS * 24 * 3600 * 1000,
    );
    const { count: deleted } = await this.prisma.interviewPractice.deleteMany({
      where: { interview: { starts_at: { lt: cutoff } } },
    });
    return { debriefs, deleted };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async allowance(
    interview: PracticeInterviewRow,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<PracticeAllowance> {
    const [sessions, purchases, price] = await Promise.all([
      db.interviewPractice.findMany({
        where: { interview_id: interview.id },
        select: { created_at: true, status: true },
      }),
      db.interviewPracticePurchase.findMany({
        where: { interview_id: interview.id },
        select: { created_at: true },
      }),
      this.priceXaf(interview),
    ]);
    return practiceAllowance({
      interview,
      sessions: sessions.map((s) => s.created_at),
      inProgress: sessions.some(
        (s) => s.status === InterviewPracticeStatus.IN_PROGRESS,
      ),
      purchases: purchases.map((p) => p.created_at),
      price,
      now: new Date(),
    });
  }

  private assertCanStart(a: PracticeAllowance): void {
    if (a.canStart) return;
    switch (a.block) {
      case 'CLOSED':
        throw new ConflictException(
          'L’entraînement n’est plus ouvert pour cet entretien.',
        );
      case 'DAILY_CAP':
        throw new ConflictException(
          'Vous vous êtes déjà entraîné 3 fois aujourd’hui. Revenez demain.',
        );
      case 'PAY':
        throw new ConflictException(
          'Votre séance gratuite est utilisée : achetez une nouvelle séance.',
        );
      default:
        throw new ConflictException('Une séance est déjà en cours.');
    }
  }

  /** The price to pay now; refuses when nothing needs buying. */
  private async assertMustPay(interview: PracticeInterviewRow): Promise<Price> {
    const [allowance, price] = await Promise.all([
      this.allowance(interview),
      this.price(interview),
    ]);
    if (allowance.block !== 'PAY' || !price) {
      throw new ConflictException(
        allowance.block === 'CLOSED'
          ? 'L’entraînement n’est plus ouvert pour cet entretien.'
          : 'Vous avez déjà une séance à faire : pas besoin d’en acheter une.',
      );
    }
    return price;
  }

  private countryOf(interview: PracticeInterviewRow): string | null {
    return (
      interview.offer?.country_code ??
      interview.business.profile.country_code ??
      null
    );
  }

  private async priceXaf(
    interview: PracticeInterviewRow,
  ): Promise<number | null> {
    const table = await this.systemConfig.getInterviewPracticePrices();
    return interviewPracticePriceFor(table, this.countryOf(interview));
  }

  /** The price in XAF and as the country's payers see it. */
  private async price(interview: PracticeInterviewRow): Promise<Price | null> {
    const xaf = await this.priceXaf(interview);
    if (xaf === null) return null;
    const country = this.countryOf(interview);
    const local = country
      ? await this.payments.localPricesFor(country, [xaf]).catch(() => null)
      : null;
    const amount = local?.prices[0]?.amount ?? xaf;
    const currency = local?.currency ?? 'XAF';
    return { xaf, amount, currency, label: formatOfferMoney(amount, currency) };
  }

  private language(interview: PracticeInterviewRow): PracticeLanguage {
    return interviewLanguage(interview) === 'en' ? 'en' : 'fr';
  }

  private brief(
    interview: PracticeInterviewRow,
    language: PracticeLanguage,
  ): PracticeBrief {
    return {
      language,
      jobTitle: interview.job_title,
      businessName: interview.business.name,
      mode: interview.mode,
      description: interview.offer?.description ?? null,
    };
  }

  private candidateEmail(interview: PracticeInterviewRow): string | null {
    return interview.application
      ? interview.application.worker.email
      : interview.candidate_email;
  }

  private inProgress(
    interviewId: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    return db.interviewPractice.findFirst({
      where: {
        interview_id: interviewId,
        status: InterviewPracticeStatus.IN_PROGRESS,
      },
      select: { id: true },
    });
  }

  /** Serialises starts and purchases of one invitation. */
  private async lock(tx: Prisma.TransactionClient, interviewId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`interview-practice:${interviewId}`}))`;
  }

  private questionsOf(raw: Prisma.JsonValue): string[] {
    return Array.isArray(raw)
      ? raw.map((q) =>
          q &&
          typeof q === 'object' &&
          'text' in q &&
          typeof q.text === 'string'
            ? q.text
            : '',
        )
      : [];
  }

  private async writeQuestions(
    brief: PracticeBrief,
    count: number,
  ): Promise<string[]> {
    const questions = await this.askJson(
      questionMessages(brief, randomInt(1, 10_000), count),
      brief.language,
      (raw) => parseQuestions(raw, count),
      'practice-questions',
    ).catch((err: unknown) => {
      this.logger.warn(`Practice questions failed: ${String(err)}`);
      return null;
    });
    if (!questions) {
      throw new ServiceUnavailableException(
        'Les questions n’ont pas pu être préparées. Réessayez dans un instant.',
      );
    }
    return questions;
  }

  /** Asks, reads the JSON, and asks once more when it can't be read. */
  private async askJson<T>(
    messages: BaseMessage[],
    language: PracticeLanguage,
    parse: (raw: string) => T | null,
    correlationId: string,
  ): Promise<T | null> {
    const options = {
      tier: 'writing' as const,
      timeoutMs: LLM_TIMEOUT_MS,
      correlationId,
    };
    const first = contentText(
      (await this.llm.invoke(messages, options)).output.content,
    );
    const parsed = parse(first);
    if (parsed) return parsed;
    const again = contentText(
      (
        await this.llm.invoke(
          [
            ...messages,
            new AIMessage(first),
            new HumanMessage(PRACTICE_JSON_REMINDER[language]),
          ],
          options,
        )
      ).output.content,
    );
    const second = parse(again);
    if (!second) {
      this.logger.warn(
        `${correlationId}: unreadable answer: ${answerSnippet(again)}`,
      );
    }
    return second;
  }

  private async sendReceipt(request: {
    id: string;
    interview_id: string | null;
    payer_email: string | null;
    amount: Prisma.Decimal | null;
    charged_amount: Prisma.Decimal | null;
    charged_currency: string | null;
    payment_reference: string | null;
    updated_at: Date;
  }): Promise<void> {
    if (!request.interview_id || !request.payer_email) return;
    const interview = await this.prisma.interview.findUnique({
      where: { id: request.interview_id },
      select: INTERVIEW,
    });
    if (!interview) return;
    const language = this.language(interview);
    const charged =
      request.charged_currency && request.charged_amount != null
        ? {
            amount: Number(request.charged_amount),
            currency: request.charged_currency,
          }
        : { amount: Number(request.amount ?? 0), currency: 'XAF' };
    const subject = practiceReceiptSubject(language);
    await this.mail.sendMail({
      to: request.payer_email,
      subject,
      html: await this.layout.wrap(
        practiceReceiptEmail(
          {
            name: interview.candidate_name,
            jobTitle: interview.job_title,
            businessName: interview.business.name,
            ...charged,
            paidAt: request.updated_at,
            reference: request.payment_reference ?? request.id,
          },
          language,
        ),
        { previewText: subject },
      ),
    });
  }
}
