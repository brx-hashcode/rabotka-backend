import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { AdminNotificationEvent } from '../../../common/events/admin-notification.events';
import { ProfileService } from '../profile.service';
import { GeoService } from '../../geo/geo.service';
import { Prisma } from '@prisma/client';

jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

const baseProfile = {
  id: 'p-1',
  first_name: 'Alice',
  last_name: 'Dupont',
  email: 'alice@example.com',
  phone: '+242000001',
  address: '10 Rue Paris',
  description: 'Expert',
  profile_type: 'WORKER',
  status: 'ACTIVE',
  verification_status: 'VERIFIED',
  reliability_score: 90,
  whatsapp_connected: true,
  avatar_url: null,
  created_at: new Date(),
  updated_at: new Date(),
  verified_by: null,
  verified_at: null,
  rejection_reason: null,
  kyc_verification_note: null,
  _count: { job_offers: 0, applications: 2, penalties: 1 },
  kyc_documents: [],
  kyc_verification_images: [],
  categories: [],
  category: null,
};

function makePrisma() {
  return {
    profile: {
      findUnique: jest.fn().mockResolvedValue(baseProfile),
      update: jest.fn().mockResolvedValue(baseProfile),
      create: jest.fn().mockResolvedValue({ id: 'new-p-1' }),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([baseProfile]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ person_id: 'person-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // The number's person (people.phone): none by default, so a number is free.
    person: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'person-1' }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    penalty: {
      count: jest.fn().mockResolvedValue(0),
      // The admin list resolves unpaid-penalty counts for a whole page in one
      // grouped query rather than one count per profile.
      groupBy: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    application: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest
      .fn()
      .mockImplementation((calls) =>
        Array.isArray(calls) ? Promise.resolve(calls) : calls(makePrisma()),
      ),
    kycDocument: {
      updateMany: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
      // A profile reviewed by these tests sent its documents unless one says
      // otherwise (NOT_SUBMITTED has none).
      count: jest.fn().mockResolvedValue(3),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    kycVerificationImage: {
      deleteMany: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    file: {
      create: jest.fn().mockResolvedValue({}),
    },
    profilePlatformDocumentLink: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    document: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
      delete: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
  };
}

function makeFileService() {
  return {
    uploadToStorage: jest.fn().mockResolvedValue({
      url: 'https://cdn.example.com/file.jpg',
      key: 'folder/file.jpg',
      bucket: 'bucket',
      provider: 'cloudflare',
      originalFilename: 'file.jpg',
      mimeType: 'image/jpeg',
      size: 100,
    }),
    // `createProfileWithDocuments` confirms every KYC object is really in the
    // bucket before it writes a row. Default to "it is there"; the tests that
    // care about a missing object override this.
    exists: jest.fn().mockResolvedValue(true),
    deleteStoredObject: jest.fn().mockResolvedValue(undefined),
    getPresignedUrl: jest
      .fn()
      .mockResolvedValue('https://signed.example.com/x'),
    download: jest.fn().mockResolvedValue({
      body: { pipe: jest.fn() },
      contentType: 'image/jpeg',
      contentLength: 100,
    }),
  };
}

function makeRedis() {
  return {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    setex: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(300),
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    zadd: jest.fn().mockResolvedValue(1),
    zrangebyscore: jest.fn().mockResolvedValue([]),
    zrem: jest.fn().mockResolvedValue(1),
  };
}

function makeWhatsApp() {
  return {
    sendTextMessage: jest.fn().mockResolvedValue(true),
    sendTemplateMessage: jest.fn().mockResolvedValue(true),
    isConfigured: jest.fn().mockReturnValue(true),
  };
}

function makeConfigService() {
  return {
    // Répond PAR CLÉ. La version précédente renvoyait la même valeur pour
    // toutes, ce qui donnait à `kycBucket` une URL de frontend en guise de nom
    // de bucket — un mock qui ne peut pas distinguer deux réglages ne peut pas
    // attraper une confusion entre eux.
    get: jest.fn((key: string) => {
      switch (key) {
        case 'CLOUDFLARE_KYC_BUCKET_NAME':
          return 'rabotka-kyc';
        case 'CLOUDFLARE_BUCKET_NAME':
          return 'rabotka-public';
        // The base the fixture urls are served under. `resolveKycObject`
        // derives the object key from it, so a wrong value here makes every
        // signup 400 — which is exactly the failure it is meant to catch.
        case 'CLOUDFLARE_PUBLIC_BASE_URL':
          return 'https://cdn.example.com';
        default:
          return 'http://localhost:3000';
      }
    }),
  };
}

function makeDocumentService() {
  return {
    fillDocumentTemplateAsPdf: jest
      .fn()
      .mockResolvedValue(Buffer.from('pdf-content')),
  };
}

describe('ProfileService', () => {
  let service: ProfileService;
  let prisma: ReturnType<typeof makePrisma>;
  let fileService: ReturnType<typeof makeFileService>;
  let redis: ReturnType<typeof makeRedis>;
  let whatsApp: ReturnType<typeof makeWhatsApp>;
  let configService: ReturnType<typeof makeConfigService>;
  let documentService: ReturnType<typeof makeDocumentService>;
  let portfolioService: { ensurePortfolioSlug: jest.Mock };
  let referralService: {
    recordReferral: jest.Mock;
    settleHeldForReferrer: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = makePrisma();
    // Make $transaction pass the same mock instance so spies on prisma.profile.update etc. are observable
    prisma.$transaction.mockImplementation((calls: any) =>
      Array.isArray(calls) ? Promise.resolve(calls) : calls(prisma),
    );
    fileService = makeFileService();
    redis = makeRedis();
    whatsApp = makeWhatsApp();
    configService = makeConfigService();
    documentService = makeDocumentService();
    portfolioService = {
      ensurePortfolioSlug: jest.fn().mockResolvedValue('alice-dupont-a1b2c3'),
    };
    referralService = {
      recordReferral: jest.fn().mockResolvedValue(null),
      settleHeldForReferrer: jest.fn().mockResolvedValue(undefined),
    };
    service = new ProfileService(
      prisma as any,
      fileService as any,
      redis as any,
      whatsApp as any,
      { mint: jest.fn().mockResolvedValue('login-code-1') } as any,
      configService as any,
      {} as any, // mailService
      {
        wrap: jest
          .fn()
          .mockImplementation((html: string) => Promise.resolve(html)),
      } as any, // layoutService
      { emit: jest.fn() } as any, // eventEmitter
      {
        getProfileWalletBalance: jest.fn().mockResolvedValue(0),
        grantWelcomeCredit: jest.fn().mockResolvedValue(undefined),
        getWelcomeCreditsConfig: jest.fn().mockResolvedValue({
          workerCreditFcfa: 100,
          employerCreditFcfa: 500,
        }),
        creditProfileWallet: jest.fn().mockResolvedValue(undefined),
      } as any, // walletService
      documentService as any, // documentService
      {
        indexWorkerProfile: jest.fn().mockResolvedValue(undefined),
        indexEmployerProfile: jest.fn().mockResolvedValue(undefined),
        deleteWorkerFromIndex: jest.fn().mockResolvedValue(undefined),
        deleteEmployerFromIndex: jest.fn().mockResolvedValue(undefined),
      } as any, // matchingService
      {
        ensureSeeded: jest.fn().mockResolvedValue(undefined),
      } as any, // interestClusters
      { geocode: jest.fn().mockResolvedValue(null) } as any, // geocodingService
      {
        // Pass-through: the loader always runs, so these tests keep asserting
        // real query behaviour rather than a cached value.
        wrap: (_k: string, _t: number, loader: () => unknown) => loader(),
        listKey: (e: string) => e,
        dashboardKey: (e: string) => e,
        invalidate: jest.fn(),
      } as any, // adminCache
      portfolioService as any, // portfolioService
      // The real one: it has no dependencies beyond a checked-in JSON file, so
      // mocking it would only weaken the country/city assertions below.
      new GeoService(), // geo
      referralService as any, // referralService
    );
  });

  describe('findById()', () => {
    it('returns formatted profile response', async () => {
      const result = await service.findById('p-1');
      expect(result.id).toBe('p-1');
      expect(result.firstName).toBe('Alice');
      expect(result.email).toBe('alice@example.com');
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(service.findById('missing')).rejects.toThrow(
        'Profil non trouvé',
      );
    });
  });

  describe('updateProfile()', () => {
    it('updates profile and returns result', async () => {
      const result = await service.updateProfile('p-1', { firstName: 'Bob' });
      expect(prisma.profile.update).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(service.updateProfile('missing', {})).rejects.toThrow(
        'Profil non trouvé',
      );
    });

    it('updates profile fields without allowing status change', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(baseProfile);
      prisma.profile.findUnique.mockResolvedValueOnce(baseProfile);
      await service.updateProfile('p-1', { firstName: 'Bob' });
      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({ status: expect.anything() }),
        }),
      );
    });

    describe("a business's sign-in address", () => {
      const holder = {
        ...baseProfile,
        is_business: true,
        email: 'boss@acme.cg',
      };

      it('is refused, unproven, even from the holder', async () => {
        prisma.profile.findUnique.mockResolvedValueOnce(holder);
        await expect(
          service.updateProfile('p-1', { email: 'member@other.cg' }),
        ).rejects.toThrow('support Rabotka');
        expect(prisma.profile.update).not.toHaveBeenCalled();
      });

      it('lets the rest of the form through, the same address included', async () => {
        prisma.profile.findUnique.mockResolvedValueOnce(holder);
        await service.updateProfile('p-1', {
          email: 'boss@acme.cg',
          description: 'Recrute',
        });
        expect(prisma.profile.update).toHaveBeenCalled();
      });

      it("is the person's: the other account's copy follows", async () => {
        prisma.profile.findUnique.mockResolvedValueOnce({
          ...baseProfile,
          is_business: false,
          email: 'old@example.com',
        });
        prisma.profile.update.mockResolvedValueOnce({ person_id: 'person-1' });

        await service.updateProfile('p-1', { email: 'new@example.com' });

        expect(prisma.person.update).toHaveBeenCalledWith({
          where: { id: 'person-1' },
          data: { email: 'new@example.com' },
        });
        expect(prisma.profile.updateMany).toHaveBeenCalledWith({
          where: { person_id: 'person-1' },
          data: { email: 'new@example.com' },
        });
      });

      it('says so when another person holds the address', async () => {
        prisma.profile.findUnique.mockResolvedValueOnce({
          ...baseProfile,
          is_business: false,
          email: 'old@example.com',
        });
        prisma.profile.update.mockResolvedValueOnce({ person_id: 'person-1' });
        prisma.person.update.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('Unique constraint', {
            code: 'P2002',
            clientVersion: 'test',
            meta: { target: ['email'] },
          }),
        );

        await expect(
          service.updateProfile('p-1', { email: 'taken@example.com' }),
        ).rejects.toThrow('Un compte avec cette adresse e-mail existe déjà');
      });

      it('stays editable for a worker', async () => {
        prisma.profile.findUnique.mockResolvedValueOnce({
          ...baseProfile,
          is_business: false,
        });
        await service.updateProfile('p-1', { email: 'new@example.com' });
        expect(prisma.profile.update).toHaveBeenCalled();
      });
    });

    /**
     * The optional second number, unlike `phone`, which this DTO omits: the
     * WhatsApp number is the login identity and changing it needs an OTP
     * round-trip, a direct line is ordinary contact detail.
     */
    describe('directPhone', () => {
      it('writes a supplied number', async () => {
        await service.updateProfile('p-1', { directPhone: '+242060000000' });
        expect(prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ direct_phone: '+242060000000' }),
          }),
        );
      });

      // "No second number" is a legitimate state — most people have one — so
      // the user needs a way to remove one they added by mistake.
      it('clears the column on an empty string rather than storing one', async () => {
        await service.updateProfile('p-1', { directPhone: '' });
        expect(prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ direct_phone: null }),
          }),
        );
      });

      it('leaves the column alone when the field is absent', async () => {
        await service.updateProfile('p-1', { firstName: 'Bob' });
        expect(prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.not.objectContaining({
              direct_phone: expect.anything(),
            }),
          }),
        );
      });
    });
  });

  describe('updateAvatar()', () => {
    const avatarFile = {
      fieldname: 'avatar',
      originalname: 'avatar.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('fake'),
      size: 4,
    } as Express.Multer.File;

    it('uploads avatar and updates profile', async () => {
      const result = await service.updateAvatar('p-1', avatarFile);
      expect(result.avatarUrl).toBe('https://cdn.example.com/file.jpg');
      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { avatar_url: 'https://cdn.example.com/file.jpg' },
        }),
      );
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(service.updateAvatar('missing', avatarFile)).rejects.toThrow(
        'Profil non trouvé',
      );
    });

    it('throws BadRequestException when no file provided', async () => {
      await expect(service.updateAvatar('p-1', null as any)).rejects.toThrow(
        'photo de profil est requise',
      );
    });
  });

  describe('setIllustratedAvatar()', () => {
    it('stores the drawing as a PNG photo and sets it', async () => {
      const result = await service.setIllustratedAvatar('p-1', {
        hair: 'afro',
        skin: 2,
        background: 5,
      });

      expect(result.avatarUrl).toBe('https://cdn.example.com/file.jpg');
      const [file, options] = fileService.uploadToStorage.mock.calls[0];
      expect(options).toEqual({ folder: 'avatars', access: 'public' });
      expect(file.mimetype).toBe('image/png');
      // A real PNG, not the SVG: WhatsApp and mail clients take PNGs.
      expect(file.buffer.subarray(1, 4).toString()).toBe('PNG');
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { avatar_url: 'https://cdn.example.com/file.jpg' },
      });
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.setIllustratedAvatar('missing', {
          hair: 'short',
          skin: 0,
          background: 0,
        }),
      ).rejects.toThrow('Profil non trouvé');
      expect(fileService.uploadToStorage).not.toHaveBeenCalled();
    });
  });

  describe('getPenaltiesByProfileId()', () => {
    it('returns empty array when no penalties', async () => {
      prisma.penalty.findMany.mockResolvedValue([]);
      const result = await service.getPenaltiesByProfileId('p-1');
      expect(result).toEqual([]);
    });

    it('maps penalties to response format', async () => {
      prisma.penalty.findMany.mockResolvedValue([
        {
          id: 'pen-1',
          amount: 5000,
          reason: 'Late',
          applied_at: new Date(),
          paid_at: null,
          application_id: 'app-1',
          application: { job_offer: { title: 'Plombier' } },
        },
      ]);
      const result = await service.getPenaltiesByProfileId('p-1');
      expect(result).toHaveLength(1);
      expect(result[0].amount).toBe(5000);
      expect(result[0].jobOfferTitle).toBe('Plombier');
    });
  });

  describe('markPenaltyPaid()', () => {
    it('marks penalty as paid', async () => {
      prisma.penalty.findUnique.mockResolvedValue({
        id: 'pen-1',
        profile_id: 'p-1',
        paid_at: null,
      });
      await service.markPenaltyPaid('pen-1', 'p-1');
      expect(prisma.penalty.update).toHaveBeenCalled();
    });

    it('throws NotFoundException when penalty does not belong to profile', async () => {
      prisma.penalty.findUnique.mockResolvedValue({
        id: 'pen-1',
        profile_id: 'other',
      });
      await expect(service.markPenaltyPaid('pen-1', 'p-1')).rejects.toThrow(
        'Pénalité introuvable',
      );
    });

    it('does nothing when already paid', async () => {
      prisma.penalty.findUnique.mockResolvedValue({
        id: 'pen-1',
        profile_id: 'p-1',
        paid_at: new Date(),
      });
      await service.markPenaltyPaid('pen-1', 'p-1');
      expect(prisma.penalty.update).not.toHaveBeenCalled();
    });
  });

  describe('getApplicationsByProfileId()', () => {
    it('returns paginated applications', async () => {
      prisma.application.findMany.mockResolvedValue([
        {
          id: 'app-1',
          status: 'PENDING',
          created_at: new Date(),
          job_offer: {
            id: 'jo-1',
            title: 'Plombier',
            scheduled_at: new Date(),
            amount: 15000,
            address: '10 Rue Paris',
            status: 'ACTIVE',
          },
        },
      ]);
      prisma.application.count.mockResolvedValue(1);
      const result = await service.getApplicationsByProfileId('p-1', 1, 10);
      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('leaves out deleted applications and those on archived offers, which have no page', async () => {
      prisma.application.findMany.mockResolvedValue([]);
      prisma.application.count.mockResolvedValue(0);
      await service.getApplicationsByProfileId('p-1', 1, 10);
      const where = {
        worker_id: 'p-1',
        deleted_at: null,
        job_offer: { deleted_at: null },
      };
      expect(prisma.application.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
      expect(prisma.application.count).toHaveBeenCalledWith({ where });
    });
  });

  describe('getProfileDetailForAdmin()', () => {
    it('returns full admin profile detail', async () => {
      const result = await service.getProfileDetailForAdmin('p-1');
      expect(result.id).toBe('p-1');
      expect(result.kycDocuments).toBeDefined();
    });

    it("shows a worker's committed cancellations against the suspension threshold", async () => {
      (service as any).systemConfig = {
        getFees: jest.fn().mockResolvedValue({
          cancellationSuspensionCount: 3,
          cancellationSuspensionWindowDays: 30,
        }),
      };
      prisma.profile.findUnique.mockResolvedValueOnce({
        ...(await prisma.profile.findUnique()),
        profile_type: 'WORKER',
      });
      prisma.application.count.mockResolvedValue(1);

      const result = await service.getProfileDetailForAdmin('p-1');

      expect(result.cancellations).toEqual({
        inWindow: 1,
        threshold: 3,
        windowDays: 30,
      });
      expect(prisma.application.count.mock.calls[0][0].where).toMatchObject({
        worker_id: 'p-1',
        cancelled_by: 'WORKER',
      });
    });

    it('has no cancellation counter for an employer', async () => {
      (service as any).systemConfig = {
        getFees: jest.fn().mockResolvedValue({
          cancellationSuspensionCount: 3,
          cancellationSuspensionWindowDays: 30,
        }),
      };
      prisma.profile.findUnique.mockResolvedValueOnce({
        ...(await prisma.profile.findUnique()),
        profile_type: 'EMPLOYER',
      });

      const result = await service.getProfileDetailForAdmin('p-1');

      expect(result.cancellations).toBeNull();
    });

    it("links the person's other live account on the same number", async () => {
      const created = new Date('2026-11-30T10:00:00Z');
      prisma.profile.findMany.mockResolvedValueOnce([
        {
          id: 'p-2',
          profile_type: 'EMPLOYER',
          status: 'ACTIVE',
          created_at: created,
        },
      ]);

      const result = await service.getProfileDetailForAdmin('p-1');

      expect(result.otherAccounts).toEqual([
        {
          id: 'p-2',
          profileType: 'EMPLOYER',
          status: 'ACTIVE',
          createdAt: created,
        },
      ]);
      expect(prisma.profile.findMany.mock.calls[0][0].where).toEqual({
        id: { not: 'p-1' },
        deleted_at: null,
        person: { profiles: { some: { id: 'p-1' } } },
      });
    });

    it('throws NotFoundException when not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(service.getProfileDetailForAdmin('missing')).rejects.toThrow(
        'Profil non trouvé',
      );
    });
  });

  describe('getProfilesForAdmin()', () => {
    it('returns paginated profiles list', async () => {
      prisma.profile.count.mockResolvedValue(1);
      const result = await service.getProfilesForAdmin({ page: 1, limit: 10 });
      expect(result.data).toBeDefined();
      expect(result.total).toBe(1);
    });

    it('applies search filter', async () => {
      await service.getProfilesForAdmin({ page: 1, limit: 10, q: 'Alice' });
      expect(prisma.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ OR: expect.any(Array) }),
        }),
      );
    });

    it('applies status filter', async () => {
      await service.getProfilesForAdmin({
        page: 1,
        limit: 10,
        status: ['ACTIVE'] as any,
      });
      expect(prisma.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: { in: ['ACTIVE'] } }),
        }),
      );
    });
  });

  describe('requestWhatsAppVerification()', () => {
    it('sends verification link and returns success', async () => {
      const result = await service.requestWhatsAppVerification('p-1');
      expect(result.success).toBe(true);
      expect(redis.set).toHaveBeenCalled();
      expect(whatsApp.sendTextMessage).toHaveBeenCalled();
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.requestWhatsAppVerification('missing'),
      ).rejects.toThrow('Profil non trouvé');
    });

    it('throws ServiceUnavailableException when WhatsApp not configured', async () => {
      whatsApp.isConfigured.mockReturnValue(false);
      await expect(service.requestWhatsAppVerification('p-1')).rejects.toThrow(
        'configuré',
      );
    });

    it('cleans up token and throws when message send fails', async () => {
      whatsApp.sendTextMessage.mockResolvedValue(null);
      await expect(service.requestWhatsAppVerification('p-1')).rejects.toThrow(
        'Échec',
      );
      expect(redis.del).toHaveBeenCalled();
    });
  });

  /**
   * Changing the WhatsApp number is the one edit that can lock a user out of
   * their own account: it IS the login identity. So the invariant under test
   * throughout is prove-then-switch — nothing reaches the profile until the new
   * handset has answered.
   */
  describe('phone change', () => {
    const CURRENT = '+242060000000';
    const NEW = '+242061111111';

    function givenProfile() {
      prisma.profile.findUnique.mockReset();
      // The profile; the uniqueness check on the new number goes through the
      // person (person.findUnique: none by default, and no profile still
      // holding the number in the fallback: the number is free).
      prisma.profile.findMany.mockResolvedValue([]);
      prisma.profile.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        phone: CURRENT,
      });
    }

    /** The pending change as `requestPhoneChange` stored it. */
    function pendingCode(): string {
      const stored = redis.set.mock.calls.at(-1)?.[1] as string;
      return (JSON.parse(stored) as { code: string }).code;
    }

    // Pentest A2-F10 (#866): no send cap, and each request reset the
    // five-guess limit.
    describe('limits', () => {
      it('refuses a 6th code request within the window', async () => {
        givenProfile();
        redis.incr.mockResolvedValueOnce(6);

        await expect(
          service.requestPhoneChange('p-1', NEW),
        ).rejects.toThrow('Trop de codes demandés');
        expect(whatsApp.sendTemplateMessage).not.toHaveBeenCalled();
      });

      it('locks the flow once wrong guesses add up across codes', async () => {
        redis.get.mockImplementation((key: string) =>
          Promise.resolve(key.includes('phone-change-misses') ? '20' : null),
        );

        await expect(
          service.confirmPhoneChange('p-1', '123456'),
        ).rejects.toThrow('Trop de codes incorrects');
      });

      it('counts a wrong guess towards the day, outside the code', async () => {
        redis.get.mockImplementation((key: string) =>
          Promise.resolve(
            key.includes('phone-change-misses')
              ? null
              : JSON.stringify({ phone: NEW, code: '111111', attempts: 0 }),
          ),
        );

        await expect(
          service.confirmPhoneChange('p-1', '999999'),
        ).rejects.toThrow('Code incorrect');
        expect(redis.incr).toHaveBeenCalledWith(
          expect.stringContaining('phone-change-misses:p-1'),
        );
      });

      it('compares the number in one canonical form', async () => {
        givenProfile();

        // Same number as the account, typed without the +.
        await expect(
          service.requestPhoneChange('p-1', CURRENT.slice(1)),
        ).rejects.toThrow('déjà celui de votre compte');
      });
    });

    describe('requestPhoneChange()', () => {
      it('sends the code to the NEW number, not the one being replaced', async () => {
        givenProfile();
        await service.requestPhoneChange('p-1', NEW);

        expect(whatsApp.sendTemplateMessage).toHaveBeenCalledWith(
          NEW,
          'otp',
          expect.stringMatching(/^\d{6}$/),
          // The profile id now rides along so the code lands in the
          // conversation history rather than only in the delivery log.
          'p-1',
        );
      });

      // The whole point of the two steps.
      it('writes nothing to the profile', async () => {
        givenProfile();
        await service.requestPhoneChange('p-1', NEW);
        expect(prisma.profile.update).not.toHaveBeenCalled();
      });

      it('refuses the number already on the account', async () => {
        givenProfile();
        await expect(service.requestPhoneChange('p-1', CURRENT)).rejects.toThrow(
          'déjà celui de votre compte',
        );
      });

      // `people.phone` is UNIQUE: without this the failure would surface as an opaque
      // database error after the user had already entered a code.
      it('refuses a number held by another account', async () => {
        givenProfile();
        prisma.person.findUnique.mockResolvedValue({
          active_profile_id: 'p-2',
          profiles: [
            {
              id: 'p-2',
              deleted_at: null,
              last_login_at: null,
              created_at: new Date(0),
            },
          ],
        });

        await expect(service.requestPhoneChange('p-1', NEW)).rejects.toThrow(
          'déjà utilisé par un autre compte',
        );
      });

      it('stores no pending change when the number cannot be reached', async () => {
        givenProfile();
        whatsApp.sendTemplateMessage.mockResolvedValueOnce(false);

        await expect(service.requestPhoneChange('p-1', NEW)).rejects.toThrow(
          'bien sur WhatsApp',
        );
        expect(redis.set).not.toHaveBeenCalled();
      });
    });

    describe('confirmPhoneChange()', () => {
      function givenPending(overrides: Record<string, unknown> = {}) {
        redis.get.mockResolvedValue(
          JSON.stringify({ phone: NEW, code: '123456', attempts: 0, ...overrides }),
        );
      }

      it('switches the number and marks it WhatsApp-reachable', async () => {
        givenPending();
        const result = await service.confirmPhoneChange('p-1', '123456');

        expect(result).toEqual({ success: true, phone: NEW });
        // The number is the person's: it moves there, and every profile of
        // that person follows.
        expect(prisma.profile.findUniqueOrThrow).toHaveBeenCalledWith({
          where: { id: 'p-1' },
          select: { person_id: true },
        });
        expect(prisma.person.update).toHaveBeenCalledWith({
          where: { id: 'person-1' },
          data: { phone: NEW },
        });
        expect(prisma.profile.updateMany).toHaveBeenCalledWith({
          where: { person_id: 'person-1' },
          data: {
            phone: NEW,
            whatsapp_connected: true,
            phone_verified_at: expect.any(Date),
          },
        });
      });

      it('consumes the pending change so a code cannot be replayed', async () => {
        givenPending();
        await service.confirmPhoneChange('p-1', '123456');
        expect(redis.del).toHaveBeenCalled();
      });

      it('leaves the number alone on a wrong code', async () => {
        givenPending();
        await expect(service.confirmPhoneChange('p-1', '000000')).rejects.toThrow(
          'Code incorrect',
        );
        expect(prisma.profile.update).not.toHaveBeenCalled();
      });

      // Six digits is one in a million per guess — true only while the guesses
      // are bounded.
      it('discards the pending change once attempts run out', async () => {
        givenPending({ attempts: 4 });
        await expect(service.confirmPhoneChange('p-1', '000000')).rejects.toThrow(
          'Trop de tentatives',
        );
        expect(redis.del).toHaveBeenCalled();
      });

      it('does not extend the window while guessing', async () => {
        givenPending({ attempts: 1 });
        redis.ttl.mockResolvedValueOnce(42);

        await expect(
          service.confirmPhoneChange('p-1', '000000'),
        ).rejects.toThrow();

        expect(redis.set).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(String),
          'EX',
          42,
        );
      });

      it('rejects when nothing is pending or the code expired', async () => {
        redis.get.mockResolvedValue(null);
        await expect(service.confirmPhoneChange('p-1', '123456')).rejects.toThrow(
          'expiré',
        );
      });
    });

    it('accepts the code it actually sent, end to end', async () => {
      givenProfile();
      await service.requestPhoneChange('p-1', NEW);
      const code = pendingCode();

      redis.get.mockResolvedValue(
        JSON.stringify({ phone: NEW, code, attempts: 0 }),
      );
      await expect(service.confirmPhoneChange('p-1', code)).resolves.toEqual({
        success: true,
        phone: NEW,
      });
    });
  });

  describe('updateProfileStatusByAdmin()', () => {
    it('updates status and returns profile detail', async () => {
      // findUnique for status check
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'PENDING_ACTIVATION',
      });
      const result = await service.updateProfileStatusByAdmin(
        'p-1',
        'ACTIVE' as any,
      );
      expect(prisma.profile.update).toHaveBeenCalled();
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.updateProfileStatusByAdmin('missing', 'ACTIVE' as any),
      ).rejects.toThrow('Profil non trouvé');
    });
  });

  describe('updateProfileByAdmin()', () => {
    it('updates and returns profile detail', async () => {
      const result = await service.updateProfileByAdmin('p-1', {
        firstName: 'Bob',
      });
      expect(prisma.profile.update).toHaveBeenCalled();
    });

    it('throws NotFoundException when not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(service.updateProfileByAdmin('missing', {})).rejects.toThrow(
        'Profil non trouvé',
      );
    });

    it('drops the proof of a number an admin types by hand', async () => {
      await service.updateProfileByAdmin('p-1', { phone: '+242069999999' });
      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: '+242069999999',
            phone_verified_at: null,
          }),
        }),
      );
    });

    it("moves the person's number with an admin edit, to its other profile too", async () => {
      prisma.profile.update.mockResolvedValue({ person_id: 'person-1' });

      await service.updateProfileByAdmin('p-1', { phone: '+242069999999' });

      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({ select: { person_id: true } }),
      );
      expect(prisma.person.update).toHaveBeenCalledWith({
        where: { id: 'person-1' },
        data: { phone: '+242069999999' },
      });
      expect(prisma.profile.updateMany).toHaveBeenCalledWith({
        where: { person_id: 'person-1', id: { not: 'p-1' } },
        data: { phone: '+242069999999', phone_verified_at: null },
      });
    });

    it('leaves the person alone when the admin does not touch the number', async () => {
      await service.updateProfileByAdmin('p-1', { firstName: 'Bob' });
      expect(prisma.person.update).not.toHaveBeenCalled();
      expect(prisma.profile.updateMany).not.toHaveBeenCalled();
    });

    it("refuses another business's member as a business's sign-in address", async () => {
      const findFirst = jest.fn().mockResolvedValue({ id: 'm-9' });
      (prisma as unknown as Record<string, unknown>).businessMember = {
        findFirst,
      };
      prisma.profile.findUnique.mockResolvedValueOnce({
        ...baseProfile,
        profile_type: 'EMPLOYER',
        is_business: true,
      });
      await expect(
        service.updateProfileByAdmin('p-1', { email: 'Member@Other.cg' }),
      ).rejects.toThrow('autre entreprise');
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            email: 'member@other.cg',
            business: { profile_id: { not: 'p-1' } },
          }),
        }),
      );
      expect(prisma.profile.update).not.toHaveBeenCalled();
    });

    it('throws ConflictException on P2002 with phone field (array target)', async () => {
      const { Prisma } = jest.requireActual('@prisma/client');
      const prismaError = Object.assign(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '5.0.0',
        }),
        { meta: { target: ['phone'] } },
      );
      prisma.profile.update.mockRejectedValueOnce(prismaError);
      await expect(
        service.updateProfileByAdmin('p-1', { phone: '+242' }),
      ).rejects.toMatchObject({
        message: expect.stringContaining('numéro de téléphone'),
      });
    });

    it('throws ConflictException on P2002 with email field (string target)', async () => {
      const { Prisma } = jest.requireActual('@prisma/client');
      const prismaError = Object.assign(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '5.0.0',
        }),
        { meta: { target: 'Profile_email_key' } },
      );
      prisma.profile.update.mockRejectedValueOnce(prismaError);
      await expect(
        service.updateProfileByAdmin('p-1', { email: 'x@x.com' }),
      ).rejects.toMatchObject({
        message: expect.stringContaining('email'),
      });
    });

    it('rethrows non-P2002 errors', async () => {
      prisma.profile.update.mockRejectedValueOnce(new Error('DB down'));
      await expect(service.updateProfileByAdmin('p-1', {})).rejects.toThrow(
        'DB down',
      );
    });
  });

  describe('verifyProfileKyc()', () => {
    it('verifies KYC and returns profile detail', async () => {
      const result = await service.verifyProfileKyc(
        'p-1',
        'admin-1',
        'VERIFIED',
        'Documents reviewed and match requirements.',
      );
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(result.id).toBe('p-1');
    });

    it('attaches pre-uploaded documents without re-uploading them', async () => {
      // The bytes went up one at a time while the admin was reviewing, so this
      // call only checks the keys — it must not touch storage again.
      const result = await service.verifyProfileKyc(
        'p-1',
        'admin-1',
        'VERIFIED',
        'Approved with additional supporting images.',
        [
          {
            key: 'kyc-verification/p-1/1700000000_abc123.jpg',
            url: 'https://r2/x',
          },
        ],
      );

      expect(fileService.exists).toHaveBeenCalledWith(
        'kyc-verification/p-1/1700000000_abc123.jpg',
        expect.any(String),
      );
      expect(fileService.uploadToStorage).not.toHaveBeenCalled();
      expect(result.id).toBe('p-1');
    });

    it('refuses a key belonging to another profile', async () => {
      // Verification images are replaced wholesale on every verify, so a key
      // that escapes this profile's folder would let one admin action rewrite
      // what another profile's evidence row references.
      await expect(
        service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'Note.', [
          { key: 'kyc-verification/p-2/1700000000_abc123.jpg' },
        ]),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a KYC document key', async () => {
      // `isKycKey` alone would allow this — an identity document is a KYC key.
      await expect(
        service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'Note.', [
          { key: 'kyc-documents/1700000000_abc123.jpg' },
        ]),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a traversal key', async () => {
      await expect(
        service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'Note.', [
          { key: 'kyc-verification/p-1/../../etc/passwd' },
        ]),
      ).rejects.toThrow(BadRequestException);
    });

    it('writes nothing when a key cannot be found in the bucket', async () => {
      // The property that makes a failed verify safe to retry: keys resolve
      // BEFORE the transaction opens, so a bad one cannot have already deleted
      // the previous reviewer's evidence rows.
      fileService.exists.mockResolvedValueOnce(false);

      await expect(
        service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'Note.', [
          { key: 'kyc-verification/p-1/missing.jpg' },
        ]),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('dedupes a key submitted twice', async () => {
      // No sibling account: the evidence is written once.
      prisma.profile.findMany.mockResolvedValue([]);
      // A double-click must not produce two rows pointing at one object.
      await service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'Note.', [
        { key: 'kyc-verification/p-1/same.jpg' },
        { key: 'kyc-verification/p-1/same.jpg' },
      ]);

      expect(prisma.kycVerificationImage.create).toHaveBeenCalledTimes(1);
    });

    it('activates the account when KYC passes', async () => {
      // Verified is the moment the account becomes usable — leaving it
      // PENDING_ACTIVATION means the worker still cannot do anything.
      await service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'Conforme.');

      expect(prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p-1' },
          data: expect.objectContaining({
            verification_status: 'VERIFIED',
            whatsapp_connected: true,
            status: 'ACTIVE',
          }),
        }),
      );
    });

    describe('with a second account on the same number', () => {
      beforeEach(() => {
        prisma.profile.findMany.mockResolvedValue([{ id: 'p-2' }]);
      });

      it('gives the sibling the same verdict, documents and activation', async () => {
        await service.verifyProfileKyc(
          'p-1',
          'admin-1',
          'VERIFIED',
          'Conforme.',
        );

        expect(prisma.profile.findMany).toHaveBeenCalledWith({
          where: {
            id: { not: 'p-1' },
            deleted_at: null,
            person: { profiles: { some: { id: 'p-1' } } },
          },
          select: { id: true },
        });
        expect(prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 'p-2' },
            data: expect.objectContaining({
              verification_status: 'VERIFIED',
              verified_by: 'admin-1',
              whatsapp_connected: true,
            }),
          }),
        );
        expect(prisma.profile.updateMany).toHaveBeenCalledWith({
          where: { id: 'p-2', status: 'PENDING_ACTIVATION' },
          data: { status: 'ACTIVE' },
        });
        expect(prisma.kycDocument.updateMany).toHaveBeenCalledWith({
          where: { profile_id: 'p-2' },
          data: expect.objectContaining({ verification_status: 'VERIFIED' }),
        });
        // And the profile itself, still.
        expect(prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: 'p-1' } }),
        );
      });

      it('rejects the sibling too, without activating it', async () => {
        await service.verifyProfileKyc('p-1', 'admin-1', 'REJECTED', 'Flou.');

        const siblingCall = prisma.profile.update.mock.calls.find(
          (c: any[]) => c[0].where.id === 'p-2',
        );
        expect(siblingCall?.[0].data).toMatchObject({
          verification_status: 'REJECTED',
          rejection_reason: 'Flou.',
        });
        expect(siblingCall?.[0].data.whatsapp_connected).toBeUndefined();
        expect(prisma.profile.updateMany).not.toHaveBeenCalledWith(
          expect.objectContaining({ data: { status: 'ACTIVE' } }),
        );
        expect(prisma.kycDocument.updateMany).toHaveBeenCalledWith({
          where: { profile_id: 'p-2' },
          data: expect.objectContaining({ verification_status: 'REJECTED' }),
        });
      });
    });

    it('leaves the account untouched when KYC is rejected', async () => {
      await service.verifyProfileKyc('p-1', 'admin-1', 'REJECTED', 'Flou.');

      const data = prisma.profile.update.mock.calls.at(-1)?.[0].data;
      expect(data.verification_status).toBe('REJECTED');
      expect(data.whatsapp_connected).toBeUndefined();
      expect(data.status).toBeUndefined();
    });

    it('rejects KYC with a reason', async () => {
      const result = await service.verifyProfileKyc(
        'p-1',
        'admin-1',
        'REJECTED',
        'Document flou',
      );
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('throws NotFoundException when profile not found', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.verifyProfileKyc('missing', 'admin-1', 'VERIFIED', 'Note'),
      ).rejects.toThrow('Profil non trouvé');
    });
  });

  // Pentest F4 (#836): uploads from abandoned sign-ups stayed in the bucket
  // forever — identity documents nobody owns.
  describe('abandoned KYC uploads', () => {
    const file = {
      originalname: 'id.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('id'),
      size: 2,
    } as Express.Multer.File;

    it('records each upload as pending', async () => {
      await service.uploadKycFile(file);
      expect(redis.zadd).toHaveBeenCalledWith(
        expect.stringContaining('kyc:pending-uploads'),
        expect.any(Number),
        'folder/file.jpg',
      );
    });

    it('deletes an upload left unattached for a day, and keeps an attached one', async () => {
      redis.zrangebyscore.mockResolvedValue([
        'kyc-documents/old.jpg',
        'kyc-documents/used.jpg',
        'kyc-documents/rccm.pdf',
      ]);
      (prisma as any).kycDocument.count = jest
        .fn()
        .mockImplementation(({ where }: { where: { storage_key: string } }) =>
          Promise.resolve(where.storage_key.endsWith('used.jpg') ? 1 : 0),
        );
      (prisma as any).businessDocument = {
        count: jest
          .fn()
          .mockImplementation(({ where }: { where: { storage_key: string } }) =>
            Promise.resolve(where.storage_key.endsWith('rccm.pdf') ? 1 : 0),
          ),
      };

      await (service as any).sweepAbandonedKycUploads('rabotka-kyc');

      expect(fileService.deleteStoredObject).toHaveBeenCalledTimes(1);
      expect(fileService.deleteStoredObject).toHaveBeenCalledWith(
        'kyc-documents/old.jpg',
        'rabotka-kyc',
      );
      // A business document is attached too, and kept.
      expect(redis.zrem).toHaveBeenCalledTimes(3);
    });
  });

  describe('uploadKycFile()', () => {
    it('uploads privately to the KYC bucket and returns url AND key', async () => {
      const file = {
        originalname: 'id.jpg',
        mimetype: 'image/jpeg',
        buffer: Buffer.from('id'),
        size: 2,
      } as Express.Multer.File;

      const result = await service.uploadKycFile(file);

      // `private` + le bucket KYC : une pièce d'identité ne va plus dans le
      // bucket public, où son URL restait valable indéfiniment.
      expect(fileService.uploadToStorage).toHaveBeenCalledWith(file, {
        folder: 'kyc-documents',
        access: 'private',
        bucket: 'rabotka-kyc',
      });
      // La CLÉ est la régression qui compte : elle était jetée ici, ce qui
      // laissait `storage_key` NULL sur chaque ligne KYC jamais écrite et
      // rendait toute signature impossible.
      expect(result).toEqual({
        url: 'https://cdn.example.com/file.jpg',
        key: 'folder/file.jpg',
      });
    });
  });

  describe('uploadVerificationImage()', () => {
    const file = {
      originalname: 'evidence.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('e'),
      size: 1,
    } as Express.Multer.File;

    it('stores under the profile folder, privately, without a watermark', async () => {
      const result = await service.uploadVerificationImage('p-1', file);

      // The folder carries the profile id so `verifyProfileKyc` can check that
      // a submitted key belongs to the profile being verified — there is no
      // other way to make that binding.
      expect(fileService.uploadToStorage).toHaveBeenCalledWith(file, {
        folder: 'kyc-verification/p-1',
        access: 'private',
        bucket: 'rabotka-kyc',
        watermark: false,
      });
      expect(result).toEqual({
        url: 'https://cdn.example.com/file.jpg',
        key: 'folder/file.jpg',
      });
    });

    it('404s before spending an upload when the profile is gone', async () => {
      prisma.profile.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.uploadVerificationImage('missing', file),
      ).rejects.toThrow(NotFoundException);

      expect(fileService.uploadToStorage).not.toHaveBeenCalled();
    });
  });

  describe('identity documents later (« Plus tard »)', () => {
    const base = {
      firstName: 'Alice',
      lastName: 'Dupont',
      phone: '+242000001',
      address: '10 Rue Paris',
      description: 'Expert',
      profileType: 'WORKER' as any,
      readAndApprovedPolicies: true,
    };
    const set = {
      documentType: 'IDENTITY_CARD' as any,
      kycDocumentUrl: 'https://cdn.example.com/kyc-documents/id.jpg',
      kycDocumentBackUrl: 'https://cdn.example.com/kyc-documents/back.jpg',
      kycSelfieUrl: 'https://cdn.example.com/kyc-documents/selfie.jpg',
    };
    const emitted = () =>
      ((service as any).eventEmitter.emit as jest.Mock).mock.calls.map(
        (c: any[]) => c[0] as string,
      );

    it('creates the account with nothing to review, and alerts no reviewer', async () => {
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'late-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      const result = await service.createProfile(base as any);

      expect(result?.profileId).toBe('late-1');
      expect(txPrisma.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            verification_status: 'NOT_SUBMITTED',
            status: 'PENDING_ACTIVATION',
          }),
        }),
      );
      expect(txPrisma.kycDocument.create).not.toHaveBeenCalled();
      expect(emitted()).not.toContain(
        AdminNotificationEvent.PROFILE_KYC_SUBMITTED,
      );
    });

    it('alerts the reviewers when the documents come with the sign-up', async () => {
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'with-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile({ ...base, ...set } as any);

      expect(txPrisma.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ verification_status: 'PENDING' }),
        }),
      );
      expect(emitted()).toContain(AdminNotificationEvent.PROFILE_KYC_SUBMITTED);
    });

    describe('submitKycDocuments()', () => {
      const owner = (status: string, extra: Record<string, unknown> = {}) => {
        // No second account unless a test says so.
        prisma.profile.findMany.mockResolvedValue([]);
        prisma.profile.findFirst.mockResolvedValue({
          first_name: 'Alice',
          last_name: null,
          is_business: false,
          verification_status: status,
          ...extra,
        });
      };

      it('moves NOT_SUBMITTED to PENDING, writes the set, alerts the reviewers', async () => {
        owner('NOT_SUBMITTED');
        prisma.profile.updateMany.mockResolvedValue({ count: 1 });

        const result = await service.submitKycDocuments('p-1', set);

        expect(result).toEqual({ verificationStatus: 'PENDING' });
        expect(prisma.profile.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: { verification_status: 'PENDING', rejection_reason: null },
          }),
        );
        expect(prisma.kycDocument.deleteMany).toHaveBeenCalledWith({
          where: { profile_id: 'p-1' },
        });
        const categories = prisma.kycDocument.create.mock.calls.map(
          (c: any[]) => c[0].data.document_category,
        );
        expect(categories.sort()).toEqual(['DOCUMENT', 'DOCUMENT_BACK', 'SELFIE']);
        expect(emitted()).toContain(AdminNotificationEvent.PROFILE_KYC_SUBMITTED);
      });

      it('writes the set for the sibling account too and moves it to PENDING', async () => {
        owner('NOT_SUBMITTED');
        prisma.profile.findMany.mockResolvedValue([{ id: 'p-2' }]);
        prisma.profile.updateMany.mockResolvedValue({ count: 1 });

        await service.submitKycDocuments('p-1', set);

        expect(prisma.profile.updateMany).toHaveBeenCalledWith({
          where: {
            id: 'p-2',
            verification_status: { in: ['NOT_SUBMITTED', 'REJECTED'] },
          },
          data: { verification_status: 'PENDING', rejection_reason: null },
        });
        expect(prisma.kycDocument.deleteMany).toHaveBeenCalledWith({
          where: { profile_id: 'p-2' },
        });
        const written = (id: string) =>
          prisma.kycDocument.create.mock.calls
            .filter((c: any[]) => c[0].data.profile_id === id)
            .map((c: any[]) => c[0].data.document_category)
            .sort();
        expect(written('p-1')).toEqual(['DOCUMENT', 'DOCUMENT_BACK', 'SELFIE']);
        expect(written('p-2')).toEqual(['DOCUMENT', 'DOCUMENT_BACK', 'SELFIE']);
      });

      it('says « sent again » after a rejection, and frees the old files', async () => {
        owner('REJECTED');
        prisma.profile.updateMany.mockResolvedValue({ count: 1 });
        prisma.kycDocument.findMany.mockResolvedValue([
          { storage_key: 'kyc-documents/old-front.jpg' },
          { storage_key: null },
        ]);

        await service.submitKycDocuments('p-1', set);

        const emit = (service as any).eventEmitter.emit as jest.Mock;
        const payload = emit.mock.calls.find(
          (c: any[]) => c[0] === AdminNotificationEvent.PROFILE_KYC_SUBMITTED,
        )?.[1];
        expect(payload).toMatchObject({
          title: 'Documents sent again',
          metadata: { resubmitted: true },
        });
        expect(redis.zadd).toHaveBeenCalledWith(
          expect.any(String),
          0,
          'kyc-documents/old-front.jpg',
        );
      });

      it('keeps no back for a passport', async () => {
        owner('NOT_SUBMITTED');
        prisma.profile.updateMany.mockResolvedValue({ count: 1 });

        await service.submitKycDocuments('p-1', {
          ...set,
          documentType: 'PASSPORT' as any,
        });

        const categories = prisma.kycDocument.create.mock.calls.map(
          (c: any[]) => c[0].data.document_category,
        );
        expect(categories).not.toContain('DOCUMENT_BACK');
      });

      it.each([
        ['VERIFIED', ConflictException],
        ['PENDING', ConflictException],
      ])('refuses a %s profile', async (status, error) => {
        owner(status);
        await expect(service.submitKycDocuments('p-1', set)).rejects.toThrow(
          error,
        );
        expect(prisma.kycDocument.deleteMany).not.toHaveBeenCalled();
      });

      it('refuses an organisation, and a missing profile', async () => {
        owner('NOT_SUBMITTED', { is_business: true });
        await expect(service.submitKycDocuments('p-1', set)).rejects.toThrow(
          BadRequestException,
        );
        prisma.profile.findFirst.mockResolvedValue(null);
        await expect(service.submitKycDocuments('p-1', set)).rejects.toThrow(
          NotFoundException,
        );
      });

      it('refuses half a set before touching anything', async () => {
        owner('NOT_SUBMITTED');
        await expect(
          service.submitKycDocuments('p-1', { ...set, kycSelfieUrl: '  ' }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.profile.updateMany).not.toHaveBeenCalled();
      });

      it('loses the race cleanly when another submit got there first', async () => {
        owner('NOT_SUBMITTED');
        prisma.profile.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.submitKycDocuments('p-1', set)).rejects.toThrow(
          ConflictException,
        );
        expect(prisma.kycDocument.deleteMany).not.toHaveBeenCalled();
      });
    });

    it('will not verify a profile that sent no document', async () => {
      prisma.kycDocument.count.mockResolvedValueOnce(0);
      await expect(
        service.verifyProfileKyc('p-1', 'admin-1', 'VERIFIED', 'ok'),
      ).rejects.toThrow(BadRequestException);
      // Rejecting is still possible.
      prisma.kycDocument.count.mockResolvedValueOnce(0);
      await expect(
        service.verifyProfileKyc('p-1', 'admin-1', 'REJECTED', 'no papers'),
      ).resolves.toBeDefined();
    });
  });

  describe('createProfile()', () => {
    const dto = {
      firstName: 'Alice',
      lastName: 'Dupont',
      email: 'alice@example.com',
      phone: '+242000001',
      address: '10 Rue Paris',
      description: 'Expert',
      profileType: 'WORKER' as any,
      documentType: 'CNI' as any,
      readAndApprovedPolicies: true,
      kycDocumentUrl: 'https://cdn.example.com/kyc-documents/id.jpg',
      kycSelfieUrl: 'https://cdn.example.com/kyc-documents/selfie.jpg',
    };

    it('creates profile and returns success message', async () => {
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));
      const result = await service.createProfile(dto);
      expect(result?.message).toContain('succès');
    });

    it('creates the person owning the number, then the profile under it', async () => {
      const txPrisma = makePrisma();
      txPrisma.person.create.mockResolvedValue({ id: 'person-9' });
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile(dto);

      const personData = txPrisma.person.create.mock.calls[0][0].data;
      expect(personData).toEqual({
        phone: expect.stringMatching(/^\+\d+$/),
        // The address is the person's, shared by their other account.
        email: 'alice@example.com',
        is_business: false,
        active_profile_id: expect.any(String),
      });
      // The person points at the profile it is about to get, by a
      // pre-generated id, so both rows are created in one pass.
      expect(txPrisma.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            id: personData.active_profile_id,
            person_id: 'person-9',
          }),
        }),
      );
    });

    it('gives a new worker a portfolio slug straight away', async () => {
      // The slug used to be minted only on the first realization upload, so a
      // worker who had uploaded nothing had no public page and employers saw no
      // "Voir le portfolio" — the workers most in need of a shopfront were the
      // ones without one.
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile(dto);

      expect(portfolioService.ensurePortfolioSlug).toHaveBeenCalledWith(
        'new-p-1',
      );
    });

    it('does not mint a slug for an employer', async () => {
      // Employers have no portfolio; minting would be a pointless write and a
      // public page nobody should land on.
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-e-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile({ ...dto, profileType: 'EMPLOYER' as any });

      expect(portfolioService.ensurePortfolioSlug).not.toHaveBeenCalled();
    });

    it('still completes the signup when the slug cannot be minted', async () => {
      // A slug is a nicety; a failed signup is not. The detail endpoint mints
      // on demand later anyway.
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-2' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));
      portfolioService.ensurePortfolioSlug.mockRejectedValue(new Error('boom'));

      const result = await service.createProfile(dto);

      expect(result?.message).toContain('succès');
    });

    it('marks the number as connected without activating the account', async () => {
      // The number used at signup is the one every platform message goes to,
      // so the separate linking step only re-asked for what we had. The
      // account still waits on KYC — `status` must stay PENDING_ACTIVATION.
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile(dto);

      expect(txPrisma.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            whatsapp_connected: true,
            status: 'PENDING_ACTIVATION',
          }),
        }),
      );
    });

    // Phase 3: while unverified profiles may work, nothing waits on the review.
    it('opens the account at once while unverified profiles may work', async () => {
      (service as any).systemConfig = {
        // Nothing stored: settings fall back to the environment.
        get: jest.fn().mockResolvedValue(''),
        unverifiedCanWork: jest.fn().mockResolvedValue(true),
      };
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile(dto);

      expect(txPrisma.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'ACTIVE',
            activated_at: expect.any(Date),
          }),
        }),
      );
    });

    it('keeps the account waiting on KYC once the switch is off', async () => {
      (service as any).systemConfig = {
        // Nothing stored: settings fall back to the environment.
        get: jest.fn().mockResolvedValue(''),
        unverifiedCanWork: jest.fn().mockResolvedValue(false),
      };
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

      await service.createProfile(dto);

      const data = txPrisma.profile.create.mock.calls[0][0].data;
      expect(data.status).toBe('PENDING_ACTIVATION');
      expect(data.activated_at).toBeUndefined();
    });

    it('does not re-upload files (urls already uploaded)', async () => {
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));
      await service.createProfile(dto);
      expect(fileService.uploadToStorage).not.toHaveBeenCalled();
    });

    describe('back-of-document row', () => {
      // The categories a signup actually persisted, in call order.
      const categoriesCreated = (txPrisma: any): string[] =>
        txPrisma.kycDocument.create.mock.calls.map(
          (call: any[]) => call[0].data.document_category,
        );

      const runSignup = async (overrides: Record<string, unknown>) => {
        const txPrisma = makePrisma();
        txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
        prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));
        await service.createProfile({ ...dto, ...overrides } as any);
        return txPrisma;
      };

      it('stores three rows for a document type that has a back', async () => {
        const txPrisma = await runSignup({
          documentType: 'IDENTITY_CARD',
          kycDocumentBackUrl:
            'https://cdn.example.com/kyc-documents/id-back.jpg',
        });

        expect(categoriesCreated(txPrisma)).toEqual([
          'DOCUMENT',
          'DOCUMENT_BACK',
          'SELFIE',
        ]);
      });

      it('stores only two rows for a passport', async () => {
        // A passport carries everything on its photo page; there is no back to
        // photograph, and the client never offers the third upload zone.
        const txPrisma = await runSignup({ documentType: 'PASSPORT' });

        expect(categoriesCreated(txPrisma)).toEqual(['DOCUMENT', 'SELFIE']);
      });

      it('discards a back sent alongside a passport', async () => {
        // Gating on documentType rather than on the URL being present is what
        // keeps a stale back -- e.g. uploaded before the user switched type --
        // from becoming a row no reviewer is ever shown.
        const txPrisma = await runSignup({
          documentType: 'PASSPORT',
          kycDocumentBackUrl:
            'https://cdn.example.com/kyc-documents/stale-back.jpg',
        });

        expect(categoriesCreated(txPrisma)).toEqual(['DOCUMENT', 'SELFIE']);
      });

      it('stores two rows when an older client omits the back', async () => {
        // kycDocumentBackUrl ships optional so the deployed client keeps
        // registering profiles while the new one rolls out.
        const txPrisma = await runSignup({ documentType: 'DRIVER_LICENSE' });

        expect(categoriesCreated(txPrisma)).toEqual(['DOCUMENT', 'SELFIE']);
      });

      it('tags every row with the submitted document type', async () => {
        const txPrisma = await runSignup({
          documentType: 'NIU_CARD',
          kycDocumentBackUrl:
            'https://cdn.example.com/kyc-documents/niu-back.jpg',
        });

        const types = txPrisma.kycDocument.create.mock.calls.map(
          (call: any[]) => call[0].data.document_type,
        );
        expect(types).toEqual(['NIU_CARD', 'NIU_CARD', 'NIU_CARD']);
      });
    });

    // The bug this suite exists for: a document uploaded before the private
    // bucket rollout landed with a NULL `storage_key` and a *signed* url frozen
    // into `document_url`. Nothing could re-sign it, so the ID card turned into
    // a broken image the hour after the signup. The key is derived here now,
    // and the column holds a reference that cannot expire.
    describe('storage key derivation', () => {
      const runSignup = async (overrides: Record<string, unknown> = {}) => {
        const txPrisma = makePrisma();
        txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
        prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));
        await service.createProfile({ ...dto, ...overrides });
        return txPrisma;
      };

      const rowFor = (txPrisma: any, category: string) =>
        txPrisma.kycDocument.create.mock.calls.find(
          (call: any[]) => call[0].data.document_category === category,
        )?.[0].data;

      it('derives the key from the url when the client sends none', async () => {
        const txPrisma = await runSignup();

        expect(rowFor(txPrisma, 'DOCUMENT').storage_key).toBe(
          'kyc-documents/id.jpg',
        );
        expect(rowFor(txPrisma, 'SELFIE').storage_key).toBe(
          'kyc-documents/selfie.jpg',
        );
      });

      it('stores a reference that is not a fetchable url', async () => {
        // A signed url in this column is a credential that dies within the
        // hour; a bare key resolves against the admin's own origin inside an
        // <img> and 404s silently. `s3://` can be mistaken for neither.
        const txPrisma = await runSignup();

        expect(rowFor(txPrisma, 'DOCUMENT').document_url).toBe(
          's3://rabotka-kyc/kyc-documents/id.jpg',
        );
      });

      it('prefers a valid key hint over deriving one', async () => {
        const txPrisma = await runSignup({
          kycDocumentKey: 'kyc-documents/exact-key.jpg',
        });

        expect(rowFor(txPrisma, 'DOCUMENT').storage_key).toBe(
          'kyc-documents/exact-key.jpg',
        );
      });

      it('falls back to the derived key when the hint names nothing', async () => {
        // A hint of the right shape is still only a claim. Trusting it without
        // finding the object is how a row gets a key that signs to a 404.
        fileService.exists.mockImplementation((key: string) =>
          Promise.resolve(key !== 'kyc-documents/wrong.jpg'),
        );

        const txPrisma = await runSignup({
          kycDocumentKey: 'kyc-documents/wrong.jpg',
        });

        expect(rowFor(txPrisma, 'DOCUMENT').storage_key).toBe(
          'kyc-documents/id.jpg',
        );
      });

      it('ignores a hint that does not address a KYC object', async () => {
        // Otherwise `POST /profile` is an arbitrary-object read: name any key
        // in the private bucket and the admin panel signs a url for it.
        const txPrisma = await runSignup({
          kycDocumentKey: '../../secrets/private.pem',
        });

        expect(rowFor(txPrisma, 'DOCUMENT').storage_key).toBe(
          'kyc-documents/id.jpg',
        );
      });

      it('rejects a url on a host that is not ours', async () => {
        await expect(
          runSignup({ kycSelfieUrl: 'https://evil.example.net/selfie.jpg' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('rejects a url that resolves outside the KYC folders', async () => {
        await expect(
          runSignup({
            kycDocumentUrl: 'https://cdn.example.com/avatars/id.jpg',
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('rejects a file that is in neither bucket', async () => {
        fileService.exists.mockResolvedValue(false);

        await expect(runSignup()).rejects.toBeInstanceOf(BadRequestException);
      });

      it('accepts a file still sitting in the public bucket', async () => {
        // Exactly the reported session: it uploaded its ID card before the
        // rollout and submitted after it. The object is present and correct,
        // so failing the signup would be gratuitous — the backfill moves it.
        fileService.exists.mockImplementation((_key: string, bucket: string) =>
          Promise.resolve(bucket === 'rabotka-public'),
        );

        const txPrisma = await runSignup();

        expect(rowFor(txPrisma, 'DOCUMENT').storage_key).toBe(
          'kyc-documents/id.jpg',
        );
      });

      it('writes no profile row when a document is rejected', async () => {
        // The resolution runs before the transaction opens, so a rejection
        // cannot leave a profile behind with no usable documents attached.
        const txPrisma = makePrisma();
        prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));

        await expect(
          service.createProfile({
            ...dto,
            kycSelfieUrl: 'https://evil.example.net/selfie.jpg',
          } as any),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(txPrisma.profile.create).not.toHaveBeenCalled();
      });
    });
  });

  describe('updateProfile() - EMPLOYER branch', () => {
    it('calls indexEmployerProfile for EMPLOYER profile', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        profile_type: 'EMPLOYER',
      });
      await service.updateProfile('p-1', { firstName: 'Jean' });
      const matchingService = (service as any).matchingService;
      expect(matchingService.indexEmployerProfile).toHaveBeenCalledWith('p-1');
    });
  });

  describe('updateProfileByAdmin() - EMPLOYER branch', () => {
    it('calls indexEmployerProfile for EMPLOYER profile', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        profile_type: 'EMPLOYER',
      });
      await service.updateProfileByAdmin('p-1', { firstName: 'Jean' });
      const matchingService = (service as any).matchingService;
      expect(matchingService.indexEmployerProfile).toHaveBeenCalledWith('p-1');
    });
  });

  describe('updateProfileByAdmin() - profile type change', () => {
    // A business is always an employer: the CHECK constraint would refuse it
    // with a 500, so the service refuses it first, in words.
    it('refuses to turn a business into a worker', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        profile_type: 'EMPLOYER',
        is_business: true,
      });
      await expect(
        service.updateProfileByAdmin('p-1', { profileType: 'WORKER' }),
      ).rejects.toThrow('compte entreprise');
      expect(prisma.profile.update).not.toHaveBeenCalled();
    });

    it('refuses a type change when the person has an account of the other type', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        profile_type: 'WORKER',
      });
      prisma.profile.findMany.mockResolvedValue([{ id: 'p-2' }]);
      await expect(
        service.updateProfileByAdmin('p-1', { profileType: 'EMPLOYER' }),
      ).rejects.toThrow('Cette personne a déjà un compte de chaque type');
      expect(prisma.profile.update).not.toHaveBeenCalled();
    });

    it('removes from the old collection and indexes into the new one', async () => {
      // No other account on this number.
      prisma.profile.findMany.mockResolvedValue([]);
      // Existing profile is a WORKER; admin switches it to EMPLOYER.
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        profile_type: 'WORKER',
      });
      await service.updateProfileByAdmin('p-1', { profileType: 'EMPLOYER' });
      const matchingService = (service as any).matchingService;
      expect(matchingService.deleteWorkerFromIndex).toHaveBeenCalledWith('p-1');
      expect(matchingService.indexEmployerProfile).toHaveBeenCalledWith('p-1');
      expect(matchingService.indexWorkerProfile).not.toHaveBeenCalled();
      expect(matchingService.deleteEmployerFromIndex).not.toHaveBeenCalled();
    });

    it('does not delete from any collection when the type is unchanged', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        profile_type: 'WORKER',
      });
      await service.updateProfileByAdmin('p-1', { firstName: 'Jean' });
      const matchingService = (service as any).matchingService;
      expect(matchingService.deleteWorkerFromIndex).not.toHaveBeenCalled();
      expect(matchingService.deleteEmployerFromIndex).not.toHaveBeenCalled();
      expect(matchingService.indexWorkerProfile).toHaveBeenCalledWith('p-1');
    });
  });

  describe('updateProfileStatusByAdmin() - SUSPENDED branch', () => {
    const REASON = 'Trois pénalités impayées';

    it('sends suspension email carrying the reason', async () => {
      const mailService = { sendMail: jest.fn().mockResolvedValue(undefined) };
      (service as any).mailService = mailService;
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'ACTIVE',
        email: 'alice@example.com',
      });
      await service.updateProfileStatusByAdmin(
        'p-1',
        'SUSPENDED' as any,
        REASON,
      );
      expect(mailService.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'alice@example.com',
          html: expect.stringContaining(REASON),
        }),
      );
    });

    it('sends the suspension WhatsApp template with the reason', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'ACTIVE',
        phone: '+242000001',
      });
      await service.updateProfileStatusByAdmin(
        'p-1',
        'SUSPENDED' as any,
        REASON,
      );
      // Email alone reaches nobody when `email` is null, which it may be.
      expect(whatsApp.sendTemplateMessage).toHaveBeenCalledWith(
        '+242000001',
        'accountSuspended',
        {
          firstName: baseProfile.first_name,
          reason: REASON,
          loginCode: 'login-code-1',
        },
        'p-1',
      );
    });

    it('persists the reason and the date on the profile', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'ACTIVE',
      });
      await service.updateProfileStatusByAdmin(
        'p-1',
        'SUSPENDED' as any,
        REASON,
      );
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: {
          status: 'SUSPENDED',
          suspension_reason: REASON,
          suspended_at: expect.any(Date),
          // So paying a penalty can never lift what an admin decided.
          suspension_source: 'ADMIN',
        },
      });
    });

    it('clears the reason when the account leaves SUSPENDED', async () => {
      // A reactivated account showing why it was once suspended reads as though
      // it still is.
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'SUSPENDED',
      });
      await service.updateProfileStatusByAdmin('p-1', 'ACTIVE' as any);
      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: {
          status: 'ACTIVE',
          suspension_reason: null,
          suspended_at: null,
          suspension_source: null,
        },
      });
    });

    it('tells the person about an automatic suspension, like an admin one', async () => {
      // Repeated cancellations suspend from ApplicationService, which emits
      // an event rather than importing this service.
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        phone: '+242000001',
      });
      await service.onAutoSuspended({
        profileId: 'p-1',
        reason: '3 annulations en 30 jours',
      });
      expect(whatsApp.sendTemplateMessage).toHaveBeenCalledWith(
        '+242000001',
        'accountSuspended',
        expect.objectContaining({ reason: '3 annulations en 30 jours' }),
        'p-1',
      );
    });

    it('refuses to suspend without a reason', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'ACTIVE',
      });
      await expect(
        service.updateProfileStatusByAdmin('p-1', 'SUSPENDED' as any, '   '),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.profile.update).not.toHaveBeenCalled();
    });

    it('handles suspension email failure gracefully', async () => {
      const mailService = {
        sendMail: jest.fn().mockRejectedValueOnce(new Error('mail fail')),
      };
      (service as any).mailService = mailService;
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'ACTIVE',
        email: 'alice@example.com',
      });
      await service.updateProfileStatusByAdmin(
        'p-1',
        'SUSPENDED' as any,
        REASON,
      );
      // Should not throw
    });

    it('sends activation WhatsApp when transitioning to ACTIVE', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'PENDING_ACTIVATION',
        phone: '+242000001',
      });
      await service.updateProfileStatusByAdmin('p-1', 'ACTIVE' as any);
      expect(whatsApp.sendTemplateMessage).toHaveBeenCalled();
    });

    it('handles activation notification without phone', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        status: 'PENDING_ACTIVATION',
        phone: null,
      });
      await service.updateProfileStatusByAdmin('p-1', 'ACTIVE' as any);
      // Should not throw - just skips sendTextMessage
    });
  });

  describe('getProfileDetailForAdmin() - verifiers', () => {
    it('fetches verifier names when verified_by is set', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        verified_by: 'admin-1',
        kyc_documents: [
          {
            id: 'doc-1',
            document_type: 'CNI',
            document_category: 'ID',
            document_url: 'http://x',
            storage_key: null,
            verification_status: 'VERIFIED',
            verified_at: new Date(),
            verified_by: 'admin-1',
            rejection_reason: null,
            created_at: new Date(),
          },
        ],
        kyc_verification_images: [
          {
            id: 'img-1',
            image_url: 'http://img',
            uploaded_by: 'admin-1',
            created_at: new Date(),
          },
        ],
        _count: { job_offers: 0, applications: 0, penalties: 0 },
        category: null,
        categories: [],
      });
      prisma.user.findMany.mockResolvedValue([
        { id: 'admin-1', first_name: 'Admin', last_name: 'User' },
      ]);
      (service as any).fileService.getPresignedUrlFromPublicUrl = jest
        .fn()
        .mockResolvedValue('http://presigned');
      const result = await service.getProfileDetailForAdmin('p-1');
      expect(result.verifiedBy).toBe('Admin User');
    });

    it('returns null verifiedBy when no verified_by', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        verified_by: null,
        kyc_documents: [],
        kyc_verification_images: [],
        _count: { job_offers: 0, applications: 0, penalties: 0 },
        category: null,
        categories: [],
      });
      const result = await service.getProfileDetailForAdmin('p-1');
      expect(result.verifiedBy).toBeNull();
    });

    it('describes the file without putting a url on the wire', async () => {
      prisma.profile.findUnique.mockResolvedValue({
        ...baseProfile,
        verified_by: null,
        kyc_documents: [
          {
            id: 'doc-1',
            document_type: 'CNI',
            document_category: 'ID',
            document_url: 'https://storage/folder/file.jpg',
            storage_key: 'folder/file.jpg',
            verification_status: 'VERIFIED',
            verified_at: null,
            verified_by: null,
            rejection_reason: null,
            created_at: new Date(),
          },
        ],
        kyc_verification_images: [],
        _count: { job_offers: 0, applications: 0, penalties: 0 },
        category: null,
        categories: [],
      });
      const result = await service.getProfileDetailForAdmin('p-1');

      expect(result.kycDocuments[0]).toMatchObject({
        fileAvailable: true,
        contentKind: 'image',
      });
      // The whole point of the stream route: nothing in this payload is a
      // credential, so nothing in it can expire or be forwarded.
      expect(JSON.stringify(result)).not.toContain('https://');
      expect(fileService.getPresignedUrl).not.toHaveBeenCalled();
    });
  });

  describe('createProfile() - business sign-up', () => {
    const businessDto = {
      firstName: 'Awa',
      lastName: 'Mabiala',
      email: 'contact@ecole.cg',
      phone: '+242061234567',
      address: 'Avenue de la Paix, Brazzaville',
      countryCode: 'CG',
      profileType: 'EMPLOYER' as any,
      readAndApprovedPolicies: true,
      signupToken: 't',
      business: {
        name: 'École Les Lauriers',
        category: 'SCHOOL' as any,
        legalForm: 'ASSOCIATION' as any,
        address: 'Avenue de la Paix, Brazzaville',
        documents: [
          {
            documentType: 'AUTORISATION_OUVERTURE' as any,
            url: 'https://cdn.example.com/kyc-documents/autorisation.pdf',
            key: 'kyc-documents/autorisation.pdf',
            fileName: 'autorisation.pdf',
          },
          {
            documentType: 'RECEPISSE' as any,
            url: 'https://cdn.example.com/kyc-documents/recepisse.pdf',
            key: 'kyc-documents/recepisse.pdf',
            fileName: 'recepisse.pdf',
          },
        ],
      },
    };

    const txWithBusiness = () => {
      const tx = makePrisma() as any;
      tx.business = {
        create: jest.fn().mockResolvedValue({ id: 'b-1' }),
        findMany: jest.fn().mockResolvedValue([]),
      };
      prisma.$transaction.mockImplementation((fn: any) => fn(tx));
      return tx;
    };

    it('creates the business profile and its documents in one transaction', async () => {
      const tx = txWithBusiness();

      await service.createProfile(businessDto as any, 'business');

      expect(tx.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            is_business: true,
            profile_type: 'EMPLOYER',
            // The phone was never proven.
            whatsapp_connected: false,
            status: 'PENDING_ACTIVATION',
          }),
        }),
      );
      expect(tx.business.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          profile_id: 'new-p-1',
          public_slug: 'ecole-les-lauriers',
          name: 'École Les Lauriers',
          category: 'SCHOOL',
          email: 'contact@ecole.cg',
          phone: '+242061234567',
          documents: {
            create: [
              expect.objectContaining({
                document_type: 'AUTORISATION_OUVERTURE',
                storage_key: 'kyc-documents/autorisation.pdf',
                mime_type: 'application/pdf',
              }),
              expect.objectContaining({
                document_type: 'RECEPISSE',
                storage_key: 'kyc-documents/recepisse.pdf',
              }),
            ],
          },
        }),
      });
      // No personal ID or selfie for a business.
      expect(tx.kycDocument.create).not.toHaveBeenCalled();
    });

    it('creates a business online only: no address', async () => {
      const tx = txWithBusiness();

      await service.createProfile(
        {
          ...businessDto,
          business: { ...businessDto.business, address: undefined },
        } as any,
        'business',
      );

      expect(tx.business.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          address: null,
          country_code: 'CG',
        }),
      });
    });

    it('refuses a business without its required papers, before writing anything', async () => {
      const tx = txWithBusiness();

      await expect(
        service.createProfile(
          {
            ...businessDto,
            // A school run by an association: its licence, and its récépissé.
            business: {
              ...businessDto.business,
              documents: businessDto.business.documents.slice(0, 1),
            },
          } as any,
          'business',
        ),
      ).rejects.toThrow(/Ajoutez « Récépissé de déclaration »/);
      expect(tx.business.create).not.toHaveBeenCalled();
      expect(tx.profile.create).not.toHaveBeenCalled();
    });

    it('refuses a business without a country, or where it cannot pay (no pawaPay), before writing anything', async () => {
      const tx = txWithBusiness();

      await expect(
        service.createProfile(
          { ...businessDto, countryCode: undefined } as any,
          'business',
        ),
      ).rejects.toThrow(/Choisissez le pays/);
      await expect(
        service.createProfile(
          { ...businessDto, countryCode: 'NG' } as any,
          'business',
        ),
      ).rejects.toThrow(/disponible dans ces pays/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(tx.profile.create).not.toHaveBeenCalled();
    });

    it('refuses a legal form that does not fit the category', async () => {
      txWithBusiness();

      await expect(
        service.createProfile(
          {
            ...businessDto,
            business: { ...businessDto.business, legalForm: 'PUBLIC_ENTITY' },
          } as any,
          'business',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('records the attempt as completed under the email it proved', async () => {
      txWithBusiness();
      const attempts = { completed: jest.fn().mockResolvedValue(undefined) };
      (service as any).onboardingAttempts = attempts;

      await service.createProfile(businessDto as any, 'business');

      expect(attempts.completed).toHaveBeenCalledWith(
        'contact@ecole.cg',
        'new-p-1',
      );
    });

    it('flags nothing for a WhatsApp sign-up', async () => {
      const tx = txWithBusiness();

      await service.createProfile({
        ...businessDto,
        business: undefined,
        documentType: 'CNI' as any,
        kycDocumentUrl: 'https://cdn.example.com/kyc-documents/id.jpg',
        kycSelfieUrl: 'https://cdn.example.com/kyc-documents/selfie.jpg',
      } as any);

      expect(tx.profile.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            is_business: false,
            whatsapp_connected: true,
          }),
        }),
      );
      expect(tx.business.create).not.toHaveBeenCalled();
    });
  });

  describe('business review', () => {
    const businessRow = {
      id: 'b-1',
      name: 'École Les Lauriers',
      public_slug: 'ecole-les-lauriers',
      previous_slugs: [],
      category: 'SCHOOL',
      legal_form: 'ASSOCIATION',
      size: null,
      registration_number: null,
      tax_id: null,
      statistical_id: null,
      address: 'Brazzaville',
      country_code: 'CG',
      city: 'Brazzaville',
      email: 'contact@ecole.cg',
      phone: '+242061234567',
      website: null,
      description: null,
      verification_status: 'PENDING',
      verified_at: null,
      rejection_reason: null,
      created_at: new Date('2026-10-23T10:00:00Z'),
      profile: {
        profile_type: 'EMPLOYER',
        first_name: 'Awa',
        last_name: 'Mabiala',
        email: 'awa@ecole.cg',
        phone: '+242061234567',
        direct_phone: null,
        created_at: new Date('2026-10-23T10:00:00Z'),
      },
      documents: [
        {
          id: 'd-1',
          document_type: 'AGREMENT',
          file_name: 'agrement.pdf',
          mime_type: 'application/pdf',
          verification_status: 'PENDING',
          rejection_reason: null,
          created_at: new Date('2026-10-23T10:00:00Z'),
        },
      ],
    };

    beforeEach(() => {
      (prisma as any).business = {
        findUnique: jest.fn().mockResolvedValue(businessRow),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      };
      (prisma as any).businessDocument = {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
      prisma.$transaction.mockImplementation((calls: any) => Promise.resolve(calls));
    });

    it('shows the business with its papers, and the recommended ones not sent', async () => {
      const detail = await service.getBusinessForAdmin('p-1');
      expect(detail).toMatchObject({
        name: 'École Les Lauriers',
        countryCode: 'CG',
        countryName: 'Congo-Brazzaville',
        categoryLabel: expect.stringContaining('École'),
        documents: [expect.objectContaining({ documentType: 'AGREMENT', label: 'Agrément' })],
        recommendedDocuments: [
          { type: 'AUTORISATION_OUVERTURE', label: expect.any(String) },
          { type: 'AGREMENT', label: 'Agrément' },
        ],
        missingRecommended: [
          { type: 'AUTORISATION_OUVERTURE', label: expect.any(String) },
        ],
        // Its licence is there (the agrément); an association's legal paper
        // is not.
        missingDocuments: [
          [
            { type: 'RECEPISSE', label: expect.any(String) },
            { type: 'ARRETE', label: expect.any(String) },
          ],
        ],
      });
    });

    it('names the account holder', async () => {
      const detail = await service.getBusinessForAdmin('p-1');
      expect(detail.owner).toEqual({
        firstName: 'Awa',
        lastName: 'Mabiala',
        email: 'awa@ecole.cg',
        phone: '+242061234567',
        directPhone: null,
        createdAt: '2026-10-23T10:00:00.000Z',
      });
    });

    describe('once verified', () => {
      beforeEach(() => {
        (prisma as any).business.findUnique.mockResolvedValue({
          ...businessRow,
          verification_status: 'VERIFIED',
          documents: businessRow.documents,
        });
      });

      it('refuses the owner a change to what the review checked', async () => {
        await expect(
          service.updateBusiness('p-1', { name: 'Autre nom' } as any, 'owner'),
        ).rejects.toThrow(ForbiddenException);
        expect((prisma as any).business.update).not.toHaveBeenCalled();
      });

      it('still lets the owner change contact details', async () => {
        const { reopened } = await service.updateBusiness(
          'p-1',
          { website: 'https://ecole.cg' } as any,
          'owner',
        );
        expect(reopened).toBe(false);
        expect((prisma as any).business.update).toHaveBeenCalled();
      });

      it('lets an admin change the identity', async () => {
        await service.updateBusiness('p-1', { name: 'Autre nom' } as any, 'admin');
        expect((prisma as any).business.update).toHaveBeenCalled();
      });

      it('moves the careers page to the new name, keeping the old address', async () => {
        await service.updateBusiness('p-1', { name: 'Autre nom' } as any, 'admin');
        expect((prisma as any).business.update).toHaveBeenCalledWith({
          where: { id: 'b-1' },
          data: expect.objectContaining({
            name: 'Autre nom',
            public_slug: 'autre-nom',
            previous_slugs: ['ecole-les-lauriers'],
          }),
        });
      });

      it('tries the next free address once when another rename took it meanwhile', async () => {
        const { Prisma } = jest.requireActual('@prisma/client');
        const clash = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        });
        (prisma.$transaction as jest.Mock)
          .mockRejectedValueOnce(clash)
          .mockImplementation((calls: any) =>
            Array.isArray(calls) ? Promise.resolve(calls) : calls(prisma),
          );
        await service.updateBusiness('p-1', { name: 'Autre nom' } as any, 'admin');
        // The free slug looked up twice: once per try.
        expect((prisma as any).business.findMany).toHaveBeenCalledTimes(2);
        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      });

      it('leaves the address alone when the name is not changed', async () => {
        await service.updateBusiness(
          'p-1',
          { name: 'École Les Lauriers', website: 'https://ecole.cg' } as any,
          'admin',
        );
        const { data } = (prisma as any).business.update.mock.calls[0][0];
        expect(data).not.toHaveProperty('public_slug');
        expect(data).not.toHaveProperty('previous_slugs');
      });

      it('refuses the owner a new country: its papers are that country’s', async () => {
        await expect(
          service.updateBusiness('p-1', { countryCode: 'GA' } as any, 'owner'),
        ).rejects.toThrow(ForbiddenException);
        expect((prisma as any).business.update).not.toHaveBeenCalled();
      });

      it('moves only to a country Rabotka Business is open in, and clears the address', async () => {
        await expect(
          service.updateBusiness('p-1', { countryCode: 'FR' } as any, 'admin'),
        ).rejects.toThrow(/disponible dans ces pays/);
        expect((prisma as any).business.update).not.toHaveBeenCalled();

        (prisma as any).jobOffer = {
          ...(prisma as any).jobOffer,
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        };
        await service.updateBusiness(
          'p-1',
          { countryCode: 'GA', address: null } as any,
          'admin',
        );
        expect((prisma as any).business.update).toHaveBeenCalledWith({
          where: { id: 'b-1' },
          data: expect.objectContaining({ country_code: 'GA', address: null }),
        });
        // The owner profile follows: the matching and the welcome credit
        // read it, and its point is re-indexed with the new country.
        expect(prisma.profile.update).toHaveBeenCalledWith({
          where: { id: 'p-1' },
          data: expect.objectContaining({
            country_code: 'GA',
            vector_indexed_at: null,
          }),
        });
        // So are its offers that inherit the country.
        expect((prisma as any).jobOffer.updateMany).toHaveBeenCalledWith({
          where: { employer_id: 'p-1', country_code: null },
          data: { vector_indexed_at: null },
        });
      });

      it('refuses a new document', async () => {
        await expect(
          service.uploadBusinessDocument('p-1', {} as any, 'AGREMENT' as any),
        ).rejects.toThrow(ForbiddenException);
      });
    });

    it('approving verifies and activates the account, and leaves WhatsApp unconnected', async () => {
      await service.verifyBusiness('p-1', 'admin-1', 'VERIFIED');

      expect(prisma.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: expect.objectContaining({ verification_status: 'VERIFIED', status: 'ACTIVE' }),
      });
      const data = (prisma.profile.update as jest.Mock).mock.calls.at(-1)[0].data;
      expect(data).not.toHaveProperty('whatsapp_connected');
      expect((prisma as any).business.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ verification_status: 'VERIFIED' }) }),
      );
    });

    it('starts the trial on approval unless the admin chose not to', async () => {
      const emit = (service as any).eventEmitter.emit as jest.Mock;
      await service.verifyBusiness('p-1', 'admin-1', 'VERIFIED');
      expect(emit).toHaveBeenCalledWith('business.verified', {
        businessId: 'b-1',
        startTrial: true,
      });
      emit.mockClear();
      await service.verifyBusiness('p-1', 'admin-1', 'VERIFIED', undefined, {
        startTrial: false,
      });
      expect(emit).toHaveBeenCalledWith('business.verified', {
        businessId: 'b-1',
        startTrial: false,
      });
    });

    it('refusing needs a reason, and does not activate', async () => {
      await expect(service.verifyBusiness('p-1', 'admin-1', 'REJECTED')).rejects.toThrow(
        BadRequestException,
      );
      await service.verifyBusiness('p-1', 'admin-1', 'REJECTED', 'RCCM illisible');
      const data = (prisma.profile.update as jest.Mock).mock.calls.at(-1)[0].data;
      expect(data).toMatchObject({ verification_status: 'REJECTED', rejection_reason: 'RCCM illisible' });
      expect(data).not.toHaveProperty('status');
    });

    it('is a 404 for a profile without a business', async () => {
      (prisma as any).business.findUnique.mockResolvedValue(null);
      await expect(service.getBusinessForAdmin('p-2')).rejects.toThrow(NotFoundException);
    });
  });

  describe('createProfile() - EMPLOYER branch', () => {
    const baseDto = {
      firstName: 'Jean',
      lastName: 'Patron',
      email: 'j@x.com',
      phone: '+242',
      address: '1 Rue',
      description: 'Boss',
      documentType: 'CNI' as any,
      readAndApprovedPolicies: true,
      kycDocumentUrl: 'https://cdn.example.com/kyc-documents/id.jpg',
      kycSelfieUrl: 'https://cdn.example.com/kyc-documents/selfie.jpg',
    };

    it('calls indexEmployerProfile for EMPLOYER profileType', async () => {
      const txPrisma = makePrisma();
      txPrisma.profile.create.mockResolvedValue({ id: 'new-p-1' });
      prisma.$transaction.mockImplementation((fn: any) => fn(txPrisma));
      await service.createProfile({
        ...baseDto,
        profileType: 'EMPLOYER' as any,
      });
      const matchingService = (service as any).matchingService;
      expect(matchingService.indexEmployerProfile).toHaveBeenCalledWith(
        'new-p-1',
      );
    });

    it('handles P2002 conflict on phone during createProfile', async () => {
      const { Prisma } = jest.requireActual('@prisma/client');
      const prismaError = Object.assign(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '5.0.0',
        }),
        { meta: { target: ['phone'] } },
      );
      prisma.$transaction.mockRejectedValueOnce(prismaError);
      let error: any;
      try {
        await service.createProfile({
          ...baseDto,
          profileType: 'WORKER' as any,
        });
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(409);
    });

    it('handles P2002 conflict on email during createProfile', async () => {
      const { Prisma } = jest.requireActual('@prisma/client');
      const prismaError = Object.assign(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '5.0.0',
        }),
        { meta: { target: ['email'] } },
      );
      prisma.$transaction.mockRejectedValueOnce(prismaError);
      let error: any;
      try {
        await service.createProfile({
          ...baseDto,
          profileType: 'WORKER' as any,
        });
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(409);
    });

    it('handles generic error during createProfile', async () => {
      prisma.$transaction.mockRejectedValueOnce(new Error('unexpected'));
      let error: any;
      try {
        await service.createProfile({
          ...baseDto,
          profileType: 'WORKER' as any,
        });
      } catch (e) {
        error = e;
      }
      expect(error?.status).toBe(400);
    });
  });

  describe('getProfileStatsForAdmin()', () => {
    const NOW = new Date('2026-12-08T12:00:00Z');

    it('counts live businesses, individual employers and workers, with their last 30 days', async () => {
      prisma.profile.count.mockImplementation(({ where }: any) => {
        const n = where.is_business
          ? 4
          : where.profile_type === 'EMPLOYER'
            ? 20
            : 70;
        // The 30 days before, then the last 30 days, then the total.
        if (where.created_at?.lt) return Promise.resolve(n === 4 ? 0 : 2);
        if (where.created_at?.gte) return Promise.resolve(n === 4 ? 1 : 5);
        return Promise.resolve(n);
      });
      prisma.profile.groupBy = jest.fn().mockResolvedValue([
        { verification_status: 'VERIFIED', _count: { _all: 60 } },
        { verification_status: 'PENDING', _count: { _all: 12 } },
        { verification_status: 'NOT_SUBMITTED', _count: { _all: 18 } },
      ]);

      const stats = await service.getProfileStatsForAdmin(NOW);

      expect(stats.businesses).toEqual({
        total: 4,
        period: { current: 1, previous: 0 },
      });
      expect(stats.employers.total).toBe(20);
      expect(stats.workers).toEqual({
        total: 70,
        period: { current: 5, previous: 2 },
      });
      expect(stats.verification).toEqual({
        verified: 60,
        pending: 12,
        rejected: 0,
        notSubmitted: 18,
      });
      // Archived accounts never count; a business is checked on its papers, not KYC.
      for (const [arg] of prisma.profile.count.mock.calls as any[]) {
        expect(arg.where.deleted_at).toBeNull();
      }
      expect(prisma.profile.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deleted_at: null, is_business: false },
        }),
      );
      // An individual employer is not a business.
      expect(prisma.profile.count).toHaveBeenCalledWith({
        where: {
          deleted_at: null,
          profile_type: 'EMPLOYER',
          is_business: false,
        },
      });
    });
  });

  describe('getProfilesForAdmin() - additional filters', () => {
    it('applies profileType filter', async () => {
      await service.getProfilesForAdmin({
        page: 1,
        limit: 10,
        profileType: ['WORKER'],
      });
      expect(prisma.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: [{ OR: [{ profile_type: 'WORKER' }] }],
          }),
        }),
      );
    });

    it('tells businesses apart from individual employers, alongside the search', async () => {
      await service.getProfilesForAdmin({
        page: 1,
        limit: 10,
        q: 'Zua',
        profileType: ['BUSINESS', 'EMPLOYER'],
      });
      const where = prisma.profile.findMany.mock.calls.at(-1)[0].where;
      expect(where.OR).toEqual(expect.any(Array)); // the search, untouched
      expect(where.AND).toEqual([
        {
          OR: [
            { is_business: true },
            { profile_type: 'EMPLOYER', is_business: false },
          ],
        },
      ]);
    });

    it('applies whatsappConnected filter', async () => {
      await service.getProfilesForAdmin({
        page: 1,
        limit: 10,
        whatsappConnected: true,
      });
      expect(prisma.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ whatsapp_connected: true }),
        }),
      );
    });

    it('applies verificationStatus filter', async () => {
      await service.getProfilesForAdmin({
        page: 1,
        limit: 10,
        verificationStatus: ['VERIFIED'] as any,
      });
      expect(prisma.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            verification_status: { in: ['VERIFIED'] },
          }),
        }),
      );
    });
  });

  describe('downloadAgreement()', () => {
    const template = {
      id: 'doc-1',
      title: 'Accord Plateforme',
      category: 'AGREEMENT',
      mime_type:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      created_at: new Date(),
    };
    const profile = {
      first_name: 'Alice',
      last_name: 'Dupont',
      created_at: new Date('2026-01-01T10:00:00Z'),
    };

    it('returns a PDF buffer and filename', async () => {
      prisma.document.findFirst.mockResolvedValue(template);
      prisma.profile.findUnique.mockResolvedValue(profile);
      const result = await service.downloadAgreement('p-1');
      expect(documentService.fillDocumentTemplateAsPdf).toHaveBeenCalledWith(
        'doc-1',
        expect.objectContaining({
          FIRST_NAME: 'Alice',
          LAST_NAME: 'Dupont',
          FULL_NAME: 'Alice Dupont',
        }),
      );
      expect(result.buffer).toBeInstanceOf(Buffer);
      expect(result.filename).toMatch(/Dupont.*\.pdf$/);
    });

    it('throws NotFoundException when no AGREEMENT template exists', async () => {
      prisma.document.findFirst.mockResolvedValue(null);
      prisma.profile.findUnique.mockResolvedValue(profile);
      await expect(service.downloadAgreement('p-1')).rejects.toThrow('accord');
    });

    it('throws NotFoundException when profile does not exist', async () => {
      prisma.document.findFirst.mockResolvedValue(template);
      prisma.profile.findUnique.mockResolvedValue(null);
      await expect(service.downloadAgreement('p-1')).rejects.toThrow('Profil');
    });

    it('returns cached buffer without calling fillDocumentTemplateAsPdf on cache hit', async () => {
      prisma.document.findFirst.mockResolvedValue(template);
      prisma.profile.findUnique.mockResolvedValue(profile);
      const cachedBuf = Buffer.from('cached-agreement');
      redis.get.mockResolvedValue(cachedBuf.toString('base64'));
      const result = await service.downloadAgreement('p-1');
      expect(documentService.fillDocumentTemplateAsPdf).not.toHaveBeenCalled();
      expect(result.buffer).toEqual(cachedBuf);
    });

    it('stores generated agreement PDF with 30-day TTL on cache miss', async () => {
      prisma.document.findFirst.mockResolvedValue(template);
      prisma.profile.findUnique.mockResolvedValue(profile);
      await service.downloadAgreement('p-1');
      expect(redis.setex).toHaveBeenCalledWith(
        expect.stringContaining('pdf:agreement:p-1:doc-1'),
        30 * 24 * 60 * 60,
        expect.any(String),
      );
    });
  });

  // Stage 3: the url leaves the payload entirely and the bytes come back
  // through a route that re-checks the admin's session on every request.
  describe('streaming KYC files to an admin', () => {
    const doc = {
      storage_key: 'kyc-documents/id.jpg',
      document_url: 's3://rabotka-kyc/kyc-documents/id.jpg',
      document_category: 'DOCUMENT',
    };

    it('reads the object out of the private bucket', async () => {
      prisma.kycDocument.findFirst.mockResolvedValue(doc);

      const result = await service.streamKycDocument('p-1', 'doc-1');

      expect(fileService.download).toHaveBeenCalledWith(
        'kyc-documents/id.jpg',
        'rabotka-kyc',
      );
      expect(result.contentType).toBe('image/jpeg');
      expect(result.filename).toBe('DOCUMENT.jpg');
    });

    it('scopes the lookup to the profile in the path', async () => {
      // The IDOR guard is the `where`, not a check afterwards: a document id
      // belonging to another profile simply does not match.
      prisma.kycDocument.findFirst.mockResolvedValue(null);

      await expect(
        service.streamKycDocument('p-1', 'someone-elses-doc'),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.kycDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'someone-elses-doc', profile_id: 'p-1' },
        }),
      );
      expect(fileService.download).not.toHaveBeenCalled();
    });

    it('serves a legacy row by reading the key out of its public url', async () => {
      // Rows written before the key was derived server-side have no
      // `storage_key` at all. Reconstructing it from the stored public url is
      // what lets this route ship without waiting on the backfill.
      prisma.kycDocument.findFirst.mockResolvedValue({
        storage_key: null,
        document_url: 'https://cdn.example.com/kyc-documents/legacy.jpg',
        document_category: 'SELFIE',
      });

      await service.streamKycDocument('p-1', 'doc-1');

      expect(fileService.download).toHaveBeenCalledWith(
        'kyc-documents/legacy.jpg',
        'rabotka-public',
      );
    });

    it('refuses a legacy row whose url is a dead signature', async () => {
      // The exact rows this whole change exists for. An expired signed url is
      // not a location, so there is nothing to read and the admin should be
      // told the file is unavailable rather than shown a broken image.
      prisma.kycDocument.findFirst.mockResolvedValue({
        storage_key: null,
        document_url:
          'https://acct.r2.cloudflarestorage.com/kyc-documents/x.jpg?X-Amz-Signature=dead',
        document_category: 'DOCUMENT',
      });

      await expect(
        service.streamKycDocument('p-1', 'doc-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(fileService.download).not.toHaveBeenCalled();
    });

    it('streams a verification image the same way', async () => {
      prisma.kycVerificationImage.findFirst.mockResolvedValue({
        storage_key: 'kyc-verification/proof.png',
        image_url: 's3://rabotka-kyc/kyc-verification/proof.png',
      });

      const result = await service.streamVerificationImage('p-1', 'img-1');

      expect(fileService.download).toHaveBeenCalledWith(
        'kyc-verification/proof.png',
        'rabotka-kyc',
      );
      expect(result.filename).toBe('verification.png');
    });
  });
  describe('addSiblingAccount() — a second account on the same number', () => {
    const worker = {
      person_id: 'person-1',
      profile_type: 'WORKER',
      is_business: false,
      status: 'ACTIVE',
      suspension_source: null,
      first_name: 'Awa',
      last_name: 'Ngoma',
      email: 'awa@example.com',
      phone: '+242061234567',
      phone_verified_at: new Date('2026-01-01'),
      direct_phone: null,
      address: 'Bacongo',
      country_code: 'CG',
      country_name: 'Congo-Brazzaville',
      city: 'Brazzaville',
      latitude: null,
      longitude: null,
      avatar_url: 'https://cdn/a.png',
      verification_status: 'VERIFIED',
      verified_by: 'admin-1',
      verified_at: new Date('2026-02-01'),
      kyc_verification_note: 'OK',
      rejection_reason: null,
      whatsapp_connected: true,
      kyc_documents: [
        {
          document_type: 'IDENTITY_CARD',
          document_category: 'DOCUMENT',
          document_url: 'kyc://doc',
          storage_key: 'kyc/doc.jpg',
          verification_status: 'VERIFIED',
          verified_at: new Date('2026-02-01'),
          verified_by: 'admin-1',
          rejection_reason: null,
        },
      ],
      kyc_verification_images: [],
    };

    beforeEach(() => {
      prisma.profile.findFirst.mockResolvedValue(worker);
      prisma.profile.count.mockResolvedValue(0);
      prisma.profile.create.mockResolvedValue({ id: 'employer-1' });
      prisma.$transaction.mockImplementation((calls: unknown) =>
        Array.isArray(calls)
          ? Promise.resolve(calls)
          : (calls as (tx: unknown) => Promise<unknown>)(prisma),
      );
    });

    it('creates the employer account with the same person, identity and documents', async () => {
      await expect(
        service.addSiblingAccount('worker-1', undefined, {
          profileType: 'EMPLOYER',
        }),
      ).resolves.toEqual({ id: 'employer-1', profileType: 'EMPLOYER' });
      const data = prisma.profile.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        person_id: 'person-1',
        profile_type: 'EMPLOYER',
        first_name: 'Awa',
        phone: '+242061234567',
        // The person's address, shared.
        email: 'awa@example.com',
        is_business: false,
        // Verified identity: usable at once.
        status: 'ACTIVE',
        verification_status: 'VERIFIED',
        avatar_url: 'https://cdn/a.png',
      });
      // The same files, not sent again.
      expect(data.kyc_documents.create).toEqual(worker.kyc_documents);
    });

    it("keeps the domains chosen for an employer account too (what it hires for)", async () => {
      await service.addSiblingAccount('worker-1', undefined, {
        profileType: 'EMPLOYER',
        categoryIds: ['c-1', 'c-2'],
      });
      expect(prisma.profile.create.mock.calls[0][0].data.categories).toEqual({
        create: [{ category_id: 'c-1' }, { category_id: 'c-2' }],
      });
    });

    it('copies the current photo by default, and none when the person chose « Sans photo »', async () => {
      await service.addSiblingAccount('worker-1', undefined, {
        profileType: 'EMPLOYER',
      });
      expect(prisma.profile.create.mock.calls[0][0].data.avatar_url).toBe(
        worker.avatar_url,
      );
      prisma.profile.create.mockClear();
      await service.addSiblingAccount('worker-1', undefined, {
        profileType: 'EMPLOYER',
        avatar: 'NONE',
      });
      expect(prisma.profile.create.mock.calls[0][0].data.avatar_url).toBeNull();
    });

    describe('updateSiblingAvatar() — a different photo for the other account', () => {
      const file = { originalname: 'a.png' } as Express.Multer.File;

      it("uploads it on the person's own other account", async () => {
        prisma.profile.findFirst.mockResolvedValue({ id: 'employer-1' });
        const update = jest
          .spyOn(service, 'updateAvatar')
          .mockResolvedValue({ avatarUrl: 'https://cdn/a.png' });
        await expect(
          service.updateSiblingAvatar('worker-1', undefined, 'employer-1', file),
        ).resolves.toEqual({ avatarUrl: 'https://cdn/a.png' });
        expect(prisma.profile.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              id: 'employer-1',
              deleted_at: null,
              NOT: { id: 'worker-1' },
              person: { profiles: { some: { id: 'worker-1' } } },
            }),
          }),
        );
        expect(update).toHaveBeenCalledWith('employer-1', file);
      });

      it("refuses someone else's account, and a team member", async () => {
        prisma.profile.findFirst.mockResolvedValue(null);
        const update = jest.spyOn(service, 'updateAvatar');
        await expect(
          service.updateSiblingAvatar('worker-1', undefined, 'stranger-1', file),
        ).rejects.toThrow('Compte introuvable');
        await expect(
          service.updateSiblingAvatar('worker-1', 'member-1', 'employer-1', file),
        ).rejects.toThrow('titulaire');
        expect(update).not.toHaveBeenCalled();
      });
    });

    it('starts pending when the identity is not verified yet', async () => {
      prisma.profile.findFirst.mockResolvedValue({
        ...worker,
        verification_status: 'NOT_SUBMITTED',
      });
      await service.addSiblingAccount('worker-1', undefined, {
        profileType: 'EMPLOYER',
      });
      expect(prisma.profile.create.mock.calls[0][0].data.status).toBe(
        'PENDING_ACTIVATION',
      );
    });

    it('refuses a second account of a type the person already has', async () => {
      prisma.profile.count.mockResolvedValue(1);
      await expect(
        service.addSiblingAccount('worker-1', undefined, {
          profileType: 'EMPLOYER',
        }),
      ).rejects.toThrow('déjà un compte employeur');
      await expect(
        service.addSiblingAccount('worker-1', undefined, {
          profileType: 'WORKER',
        }),
      ).rejects.toThrow('déjà sur votre compte travailleur');
      expect(prisma.profile.create).not.toHaveBeenCalled();
    });

    it('refuses a business, a team member and a banned person', async () => {
      prisma.profile.findFirst.mockResolvedValue({
        ...worker,
        is_business: true,
      });
      await expect(
        service.addSiblingAccount('b-1', undefined, {
          profileType: 'WORKER',
        }),
      ).rejects.toThrow('compte entreprise');
      await expect(
        service.addSiblingAccount('b-1', 'member-1', {
          profileType: 'WORKER',
        }),
      ).rejects.toThrow("membre d'équipe");
      prisma.profile.findFirst.mockResolvedValue({
        ...worker,
        status: 'BANNED',
      });
      await expect(
        service.addSiblingAccount('worker-1', undefined, {
          profileType: 'EMPLOYER',
        }),
      ).rejects.toThrow('suspendu');
      expect(prisma.profile.create).not.toHaveBeenCalled();
    });

    it('lets a worker suspended for unpaid penalties add an employer account', async () => {
      prisma.profile.findFirst.mockResolvedValue({
        ...worker,
        status: 'SUSPENDED',
        suspension_source: 'UNPAID_PENALTIES',
      });
      await expect(
        service.addSiblingAccount('worker-1', undefined, {
          profileType: 'EMPLOYER',
        }),
      ).resolves.toMatchObject({ profileType: 'EMPLOYER' });
    });
  });
});
