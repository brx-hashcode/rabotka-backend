import { Test, TestingModule } from '@nestjs/testing';
import { BotOrchestratorService } from '../bot-orchestrator.service';
import { samePerson } from '../../../person/person';
import { PrismaService } from '../../../../common/services/prisma/prisma.service';
import { BotStateService } from '../bot-state.service';
import { BotRouterService } from '../../router/bot-router.service';
import { welcomePlatformMessage } from '../../messages/welcome.messages';
import { vovaUnavailableMessage } from '../../messages/menu.messages';
import { BotNotificationService } from '../bot-notification.service';
import { BotInboxService } from '../bot-inbox.service';
import { BotDraftService } from '../bot-draft.service';
import { JobOfferService } from '../../../job-offer/job-offer.service';
import { ApplicationService } from '../../../application/application.service';
import { SystemConfigService } from '../../../system-config/system-config.service';
import { PaymentService } from '../../../payments/payment.service';
import { ContactUnlockService } from '../../../contact-unlock/contact-unlock.service';
import { WalletService } from '../../../wallet/wallet.service';
import { MatchingService } from '../../../matching/matching.service';
import { InterestSignalService } from '../../../interest-graph/interest-signal.service';
import { InterestRecommendationService } from '../../../interest-graph/interest-recommendation.service';
import { EngineRolloutService } from '../../../recommendation-engine/engine-rollout.service';
import { RecommendationEngineService } from '../../../recommendation-engine/recommendation-engine.service';
import { InvoiceService } from '../../../invoice/invoice.service';
import { PortfolioService } from '../../../portfolio/portfolio.service';
import { QueueService } from '../../../../common/services/queue/queue.service';
import { ConfigService } from '@nestjs/config';
import { WHATSAPP_TEMPLATES } from '../../../../common/constants/whatsapp-templates';
import { VovaService } from '../../../rag/vova.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminNotificationEvent } from '../../../../common/events/admin-notification.events';

const PROFILE_ID = 'profile-uuid-1';
const PHONE = '+242000000';

const mockActiveProfile = {
  id: PROFILE_ID,
  first_name: 'Jean',
  last_name: 'Dupont',
  phone: PHONE,
  email: 'jean@test.com',
  profile_type: 'WORKER',
  status: 'ACTIVE',
  billing_status: 'CLEAR',
  reliability_score: 90,
  whatsapp_connected: true,
  whatsapp_activation_bonus_granted: false,
  verification_status: 'VERIFIED',
};

const mockEmployerProfile = {
  ...mockActiveProfile,
  id: 'employer-uuid-1',
  profile_type: 'EMPLOYER',
  status: 'ACTIVE',
};

/**
 * `handle` is what most tests stub; `handleOutcome` — what the orchestrator
 * calls — wraps it, so a `string[]` is a reply and `null` a skipped turn.
 * A failed turn is stubbed on `handleOutcome` directly.
 */
function makeVova() {
  const handle = jest.fn().mockResolvedValue(null);
  const handleOutcome = jest.fn(async (...args: unknown[]) => {
    const messages = (await handle(...args)) as string[] | null;
    return messages ? { kind: 'reply', messages } : { kind: 'skipped' };
  });
  return { handle, handleOutcome };
}

function makeDeps() {
  return {
    // Null is "I did not answer this" — the assistant's default state, and what
    // every expectation in this file assumes.
    vova: makeVova(),
    events: { emit: jest.fn() },
    prisma: {
      $transaction: jest.fn().mockResolvedValue([]),
      profile: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
      application: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({}),
      },
      penalty: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      verificationToken: {
        findFirst: jest.fn(),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
        delete: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({}),
      },
      jobCategory: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
      },
      jobOffer: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    },
    botState: {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      clear: jest.fn().mockResolvedValue(undefined),
    },
    botInbox: {
      shift: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      peek: jest.fn().mockResolvedValue(null),
      peekAndShift: jest.fn().mockResolvedValue(null),
    },
    botDraft: {
      getDraft: jest.fn().mockResolvedValue(null),
      saveDraft: jest.fn().mockResolvedValue(undefined),
      clearDraft: jest.fn().mockResolvedValue(undefined),
    },
    router: {
      route: jest.fn(),
    },
    commands: {
      listOffers: jest.fn(),
      myApplications: jest
        .fn()
        .mockResolvedValue({ message: 'My apps', applicationIds: [] }),
      candidaturesReceived: jest.fn(),
      filledJobs: jest.fn(),
      profile: jest.fn().mockResolvedValue('Profile message'),
      myOffers: jest
        .fn()
        .mockResolvedValue({ message: 'My offers message', offerIds: [] }),
      penaltyHistory: jest.fn().mockResolvedValue('Penalty history'),
      pendingPayments: jest
        .fn()
        .mockResolvedValue({ message: 'Pending payments', applicationIds: [] }),
    },
    jobOfferService: {
      findByEmployerId: jest
        .fn()
        .mockResolvedValue({ message: 'offers', offerIds: [], total: 0 }),
      findById: jest.fn().mockResolvedValue(null),
    },
    applicationService: {
      getUnpaidPenalties: jest
        .fn()
        .mockResolvedValue({ count: 0, total: 0, ids: [] }),
      findById: jest.fn().mockResolvedValue(null),
      findOne: jest.fn().mockResolvedValue(null),
    },
    notificationService: {},
    systemConfig: {
      getContactInfo: jest.fn().mockResolvedValue({
        email: 'contact@rabotka.com',
        phone: '+242 06 000 0000',
        address: 'Brazzaville, Congo',
      }),
      getContactUnlockFees: jest
        .fn()
        .mockResolvedValue({ employerFeeFcfa: 500, workerFeeFcfa: 250 }),
      getFees: jest.fn().mockResolvedValue({ cancellationThresholdHours: 12 }),
      getRecommendationMinScore: jest.fn().mockResolvedValue(0.3),
      // Unverified profiles may work (the default); the KYC-onboarding block
      // turns it off to keep the review wall.
      unverifiedCanWork: jest.fn().mockResolvedValue(true),
    },
    walletService2: {
      grantWelcomeCredit: jest.fn().mockResolvedValue(500),
      getOrCreateProfileWallet: jest.fn().mockResolvedValue({ balance: 500 }),
      getProfileWalletBalance: jest.fn().mockResolvedValue(0),
    },
    contactUnlockService2: {
      findPendingAttemptForProfile: jest.fn().mockResolvedValue(null),
      getByApplicationId: jest.fn(),
      payUnlock: jest.fn(),
    },
    interestRecommendationService: {
      recommend: jest.fn().mockResolvedValue([]),
      getRecommendedJobs: jest.fn().mockResolvedValue([]),
    },
  };
}

describe('BotOrchestratorService', () => {
  let service: BotOrchestratorService;
  let deps: ReturnType<typeof makeDeps>;

  beforeEach(async () => {
    deps = makeDeps();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BotOrchestratorService,
        { provide: PrismaService, useValue: deps.prisma },
        { provide: BotStateService, useValue: deps.botState },
        { provide: BotInboxService, useValue: deps.botInbox },
        { provide: BotDraftService, useValue: deps.botDraft },
        { provide: BotRouterService, useValue: deps.router },
        { provide: JobOfferService, useValue: deps.jobOfferService },
        { provide: ApplicationService, useValue: deps.applicationService },
        { provide: BotNotificationService, useValue: deps.notificationService },
        { provide: SystemConfigService, useValue: deps.systemConfig },
        {
          provide: PaymentService,
          useValue: {
            createPaymentUrl: jest.fn().mockResolvedValue('http://pay.url'),
          },
        },
        {
          provide: ContactUnlockService,
          useValue: deps.contactUnlockService2 ?? {
            findPendingAttemptForProfile: jest.fn().mockResolvedValue(null),
            getByApplicationId: jest.fn(),
            payUnlock: jest.fn(),
          },
        },
        {
          provide: WalletService,
          useValue: deps.walletService2 ?? {
            getProfileWalletBalance: jest.fn().mockResolvedValue(0),
            grantWelcomeCredit: jest.fn().mockResolvedValue(500),
            getOrCreateProfileWallet: jest
              .fn()
              .mockResolvedValue({ balance: 500 }),
          },
        },
        {
          provide: MatchingService,
          useValue: {
            findMatchingWorkersForJob: jest.fn().mockResolvedValue([]),
            findMatchingJobsForWorker: jest.fn().mockResolvedValue([]),
            findMatchingWorkersForEmployerProfile: jest
              .fn()
              .mockResolvedValue([]),
          },
        },
        {
          provide: InterestSignalService,
          useValue: { recordSignal: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: InterestRecommendationService,
          useValue: deps.interestRecommendationService,
        },
        {
          // Legacy by default — the v2 ranker is behind a rollout flag.
          provide: EngineRolloutService,
          useValue: { versionFor: jest.fn().mockResolvedValue('legacy') },
        },
        {
          provide: RecommendationEngineService,
          useValue: {
            recommendJobsForWorker: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: InvoiceService,
          useValue: { create: jest.fn().mockResolvedValue({ id: 'inv-1' }) },
        },
        {
          provide: PortfolioService,
          useValue: {
            ensurePortfolioSlug: jest
              .fn()
              .mockResolvedValue('alice-dupont-abc123'),
          },
        },
        {
          provide: QueueService,
          useValue: { addJob: jest.fn().mockResolvedValue('job-1') },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('https://rabotka.work') },
        },
        {
          // Null is "I did not answer this" — the default state of the
          // assistant, and what every existing expectation below assumes.
          provide: VovaService,
          useValue: deps.vova,
        },
        { provide: EventEmitter2, useValue: deps.events },
      ],
    }).compile();

    service = module.get<BotOrchestratorService>(BotOrchestratorService);
  });

  describe('handle() — profile loading', () => {
    it('returns NOT_FOUND_MESSAGE when profile is null', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(null);
      const result = await service.handle(PROFILE_ID, PHONE, 'Menu');
      expect(result).toHaveLength(1);
      // The card now goes out FREE-FORM — it is a reply, so it is inside the
      // 24h window where that costs nothing, while its MARKETING template was
      // billed. What must still hold is that the UNREGISTERED card is the one
      // sent, so the assertion moved to the fallback the reply carries rather
      // than being dropped: a hardcoded SID passes happily while the wrong
      // card goes out, which is how the old text-only welcome survived the
      // switch to this one.
      expect(result[0]).toContain('[CTA:]');
      expect(result[0]).toContain('"fallbackText"');
      // And it points at onboarding, not at the app: there is no account yet.
      expect(result[0]).toContain('"path":"onboarding"');
    });

    it('returns INACTIVE_MESSAGE when account is not ACTIVE', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...mockActiveProfile,
        status: 'PENDING',
      });
      deps.router.route.mockReturnValue({
        type: 'unknown',
        commandId: 'none',
      });
      const result = await service.handle(PROFILE_ID, PHONE, 'Menu');
      expect(result[0]).toContain('pas encore activé');
    });
  });

  describe('handle() — routing', () => {
    beforeEach(() => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
    });

    it('answers the welcome card for unrecognized input', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'bonjour le monde',
      );
      expect(result).toEqual([welcomePlatformMessage()]);
    });

    // The menu vocabulary must never reach a model. `BotRouterService` returns
    // `unknown` for everything when no flow is live, so these land on the same
    // fall-through the assistant sits on — and the one command every template
    // tells users to type cannot depend on a provider being up.
    it.each(['menu', 'start', '/', 'payer'])(
      'answers "%s" itself, without consulting the assistant',
      async (input) => {
        deps.router.route.mockReturnValue({ type: 'unknown' });
        deps.vova.handle.mockClear();

        const result = await service.handle(PROFILE_ID, PHONE, input);

        expect(deps.vova.handle).not.toHaveBeenCalled();
        expect(result).toEqual([welcomePlatformMessage()]);
      },
    );

    // « bonjour » is not a command, it is somebody saying hello. It used to be
    // answered with the platform card; the assistant now introduces itself and
    // asks what they need, which is what a person would do.
    it('sends a bare greeting to the assistant', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handle.mockClear();
      deps.vova.handle.mockResolvedValue([
        'Bonjour ! Je suis *VoVa AI*, l’assistant de Rabotka.',
      ]);

      const result = await service.handle(PROFILE_ID, PHONE, 'bonjour');

      expect(deps.vova.handle).toHaveBeenCalled();
      expect(result[0]).toContain('VoVa AI');
    });

    it('still answers a greeting with the card when the assistant declines', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handle.mockClear();
      deps.vova.handle.mockResolvedValue(null);

      const result = await service.handle(PROFILE_ID, PHONE, 'bonjour');

      expect(result).toEqual([welcomePlatformMessage()]);
    });

    // `aide` is in CMD_SUPPORT, and `handle()` answers it with the support card
    // before routing — deterministic regardless of the gate below it.
    it('answers "aide" with support, before any routing', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handle.mockClear();

      const result = await service.handle(PROFILE_ID, PHONE, 'aide');

      expect(deps.vova.handle).not.toHaveBeenCalled();
      // A card whose button opens the support chat.
      expect(result[0]).toMatch(/^\[CTA:\]/);
      expect(result[0]).toContain('https://wa.me/242060000000');
    });

    // The card gives contact details, but the person may want a human in the
    // thread — the team has to hear about it, whatever the reply looks like.
    it.each(['support', 'Support', ' aide ', 'réclamation'])(
      'alerts the admins when "%s" is typed',
      async (word) => {
        deps.router.route.mockReturnValue({ type: 'unknown' });

        const result = await service.handle(PROFILE_ID, PHONE, word);

        expect(deps.events.emit).toHaveBeenCalledWith(
          AdminNotificationEvent.SUPPORT_REQUESTED,
          expect.objectContaining({
            event: AdminNotificationEvent.SUPPORT_REQUESTED,
            entityType: 'profile',
            entityId: PROFILE_ID,
            dedupeWindowMs: 30 * 60 * 1000,
          }),
        );
        // Still answered: the alert is in addition to the card, never instead.
        expect(result[0]).toMatch(/^\[CTA:\]/);
      },
    );

    it('does not alert for an ordinary message', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });

      await service.handle(PROFILE_ID, PHONE, 'bonjour');

      expect(deps.events.emit).not.toHaveBeenCalledWith(
        AdminNotificationEvent.SUPPORT_REQUESTED,
        expect.anything(),
      );
    });

    it('still answers when the alert cannot be emitted', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.events.emit.mockImplementation(() => {
        throw new Error('emitter down');
      });

      const result = await service.handle(PROFILE_ID, PHONE, 'support');

      expect(result[0]).toMatch(/^\[CTA:\]/);
    });

    // The landing page's WhatsApp CTA opens with a greeting and then states an
    // intent. That message is the product's front door, not a menu command.
    it.each([
      'Bonjour Rabotka, je cherche une opportunité ou un profil adapté.',
      'Bonjour, je cherche une mission',
      'Bonjour, je cherche un travailleur',
      'bonjour comment ça marche ?',
    ])('hands "%s" to the assistant', async (input) => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handle.mockClear();

      await service.handle(PROFILE_ID, PHONE, input);

      expect(deps.vova.handle).toHaveBeenCalledTimes(1);
    });

    it('hands genuinely free-form input to the assistant', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handle.mockClear();

      await service.handle(PROFILE_ID, PHONE, "j'ai un problème");

      expect(deps.vova.handle).toHaveBeenCalledTimes(1);
    });

    it('sends the assistant reply when it answers', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handle.mockResolvedValueOnce(['réponse de Vova']);

      const result = await service.handle(PROFILE_ID, PHONE, 'une question');

      expect(result).toEqual(['réponse de Vova']);
    });

    // « Chauffeur personnel », 21 Oct: the assistant ran out of time and the
    // brand card went out alone, reading as an answer to some other question.
    it('apologises, then opens the account, when the assistant fails', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      deps.vova.handleOutcome.mockResolvedValueOnce({ kind: 'failed' });

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'Chauffeur personnel',
      );

      expect(result).toHaveLength(2);
      expect(result[0]).toBe(vovaUnavailableMessage());
      expect(result[1]).toContain('"fallbackTemplate":"openApp"');
      expect(result).not.toContain(welcomePlatformMessage());
    });

    it('keeps the welcome card when the assistant only skipped', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });

      const result = await service.handle(PROFILE_ID, PHONE, 'une question');

      expect(result).toEqual([welcomePlatformMessage()]);
    });

    it('answers the welcome card when the input looks like flow input but no flow is live', async () => {
      deps.router.route.mockReturnValue({ type: 'unknown' });
      const result = await service.handle(PROFILE_ID, PHONE, '3');
      expect(result).toEqual([welcomePlatformMessage()]);
    });

    it('returns ERROR_MESSAGE on exception', async () => {
      deps.router.route.mockImplementation(() => {
        throw new Error('unexpected error');
      });
      const result = await service.handle(PROFILE_ID, PHONE, 'Menu');
      expect(result[0]).toContain('erreur est survenue');
    });

    it('handles flow route', async () => {
      const flowState = {
        flowId: 'list_offers',
        step: 1,
        payload: {},
        updatedAt: '',
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'list_offers',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);

      // Mock flow execution to return reply without clearState
      jest.spyOn(service as any, 'executeFlow').mockResolvedValue({
        reply: ['Offers list'],
        nextState: {
          flowId: 'list_offers',
          step: 2,
          payload: {},
          updatedAt: '',
        },
      });

      const result = await service.handle(PROFILE_ID, PHONE, '2');
      expect(result).toContain('Offers list');
    });
  });

  describe('runFlow() — state management', () => {
    beforeEach(() => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
    });

    it('clears state and checks inbox when clearState=true and no pending inbox', async () => {
      const flowState = {
        flowId: 'list_offers',
        step: 2,
        payload: {},
        updatedAt: '',
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'list_offers',
        state: flowState,
      });
      jest.spyOn(service as any, 'executeFlow').mockResolvedValue({
        reply: ['Done'],
        clearState: true,
      });
      deps.botInbox.shift.mockResolvedValue(null);

      const result = await service.handle(PROFILE_ID, PHONE, 'Menu');
      expect(deps.botState.clear).toHaveBeenCalled();
      expect(result).toContain('Done');
    });

    it('handles inbox item after clearState', async () => {
      const flowState = {
        flowId: 'list_offers',
        step: 2,
        payload: {},
        updatedAt: '',
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'list_offers',
        state: flowState,
      });
      jest.spyOn(service as any, 'executeFlow').mockResolvedValue({
        reply: ['Done'],
        clearState: true,
      });
      deps.botInbox.peekAndShift.mockResolvedValue({
        type: 'new_application',
        applicationId: 'app-1',
        workerName: 'Jean',
        offerTitle: 'Livreur',
      });
      deps.botInbox.count.mockResolvedValue(2);

      const result = await service.handle(PROFILE_ID, PHONE, 'Menu');
      expect(deps.botState.set).toHaveBeenCalled();
      expect(result.some((r) => r.includes('Nouvelle candidature'))).toBe(true);
    });

    it('appends inbox badge for EMPLOYER with pending items', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'list_offers',
        step: 1,
        payload: {},
        updatedAt: '',
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'list_offers',
        state: flowState,
      });
      jest.spyOn(service as any, 'executeFlow').mockResolvedValue({
        reply: ['Offers list'],
        nextState: {
          flowId: 'list_offers',
          step: 2,
          payload: {},
          updatedAt: '',
        },
      });
      deps.botInbox.count.mockResolvedValue(3);

      const result = await service.handle('employer-uuid-1', PHONE, '2');
      expect(result[0]).toContain('candidature(s) en attente');
    });

    it('returns the welcome card when a flow is not implemented', async () => {
      const flowState = {
        flowId: 'unknown_flow',
        step: 1,
        payload: {},
        updatedAt: '',
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'unknown_flow',
        state: flowState,
      });
      jest.spyOn(service as any, 'executeFlow').mockResolvedValue(null);

      const result = await service.handle(PROFILE_ID, PHONE, '1');

      // The name of this test always said "welcome card"; the assertion used to
      // say "Je n'ai pas compris". The disagreement was the bug: that reply was
      // a dead end that kept the state, so a retired flow held the whole
      // conversation hostage until its TTL ran out.
      expect(deps.botState.clear).toHaveBeenCalledWith(PROFILE_ID);
      expect(result.join('\n')).not.toContain("Je n'ai pas compris");
    });
  });

  describe('handle() — SUSPENDED profile', () => {
    const suspendedProfile = {
      ...mockActiveProfile,
      status: 'SUSPENDED',
      suspension_reason: 'Comportement signalé',
    };

    // The card, not the old support message: it carries the reason AND a button
    // into the app, which is what makes « tapez /start » a door rather than a
    // loop back to the same reply.
    it.each(['Menu', 'start', 'payer'])(
      'answers "%s" with the door card, without consulting the assistant',
      async (input) => {
        deps.prisma.profile.findUnique.mockResolvedValue(suspendedProfile);
        deps.vova.handle.mockClear();

        const result = await service.handle(PROFILE_ID, PHONE, input);

        expect(deps.vova.handle).not.toHaveBeenCalled();
        expect(result[0]).toContain('"fallbackTemplate":"openApp"');
      },
    );

    // A suspended account is not a closed one — it could ask nothing at all
    // before this, every message returning the same support card.
    it('hands free text to the assistant', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(suspendedProfile);
      deps.vova.handle.mockClear();
      deps.vova.handle.mockResolvedValue(['réponse de Vova']);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'pourquoi mon compte est suspendu ?',
      );

      expect(deps.vova.handle).toHaveBeenCalledTimes(1);
      // The card now FOLLOWS the answer instead of only replacing it: the
      // prompt used to close with « tapez */start* », so the door was already
      // offered on every reply — it is now a button at the same frequency.
      expect(result[0]).toBe('réponse de Vova');
      expect(result).toHaveLength(2);
      expect(result[1]).toContain('openApp');
    });

    it('falls back to the door card when the assistant declines', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(suspendedProfile);
      deps.vova.handle.mockResolvedValue(null);

      const result = await service.handle(PROFILE_ID, PHONE, 'une question');

      expect(result[0]).toContain('"fallbackTemplate":"openApp"');
    });

    it('apologises before the door card when the assistant fails', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(suspendedProfile);
      deps.vova.handleOutcome.mockResolvedValueOnce({ kind: 'failed' });

      const result = await service.handle(PROFILE_ID, PHONE, 'une question');

      expect(result[0]).toBe(vovaUnavailableMessage());
      expect(result[1]).toContain('"fallbackTemplate":"openApp"');
    });

    // The assistant must not offer to apply or publish to someone who cannot,
    // so it is told the account status rather than left to infer it.
    it('tells the assistant the account is suspended', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(suspendedProfile);
      deps.vova.handle.mockClear();

      await service.handle(PROFILE_ID, PHONE, 'une question');

      expect(deps.vova.handle).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'SUSPENDED' }),
        'une question',
      );
    });

    // Intercepted above the suspension branch, in every account state.
    it('still answers /support with the contacts, not the assistant', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(suspendedProfile);
      deps.vova.handle.mockClear();

      await service.handle(PROFILE_ID, PHONE, 'support');

      expect(deps.vova.handle).not.toHaveBeenCalled();
      // Suspended people are who the support copy tells to type it.
      expect(deps.events.emit).toHaveBeenCalledWith(
        AdminNotificationEvent.SUPPORT_REQUESTED,
        expect.objectContaining({
          entityId: PROFILE_ID,
          metadata: expect.objectContaining({ accountStatus: 'SUSPENDED' }),
        }),
      );
    });
  });

  describe('handle() — whatsapp_connected=false (KYC onboarding)', () => {
    const pendingProfile = {
      ...mockActiveProfile,
      status: 'PENDING_ACTIVATION',
      whatsapp_connected: false,
      whatsapp_activation_bonus_granted: false,
      verification_status: 'VERIFIED',
    };

    // The review wall: only while unverified profiles may not work.
    beforeEach(() =>
      deps.systemConfig.unverifiedCanWork.mockResolvedValue(false),
    );

    /**
     * Activation, specifically — not "no write at all". Every bot message now
     * also stamps `last_login_at`, so a bare `update` call no longer means the
     * account was activated and asserting on one would pass for the wrong
     * reason.
     */
    const activationWrites = () =>
      deps.prisma.profile.update.mock.calls.filter(
        (c: [{ data?: Record<string, unknown> }]) =>
          c[0]?.data?.whatsapp_connected !== undefined ||
          c[0]?.data?.status !== undefined,
      );

    // The deterministic half. One template with a "Gérer mon profil" button
    // replaces the old typed 1/2 menu — whose options each only returned a
    // webview template anyway — and the words templates print must not wait on
    // a model.
    it.each(['menu', 'start', 'payer'])(
      'answers "%s" itself while under review, without consulting the assistant',
      async (input) => {
        deps.prisma.profile.findUnique.mockResolvedValue({
          ...pendingProfile,
          verification_status: 'PENDING',
        });
        deps.vova.handle.mockClear();

        const result = await service.handle(PROFILE_ID, PHONE, input);

        expect(deps.vova.handle).not.toHaveBeenCalled();
        expect(result[0]).toContain('"fallbackTemplate":"openApp"');
        expect(activationWrites()).toHaveLength(0);
      },
    );

    // The half that never ran. A profile under review returned its card before
    // `routeMessage`, the only caller of the assistant — so the PENDING branch
    // written into the system prompt (« ne lui promets ni résultat ni délai »)
    // was unreachable for the exact people it was written for, and « j'ai un
    // problème » was answered with a button.
    it.each(['bonjour', '1', '2', '7', "j'ai un problème"])(
      'hands "%s" to the assistant while under review',
      async (input) => {
        deps.prisma.profile.findUnique.mockResolvedValue({
          ...pendingProfile,
          verification_status: 'PENDING',
        });
        deps.vova.handle.mockClear();
        deps.vova.handle.mockResolvedValue(['réponse de Vova']);

        const result = await service.handle(PROFILE_ID, PHONE, input);

        expect(deps.vova.handle).toHaveBeenCalledTimes(1);
        // The answer, then the door. The card follows the assistant rather
        // than replacing it — the prompt used to close with « tapez */start* »,
        // so the door was already offered on every reply.
        expect(result[0]).toBe('réponse de Vova');
        expect(result).toHaveLength(2);
        expect(result[1]).toContain('openApp');
        expect(activationWrites()).toHaveLength(0);
      },
    );

    // The assistant is a first refusal, never the owner of the reply: every one
    // of its failures returns null on its side, so the card has to survive it
    // being down.
    it('falls back to the door card when the assistant declines', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'PENDING',
      });
      deps.vova.handle.mockClear();
      deps.vova.handle.mockResolvedValue(null);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        "j'ai un problème",
      );

      expect(deps.vova.handle).toHaveBeenCalledTimes(1);
      expect(result[0]).toContain('"fallbackTemplate":"openApp"');
      expect(activationWrites()).toHaveLength(0);
    });

    // The prompt carries a REJECTED branch too — a refusal closes the
    // verification, not the account — and it was unreachable for the same
    // reason.
    it('hands free text to the assistant when the verification was refused', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'REJECTED',
      });
      deps.vova.handle.mockClear();
      deps.vova.handle.mockResolvedValue(['réponse de Vova']);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'pourquoi mon dossier a été refusé ?',
      );

      expect(deps.vova.handle).toHaveBeenCalledTimes(1);
      // The card now FOLLOWS the answer instead of only replacing it: the
      // prompt used to close with « tapez */start* », so the door was already
      // offered on every reply — it is now a button at the same frequency.
      expect(result[0]).toBe('réponse de Vova');
      expect(result).toHaveLength(2);
      expect(result[1]).toContain('openApp');
      expect(activationWrites()).toHaveLength(0);
    });

    it('passes the verification status to the assistant, which branches on it', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'PENDING',
      });
      deps.vova.handle.mockClear();

      await service.handle(PROFILE_ID, PHONE, "j'ai un problème");

      expect(deps.vova.handle).toHaveBeenCalledWith(
        expect.objectContaining({ verification_status: 'PENDING' }),
        "j'ai un problème",
      );
    });

    it('no longer asks the user to reply with a number', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'PENDING',
      });
      const result = await service.handle(PROFILE_ID, PHONE, 'menu');
      expect(result[0]).not.toContain('1- Mon profil');
      expect(result[0]).not.toContain('Répondez avec le numéro');
    });

    it('does not activate the account from the restricted menu (still PENDING KYC)', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'PENDING',
      });
      await service.handle(PROFILE_ID, PHONE, '1');
      await service.handle(PROFILE_ID, PHONE, 'menu');
      expect(activationWrites()).toHaveLength(0);
    });

    // The refusal card, not the old bare string: it carries the admin's reason
    // and a button onto the claim form. The template had said more than the
    // string for two versions; the bot simply never used it.
    it('answers "menu" with the door card when the verification was refused', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'REJECTED',
        rejection_reason: 'Pièce illisible',
      });
      deps.vova.handle.mockClear();

      const result = await service.handle(PROFILE_ID, PHONE, 'menu');

      expect(deps.vova.handle).not.toHaveBeenCalled();
      expect(result[0]).toContain('"fallbackTemplate":"openApp"');
      expect(activationWrites()).toHaveLength(0);
    });

    // Phase 3: no wall while unverified profiles may work. An account opened
    // before the switch is activated by its next message, refused or not.
    it.each(['PENDING', 'REJECTED', 'NOT_SUBMITTED'])(
      'activates a %s profile at once while unverified profiles may work',
      async (verification_status) => {
        deps.systemConfig.unverifiedCanWork.mockResolvedValue(true);
        deps.prisma.profile.findUnique.mockResolvedValue({
          ...pendingProfile,
          verification_status,
        });
        deps.vova.handle.mockClear();

        await service.handle(PROFILE_ID, PHONE, 'bonjour');

        expect(deps.vova.handle).not.toHaveBeenCalled();
        expect(activationWrites()).toEqual([
          [
            expect.objectContaining({
              data: expect.objectContaining({
                whatsapp_connected: true,
                status: 'ACTIVE',
              }),
            }),
          ],
        ]);
      },
    );

    it('keeps a business behind the wall whatever the switch says', async () => {
      deps.systemConfig.unverifiedCanWork.mockResolvedValue(true);
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        verification_status: 'PENDING',
        is_business: true,
      });

      await service.handle(PROFILE_ID, PHONE, 'menu');

      expect(activationWrites()).toHaveLength(0);
    });

    it('returns KYC prompt when PENDING_ACTIVATION (verified)', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(pendingProfile);
      const result = await service.handle(PROFILE_ID, PHONE, 'hello');
      expect(result[0]).toContain('KYC');
    });

    it('activates account and shows menu when PENDING_ACTIVATION types Menu', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(pendingProfile);
      (deps.walletService2 as any).grantWelcomeCredit = jest
        .fn()
        .mockResolvedValue(500);
      deps.router.route.mockReturnValue({ type: 'command', commandId: 'menu' });
      const result = await service.handle(PROFILE_ID, PHONE, 'menu');
      expect(deps.prisma.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            whatsapp_connected: true,
            status: 'ACTIVE',
          }),
        }),
      );
      expect(Array.isArray(result)).toBe(true);
    });

    /**
     * `start` is the documented entry point, so it must do everything `menu`
     * does. It reaches this branch through CMD_MENU rather than a case of its
     * own — before that it only worked by falling through to the welcome card,
     * which does not activate anything.
     */
    it.each(['start', 'démarrer', 'demarrer', 'commencer'])(
      'activates a KYC-verified account when the user types %s',
      async (input) => {
        deps.prisma.profile.findUnique.mockResolvedValue(pendingProfile);
        (deps.walletService2 as any).grantWelcomeCredit = jest
          .fn()
          .mockResolvedValue(500);
        deps.router.route.mockReturnValue({
          type: 'command',
          commandId: 'menu',
        });

        await service.handle(PROFILE_ID, PHONE, input);

        expect(deps.prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              whatsapp_connected: true,
              status: 'ACTIVE',
            }),
          }),
        );
      },
    );

    it('does not double-grant credit when bonus already granted', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...pendingProfile,
        whatsapp_activation_bonus_granted: true,
      });
      const grantCredit = jest.fn().mockResolvedValue(0);
      (deps.walletService2 as any).grantWelcomeCredit = grantCredit;
      deps.router.route.mockReturnValue({ type: 'command', commandId: 'menu' });
      await service.handle(PROFILE_ID, PHONE, 'menu');
      // grantWelcomeCredit is always called; idempotency is enforced atomically
      // inside the method itself (updateMany with where:{bonus_granted:false})
      expect(grantCredit).toHaveBeenCalledWith(
        PROFILE_ID,
        pendingProfile.profile_type,
      );
    });

    /**
     * The shape signup now produces: the number is linked from the first
     * write, but the account is not activated. The KYC wall keys on `status`,
     * so it must still hold for a profile whose flag is already true —
     * otherwise a profile under review walks into the full menu.
     */
    describe('whatsapp_connected=true but PENDING_ACTIVATION (post-signup shape)', () => {
      const signedUpProfile = { ...pendingProfile, whatsapp_connected: true };

      it('still answers with the KYC-pending template while under review', async () => {
        deps.prisma.profile.findUnique.mockResolvedValue({
          ...signedUpProfile,
          verification_status: 'PENDING',
        });
        const result = await service.handle(PROFILE_ID, PHONE, 'menu');
        expect(result[0]).toContain('"fallbackTemplate":"openApp"');
        expect(activationWrites()).toHaveLength(0);
      });

      it('never falls into the inline code prompt', async () => {
        deps.prisma.profile.findUnique.mockResolvedValue(signedUpProfile);
        await service.handle(PROFILE_ID, PHONE, 'hello');
        expect(deps.prisma.verificationToken.create).not.toHaveBeenCalled();
      });

      it('activates on Menu once KYC is verified', async () => {
        deps.prisma.profile.findUnique.mockResolvedValue(signedUpProfile);
        (deps.walletService2 as any).grantWelcomeCredit = jest
          .fn()
          .mockResolvedValue(500);
        deps.router.route.mockReturnValue({
          type: 'command',
          commandId: 'menu',
        });

        await service.handle(PROFILE_ID, PHONE, 'menu');

        expect(deps.prisma.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'ACTIVE' }),
          }),
        );
      });
    });

    it('issues an inline 4-digit code when ACTIVE profile has whatsapp_connected=false', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...mockActiveProfile,
        status: 'ACTIVE',
        whatsapp_connected: false,
      });
      // No prior active code → orchestrator should create one.
      deps.prisma.verificationToken.findFirst.mockResolvedValue(null);
      const result = await service.handle(PROFILE_ID, PHONE, 'menu');

      expect(result[0]).toContain('vérifié');
      expect(result[0]).not.toContain('suspendu');
      expect(deps.prisma.verificationToken.create).toHaveBeenCalled();
      // The reply should contain the 4-digit code that was issued.
      const createdCode = deps.prisma.verificationToken.create.mock.calls[0][0]
        .data.token as string;
      expect(result[0]).toContain(createdCode);
    });

    it('activates the account when ACTIVE profile types the correct code', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...mockActiveProfile,
        status: 'ACTIVE',
        whatsapp_connected: false,
        whatsapp_activation_bonus_granted: false,
      });
      deps.prisma.verificationToken.findFirst.mockResolvedValue({
        id: 'tok-1',
        token: '1234',
        profile_id: PROFILE_ID,
        used_at: null,
        expires_at: new Date(Date.now() + 60_000),
      });
      const result = await service.handle(PROFILE_ID, PHONE, '1234');

      expect(result[0]).toContain('vérifié avec succès');
      expect(deps.prisma.$transaction).toHaveBeenCalled();
    });

    it('activation succeeds even when grantWelcomeCredit throws', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(pendingProfile);
      (deps.walletService2 as any).grantWelcomeCredit = jest
        .fn()
        .mockRejectedValueOnce(new Error('wallet error'));
      deps.router.route.mockReturnValue({ type: 'command', commandId: 'menu' });
      const result = await service.handle(PROFILE_ID, PHONE, 'menu');
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('handle() — billing_status not CLEAR', () => {
    const blocked = () =>
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...mockActiveProfile,
        billing_status: 'BLOCKED',
      });
    const cardOf = (reply: string) =>
      JSON.parse(reply.slice('[CTA:]'.length)) as {
        body: string;
        buttonText: string;
        path: string;
        fallbackTemplate: string;
      };

    it('answers with a button into the app to pay', async () => {
      blocked();
      const result = await service.handle(PROFILE_ID, PHONE, 'offres');

      const reply = result[result.length - 1];
      expect(reply.startsWith('[CTA:]')).toBe(true);
      const card = cardOf(reply);
      expect(card).toMatchObject({
        buttonText: 'Payer mes pénalités',
        path: 'penalites/paiement',
        fallbackTemplate: 'openApp',
      });
      expect(card.body).toContain('Pénalités impayées');
      expect(card.body).not.toMatch(/tapez/i);
    });

    it('lets VoVa answer first, then adds the card', async () => {
      blocked();
      deps.vova.handle.mockResolvedValueOnce(['Voici la réponse.']);
      const result = await service.handle(PROFILE_ID, PHONE, 'pourquoi ?');

      expect(result[0]).toBe('Voici la réponse.');
      expect(result[1].startsWith('[CTA:]')).toBe(true);
    });

    it.each(['pay_penalties', 'penalty_gate'])(
      'releases a %p state left by the old chat payment path',
      async (flowId) => {
        blocked();
        deps.botState.get.mockResolvedValue({
          flowId,
          step: 1,
          payload: {},
          updatedAt: '',
        });
        const result = await service.handle(PROFILE_ID, PHONE, '1');

        expect(deps.botState.clear).toHaveBeenCalledWith(PROFILE_ID);
        expect(result[result.length - 1].startsWith('[CTA:]')).toBe(true);
      },
    );
  });

  describe('handle() — real flow execution (executeFlow not mocked)', () => {
    beforeEach(() => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
    });

    it('executes list_offers flow for state that has list_offers flowId', async () => {
      const flowState = {
        flowId: 'list_offers',
        step: 1,
        payload: { offerIds: ['o1', 'o2'], nextCursor: null },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'list_offers',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.jobOffer = {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      };
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes apply_job flow', async () => {
      const flowState = {
        flowId: 'apply_job',
        step: 1,
        payload: { offerId: 'o1' },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'apply_job',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      (deps.applicationService as any).create = jest.fn().mockResolvedValue({});
      (deps.applicationService as any).findByWorkerAndOffer = jest
        .fn()
        .mockResolvedValue(null);
      deps.prisma.jobOffer = {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
      } as any;
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    // The in-chat cancel flow is gone: cancelling happens in the app, reached
    // through the reminder's CTA button. A leftover state naming it must not
    // resurrect a cancellation path.
    it('does not execute a cancel_application flow', async () => {
      const flowState = {
        flowId: 'cancel_application',
        step: 1,
        payload: { applicationId: 'a1' },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'cancel_application',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      (deps.applicationService as any).cancel = jest.fn();

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        "Le rendez vous c'est pour 10h, et non 9h",
      );

      expect(Array.isArray(result)).toBe(true);
      expect((deps.applicationService as any).cancel).not.toHaveBeenCalled();
    });

    /**
     * Retiring a flow leaves states naming it in Redis for as long as their
     * TTL, and the state alone captures every message — the router hands ALL
     * input to the active flow. Answering without clearing it trapped people
     * for a full day: « VoVa tu es là ? », « Bonjour », even « / » came back as
     * "Je n'ai pas compris votre réponse", because the menu command never got
     * past the dead flow either.
     */
    it('clears the state when the flow no longer exists, instead of trapping', async () => {
      const flowState = {
        flowId: 'flow_that_was_deleted',
        step: 0,
        payload: {},
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'flow_that_was_deleted',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);

      const result = await service.handle(PROFILE_ID, PHONE, 'VoVa tu es là?');

      expect(deps.botState.clear).toHaveBeenCalledWith(PROFILE_ID);
      // And the message is answered as though no flow had been open, rather
      // than with the dead end.
      expect(result.join('\n')).not.toContain("Je n'ai pas compris");
    });

    it('executes my_applications flow', async () => {
      const flowState = {
        flowId: 'my_applications',
        step: 1,
        payload: { applicationIds: ['a1'] },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'my_applications',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      (deps.applicationService as any).findOne = jest
        .fn()
        .mockResolvedValue(null);
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes candidatures_list flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'candidatures_list',
        step: 1,
        payload: { items: [] },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'candidatures_list',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      const result = await service.handle('employer-uuid-1', PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes rate_assignment flow', async () => {
      const flowState = {
        flowId: 'rate_assignment',
        step: 1,
        payload: {
          applicationId: 'a1',
          workerId: 'w1',
          isEmployerRating: true,
        },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'rate_assignment',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.application = {
        findUnique: jest.fn().mockResolvedValue(null),
      } as any;
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes republish_expired_job flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'republish_expired_job',
        step: 1,
        payload: { offerId: 'o1' },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'republish_expired_job',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.jobOffer = {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      } as any;
      const result = await service.handle('employer-uuid-1', PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes job_status_check flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'job_status_check',
        step: 1,
        payload: { applicationIds: ['a1'] },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'job_status_check',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      (deps.applicationService as any).findOne = jest
        .fn()
        .mockResolvedValue(null);
      const result = await service.handle('employer-uuid-1', PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes resolve_penalties flow', async () => {
      const flowState = {
        flowId: 'resolve_penalties',
        step: 1,
        payload: {},
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'resolve_penalties',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.penalty = {
        findMany: jest.fn().mockResolvedValue([]),
      } as any;
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('clears draft when result has clearDraft=true (nextState present)', async () => {
      const flowState = {
        flowId: 'publish_job',
        step: 1,
        payload: {},
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'publish_job',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      jest.spyOn(service as any, 'executeFlow').mockResolvedValue({
        reply: ['Resuming draft...'],
        clearDraft: true,
        nextState: {
          flowId: 'publish_job',
          step: 2,
          payload: {},
          updatedAt: '',
        },
      });
      const result = await service.handle(PROFILE_ID, PHONE, '2');
      expect(deps.botDraft.clearDraft).toHaveBeenCalled();
    });

    it('executes manage_filled_job flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'manage_filled_job',
        step: 1,
        payload: { items: [] },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'manage_filled_job',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      const result = await service.handle('employer-uuid-1', PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes verify_whatsapp flow', async () => {
      const flowState = {
        flowId: 'verify_whatsapp',
        step: 1,
        payload: {},
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'verify_whatsapp',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.verificationToken = {
        findFirst: jest.fn().mockResolvedValue(null),
      } as any;
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes unlock_contact flow', async () => {
      const flowState = {
        flowId: 'unlock_contact',
        step: 1,
        payload: {
          attemptId: 'att-1',
          otherName: 'Bob',
          amount: 500,
          expiresAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'unlock_contact',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes recommended_jobs flow', async () => {
      const flowState = {
        flowId: 'recommended_jobs',
        step: 1,
        payload: { offerIds: [], offerItems: [], page: 0 },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'recommended_jobs',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.jobOffer = {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      };
      const result = await service.handle(PROFILE_ID, PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes recommended_profiles flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'recommended_profiles',
        step: 1,
        payload: { workerIds: [], workerScores: {}, page: 0 },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'recommended_profiles',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.profile.findMany = jest.fn().mockResolvedValue([]);
      const result = await service.handle('employer-uuid-1', PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes publish_job flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'publish_job',
        step: 1,
        payload: {},
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'publish_job',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      deps.prisma.jobCategory = {
        findMany: jest.fn().mockResolvedValue([]),
      } as any;
      const result = await service.handle(
        'employer-uuid-1',
        PHONE,
        'hello world this is a title',
      );
      expect(Array.isArray(result)).toBe(true);
    });

    it('executes accept_refuse_candidate flow', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockEmployerProfile);
      const flowState = {
        flowId: 'accept_refuse_candidate',
        step: 1,
        payload: { applicationId: 'app-1' },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'accept_refuse_candidate',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      (deps.applicationService as any).findById = jest
        .fn()
        .mockResolvedValue(null);
      const result = await service.handle('employer-uuid-1', PHONE, '1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('answers a leftover pay_penalties state with the payment card', async () => {
      const flowState = {
        flowId: 'pay_penalties',
        step: 1,
        payload: { count: 2, total: 10000, penaltyIds: ['p1'] },
        updatedAt: new Date().toISOString(),
      };
      deps.router.route.mockReturnValue({
        type: 'flow',
        flowId: 'pay_penalties',
        state: flowState,
      });
      deps.botState.get.mockResolvedValue(flowState);
      const result = await service.handle(PROFILE_ID, PHONE, '1');

      expect(result[0].startsWith('[CTA:]')).toBe(true);
      expect(deps.botState.clear).toHaveBeenCalledWith(PROFILE_ID);
    });

    it('answers « payer » with the card when penalties are unpaid', async () => {
      deps.router.route.mockReturnValue({
        type: 'command',
        commandId: 'pay_penalties',
      });
      (deps.applicationService as any).getUnpaidPenalties = jest
        .fn()
        .mockResolvedValue({ count: 1, total: 5000, ids: ['p1'] });
      const result = await service.handle(PROFILE_ID, PHONE, 'payer');

      expect(result[0].startsWith('[CTA:]')).toBe(true);
    });

    it('answers « payer » plainly when nothing is owed', async () => {
      deps.router.route.mockReturnValue({
        type: 'command',
        commandId: 'pay_penalties',
      });
      (deps.applicationService as any).getUnpaidPenalties = jest
        .fn()
        .mockResolvedValue({ count: 0, total: 0, ids: [] });
      const result = await service.handle(PROFILE_ID, PHONE, 'payer');

      expect(result).toEqual([
        '✅ *Aucune pénalité impayée.* Votre compte est en règle.',
      ]);
    });

    it.each([
      ['marketing_opt_out', true],
      ['marketing_opt_in', false],
    ])(
      "« %s » is the number's: it writes every account of the person",
      async (commandId, optOut) => {
        deps.router.route.mockReturnValue({ type: 'command', commandId });
        (deps.prisma.profile as any).updateMany = jest
          .fn()
          .mockResolvedValue({ count: 2 });

        await service.handle(PROFILE_ID, PHONE, 'stop');

        expect((deps.prisma.profile as any).updateMany).toHaveBeenCalledWith({
          where: samePerson(PROFILE_ID),
          data: {
            marketing_opt_out_at: optOut ? expect.any(Date) : null,
          },
        });
      },
    );

    describe('« Lire le message »', () => {
      beforeEach(() => {
        deps.router.route.mockReturnValue({
          type: 'command',
          commandId: 'read_broadcast',
        });
      });

      it('sends the latest broadcast WhatsApp took, whole, with its button', async () => {
        const findFirst = jest.fn().mockResolvedValue({
          broadcast: {
            title: 'Maintenance dimanche',
            body: 'Rabotka sera en maintenance.\n\nLes paiements reprendront ensuite.',
            link: 'offers',
          },
        });
        (deps.prisma as any).broadcastRecipient = { findFirst };

        const [reply] = await service.handle(
          PROFILE_ID,
          PHONE,
          'Lire le message',
        );

        expect(findFirst.mock.calls[0][0].where).toMatchObject({
          profile_id: PROFILE_ID,
          channel: 'WHATSAPP',
          status: 'SENT',
        });
        expect(reply.startsWith('[CTA:]')).toBe(true);
        const cta = JSON.parse(reply.slice('[CTA:]'.length));
        expect(cta).toMatchObject({
          body: '*Maintenance dimanche*\n\nRabotka sera en maintenance.\n\nLes paiements reprendront ensuite.',
          buttonText: 'Ouvrir Rabotka',
          path: 'offers',
        });
      });

      it('answers the welcome card when nothing was sent lately', async () => {
        (deps.prisma as any).broadcastRecipient = {
          findFirst: jest.fn().mockResolvedValue(null),
        };
        const result = await service.handle(
          PROFILE_ID,
          PHONE,
          'Lire le message',
        );
        expect(result).toEqual([welcomePlatformMessage()]);
      });
    });

    it('returns the welcome card when state exists but no route matches', async () => {
      const flowState = {
        flowId: 'some_old_flow',
        step: 1,
        payload: {},
        updatedAt: new Date().toISOString(),
      };
      deps.botState.get.mockResolvedValue(flowState);
      deps.router.route.mockReturnValue({ type: 'unknown' });
      const result = await service.handle(PROFILE_ID, PHONE, 'unknown input');
      // No route matched: the welcome card is the only answer left.
      expect(result).toEqual([welcomePlatformMessage()]);
    });
  });

  describe('handle() — « Changer de compte » (worker ⇄ employer on one number)', () => {
    const employer = {
      id: 'employer-1',
      profile_type: 'EMPLOYER',
      status: 'ACTIVE',
      is_business: false,
    };
    const self = {
      id: PROFILE_ID,
      profile_type: mockActiveProfile.profile_type,
      status: 'ACTIVE',
      is_business: false,
    };

    beforeEach(() => {
      (deps.prisma as Record<string, unknown>).person = {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
    });
    const person = () =>
      (deps.prisma as unknown as { person: { updateMany: jest.Mock } }).person;

    it.each([
      'Changer de compte',
      'changer compte !',
      'AUTRE COMPTE',
      '*changer de profil*',
    ])(
      'switches the bot to the other account on « %s », without the assistant',
      async (input) => {
        deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
        deps.prisma.profile.findMany.mockResolvedValue([self, employer]);
        deps.vova.handle.mockClear();

        const result = await service.handle(PROFILE_ID, PHONE, input);

        expect(deps.vova.handle).not.toHaveBeenCalled();
        expect(person().updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: { active_profile_id: 'employer-1' },
          }),
        );
        expect(result[0]).toContain('compte *Employeur*');
        // Then that account's card, saying how to come back.
        expect(result[1]).toContain('Changer de compte');
      },
    );

    it('works from a suspended account too: the other one may be fine', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue({
        ...mockActiveProfile,
        status: 'SUSPENDED',
      });
      deps.prisma.profile.findMany.mockResolvedValue([self, employer]);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'changer de compte',
      );

      expect(person().updateMany).toHaveBeenCalled();
      expect(result[0]).toContain('compte *Employeur*');
    });

    it('with a single account, says so and opens the profile to add one', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
      deps.prisma.profile.findMany.mockResolvedValue([self]);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'changer de compte',
      );

      expect(person().updateMany).not.toHaveBeenCalled();
      expect(result[0]).toContain('qu’un compte');
      expect(result[1]).toContain('Mon profil');
    });

    it('a business account is told it stays alone', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
      deps.prisma.profile.findMany.mockResolvedValue([
        { ...self, is_business: true },
      ]);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'changer de compte',
      );

      expect(result).toEqual([expect.stringContaining('entreprise')]);
      expect(person().updateMany).not.toHaveBeenCalled();
    });

    it('does not switch to an account the team closed', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
      deps.prisma.profile.findMany.mockResolvedValue([
        self,
        { ...employer, status: 'BANNED' },
      ]);

      const result = await service.handle(
        PROFILE_ID,
        PHONE,
        'changer de compte',
      );

      expect(person().updateMany).not.toHaveBeenCalled();
      expect(result[0]).toContain('n’est pas disponible');
    });

    it('the menu card names the account in use only for a person with two', async () => {
      deps.prisma.profile.findUnique.mockResolvedValue(mockActiveProfile);
      deps.router.route.mockResolvedValue({
        type: 'command',
        commandId: 'menu',
      });

      deps.prisma.profile.findMany.mockResolvedValue([{ id: 'employer-1' }]);
      const two = await service.handle(PROFILE_ID, PHONE, 'menu');
      expect(two[0]).toContain('répondez *Changer de compte*');

      deps.prisma.profile.findMany.mockResolvedValue([]);
      const one = await service.handle(PROFILE_ID, PHONE, 'menu');
      expect(one[0]).not.toContain('Changer de compte');
    });
  });
});
