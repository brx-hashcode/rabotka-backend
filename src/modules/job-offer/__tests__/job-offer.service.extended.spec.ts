import { AdminCacheService } from '../../../common/services/cache/admin-cache.service';
import { GeoService } from '../../geo/geo.service';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { JobOfferService } from '../job-offer.service';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { MailService } from '../../mail/mail.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { WalletService } from '../../wallet/wallet.service';
import { BotNotificationService } from '../../bot/services/bot-notification.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { EmploymentType, JobOfferStatus, PaymentFlow } from '@prisma/client';
import { MatchingService } from '../../matching/matching.service';
import { REDIS_CONNECTION } from '../../../common/services/redis/redis.constants';
import { InteractionEventService } from '../../recommendation-engine/interaction-event.service';
import { JobNotificationProcessor } from '../notification/job-notification.processor';

const EMPLOYER_ID = 'employer-uuid-1';
const OFFER_ID = 'offer-uuid-1';
const WORKER_ID = 'worker-uuid-1';

function futureDate(hoursFromNow = 5): string {
  return new Date(Date.now() + hoursFromNow * 60 * 60 * 1000).toISOString();
}

const mockOffer = {
  id: OFFER_ID,
  employer_id: EMPLOYER_ID,
  title: 'Plombier pour urgence',
  description: 'Réparation fuite eau cuisine',
  scheduled_at: new Date(futureDate(5)),
  amount: 15000,
  payment_flow: 'DAILY',
  address: '123 Avenue de la Paix, Poto-Poto',
  note: null,
  quantity: 2,
  status: 'ACTIVE',
  created_at: new Date(),
  updated_at: new Date(),
  _count: { applications: 0 },
};

describe('JobOfferService (extended)', () => {
  let service: JobOfferService;
  let prisma: jest.Mocked<PrismaService>;
  let mailService: jest.Mocked<MailService>;
  let systemConfigService: jest.Mocked<SystemConfigService>;
  let walletService: jest.Mocked<WalletService>;
  let botNotificationService: jest.Mocked<BotNotificationService>;
  let jobNotification: jest.Mocked<JobNotificationProcessor>;

  beforeEach(async () => {
    const mockPrisma = {
      profile: { findUnique: jest.fn() },
      jobOffer: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        updateMany: jest.fn(),
        count: jest.fn(),
      },
      application: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      // The admin list and detail both aggregate what became of an offer.
      // Empty by default: a spec that cares about the numbers overrides them.
      assignment: { findMany: jest.fn().mockResolvedValue([]) },
      contactUnlockAttempt: { findMany: jest.fn().mockResolvedValue([]) },
      penalty: { findMany: jest.fn().mockResolvedValue([]) },
      rating: { findMany: jest.fn().mockResolvedValue([]) },
      profileNotification: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const mockMailService = {
      sendMail: jest.fn().mockResolvedValue(undefined),
    };

    const mockSystemConfigService = {
      getRaw: jest.fn().mockResolvedValue('0'),
    };

    const mockWalletService = {
      recordJobPostingPayment: jest.fn().mockResolvedValue(undefined),
    };

    const mockBotNotificationService = {
      sendMessage: jest.fn().mockResolvedValue(undefined),
      sendApplicationRejectedToWorker: jest.fn().mockResolvedValue(undefined),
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
        JobOfferService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MailService, useValue: mockMailService },
        { provide: SystemConfigService, useValue: mockSystemConfigService },
        { provide: WalletService, useValue: mockWalletService },
        {
          provide: BotNotificationService,
          useValue: mockBotNotificationService,
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: MatchingService,
          useValue: {
            indexJobOffer: jest.fn().mockResolvedValue(undefined),
            findMatchingWorkersForJob: jest.fn().mockResolvedValue([]),
            deleteJobFromIndex: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: REDIS_CONNECTION,
          useValue: { set: jest.fn().mockResolvedValue(null) },
        },
        {
          provide: JobNotificationProcessor,
          useValue: { enqueue: jest.fn().mockResolvedValue(undefined) },
        },
        {
          // The real GeoService: it has no dependencies beyond a checked-in
          // JSON file, so a mock would only weaken the location assertions.
          provide: GeoService,
          useValue: new GeoService(),
        },
        {
          provide: InteractionEventService,
          useValue: { record: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    service = module.get<JobOfferService>(JobOfferService);
    prisma = module.get(PrismaService);
    mailService = module.get(MailService);
    systemConfigService = module.get(SystemConfigService);
    walletService = module.get(WalletService);
    botNotificationService = module.get(BotNotificationService);
    jobNotification = module.get(JobNotificationProcessor);
  });

  describe('validateCreateDto() — note', () => {
    const baseDto = {
      title: 'Plombier pour urgence',
      description: 'Réparation fuite eau cuisine, remplacement robinet, vérif.',
      scheduled_at: futureDate(5),
      amount: 15000,
      payment_flow: PaymentFlow.DAILY,
      address: '123 Avenue de la Paix, Poto-Poto',
      quantity: 1,
    };

    it('throws BadRequestException when note exceeds 500 chars', () => {
      expect(() =>
        service.validateCreateDto({ ...baseDto, note: 'x'.repeat(501) }),
      ).toThrow(BadRequestException);
    });

    it('does not throw when note is exactly 500 chars', () => {
      expect(() =>
        service.validateCreateDto({ ...baseDto, note: 'x'.repeat(500) }),
      ).not.toThrow();
    });
  });

  describe('findById()', () => {
    it('returns null when offer not found', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(null);
      expect(await service.findById('non-existent')).toBeNull();
    });

    it('returns offer with employer info', async () => {
      // findById uses findFirst (it filters on deleted_at), not findUnique.
      (prisma.jobOffer.findFirst as jest.Mock).mockResolvedValue({
        ...mockOffer,
        employer: {
          id: EMPLOYER_ID,
          first_name: 'Paul',
          last_name: 'Kanda',
          phone: '06 000',
          reliability_score: 90,
        },
        _count: { applications: 2 },
      });
      const result = await service.findById(OFFER_ID);
      expect(result?.employer?.first_name).toBe('Paul');
      expect(result?.acceptedCount).toBe(2);
    });

    it('returns undefined employer when employer is null', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        ...mockOffer,
        employer: null,
        _count: { applications: 0 },
      });
      const result = await service.findById(OFFER_ID);
      expect(result?.employer).toBeUndefined();
    });
  });

  describe('findByEmployerId()', () => {
    it('returns offers for employer', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([mockOffer]);
      const result = await service.findByEmployerId(EMPLOYER_ID);
      expect(result).toHaveLength(1);
      expect(result[0].employer_id).toBe(EMPLOYER_ID);
    });

    it('returns empty array when no offers', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      expect(await service.findByEmployerId(EMPLOYER_ID)).toHaveLength(0);
    });

    it('finds by title or reference, before paginating', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.findByEmployerId(EMPLOYER_ID, {
        page: 0,
        pageSize: 20,
        q: '  ingénieur ',
      });
      const { where } = (prisma.jobOffer.findMany as jest.Mock).mock.calls.at(
        -1,
      )[0];
      expect(where.OR).toEqual([
        { title: { contains: 'ingénieur', mode: 'insensitive' } },
        { reference: { contains: 'ingénieur', mode: 'insensitive' } },
      ]);
      expect(
        (prisma.jobOffer.count as jest.Mock).mock.calls.at(-1)[0].where,
      ).toEqual(where);
    });

    it('ignores a blank search', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.findByEmployerId(EMPLOYER_ID, {
        page: 0,
        pageSize: 20,
        q: '  ',
      });
      expect(
        (prisma.jobOffer.findMany as jest.Mock).mock.calls.at(-1)[0].where.OR,
      ).toBeUndefined();
    });
  });

  describe('getJobOffersForAdmin()', () => {
    const adminOffer = {
      ...mockOffer,
      employer: {
        id: EMPLOYER_ID,
        first_name: 'Paul',
        last_name: 'Kanda',
        email: 'paul@test.com',
        phone: '06 000',
        avatar_url: null,
      },
      _count: { applications: 3 },
    };

    it('returns paginated results', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([adminOffer]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(1);
      const result = await service.getJobOffersForAdmin({ page: 1, limit: 10 });
      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.data[0].employerName).toBe('Paul Kanda');
      // The fixture's employer has no flag: an app employer.
      expect(result.data[0].employerIsBusiness).toBe(false);
    });

    it('says when the offer was posted by a business account', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([
        {
          ...adminOffer,
          employer: { ...adminOffer.employer, is_business: true },
        },
      ]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(1);
      const result = await service.getJobOffersForAdmin({ page: 1, limit: 10 });
      expect(result.data[0].employerIsBusiness).toBe(true);
      // The export and the analytics read the flag from the list query.
      expect(
        (prisma.jobOffer.findMany as jest.Mock).mock.calls[0][0].include
          .employer.select.is_business,
      ).toBe(true);
    });

    /**
     * Two offers, so a mis-keyed aggregate shows up as the wrong offer's
     * numbers rather than as a coincidental match. Every relation is loaded in
     * one page-wide query and then bucketed by id — this is the test for that
     * bucketing.
     */
    it('attributes aggregates to the offer they belong to', async () => {
      const other = { ...adminOffer, id: 'offer-2' };
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([
        adminOffer,
        other,
      ]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(2);
      (prisma.application.groupBy as jest.Mock).mockResolvedValue([
        { job_offer_id: OFFER_ID, status: 'PENDING', _count: { _all: 2 } },
        { job_offer_id: OFFER_ID, status: 'VIEWED', _count: { _all: 1 } },
        { job_offer_id: OFFER_ID, status: 'ACCEPTED', _count: { _all: 1 } },
        { job_offer_id: 'offer-2', status: 'REJECTED', _count: { _all: 4 } },
      ]);
      (prisma.assignment.findMany as jest.Mock).mockResolvedValue([
        {
          job_offer_id: OFFER_ID,
          status: 'COMPLETED',
          worker: { first_name: 'Alice', last_name: 'Dupont' },
        },
        {
          job_offer_id: OFFER_ID,
          status: 'NO_SHOW',
          worker: { first_name: 'Jean', last_name: 'Mabiala' },
        },
      ]);
      (prisma.contactUnlockAttempt.findMany as jest.Mock).mockResolvedValue([
        {
          job_offer_id: OFFER_ID,
          employer_paid: true,
          worker_paid: true,
          unlocked_at: new Date(),
          employer_amount: 500,
          worker_amount: 300,
          job_offer: { quantity: 1, employer_unlock_paid: false },
        },
        {
          job_offer_id: OFFER_ID,
          employer_paid: true,
          worker_paid: false,
          unlocked_at: null,
          employer_amount: 500,
          worker_amount: 300,
          job_offer: { quantity: 1, employer_unlock_paid: false },
        },
      ]);
      (prisma.penalty.findMany as jest.Mock).mockResolvedValue([
        {
          amount: 1000,
          paid_at: null,
          application: { job_offer_id: OFFER_ID },
        },
        {
          amount: 2000,
          paid_at: new Date(),
          application: { job_offer_id: OFFER_ID },
        },
      ]);
      (prisma.rating.findMany as jest.Mock).mockResolvedValue([
        { score: 4, assignment: { job_offer_id: OFFER_ID } },
        { score: 5, assignment: { job_offer_id: OFFER_ID } },
      ]);

      const { data } = await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
      });
      const [first, second] = data;

      // PENDING, VIEWED and WAITING_PAYMENT collapse into one pending bucket.
      expect(first!.applicationsPending).toBe(3);
      expect(first!.applicationsAccepted).toBe(1);
      expect(first!.hiredCount).toBe(2);
      expect(first!.completedCount).toBe(1);
      expect(first!.noShowCount).toBe(1);
      expect(first!.workerNames).toEqual(['Alice Dupont', 'Jean Mabiala']);
      expect(first!.unlockAttempts).toBe(2);
      expect(first!.unlocksCompleted).toBe(1);
      // Both sides of the first attempt, plus the employer's half of the second.
      expect(first!.unlockRevenue).toBe(1300);
      expect(first!.penaltiesCount).toBe(2);
      expect(first!.unpaidPenaltiesCount).toBe(1);
      expect(first!.penaltiesAmount).toBe(3000);
      expect(first!.ratingAvg).toBe(4.5);

      // The second offer only has rejections — nothing may leak across.
      expect(second!.applicationsRejected).toBe(4);
      expect(second!.applicationsPending).toBe(0);
      expect(second!.hiredCount).toBe(0);
      expect(second!.workerNames).toEqual([]);
      expect(second!.ratingAvg).toBeNull();
    });

    /**
     * A multi-seat offer is paid for once by the employer, and that single
     * payment flips `employer_paid` on every candidate's attempt. Summing the
     * fee per attempt reported three times the money actually collected.
     */
    it('counts a job-level employer fee once, not once per candidate', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([adminOffer]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(1);
      (prisma.application.groupBy as jest.Mock).mockResolvedValue([]);
      (prisma.assignment.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.penalty.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.rating.findMany as jest.Mock).mockResolvedValue([]);

      const seat = {
        job_offer_id: OFFER_ID,
        employer_paid: true,
        worker_paid: false,
        unlocked_at: null,
        employer_amount: 500,
        worker_amount: 100,
        job_offer: { quantity: 3, employer_unlock_paid: true },
      };
      (prisma.contactUnlockAttempt.findMany as jest.Mock).mockResolvedValue([
        seat,
        seat,
        seat,
      ]);

      const { data } = await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
      });

      // All three candidates are covered, but only 500 FCFA ever changed hands.
      expect(data[0]!.unlockEmployerPaid).toBe(3);
      expect(data[0]!.unlockRevenue).toBe(500);
    });

    it('skips the aggregate queries when the page is empty', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({ page: 1, limit: 10 });
      expect(prisma.application.groupBy).not.toHaveBeenCalled();
      expect(prisma.assignment.findMany).not.toHaveBeenCalled();
    });

    it('applies search query filter', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({ page: 1, limit: 10, q: 'livreur' });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ OR: expect.any(Array) }),
        }),
      );
    });

    it('applies status filter', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        status: [JobOfferStatus.ACTIVE],
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: [JobOfferStatus.ACTIVE] },
          }),
        }),
      );
    });

    it('applies employment type filter', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        employment_type: [EmploymentType.CDI, EmploymentType.STAGE],
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            employment_type: { in: [EmploymentType.CDI, EmploymentType.STAGE] },
          }),
        }),
      );
    });

    it('applies payment flow filter', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        payment_flow: [PaymentFlow.DAILY, PaymentFlow.MONTHLY],
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            payment_flow: { in: [PaymentFlow.DAILY, PaymentFlow.MONTHLY] },
          }),
        }),
      );
    });

    it('applies both amount bounds together', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        amount_min: 10000,
        amount_max: 50000,
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            amount: { gte: 10000, lte: 50000 },
          }),
        }),
      );
    });

    it('applies a lone amount bound without inventing the other', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        amount_max: 50000,
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ amount: { lte: 50000 } }),
        }),
      );
    });

    it('treats an amount bound of 0 as a real bound, not as absent', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        amount_min: 0,
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ amount: { gte: 0 } }),
        }),
      );
    });

    it('leaves amount unconstrained when neither bound is given', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({ page: 1, limit: 10 });
      const [[call]] = (prisma.jobOffer.findMany as jest.Mock).mock.calls;
      expect(call.where).not.toHaveProperty('amount');
    });

    it('returns results without error when called with basic params', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      const result = await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
      });
      expect(result.data).toHaveLength(0);
      expect(result.total).toBe(0);
    });

    it('uses "—" when employer name is empty', async () => {
      const noNameOffer = {
        ...adminOffer,
        employer: { ...adminOffer.employer, first_name: null, last_name: null },
      };
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([noNameOffer]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(1);
      const result = await service.getJobOffersForAdmin({ page: 1, limit: 10 });
      expect(result.data[0].employerName).toBe('—');
    });

    it('ignores empty search query', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({ page: 1, limit: 10, q: '  ' });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.not.objectContaining({ OR: expect.any(Array) }),
        }),
      );
    });
  });

  describe('getJobOfferStatsForAdmin()', () => {
    it('counts live offers by status, payment, type and country, most first', async () => {
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(9);
      const groupBy = jest.fn(({ by: [field] }: { by: string[] }) => {
        const rows: Record<string, [string | null, number][]> = {
          status: [
            ['CLOSED', 2],
            ['PUBLISHED', 7],
          ],
          payment_flow: [
            [null, 5],
            ['DAILY', 1],
            ['MONTHLY', 3],
          ],
          employment_type: [['MISSION', 9]],
          country_code: [
            ['CD', 2],
            [null, 1],
            ['CG', 6],
          ],
        };
        return Promise.resolve(
          rows[field].map(([value, count]) => ({
            [field]: value,
            _count: { _all: count },
          })),
        );
      });
      (prisma.jobOffer as unknown as { groupBy: jest.Mock }).groupBy = groupBy;

      const stats = await service.getJobOfferStatsForAdmin();

      for (const [call] of groupBy.mock.calls) {
        expect(call.where).toEqual({ deleted_at: null });
      }
      expect(prisma.jobOffer.count).toHaveBeenCalledWith({
        where: { deleted_at: null },
      });
      expect(stats).toEqual({
        total: 9,
        status: [
          { value: 'PUBLISHED', count: 7 },
          { value: 'CLOSED', count: 2 },
        ],
        // « Not set » last, even when it's the biggest.
        paymentFlow: [
          { value: 'MONTHLY', count: 3 },
          { value: 'DAILY', count: 1 },
          { value: null, count: 5 },
        ],
        employmentType: [{ value: 'MISSION', count: 9 }],
        country: [
          { value: 'CG', count: 6 },
          { value: 'CD', count: 2 },
          { value: null, count: 1 },
        ],
      });
    });
  });

  describe('getJobOffersForAdmin() — country', () => {
    it('filters by country', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.jobOffer.count as jest.Mock).mockResolvedValue(0);
      await service.getJobOffersForAdmin({
        page: 1,
        limit: 10,
        country_code: ['CG', 'CD'],
      });
      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            country_code: { in: ['CG', 'CD'] },
          }),
        }),
      );
    });
  });

  describe('getJobOfferDetailForAdmin()', () => {
    const detailOffer = {
      ...mockOffer,
      employer: {
        id: EMPLOYER_ID,
        first_name: 'Paul',
        last_name: 'Kanda',
        email: 'paul@test.com',
        phone: '06 000',
        avatar_url: 'https://avatar.com/img',
      },
      applications: [
        {
          id: 'app-1',
          worker_id: WORKER_ID,
          status: 'PENDING',
          penalty_applied: false,
          penalty_amount: 5000,
          cancelled_at: new Date(),
          cancellation_reason: 'Empêchement',
          created_at: new Date(),
          worker: {
            id: WORKER_ID,
            first_name: 'Ana',
            last_name: 'Mbo',
            email: 'ana@test.com',
            phone: '07 111',
            avatar_url: null,
          },
        },
      ],
      _count: { applications: 1 },
    };

    it('returns full detail with applications', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(detailOffer);
      const result = await service.getJobOfferDetailForAdmin(OFFER_ID);
      expect(result.applications).toHaveLength(1);
      expect(result.applications[0].workerName).toBe('Ana Mbo');
      expect(result.applications[0].penaltyAmount).toBe(5000);
      expect(result.applications[0].cancellationReason).toBe('Empêchement');
      expect(result.employerAvatarUrl).toBe('https://avatar.com/img');
    });

    it('throws NotFoundException when not found', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(
        service.getJobOfferDetailForAdmin('non-existent'),
      ).rejects.toThrow(NotFoundException);
    });

    it('uses "—" when worker has no name', async () => {
      const noNameApp = {
        ...detailOffer,
        applications: [
          {
            ...detailOffer.applications[0],
            worker: {
              ...detailOffer.applications[0].worker,
              first_name: null,
              last_name: null,
            },
          },
        ],
      };
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(noNameApp);
      const result = await service.getJobOfferDetailForAdmin(OFFER_ID);
      expect(result.applications[0].workerName).toBe('—');
    });
  });

  describe('deleteJobOfferByAdmin()', () => {
    it('archives offer successfully (soft delete)', async () => {
      (prisma.jobOffer.findFirst as jest.Mock).mockResolvedValue({
        id: OFFER_ID,
      });
      (prisma.jobOffer.update as jest.Mock).mockResolvedValue(mockOffer);
      await expect(
        service.deleteJobOfferByAdmin(OFFER_ID),
      ).resolves.toBeUndefined();
      expect(prisma.jobOffer.update).toHaveBeenCalledWith({
        where: { id: OFFER_ID },
        data: { deleted_at: expect.any(Date) },
      });
    });

    it('unlinks the bell notifications that led to it', async () => {
      (prisma.jobOffer.findFirst as jest.Mock).mockResolvedValue({
        id: OFFER_ID,
      });
      (prisma.application.findMany as jest.Mock).mockResolvedValue([
        { id: 'app-1' },
      ]);

      await service.deleteJobOfferByAdmin(OFFER_ID);

      expect(
        (
          prisma as unknown as {
            profileNotification: { updateMany: jest.Mock };
          }
        ).profileNotification.updateMany,
      ).toHaveBeenCalledWith({
        where: {
          link: {
            in: expect.arrayContaining([
              `/offres/${OFFER_ID}`,
              '/applications/app-1/paiement',
            ]),
          },
        },
        data: { link: null },
      });
    });

    it('throws NotFoundException when not found', async () => {
      (prisma.jobOffer.findFirst as jest.Mock).mockResolvedValue(null);
      await expect(service.deleteJobOfferByAdmin('no')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // Pentest A2-F14 (#870): archiving an employer left its offers open,
  // indexed, recommended and taking applications.
  describe('archived employers', () => {
    const at = new Date('2026-10-22T10:00:00Z');

    it('archives their recruiting offers, at the same instant', async () => {
      (prisma.jobOffer.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'o-1' },
      ]);
      (prisma.jobOffer.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      await service.archiveOffersOfArchivedEmployers({ ids: ['e-1'], at });

      expect(prisma.jobOffer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            employer_id: { in: ['e-1'] },
            deleted_at: null,
            status: { in: ['ACTIVE', 'PARTIALLY_FILLED'] },
          }),
        }),
      );
      expect(prisma.jobOffer.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['o-1'] }, deleted_at: null },
        data: { deleted_at: at },
      });
    });

    it('restores exactly the offers archived with them', async () => {
      await service.restoreOffersOfRestoredEmployers({
        restored: [{ id: 'e-1', at }],
      });

      expect(prisma.jobOffer.updateMany).toHaveBeenCalledWith({
        where: { employer_id: 'e-1', deleted_at: at },
        data: { deleted_at: null },
      });
    });
  });

  describe('bulkSoftDeleteByAdmin()', () => {
    it('archives the given offers and returns the count', async () => {
      (prisma.jobOffer.updateMany as jest.Mock).mockResolvedValue({ count: 2 });

      const result = await service.bulkSoftDeleteByAdmin(['a', 'b']);

      expect(result).toEqual({ count: 2 });
      expect(prisma.jobOffer.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['a', 'b'] }, deleted_at: null },
        data: { deleted_at: expect.any(Date) },
      });
    });

    // Pentest A2-F02 (#858): archiving left applicants waiting on an offer
    // nobody could act on any more.
    it('closes the applicants still waiting on the archived offers', async () => {
      (prisma.jobOffer.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.application.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'app-1' },
      ]);

      await service.bulkSoftDeleteByAdmin(['a']);

      expect(prisma.application.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['app-1'] } },
          data: expect.objectContaining({ status: 'REJECTED' }),
        }),
      );
    });

    it('is a no-op for an empty id list', async () => {
      const result = await service.bulkSoftDeleteByAdmin([]);
      expect(result).toEqual({ count: 0 });
      expect(prisma.jobOffer.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('updateJobOfferByAdmin()', () => {
    const detailOffer = {
      ...mockOffer,
      employer: {
        id: EMPLOYER_ID,
        first_name: 'Paul',
        last_name: 'Kanda',
        email: 'paul@test.com',
        phone: '06 000',
        avatar_url: null,
      },
      applications: [],
      _count: { applications: 0 },
    };

    it('updates offer with all fields', async () => {
      (prisma.jobOffer.findUnique as jest.Mock)
        .mockResolvedValueOnce({ id: OFFER_ID, status: JobOfferStatus.ACTIVE })
        .mockResolvedValueOnce(detailOffer);
      (prisma.jobOffer.update as jest.Mock).mockResolvedValue(mockOffer);
      const result = await service.updateJobOfferByAdmin(OFFER_ID, {
        title: 'Nouveau titre',
        description: 'Nouvelle description longue pour passer la validation',
        scheduledAt: futureDate(6),
        amount: 20000,
        paymentFlow: PaymentFlow.DAILY,
        address: '456 Boulevard du 30 Juin',
        note: 'Apportez vos outils',
        quantity: 3,
      });
      expect(result.id).toBe(OFFER_ID);
    });

    it('handles empty note (clears to null)', async () => {
      (prisma.jobOffer.findUnique as jest.Mock)
        .mockResolvedValueOnce({ id: OFFER_ID, status: JobOfferStatus.ACTIVE })
        .mockResolvedValueOnce(detailOffer);
      (prisma.jobOffer.update as jest.Mock).mockResolvedValue(mockOffer);
      await service.updateJobOfferByAdmin(OFFER_ID, { note: '' });
      expect(prisma.jobOffer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ note: null }),
        }),
      );
    });

    it('throws NotFoundException when not found', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(
        service.updateJobOfferByAdmin('no', { title: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when offer not ACTIVE', async () => {
      (prisma.jobOffer.findUnique as jest.Mock).mockResolvedValue({
        id: OFFER_ID,
        status: JobOfferStatus.CANCELLED,
      });
      await expect(
        service.updateJobOfferByAdmin(OFFER_ID, { title: 'X' }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
