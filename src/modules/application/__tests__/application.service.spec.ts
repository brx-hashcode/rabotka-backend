import { AdminCacheService } from '../../../common/services/cache/admin-cache.service';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ApplicationService } from '../application.service';
import { SELF_CANCELLED_MESSAGE } from '../application.constants';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { BotNotificationService } from '../../bot/services/bot-notification.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { inAppNotifications } from '../../profile-notification/__tests__/in-app-notifications';
import { ContactUnlockService } from '../../contact-unlock/contact-unlock.service';
import { ContractService } from '../../contract/contract.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { MatchingService } from '../../matching/matching.service';
import { InteractionEventService } from '../../recommendation-engine/interaction-event.service';
import { JobEventsGateway } from '../../ws-notifications/job-events.gateway';
import {
  ApplicationStatus,
  AssignmentStatus,
  EmploymentType,
  JobOfferStatus,
  PaymentFlow,
} from '@prisma/client';

/** The configured `fees.late_cancellation_penalty_fcfa`, mocked below. */
const LATE_CANCELLATION_PENALTY_FCFA = 5000;

const JOB_OFFER_ID = 'offer-uuid-1';
const WORKER_ID = 'worker-uuid-1';
const EMPLOYER_ID = 'employer-uuid-1';
const APPLICATION_ID = 'app-uuid-1';

function hoursFromNow(h: number): Date {
  return new Date(Date.now() + h * 60 * 60 * 1000);
}

const mockJobOffer = {
  id: JOB_OFFER_ID,
  title: 'Plombier',
  description: 'Réparation urgente',
  scheduled_at: hoursFromNow(5),
  amount: 15000,
  payment_flow: PaymentFlow.DAILY,
  employment_type: EmploymentType.MISSION,
  address: '123 Avenue de la Paix',
  note: null,
  quantity: 1,
  status: JobOfferStatus.ACTIVE,
  employer_id: EMPLOYER_ID,
  created_at: new Date(),
  updated_at: new Date(),
  employer: {
    id: EMPLOYER_ID,
    first_name: 'John',
    last_name: 'Doe',
    phone: '+242000000',
    email: 'employer@test.com',
    profile_type: 'EMPLOYER',
    status: 'ACTIVE',
  },
};

const mockWorker = {
  id: WORKER_ID,
  status: 'ACTIVE',
  profile_type: 'WORKER',
  verification_status: 'VERIFIED',
};

const mockApplication = {
  id: APPLICATION_ID,
  job_offer_id: JOB_OFFER_ID,
  worker_id: WORKER_ID,
  status: ApplicationStatus.PENDING,
  cancelled_at: null,
  cancellation_reason: null,
  penalty_applied: false,
  penalty_amount: null,
  created_at: new Date(),
  updated_at: new Date(),
  job_offer: mockJobOffer,
  worker: {
    id: WORKER_ID,
    first_name: 'Jane',
    last_name: 'Doe',
    phone: '+242111111',
    email: 'worker@test.com',
    description: 'Worker description',
    reliability_score: 100,
    verification_status: 'VERIFIED',
    avatar_url: null,
  },
};

describe('ApplicationService', () => {
  let service: ApplicationService;
  let prisma: jest.Mocked<PrismaService>;
  let botNotification: jest.Mocked<BotNotificationService>;
  let testingModule: TestingModule;

  beforeEach(async () => {
    const mockPrismaService = {
      jobOffer: { findUnique: jest.fn(), update: jest.fn() },
      offerQuestion: { findMany: jest.fn().mockResolvedValue([]) },
      profile: { findUnique: jest.fn(), update: jest.fn() },
      penalty: {
        count: jest.fn(),
        create: jest.fn(),
        upsert: jest.fn().mockResolvedValue({}),
        aggregate: jest
          .fn()
          .mockResolvedValue({ _count: 0, _sum: { amount: 0 } }),
      },
      application: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        count: jest.fn(),
      },
      payment: { create: jest.fn() },
      externalApplication: { count: jest.fn().mockResolvedValue(0) },
      assignment: {
        create: jest.fn(),
        updateMany: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      rating: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
        aggregate: jest
          .fn()
          .mockResolvedValue({ _avg: { score: 4.5 }, _count: { score: 4 } }),
      },
      $executeRaw: jest.fn().mockResolvedValue(0),
      $transaction: jest.fn().mockImplementation((arg: unknown) => {
        if (typeof arg === 'function') {
          // Interactive transaction: call with mockPrismaService as tx
          return arg(mockPrismaService);
        }
        // Array transaction: resolve with empty results
        return Promise.resolve([]);
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        {
          // Pass-through cache: the loader always runs, so these specs keep
          // exercising the real queries rather than a cached value.
          provide: AdminCacheService,
          useValue: {
            wrap: (_k: string, _t: number, loader: () => unknown) => loader(),
            listKey: (e: string) => e,
            dashboardKey: (e: string) => e,
            invalidate: jest.fn(),
          },
        },
        ApplicationService,
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: BotNotificationService,
          useValue: {
            sendNewApplicationToEmployer: jest
              .fn()
              .mockResolvedValue(undefined),
            sendApplicationAcceptedToWorker: jest
              .fn()
              .mockResolvedValue(undefined),
            sendApplicationRejectedToWorker: jest
              .fn()
              .mockResolvedValue(undefined),
            sendCancellationToEmployer: jest.fn().mockResolvedValue(undefined),
            sendCancellationToWorker: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: ContactUnlockService,
          useValue: { initiateUnlock: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: ContractService,
          useValue: { create: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: SystemConfigService,
          useValue: {
            // Unverified workers may apply (the default).
            unverifiedCanWork: jest.fn().mockResolvedValue(true),
            getFees: jest.fn().mockResolvedValue({
              contactUnlockFee: 500,
              cancellationThresholdHours: 4,
              lateCancellationPenaltyFcfa: LATE_CANCELLATION_PENALTY_FCFA,
              lateCancellationScoreDeduction: 5,
              reliabilityScoreMin: 50,
              employerLateCancelScoreDeduction: 5,
              billingBlockThreshold: 2,
              penaltySuspensionThreshold: 3,
              penaltyHardBlockDays: 3,
              maxDailyApplications: 10,
              completionScoreReward: 1,
              ratingScoreDeltas: { 1: -4, 2: -2, 3: 0, 4: 1, 5: 3 },
            }),
            getPenaltyHardBlockDays: jest.fn().mockResolvedValue(3),
          },
        },
        {
          provide: MatchingService,
          useValue: {
            refreshMatchesForJobOffer: jest.fn().mockResolvedValue(undefined),
            indexWorkerProfile: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          // Push that keeps the counterparty's screen in sync; irrelevant to
          // these assertions, but the service depends on it.
          provide: JobEventsGateway,
          useValue: { emitJobChanged: jest.fn() },
        },
        {
          provide: InteractionEventService,
          useValue: {
            record: jest.fn().mockResolvedValue(undefined),
            recordMany: jest.fn().mockResolvedValue(0),
          },
        },
      ],
    }).compile();

    service = module.get<ApplicationService>(ApplicationService);
    prisma = module.get(PrismaService);
    botNotification = module.get(BotNotificationService);
    testingModule = module;
  });

  describe('rejectPendingApplicants()', () => {
    it('rejects PENDING/VIEWED/WAITING_PAYMENT applicants and returns their ids', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'a1' },
        { id: 'a2' },
      ]);

      const ids = await service.rejectPendingApplicants(JOB_OFFER_ID);

      expect(ids).toEqual(['a1', 'a2']);
      expect(prisma.application.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['a1', 'a2'] } },
          data: expect.objectContaining({
            status: ApplicationStatus.REJECTED,
            // Must be AUTO_FILL: these applicants were closed out because the
            // offer is no longer open, not turned down. Marking them EMPLOYER
            // would feed the recommender false negatives and eventually ban a
            // worker from their own trade.
            rejection_source: 'AUTO_FILL',
            rejected_at: expect.any(Date),
          }),
        }),
      );
    });

    it('is a no-op (no update) when there are no leftover applicants', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValueOnce([]);

      const ids = await service.rejectPendingApplicants(JOB_OFFER_ID);

      expect(ids).toEqual([]);
      expect(prisma.application.updateMany).not.toHaveBeenCalled();
    });

    it('excludes the given application id from rejection', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValueOnce([]);

      await service.rejectPendingApplicants(JOB_OFFER_ID, {
        excludeApplicationId: APPLICATION_ID,
      });

      expect(prisma.application.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { not: APPLICATION_ID },
          }),
        }),
      );
    });

    it('notifyRejectedApplicants sends a rejection to each worker', () => {
      service.notifyRejectedApplicants(['a1', 'a2']);
      expect(
        botNotification.sendApplicationRejectedToWorker,
      ).toHaveBeenCalledWith('a1');
      expect(
        botNotification.sendApplicationRejectedToWorker,
      ).toHaveBeenCalledWith('a2');
    });
  });

  describe('applyRatingToReliability()', () => {
    const makeTx = (currentScore: number | null) => ({
      profile: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ reliability_score: currentScore }),
        update: jest.fn().mockResolvedValue({}),
      },
    });

    it('raises the score by the 5★ delta (clamped at 100)', async () => {
      const tx = makeTx(98);
      await service.applyRatingToReliability(tx as any, WORKER_ID, 5); // +3 → 100
      expect(tx.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: WORKER_ID },
          data: { reliability_score: 100 },
        }),
      );
    });

    it('lowers the score by the 1★ delta (clamped at floor 50)', async () => {
      const tx = makeTx(52);
      await service.applyRatingToReliability(tx as any, WORKER_ID, 1); // -4 → 50 (floor)
      expect(tx.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { reliability_score: 50 },
        }),
      );
    });

    it('does nothing for a neutral 3★ (delta 0)', async () => {
      const tx = makeTx(80);
      await service.applyRatingToReliability(tx as any, WORKER_ID, 3);
      expect(tx.profile.update).not.toHaveBeenCalled();
    });
  });

  describe('rateAssignment()', () => {
    const ASSIGNMENT_ID = 'assign-uuid-1';
    const completedAssignment = {
      status: 'COMPLETED',
      worker_id: WORKER_ID,
      job_offer: { employer_id: EMPLOYER_ID },
    };

    it('feeds the worker reliability when the employer rates on first rating', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce(
        completedAssignment,
      );
      (prisma.rating.findUnique as jest.Mock).mockResolvedValueOnce(null);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValueOnce({
        reliability_score: 90,
      });

      await service.rateAssignment(ASSIGNMENT_ID, EMPLOYER_ID, 5); // +3

      expect(prisma.rating.upsert).toHaveBeenCalled();
      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: WORKER_ID },
          data: { reliability_score: 93 },
        }),
      );
    });

    it('does NOT feed reliability on a re-rating (already rated)', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce(
        completedAssignment,
      );
      (prisma.rating.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'existing',
      });

      await service.rateAssignment(ASSIGNMENT_ID, EMPLOYER_ID, 2);

      // Only the ratee-aggregate profile.update runs, never a reliability bump.
      const reliabilityUpdate = (
        prisma.profile.update as jest.Mock
      ).mock.calls.find((c) => c[0]?.data?.reliability_score !== undefined);
      expect(reliabilityUpdate).toBeUndefined();
    });

    it('does NOT feed reliability when the worker rates the employer', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce(
        completedAssignment,
      );
      (prisma.rating.findUnique as jest.Mock).mockResolvedValueOnce(null);

      await service.rateAssignment(ASSIGNMENT_ID, WORKER_ID, 5);

      const reliabilityUpdate = (
        prisma.profile.update as jest.Mock
      ).mock.calls.find((c) => c[0]?.data?.reliability_score !== undefined);
      expect(reliabilityUpdate).toBeUndefined();
    });

    it('tells the ratee about a first rating, in either direction', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce({
        ...completedAssignment,
        application_id: 'app-9',
        job_offer_id: 'offer-9',
      });
      (prisma.rating.findUnique as jest.Mock).mockResolvedValueOnce(null);

      await service.rateAssignment(ASSIGNMENT_ID, WORKER_ID, 4);

      const emit = testingModule.get(EventEmitter2).emit as jest.Mock;
      const [payload] = inAppNotifications(emit, 'MISSION_RATED');
      expect(payload).toMatchObject({
        recipientId: EMPLOYER_ID,
        actorId: WORKER_ID,
        input: { score: 4, rateeRole: 'EMPLOYER', jobOfferId: 'offer-9' },
      });
    });

    it('stays quiet on a re-rating', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce(
        completedAssignment,
      );
      (prisma.rating.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'existing',
      });

      await service.rateAssignment(ASSIGNMENT_ID, EMPLOYER_ID, 2);

      const emit = testingModule.get(EventEmitter2).emit as jest.Mock;
      expect(inAppNotifications(emit, 'MISSION_RATED')).toHaveLength(0);
    });

    it('rejects a rater who is neither the worker nor the employer', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce(
        completedAssignment,
      );
      await expect(
        service.rateAssignment(ASSIGNMENT_ID, 'stranger', 4),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects when the assignment is not yet completed', async () => {
      (prisma.assignment.findUnique as jest.Mock).mockResolvedValueOnce({
        ...completedAssignment,
        status: 'CONFIRMED',
      });
      await expect(
        service.rateAssignment(ASSIGNMENT_ID, EMPLOYER_ID, 4),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a score outside 1–5', async () => {
      await expect(
        service.rateAssignment(ASSIGNMENT_ID, EMPLOYER_ID, 6),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('create()', () => {
    beforeEach(() => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(mockJobOffer);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockWorker);
      (prisma.penalty.count as jest.Mock).mockResolvedValue(0);
      (prisma.application.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.application.count as jest.Mock).mockResolvedValue(0);
      (prisma.application.create as jest.Mock).mockResolvedValue({
        ...mockApplication,
        job_offer: mockJobOffer,
      });
    });

    it("refuses a new application once a CDI's deadline has passed", async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        employment_type: 'CDI',
        scheduled_at: new Date(Date.now() - 60_000),
      });
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        'date limite de candidature',
      );
    });

    it('accepts one before the deadline', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        employment_type: 'CDI',
        scheduled_at: new Date(Date.now() + 86_400_000),
      });
      await expect(
        service.create(JOB_OFFER_ID, WORKER_ID),
      ).resolves.toBeDefined();
    });

    it('notifies the employer exactly once, whatever the channel', async () => {
      // This used to fire only from the WhatsApp apply flow, so a worker
      // applying on the web produced no notification at all. It lives here now,
      // and the bot flow no longer calls it — so exactly one is sent either way.
      await service.create(JOB_OFFER_ID, WORKER_ID);
      expect(
        botNotification.sendNewApplicationToEmployer,
      ).toHaveBeenCalledTimes(1);
      expect(botNotification.sendNewApplicationToEmployer).toHaveBeenCalledWith(
        APPLICATION_ID,
      );
    });

    it('puts the application in the employer’s bell, with the worker as actor', async () => {
      await service.create(JOB_OFFER_ID, WORKER_ID);

      const emit = testingModule.get(EventEmitter2).emit as jest.Mock;
      const [payload] = inAppNotifications(emit, 'NEW_APPLICATION');
      expect(payload).toMatchObject({
        recipientId: mockJobOffer.employer_id,
        actorId: WORKER_ID,
        input: { applicationId: APPLICATION_ID },
      });
    });

    it('still returns the application when the notification fails', async () => {
      botNotification.sendNewApplicationToEmployer.mockRejectedValue(
        new Error('twilio down'),
      );
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).resolves.toEqual(
        expect.objectContaining({ id: APPLICATION_ID }),
      );
    });

    it('creates a valid application', async () => {
      const result = await service.create(JOB_OFFER_ID, WORKER_ID);
      expect(result.id).toBe(APPLICATION_ID);
      expect(result.status).toBe(ApplicationStatus.PENDING);
    });

    it('keeps the answers to the offer’s questions, and flags a wrong « éliminatoire » one', async () => {
      (prisma as any).offerQuestion.findMany.mockResolvedValue([
        {
          id: 'q1',
          kind: 'YES_NO',
          label: 'Avez-vous le permis B ?',
          options: [],
          required: true,
          knockout: true,
          accepted: ['yes'],
          position: 0,
        },
      ]);
      await service.create(JOB_OFFER_ID, WORKER_ID, {
        answers: [{ questionId: 'q1', value: 'no' }],
      });
      const data = (prisma.application.create as jest.Mock).mock.calls[0][0]
        .data;
      expect(data.knocked_out).toBe(true);
      expect(data.answers).toEqual({
        create: [
          {
            question_id: 'q1',
            label: 'Avez-vous le permis B ?',
            kind: 'YES_NO',
            value: 'no',
            passed: false,
            points: null,
            max_points: null,
          },
        ],
      });
    });

    it('refuses incomplete answers before anything is created', async () => {
      (prisma as any).offerQuestion.findMany.mockResolvedValue([
        {
          id: 'q1',
          kind: 'SHORT_TEXT',
          label: 'Pourquoi ce poste ?',
          options: [],
          required: true,
          knockout: false,
          accepted: [],
          position: 0,
        },
      ]);
      await expect(
        service.create(JOB_OFFER_ID, WORKER_ID, { answers: [] }),
      ).rejects.toThrow(/Répondez à la question/);
      expect(prisma.application.create).not.toHaveBeenCalled();
      // An app that asks nothing (mobile, a field agent) still applies.
      await service.create(JOB_OFFER_ID, WORKER_ID);
      expect(
        (prisma.application.create as jest.Mock).mock.calls[0][0].data,
      ).toMatchObject({ knocked_out: false });
    });

    it('throws ForbiddenException when worker has unpaid penalties', async () => {
      (prisma.penalty.count as jest.Mock).mockResolvedValue(1);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('throws BadRequestException when worker applies to own offer', async () => {
      const offerOwnedByWorker = { ...mockJobOffer, employer_id: WORKER_ID };
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(
        offerOwnedByWorker,
      );
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("refuses an offer from the worker's own employer account", async () => {
      // One number, a worker and an employer account: the same person.
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        employer: { ...mockJobOffer.employer, person_id: 'person-1' },
      });
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockWorker,
        person_id: 'person-1',
      });
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        'propre offre',
      );
    });

    it('refuses an unverified worker once unverified profiles may not work', async () => {
      // Mirrors WorkAllowedGuard: enforced here too because the WhatsApp bot
      // reaches this service without passing through any HTTP guard.
      (
        testingModule.get(SystemConfigService).unverifiedCanWork as jest.Mock
      ).mockResolvedValueOnce(false);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockWorker,
        verification_status: 'PENDING',
      });
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('refuses, by name, a worker who cancelled this application themselves', async () => {
      // The message is the point of the branch: the generic "you already
      // applied" is a lie once the row is cancelled, because the worker's own
      // screen shows no application at all.
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        {
          status: ApplicationStatus.CANCELLED,
          cancelled_by: 'WORKER',
          deleted_at: null,
        },
      ]);

      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        SELF_CANCELLED_MESSAGE,
      );
      expect(prisma.application.create).not.toHaveBeenCalled();
    });

    it.each([['EMPLOYER'], ['SYSTEM'], [null]])(
      'lets the worker apply again when %s cancelled it',
      async (cancelledBy) => {
        (prisma.application.findMany as jest.Mock).mockResolvedValue([
          {
            status: ApplicationStatus.CANCELLED,
            cancelled_by: cancelledBy,
            deleted_at: null,
          },
        ]);

        await expect(
          service.create(JOB_OFFER_ID, WORKER_ID),
        ).resolves.toBeDefined();
        // A NEW row, not a revived one: that is what keeps the assignment, the
        // contract and the contact-unlock attempt new too — each is unique on
        // application_id and would have collided.
        expect(prisma.application.create).toHaveBeenCalled();
      },
    );

    it('throws ConflictException when worker already applied', async () => {
      // The guard reads every row for the pair now, not one — a cancelled row
      // no longer blocks, so a pair can legitimately have several.
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        {
          status: ApplicationStatus.PENDING,
          cancelled_by: null,
          deleted_at: null,
        },
      ]);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        ConflictException,
      );
    });

    it('throws ForbiddenException at the daily cap', async () => {
      // The daily cap is the only gate now. The concurrent-slot cap is gone —
      // it was the binding one and nothing cleared it on a clock, so a worker
      // with open applications was blocked until an employer responded.
      (prisma.application.count as jest.Mock).mockResolvedValue(10);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('does not block a worker who already has open applications', async () => {
      // Five open applications used to be a hard stop. Now only today's count
      // matters, and this worker has applied 3 times today against a cap of 10.
      (prisma.application.count as jest.Mock).mockResolvedValue(3);
      await expect(
        service.create(JOB_OFFER_ID, WORKER_ID),
      ).resolves.toBeDefined();
    });

    it('throws BadRequestException when offer is not ACTIVE', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        status: JobOfferStatus.FILLED,
      });
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws NotFoundException when offer does not exist', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('cancel()', () => {
    const acceptedApplication = {
      ...mockApplication,
      status: ApplicationStatus.ACCEPTED,
    };

    beforeEach(() => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue(
        acceptedApplication,
      );
      // Reopening a slot now reads the offer first and refuses to write over a
      // closed one — so the offer has to exist and be live for the reopen to
      // happen at all.
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        status: JobOfferStatus.PARTIALLY_FILLED,
      });
      (prisma.jobOffer.update as jest.Mock).mockResolvedValue(mockJobOffer);
      (prisma.application.update as jest.Mock).mockResolvedValue({
        ...acceptedApplication,
        status: ApplicationStatus.CANCELLED,
        cancelled_at: new Date(),
      });
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        id: WORKER_ID,
        reliability_score: 100,
      });
      (prisma.penalty.create as jest.Mock).mockResolvedValue({});
      (prisma.profile.update as jest.Mock).mockResolvedValue({});
      // Mock findById (used internally)
      jest.spyOn(service, 'findById').mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.CANCELLED,
        job_offer: {
          ...mockJobOffer,
          description: 'desc',
          payment_flow: 'DAILY',
          note: null,
        } as any,
        worker: mockApplication.worker as any,
      } as any);
    });

    describe("a business's CDI deadline is not a start", () => {
      const withOffer = (over: Record<string, unknown>) =>
        (prisma.application.findUnique as jest.Mock).mockResolvedValue({
          ...acceptedApplication,
          job_offer: {
            ...(acceptedApplication as any).job_offer,
            employment_type: 'CDI',
            ...over,
          },
        });

      it('lets the hire cancel after the deadline, with no penalty', async () => {
        withOffer({
          scheduled_at: new Date(Date.now() - 3_600_000),
          employer: { is_business: true },
        });
        await expect(
          service.cancel(APPLICATION_ID, WORKER_ID),
        ).resolves.toBeDefined();
        expect(prisma.penalty.create).not.toHaveBeenCalled();
      });

      it('charges no late-cancellation penalty before it either', async () => {
        withOffer({
          scheduled_at: new Date(Date.now() + 3_600_000),
          employer: { is_business: true },
        });
        await service.cancel(APPLICATION_ID, WORKER_ID);
        expect(prisma.penalty.create).not.toHaveBeenCalled();
      });

      it("keeps today's rule for an individual employer's dated offer", async () => {
        withOffer({
          scheduled_at: new Date(Date.now() - 3_600_000),
          employer: { is_business: false },
        });
        await expect(service.cancel(APPLICATION_ID, WORKER_ID)).rejects.toThrow(
          'déjà débuté',
        );
      });
    });

    it('records that the WORKER cancelled — the only value that bars re-applying', async () => {
      await service.cancel(APPLICATION_ID, WORKER_ID);

      const call = (prisma.application.update as jest.Mock).mock.calls.find(
        ([arg]) => arg?.data?.status === ApplicationStatus.CANCELLED,
      );
      expect(call?.[0].data.cancelled_by).toBe('WORKER');
    });

    it('records what the worker walked away from', async () => {
      await service.cancel(APPLICATION_ID, WORKER_ID);

      const call = (prisma.application.update as jest.Mock).mock.calls.find(
        ([arg]) => arg?.data?.status === ApplicationStatus.CANCELLED,
      );
      expect(call?.[0].data.cancelled_from_status).toBe(
        ApplicationStatus.ACCEPTED,
      );
    });

    it('takes the any-cancellation points off an early cancellation', async () => {
      const config = testingModule.get(SystemConfigService);
      const fees = (config.getFees as jest.Mock).getMockImplementation();
      (config.getFees as jest.Mock).mockImplementation(async () => ({
        ...(await fees?.()),
        cancellationScoreDeduction: 3,
      }));

      const result = await service.cancel(APPLICATION_ID, WORKER_ID);

      // 5h ahead: not late, no penalty — but the points still go.
      expect(result.penaltyApplied).toBe(false);
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: WORKER_ID },
        data: { reliability_score: 97 },
      });
    });

    it('lets a worker withdraw an application the employer has only viewed', async () => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.VIEWED,
      });

      await service.cancel(APPLICATION_ID, WORKER_ID);

      const call = (prisma.application.update as jest.Mock).mock.calls.find(
        ([arg]) => arg?.data?.status === ApplicationStatus.CANCELLED,
      );
      expect(call?.[0].data.cancelled_from_status).toBe(
        ApplicationStatus.VIEWED,
      );
    });

    describe('repeated-cancellation suspension', () => {
      /** Counted cancellations in the window, this one included. */
      function withCountedCancellations(n: number) {
        (prisma.application.count as jest.Mock).mockImplementation(
          ({ where }: { where: Record<string, unknown> }) =>
            Promise.resolve(where.cancelled_from_status ? n : 0),
        );
        const updateMany = jest.fn().mockResolvedValue({ count: 1 });
        (prisma.profile as unknown as Record<string, unknown>).updateMany =
          updateMany;
        const config = testingModule.get(SystemConfigService);
        const fees = (config.getFees as jest.Mock).getMockImplementation();
        (config.getFees as jest.Mock).mockImplementation(async () => ({
          ...(await fees?.()),
          cancellationSuspensionCount: 3,
          cancellationSuspensionWindowDays: 30,
        }));
        return { updateMany, events: testingModule.get(EventEmitter2) };
      }

      it('suspends at the threshold and tells the person', async () => {
        const { updateMany, events } = withCountedCancellations(3);

        const result = await service.cancel(APPLICATION_ID, WORKER_ID);

        expect(result.suspended).toBe(true);
        expect(updateMany).toHaveBeenCalledWith({
          where: { id: WORKER_ID, status: 'ACTIVE' },
          data: expect.objectContaining({
            status: 'SUSPENDED',
            suspension_source: 'REPEATED_CANCELLATIONS',
            suspension_reason: '3 annulations en 30 jours',
          }),
        });
        expect(events.emit).toHaveBeenCalledWith('profile.auto_suspended', {
          profileId: WORKER_ID,
          reason: '3 annulations en 30 jours',
        });
      });

      it('does not suspend one short of it', async () => {
        const { updateMany } = withCountedCancellations(2);

        const result = await service.cancel(APPLICATION_ID, WORKER_ID);

        expect(result.suspended).toBe(false);
        expect(updateMany).not.toHaveBeenCalled();
      });

      it('counts withdrawing a pending application too', async () => {
        const { updateMany } = withCountedCancellations(3);
        (prisma.application.findUnique as jest.Mock).mockResolvedValue({
          ...mockApplication,
          status: ApplicationStatus.PENDING,
        });

        const result = await service.cancel(APPLICATION_ID, WORKER_ID);

        expect(result.suspended).toBe(true);
        expect(updateMany).toHaveBeenCalled();
      });

      it('charges no reliability points for a pending withdrawal', async () => {
        withCountedCancellations(0);
        const config = testingModule.get(SystemConfigService);
        const fees = (config.getFees as jest.Mock).getMockImplementation();
        (config.getFees as jest.Mock).mockImplementation(async () => ({
          ...(await fees?.()),
          cancellationScoreDeduction: 3,
        }));
        (prisma.application.findUnique as jest.Mock).mockResolvedValue({
          ...mockApplication,
          status: ApplicationStatus.PENDING,
        });

        await service.cancel(APPLICATION_ID, WORKER_ID);

        expect(prisma.profile.update).not.toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              reliability_score: expect.any(Number),
            }),
          }),
        );
      });

      it('leaves an account that is already suspended alone', async () => {
        const { updateMany, events } = withCountedCancellations(3);
        updateMany.mockResolvedValue({ count: 0 });

        const result = await service.cancel(APPLICATION_ID, WORKER_ID);

        expect(result.suspended).toBe(false);
        expect(events.emit).not.toHaveBeenCalledWith(
          'profile.auto_suspended',
          expect.anything(),
        );
      });
    });

    it('cancels > 4h before: no penalty applied', async () => {
      // scheduled_at is 5h from now — no penalty
      const result = await service.cancel(APPLICATION_ID, WORKER_ID);
      expect(result.penaltyApplied).toBe(false);
      expect(result.penaltyAmount).toBeNull();
      expect(prisma.penalty.create as jest.Mock).not.toHaveBeenCalled();
    });

    it('cancels ACCEPTED application < 4h before: penalty applied', async () => {
      const lateMockOffer = { ...mockJobOffer, scheduled_at: hoursFromNow(2) };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...acceptedApplication,
        job_offer: lateMockOffer,
      });
      const result = await service.cancel(APPLICATION_ID, WORKER_ID);
      expect(result.penaltyApplied).toBe(true);
      expect(result.penaltyAmount).toBe(LATE_CANCELLATION_PENALTY_FCFA);
      expect(prisma.penalty.upsert as jest.Mock).toHaveBeenCalled();
    });

    it('cancels PENDING application < 4h before: no penalty (only ACCEPTED triggers penalty)', async () => {
      const lateMockOffer = { ...mockJobOffer, scheduled_at: hoursFromNow(2) };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.PENDING,
        job_offer: lateMockOffer,
      });
      const result = await service.cancel(APPLICATION_ID, WORKER_ID);
      expect(result.penaltyApplied).toBe(false);
      expect(prisma.penalty.upsert as jest.Mock).not.toHaveBeenCalled();
    });

    // The employer's notice used to hang off the in-chat cancel flow, so a
    // worker cancelling from the app left the employer uninformed. It lives on
    // the service now, so every channel notifies exactly once.
    it('notifies the employer, flagging no penalty when cancelled in time', async () => {
      await service.cancel(APPLICATION_ID, WORKER_ID, 'imprévu');
      expect(botNotification.sendCancellationToEmployer).toHaveBeenCalledTimes(
        1,
      );
      expect(botNotification.sendCancellationToEmployer).toHaveBeenCalledWith(
        APPLICATION_ID,
        'imprévu',
        false,
      );
    });

    it('notifies the employer, flagging the penalty on a late cancellation', async () => {
      const lateMockOffer = { ...mockJobOffer, scheduled_at: hoursFromNow(2) };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...acceptedApplication,
        job_offer: lateMockOffer,
      });
      await service.cancel(APPLICATION_ID, WORKER_ID);
      expect(botNotification.sendCancellationToEmployer).toHaveBeenCalledWith(
        APPLICATION_ID,
        null,
        true,
      );
    });

    it('still cancels when notifying the employer fails', async () => {
      botNotification.sendCancellationToEmployer.mockRejectedValue(
        new Error('twilio down'),
      );
      await expect(service.cancel(APPLICATION_ID, WORKER_ID)).resolves.toEqual(
        expect.objectContaining({ penaltyApplied: false }),
      );
    });

    it('reverts offer to ACTIVE when cancelling accepted application', async () => {
      await service.cancel(APPLICATION_ID, WORKER_ID);
      expect(prisma.jobOffer.update as jest.Mock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: JobOfferStatus.ACTIVE },
        }),
      );
    });

    it('throws BadRequestException when cancelling ACCEPTED application after job has started', async () => {
      const pastOffer = { ...mockJobOffer, scheduled_at: hoursFromNow(-1) };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...acceptedApplication,
        job_offer: pastOffer,
      });
      await expect(service.cancel(APPLICATION_ID, WORKER_ID)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('allows cancelling PENDING application even after scheduled_at has passed (no penalty)', async () => {
      const pastOffer = { ...mockJobOffer, scheduled_at: hoursFromNow(-1) };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.PENDING,
        job_offer: pastOffer,
      });
      // PENDING past-start is allowed (no confirmed acceptance)
      const result = await service.cancel(APPLICATION_ID, WORKER_ID);
      expect(result.penaltyApplied).toBe(false);
    });

    it('rejects a concurrent duplicate cancel (already CANCELLED inside tx) without deducting score twice', async () => {
      const lateMockOffer = { ...mockJobOffer, scheduled_at: hoursFromNow(2) };
      // Pre-transaction read sees ACCEPTED (passes outer guard);
      // the locked in-transaction re-read sees CANCELLED.
      (prisma.application.findUnique as jest.Mock)
        .mockResolvedValueOnce({
          ...acceptedApplication,
          job_offer: lateMockOffer,
        })
        .mockResolvedValueOnce({ status: ApplicationStatus.CANCELLED });
      await expect(service.cancel(APPLICATION_ID, WORKER_ID)).rejects.toThrow(
        BadRequestException,
      );
      // Reliability score must NOT be deducted on the duplicate cancel
      expect(prisma.profile.update as jest.Mock).not.toHaveBeenCalled();
    });
  });

  describe('reopening after a hire drops out', () => {
    const reopen = (
      offer: unknown,
      status: JobOfferStatus,
      undoing = false,
    ) => {
      const tx = {
        jobOffer: {
          findUnique: jest.fn().mockResolvedValue(offer),
          update: jest.fn().mockResolvedValue({}),
        },
        externalApplication: { count: jest.fn().mockResolvedValue(0) },
      };
      return {
        tx,
        run: (service as any).reopenOfferUnlessClosed(
          tx,
          'offer-1',
          status,
          undoing,
        ) as Promise<void>,
      };
    };

    it('never puts an offer the employer closed back online', async () => {
      const { tx, run } = reopen(
        { status: JobOfferStatus.FILLED, closed_at: new Date() },
        JobOfferStatus.PARTIALLY_FILLED,
      );
      await run;
      expect(tx.jobOffer.update).not.toHaveBeenCalled();
    });

    it('makes it republishable once nobody is left, even undoing a hire', async () => {
      const { tx, run } = reopen(
        { status: JobOfferStatus.FILLED, closed_at: new Date() },
        JobOfferStatus.ACTIVE,
        true,
      );
      await run;
      expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe(
        JobOfferStatus.EXPIRED,
      );
    });

    it('keeps the post an outside hire took', async () => {
      const { tx, run } = reopen(
        { status: JobOfferStatus.FILLED, closed_at: null },
        JobOfferStatus.ACTIVE,
      );
      tx.externalApplication.count.mockResolvedValue(1);
      await run;
      expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe(
        JobOfferStatus.PARTIALLY_FILLED,
      );
    });

    it('still lets an undone hire reopen a completed offer', async () => {
      const { tx, run } = reopen(
        { status: JobOfferStatus.COMPLETED, closed_at: null },
        JobOfferStatus.ACTIVE,
        true,
      );
      await run;
      expect(tx.jobOffer.update.mock.calls[0][0].data.status).toBe(
        JobOfferStatus.ACTIVE,
      );
    });
  });

  describe('accept()', () => {
    beforeEach(() => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue(
        mockApplication,
      );
      (prisma.application.count as jest.Mock).mockResolvedValue(0);
      jest.spyOn(service, 'findById').mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.ACCEPTED,
        job_offer: {
          ...mockJobOffer,
          description: 'desc',
          payment_flow: 'DAILY',
          note: null,
        } as any,
        worker: mockApplication.worker as any,
      } as any);
    });

    it('quantity=1: first acceptance → offer FILLED', async () => {
      // job has quantity=1, 0 already accepted → 0+1 >= 1 → FILLED
      await service.accept(APPLICATION_ID, EMPLOYER_ID);
      expect(prisma.jobOffer.update as jest.Mock).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: JobOfferStatus.FILLED } }),
      );
    });

    it('retaining the last post refuses nobody yet: only a confirmed hire does', async () => {
      (prisma.application.updateMany as jest.Mock).mockClear();
      await service.accept(APPLICATION_ID, EMPLOYER_ID);
      // The offer is FILLED (seats taken), but the others stay waiting until
      // the contact is obtained (contact-unlock → rejectLeftoversIfOfferFilled).
      expect(prisma.application.updateMany as jest.Mock).not.toHaveBeenCalled();
      expect(
        botNotification.sendApplicationRejectedToWorker,
      ).not.toHaveBeenCalled();
    });

    it('no number of posts (a business offer): never full, however many accepted', async () => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        job_offer: { ...mockJobOffer, quantity: null },
      });
      (prisma.application.count as jest.Mock).mockResolvedValue(30);
      await service.accept(APPLICATION_ID, EMPLOYER_ID);
      expect(prisma.jobOffer.update as jest.Mock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: JobOfferStatus.PARTIALLY_FILLED },
        }),
      );
    });

    it('quantity=4: first acceptance → offer becomes PARTIALLY_FILLED', async () => {
      const offerWithQty4 = { ...mockJobOffer, quantity: 4 };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        job_offer: offerWithQty4,
      });
      (prisma.application.count as jest.Mock).mockResolvedValue(0);
      await service.accept(APPLICATION_ID, EMPLOYER_ID);
      expect(prisma.jobOffer.update as jest.Mock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: JobOfferStatus.PARTIALLY_FILLED },
        }),
      );
    });

    it('quantity=4: fourth acceptance → offer FILLED', async () => {
      const offerWithQty4 = { ...mockJobOffer, quantity: 4 };
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        job_offer: offerWithQty4,
      });
      (prisma.application.count as jest.Mock).mockResolvedValue(3);
      await service.accept(APPLICATION_ID, EMPLOYER_ID);
      expect(prisma.jobOffer.update as jest.Mock).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: JobOfferStatus.FILLED } }),
      );
    });

    it('refuses to hire on a mission that started, or an ended offer', async () => {
      for (const status of [
        JobOfferStatus.IN_PROGRESS,
        JobOfferStatus.EXPIRED,
      ]) {
        (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValueOnce({
          status,
        });
        await expect(
          service.accept(APPLICATION_ID, EMPLOYER_ID),
        ).rejects.toThrow('ne recrute plus');
      }
    });

    it('accepts application and returns ACCEPTED status', async () => {
      const result = await service.accept(APPLICATION_ID, EMPLOYER_ID);
      expect(result.status).toBe(ApplicationStatus.ACCEPTED);
    });

    it('notifies the accepted worker exactly once', async () => {
      // Only the WhatsApp accept flow used to do this, so accepting on the web
      // left the winner uninformed while the rivals got their rejection.
      await service.accept(APPLICATION_ID, EMPLOYER_ID);
      expect(
        botNotification.sendApplicationAcceptedToWorker,
      ).toHaveBeenCalledTimes(1);
      expect(
        botNotification.sendApplicationAcceptedToWorker,
      ).toHaveBeenCalledWith(APPLICATION_ID);
    });

    it('still accepts when the notification fails', async () => {
      botNotification.sendApplicationAcceptedToWorker.mockRejectedValue(
        new Error('twilio down'),
      );
      await expect(
        service.accept(APPLICATION_ID, EMPLOYER_ID),
      ).resolves.toEqual(
        expect.objectContaining({ status: ApplicationStatus.ACCEPTED }),
      );
    });

    it('throws ForbiddenException when non-employer tries to accept', async () => {
      await expect(
        service.accept(APPLICATION_ID, 'other-employer-id'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('create() - additional branches', () => {
    beforeEach(() => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(mockJobOffer);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockWorker);
      (prisma.penalty.count as jest.Mock).mockResolvedValue(0);
      (prisma.application.findUnique as jest.Mock).mockResolvedValue(null);
      (prisma.application.count as jest.Mock).mockResolvedValue(0);
    });

    // Pentest A2-F02 (#858): an archived offer still took applications.
    it('throws NotFoundException when the offer was archived', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        deleted_at: new Date(),
      });
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockWorker);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.application.create).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the employer was archived', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockJobOffer,
        employer: { ...(mockJobOffer as any).employer, deleted_at: new Date() },
      });
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(mockWorker);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws NotFoundException when worker not found', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(mockJobOffer);
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ForbiddenException when worker account not ACTIVE', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockWorker,
        status: 'SUSPENDED',
      });
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('throws ForbiddenException when profile_type is not WORKER', async () => {
      (prisma.profile.findUnique as jest.Mock).mockResolvedValue({
        ...mockWorker,
        profile_type: 'EMPLOYER',
      });
      await expect(service.create(JOB_OFFER_ID, WORKER_ID)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('findByWorker()', () => {
    it('returns applications for worker', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        mockApplication,
      ]);
      const result = await service.findByWorker(WORKER_ID);
      expect(Array.isArray(result)).toBe(true);
    });

    it('filters by status', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([]);
      await service.findByWorker(WORKER_ID, {
        status: ApplicationStatus.PENDING,
      });
      expect(prisma.application.findMany as jest.Mock).toHaveBeenCalled();
    });
  });

  describe('findByEmployer()', () => {
    it('returns applications for employer', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        mockApplication,
      ]);
      const result = await service.findByEmployer(EMPLOYER_ID);
      expect(Array.isArray(result)).toBe(true);
    });

    it('never lists an application whose offer was deleted', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([]);
      await service.findByEmployer(EMPLOYER_ID);
      const { where } = (prisma.application.findMany as jest.Mock).mock
        .calls[0][0];
      expect(where).toMatchObject({
        deleted_at: null,
        job_offer: { deleted_at: null, employer_id: EMPLOYER_ID },
      });
    });

    it("hides them from the worker's list too", async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([]);
      await service.findByWorker(WORKER_ID);
      const { where } = (prisma.application.findMany as jest.Mock).mock
        .calls[0][0];
      expect(where).toMatchObject({
        worker_id: WORKER_ID,
        deleted_at: null,
        job_offer: { deleted_at: null },
      });
    });

    it('filters by status for employer', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([]);
      await service.findByEmployer(EMPLOYER_ID, {
        status: ApplicationStatus.ACCEPTED,
      });
      expect(prisma.application.findMany as jest.Mock).toHaveBeenCalled();
    });
  });

  describe('findByJobOffer()', () => {
    it('returns applications for job offer', async () => {
      (prisma as unknown as Record<string, unknown>).profileCv = {
        findMany: jest.fn().mockResolvedValue([]),
      };
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        mockApplication,
      ]);
      const result = await service.findByJobOffer(JOB_OFFER_ID);
      expect(Array.isArray(result)).toBe(true);
      expect(result[0]).toMatchObject({ newerCv: false });
    });

    it('flags a CV the candidate added since applying', async () => {
      const findMany = jest
        .fn()
        .mockResolvedValue([{ id: 'cv-new', profile_id: WORKER_ID }]);
      (prisma as unknown as Record<string, unknown>).profileCv = { findMany };
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        { ...mockApplication, profile_cv_id: null },
        {
          ...mockApplication,
          id: 'other',
          status: ApplicationStatus.REJECTED,
          profile_cv_id: null,
        },
      ]);
      const result = await service.findByJobOffer(JOB_OFFER_ID);
      expect(result.map((r) => (r as { newerCv?: boolean }).newerCv)).toEqual([
        true,
        false,
      ]);
      // Only a CV the candidate chose to send.
      expect(findMany.mock.calls[0][0].where.profile).toEqual({
        preferred_cv: 'UPLOADED',
      });
    });
  });

  describe('accept() - additional branches', () => {
    // Pentest A2-F02 (#858): an employer could still hire on an archived offer.
    it('refuses to accept on an archived offer', async () => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        job_offer: { ...mockJobOffer, deleted_at: new Date() },
      });
      await expect(service.accept(APPLICATION_ID, EMPLOYER_ID)).rejects.toThrow(
        "Cette offre n'est plus disponible",
      );
      expect(prisma.jobOffer.update).not.toHaveBeenCalled();
    });

    beforeEach(() => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue(
        mockApplication,
      );
      (prisma.application.count as jest.Mock).mockResolvedValue(0);
      jest.spyOn(service, 'findById').mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.ACCEPTED,
        job_offer: {
          ...mockJobOffer,
          description: 'desc',
          payment_flow: 'DAILY',
          note: null,
        } as any,
        worker: mockApplication.worker as any,
      } as any);
    });

    it('throws BadRequestException when application status is not PENDING or VIEWED', async () => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        status: ApplicationStatus.ACCEPTED,
      });
      let error: any;
      try {
        await service.accept(APPLICATION_ID, EMPLOYER_ID);
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(400);
    });

    it('throws ConflictException when capacity is already full', async () => {
      (prisma.application.count as jest.Mock).mockResolvedValue(1); // already 1, quantity is 1
      let error: any;
      try {
        await service.accept(APPLICATION_ID, EMPLOYER_ID);
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(409);
    });
  });

  describe('markAsViewed()', () => {
    it('marks application as viewed', async () => {
      (prisma.application.updateMany as jest.Mock).mockResolvedValue({
        count: 1,
      });
      await service.markAsViewed(APPLICATION_ID);
      expect(prisma.application.updateMany as jest.Mock).toHaveBeenCalled();
    });
  });

  describe('onCandidateViewed()', () => {
    it('marks « Vue » the waiting applications of that worker to this employer only', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        { id: 'a1' },
        { id: 'a2' },
      ]);
      const marked = jest
        .spyOn(service, 'markAsViewed')
        .mockResolvedValue(undefined);
      await service.onCandidateViewed({
        employerId: EMPLOYER_ID,
        workerId: WORKER_ID,
      });
      expect(
        (prisma.application.findMany as jest.Mock).mock.calls.at(-1)[0].where,
      ).toMatchObject({
        worker_id: WORKER_ID,
        status: 'PENDING',
        job_offer: { employer_id: EMPLOYER_ID },
      });
      expect(marked.mock.calls).toEqual([['a1'], ['a2']]);
    });

    it('only that one when the CV came with one application', async () => {
      (prisma.application.findMany as jest.Mock).mockResolvedValue([]);
      await service.onCandidateViewed({
        employerId: EMPLOYER_ID,
        workerId: WORKER_ID,
        applicationId: APPLICATION_ID,
      });
      expect(
        (prisma.application.findMany as jest.Mock).mock.calls.at(-1)[0].where,
      ).toMatchObject({ id: APPLICATION_ID });
    });
  });

  describe('getUnpaidPenalties()', () => {
    it('returns count, total, and ids', async () => {
      (prisma.penalty as any).findMany = jest.fn().mockResolvedValue([
        { id: 'p-1', amount: 5000 },
        { id: 'p-2', amount: 3000 },
      ]);
      const result = await service.getUnpaidPenalties(WORKER_ID);
      expect(result.count).toBe(2);
      expect(result.total).toBe(8000);
    });

    it('returns zeros when no penalties', async () => {
      (prisma.penalty as any).findMany = jest.fn().mockResolvedValue([]);
      const result = await service.getUnpaidPenalties(WORKER_ID);
      expect(result.count).toBe(0);
      expect(result.total).toBe(0);
    });
  });

  describe('markCompletedByWorker()', () => {
    /**
     * Completion belongs to the worker now — the employer only rates. Builds a
     * tx double so each test can assert what was written inside the
     * transaction, and control how many co-workers are still outstanding.
     */
    const setupTx = (
      opts: { stillWorking?: number; offerStatus?: string } = {},
    ) => {
      const tx: any = {
        jobOffer: {
          update: jest.fn().mockResolvedValue({}),
          findUnique: jest.fn().mockResolvedValue({
            status: opts.offerStatus ?? JobOfferStatus.IN_PROGRESS,
          }),
        },
        assignment: {
          create: jest.fn().mockResolvedValue({}),
          update: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({}),
          findFirst: jest
            .fn()
            .mockResolvedValue({ id: 'asg-1', status: 'STARTED' }),
          findUnique: jest.fn().mockResolvedValue({ status: 'COMPLETED' }),
        },
        application: {
          update: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({}),
          findMany: jest.fn().mockResolvedValue([]),
          // How many hired workers have NOT finished yet.
          count: jest.fn().mockResolvedValue(opts.stillWorking ?? 0),
        },
        payment: { create: jest.fn().mockResolvedValue({}) },
        profile: {
          findUnique: jest.fn().mockResolvedValue({ reliability_score: 100 }),
          update: jest.fn().mockResolvedValue({}),
        },
        $executeRaw: jest.fn().mockResolvedValue(0),
      };
      (prisma.$transaction as jest.Mock).mockImplementation((fn: any) =>
        typeof fn === 'function' ? fn(tx) : Promise.resolve([]),
      );
      return tx;
    };

    // The shared fixture is scheduled 5h ahead; a worker can only finish a
    // mission once it has begun, so these default to one that started 1h ago.
    const setupApplication = (
      status: ApplicationStatus,
      scheduledAt: Date = hoursFromNow(-1),
    ) => {
      (prisma.application.findUnique as jest.Mock).mockResolvedValue({
        ...mockApplication,
        status,
        job_offer: { ...mockJobOffer, scheduled_at: scheduledAt },
      });
    };

    it('refuses to complete an ACCEPTED mission that has not started yet', async () => {
      // The 24h reminder lands the worker on the mission page the day before;
      // tapping "Terminer" there must not end a job nobody has done.
      setupApplication(ApplicationStatus.ACCEPTED, hoursFromNow(24));
      const tx = setupTx();

      await expect(
        service.markCompletedByWorker(APPLICATION_ID, WORKER_ID),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.application.update).not.toHaveBeenCalled();
    });

    it('completes an ACCEPTED mission once its date has passed', async () => {
      // The auto-start scan runs every 15 min, so a mission can still read
      // ACCEPTED shortly after it began — the date decides, not the status.
      setupApplication(ApplicationStatus.ACCEPTED, hoursFromNow(-0.1));
      const tx = setupTx();

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(tx.application.update).toHaveBeenCalled();
    });

    it('refuses a worker who is not the one on this mission', async () => {
      setupApplication(ApplicationStatus.ACCEPTED);
      setupTx();

      await expect(
        service.markCompletedByWorker(APPLICATION_ID, 'someone-else'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('ends the worker own application', async () => {
      setupApplication(ApplicationStatus.ACCEPTED);
      const tx = setupTx();

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(tx.application.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: APPLICATION_ID },
          data: { status: ApplicationStatus.END },
        }),
      );
    });

    it('works from STARTED too', async () => {
      setupApplication(ApplicationStatus.STARTED);
      const tx = setupTx();

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(tx.assignment.update).toHaveBeenCalled();
    });

    it('closes the offer once no hired worker is left outstanding', async () => {
      setupApplication(ApplicationStatus.ACCEPTED);
      const tx = setupTx({ stillWorking: 0 });

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(tx.jobOffer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: JobOfferStatus.COMPLETED },
        }),
      );
    });

    it('leaves the offer open while a co-worker is still going', async () => {
      // The whole reason completion is per-worker: an offer can hire several
      // people, and the first to finish must not end everyone else's mission.
      setupApplication(ApplicationStatus.ACCEPTED);
      const tx = setupTx({ stillWorking: 1 });

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(tx.jobOffer.update).not.toHaveBeenCalled();
    });

    it('pushes to BOTH parties, not just the one who acted', async () => {
      // The employer's rating action only becomes available once the worker
      // confirms, and their screen has no other way to learn that:
      // invalidateQueries runs in the worker's browser, not theirs. Inside
      // WhatsApp's webview it never self-corrects either — no focus or
      // reconnect events fire there.
      setupApplication(ApplicationStatus.ACCEPTED);
      setupTx();
      const gateway = testingModule.get(JobEventsGateway);

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(gateway.emitJobChanged).toHaveBeenCalledWith(
        expect.arrayContaining([WORKER_ID, EMPLOYER_ID]),
        expect.objectContaining({ kind: 'completed' }),
      );
    });

    it('tells the employer the mission is done, once', async () => {
      setupApplication(ApplicationStatus.ACCEPTED);
      setupTx();
      const emit = testingModule.get(EventEmitter2).emit as jest.Mock;

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      const [payload] = inAppNotifications(emit, 'MISSION_COMPLETED');
      expect(payload).toMatchObject({
        recipientId: EMPLOYER_ID,
        actorId: WORKER_ID,
      });
    });

    it('does not re-notify a retried confirmation', async () => {
      setupApplication(ApplicationStatus.END);
      setupTx();
      const emit = testingModule.get(EventEmitter2).emit as jest.Mock;

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(inAppNotifications(emit, 'MISSION_COMPLETED')).toHaveLength(0);
    });

    it.each([EmploymentType.CDI, EmploymentType.CDD, EmploymentType.STAGE])(
      'refuses to complete a %s — it is not a one-off gig',
      async (type) => {
        // A permanent or fixed-term engagement has no moment to confirm. Offering
        // "terminer" there would be misleading, and the error names the type so
        // the caller can tell this from an ordinary state error.
        (prisma.application.findUnique as jest.Mock).mockResolvedValue({
          ...mockApplication,
          status: ApplicationStatus.ACCEPTED,
          job_offer: { ...mockJobOffer, employment_type: type },
        });
        setupTx();

        await expect(
          service.markCompletedByWorker(APPLICATION_ID, WORKER_ID),
        ).rejects.toThrow(BadRequestException);
      },
    );

    it('records no payment — Rabotka never touches the wage', async () => {
      // The employer pays the worker directly. Recording the wage as a Payment
      // invented a transaction that never happened and, because the revenue
      // queries summed every COMPLETED payment, booked the worker's whole wage
      // as platform revenue.
      setupApplication(ApplicationStatus.ACCEPTED);
      const tx = setupTx();

      await service.markCompletedByWorker(APPLICATION_ID, WORKER_ID);

      expect(tx.payment.create).not.toHaveBeenCalled();
    });
  });

  describe('confirmHireByEmployer()', () => {
    /**
     * An ongoing engagement is closed by the employer confirming the hire, not
     * by anyone confirming the work is finished — the work carries on
     * off-platform and we would never learn when it ended. Waiting for that is
     * exactly how a hired CDI used to strand in FILLED with neither side able
     * to rate the other.
     */
    const OFFER_ID = 'offer-1';

    const setupOffer = (
      overrides: {
        status?: JobOfferStatus;
        employment_type?: EmploymentType;
        employer_id?: string;
      } = {},
    ) => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        id: OFFER_ID,
        title: 'Agent de sécurité',
        employer_id: overrides.employer_id ?? EMPLOYER_ID,
        status: overrides.status ?? JobOfferStatus.FILLED,
        employment_type: overrides.employment_type ?? EmploymentType.CDI,
      });
    };

    const setupTx = () => {
      const tx: any = {
        jobOffer: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ status: JobOfferStatus.FILLED }),
          update: jest.fn().mockResolvedValue({}),
        },
        application: {
          findMany: jest.fn().mockResolvedValue([{ id: APPLICATION_ID }]),
          updateMany: jest.fn().mockResolvedValue({}),
        },
        assignment: { updateMany: jest.fn().mockResolvedValue({}) },
        profile: {
          findUnique: jest.fn().mockResolvedValue({ reliability_score: 100 }),
          update: jest.fn().mockResolvedValue({}),
        },
        $executeRaw: jest.fn().mockResolvedValue(0),
      };
      (prisma.$transaction as jest.Mock).mockImplementation((fn: any) =>
        typeof fn === 'function' ? fn(tx) : Promise.resolve([]),
      );
      (prisma.application.findMany as jest.Mock).mockResolvedValue([]);
      return tx;
    };

    it('closes the offer and ends every hired application', async () => {
      setupOffer();
      const tx = setupTx();

      await service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID);

      expect(tx.application.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: ApplicationStatus.END } }),
      );
      expect(tx.jobOffer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: JobOfferStatus.COMPLETED },
        }),
      );
    });

    it('completes the assignments, which is what opens the rating', async () => {
      // Both rating methods gate on the assignment being COMPLETED. Without
      // this write the offer would close and still nobody could rate anyone.
      setupOffer();
      const tx = setupTx();

      await service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID);

      expect(tx.assignment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: AssignmentStatus.COMPLETED,
          }),
        }),
      );
    });

    it('awards no reliability score — being hired is not work delivered', async () => {
      // completionScoreReward is paid for finishing a job. Paying it out at
      // hiring would make the score inflatable by posting a role and filling
      // it, which is the whole reason this path does not reuse
      // markCompletedByWorker.
      setupOffer();
      const tx = setupTx();

      await service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID);

      expect(tx.profile.update).not.toHaveBeenCalled();
    });

    it('refuses a MISSION — its worker is the one who closes it', async () => {
      setupOffer({ employment_type: EmploymentType.MISSION });
      setupTx();

      await expect(
        service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses while the offer is still recruiting', async () => {
      setupOffer({ status: JobOfferStatus.PARTIALLY_FILLED });
      setupTx();

      await expect(
        service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses an employer who does not own the offer', async () => {
      setupOffer({ employer_id: 'someone-else' });
      setupTx();

      await expect(
        service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID),
      ).rejects.toThrow(ForbiddenException);
    });

    it('is idempotent once closed, so the grace sweep can race the employer', async () => {
      setupOffer({ status: JobOfferStatus.COMPLETED });
      const tx = setupTx();

      await expect(
        service.confirmHireByEmployer(OFFER_ID, EMPLOYER_ID),
      ).resolves.toBeUndefined();
      expect(tx.jobOffer.update).not.toHaveBeenCalled();
    });
  });

  describe('completeOfferByAdmin()', () => {
    /**
     * The team's way out when nobody confirms: an offer set to COMPLETED by
     * the plain status route left its hires ACCEPTED, their missions open and
     * the rating closed.
     */
    const OFFER_ID = 'offer-1';

    const setupOffer = (
      overrides: { status?: JobOfferStatus; deleted_at?: Date | null } = {},
    ) => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        id: OFFER_ID,
        title: 'Nettoyage des vêtements',
        employer_id: EMPLOYER_ID,
        status: overrides.status ?? JobOfferStatus.IN_PROGRESS,
        deleted_at: overrides.deleted_at ?? null,
      });
    };

    const setupTx = ({ hired = 1, paying = 0 } = {}) => {
      (prisma.application.count as jest.Mock).mockResolvedValue(hired);
      const tx: any = {
        jobOffer: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ status: JobOfferStatus.IN_PROGRESS }),
          update: jest.fn().mockResolvedValue({}),
        },
        application: {
          count: jest.fn().mockResolvedValue(paying),
          findMany: jest
            .fn()
            // hired, then still waiting
            .mockResolvedValueOnce([{ id: APPLICATION_ID }])
            .mockResolvedValueOnce([{ id: 'waiting-1' }]),
          updateMany: jest.fn().mockResolvedValue({}),
        },
        assignment: { updateMany: jest.fn().mockResolvedValue({}) },
        profile: { update: jest.fn() },
        $executeRaw: jest.fn().mockResolvedValue(0),
      };
      (prisma.$transaction as jest.Mock).mockImplementation((fn: any) =>
        typeof fn === 'function' ? fn(tx) : Promise.resolve([]),
      );
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        { id: APPLICATION_ID, worker_id: WORKER_ID },
      ]);
      return tx;
    };

    it('ends the hires, completes their assignments and closes the offer', async () => {
      setupOffer();
      const tx = setupTx();

      await service.completeOfferByAdmin(OFFER_ID);

      expect(tx.application.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: ApplicationStatus.END } }),
      );
      expect(tx.assignment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: AssignmentStatus.COMPLETED }),
        }),
      );
      expect(tx.jobOffer.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: JobOfferStatus.COMPLETED } }),
      );
      expect(tx.profile.update).not.toHaveBeenCalled();
    });

    it('turns down whoever is still waiting, not as an employer rejection', async () => {
      setupOffer();
      const tx = setupTx();

      await service.completeOfferByAdmin(OFFER_ID);

      expect(tx.application.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['waiting-1'] } },
          data: expect.objectContaining({
            status: ApplicationStatus.REJECTED,
            rejection_source: 'AUTO_FILL',
          }),
        }),
      );
    });

    it('tells both sides, which opens the rating on their screens', async () => {
      setupOffer();
      setupTx();
      const gateway = testingModule.get(JobEventsGateway);

      await service.completeOfferByAdmin(OFFER_ID);

      expect(gateway.emitJobChanged).toHaveBeenCalledWith(
        expect.arrayContaining([WORKER_ID, EMPLOYER_ID]),
        expect.objectContaining({ kind: 'completed' }),
      );
    });

    it('closes a mission too, whatever its recruiting state', async () => {
      setupOffer({ status: JobOfferStatus.ACTIVE });
      const tx = setupTx();

      await service.completeOfferByAdmin(OFFER_ID);

      expect(tx.jobOffer.update).toHaveBeenCalled();
    });

    it('refuses an offer nobody was hired on', async () => {
      setupOffer();
      const tx = setupTx({ hired: 0 });

      await expect(service.completeOfferByAdmin(OFFER_ID)).rejects.toThrow(
        BadRequestException,
      );
      expect(tx.jobOffer.update).not.toHaveBeenCalled();
    });

    it('refuses while an applicant is paying, so no paid unlock is stranded', async () => {
      setupOffer();
      const tx = setupTx({ paying: 1 });

      await expect(service.completeOfferByAdmin(OFFER_ID)).rejects.toThrow(
        BadRequestException,
      );
      expect(tx.jobOffer.update).not.toHaveBeenCalled();
    });

    it.each([JobOfferStatus.CANCELLED, JobOfferStatus.EXPIRED])(
      'refuses a %s offer',
      async (status) => {
        setupOffer({ status });
        setupTx();

        await expect(service.completeOfferByAdmin(OFFER_ID)).rejects.toThrow(
          BadRequestException,
        );
      },
    );

    it('treats an archived offer as gone', async () => {
      setupOffer({ deleted_at: new Date() });
      setupTx();

      await expect(service.completeOfferByAdmin(OFFER_ID)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('does nothing on an offer already completed', async () => {
      setupOffer({ status: JobOfferStatus.COMPLETED });
      const tx = setupTx();

      await expect(
        service.completeOfferByAdmin(OFFER_ID),
      ).resolves.toBeUndefined();
      expect(tx.jobOffer.update).not.toHaveBeenCalled();
    });
  });
});
