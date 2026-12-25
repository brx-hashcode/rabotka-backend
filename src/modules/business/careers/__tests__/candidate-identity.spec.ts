import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  CandidateIdentityStatus,
  ExternalApplicationOrigin,
  ExternalApplicationStatus,
  IdentityCheckStatus,
} from '@prisma/client';
import {
  businessIdentityView,
  CandidateIdentityService,
  MAX_IDENTITY_SENDS_PER_DAY,
} from '../candidate-identity.service';
import { statusToken } from '../status-link';
import { candidatePhone } from '../../../identity-check/identity-check.service';
import { identityRequestEmail } from '../../../mail/templates/external-application';

const APP = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const env = process.env.JWT_SECRET;
beforeAll(() => {
  process.env.JWT_SECRET = 'test-secret';
});
afterAll(() => {
  process.env.JWT_SECRET = env;
});

const application = (over: Record<string, unknown> = {}) => ({
  id: APP,
  origin: ExternalApplicationOrigin.CAREERS,
  status: ExternalApplicationStatus.PENDING,
  email: 'awa@example.com',
  first_name: 'Awa',
  last_name: 'Mbemba',
  job_offer: { title: 'Comptable', description: 'Le poste', deleted_at: null },
  ...over,
});

const request = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  status: CandidateIdentityStatus.REQUESTED,
  created_at: new Date(Date.now() - 3_600_000),
  expires_at: new Date(Date.now() + 86_400_000),
  decided_at: null,
  outcome: null,
  consent_requests: 0,
  last_consent_at: null,
  ...over,
});

function setup() {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    candidateIdentityRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        id: 'r1',
        created_at: new Date('2026-12-08T09:00:00Z'),
        expires_at: new Date('2026-12-15T09:00:00Z'),
      }),
    },
  };
  const prisma = {
    externalApplication: {
      findFirst: jest.fn().mockResolvedValue(application()),
      findUnique: jest.fn().mockResolvedValue(application()),
    },
    business: {
      findUnique: jest.fn().mockResolvedValue({ id: 'b1', name: 'KAMOA' }),
    },
    candidateIdentityRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        external_application: {
          id: APP,
          first_name: 'Awa',
          last_name: 'Mbemba',
          job_offer: { id: 'o1', title: 'Comptable', employer_id: 'p1' },
        },
      }),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    identityCheck: { findUnique: jest.fn().mockResolvedValue(null) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const checks = { openForCandidate: jest.fn().mockResolvedValue('c1') };
  const subscriptions = {
    consumeIdentityCheck: jest
      .fn()
      .mockResolvedValue({ subscriptionId: 'sub-1' }),
    releaseIdentityCheck: jest.fn().mockResolvedValue(undefined),
  };
  const mail = { sendMail: jest.fn().mockResolvedValue(undefined) };
  const layout = { wrap: jest.fn((html: string) => Promise.resolve(html)) };
  const events = { emit: jest.fn() };
  const service = new CandidateIdentityService(
    prisma as never,
    checks as never,
    subscriptions as never,
    mail as never,
    layout as never,
    events as never,
  );
  return { service, prisma, tx, checks, subscriptions, mail, events };
}

describe('« Vérifier l’identité », asked by the business', () => {
  it('uses one check, opens a 7-day request and e-mails the status link', async () => {
    const { service, tx, subscriptions, mail } = setup();
    const view = await service.request('p1', APP);

    expect(subscriptions.consumeIdentityCheck).toHaveBeenCalledWith('b1');
    const data = tx.candidateIdentityRequest.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      business_id: 'b1',
      external_application_id: APP,
      subscription_id: 'sub-1',
    });
    const days = (data.expires_at.getTime() - Date.now()) / (24 * 3_600_000);
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.to).toBe('awa@example.com');
    expect(sent.subject).toBe('KAMOA vous demande de confirmer votre identité');
    expect(sent.html).toContain(`/careers/status/${statusToken(APP)}`);
    expect(view).toEqual({
      status: 'REQUESTED',
      requestedAt: '2026-12-08T09:00:00.000Z',
      expiresAt: '2026-12-15T09:00:00.000Z',
      decidedAt: null,
    });
  });

  it('is only for a careers application still in the running', async () => {
    const { service, prisma, subscriptions } = setup();
    prisma.externalApplication.findFirst.mockResolvedValueOnce(
      application({ origin: ExternalApplicationOrigin.IMPORT }),
    );
    await expect(service.request('p1', APP)).rejects.toThrow(
      BadRequestException,
    );
    prisma.externalApplication.findFirst.mockResolvedValueOnce(
      application({ status: ExternalApplicationStatus.REFUSED }),
    );
    await expect(service.request('p1', APP)).rejects.toThrow(
      BadRequestException,
    );
    prisma.externalApplication.findFirst.mockResolvedValueOnce(null);
    await expect(service.request('p1', APP)).rejects.toThrow(NotFoundException);
    expect(subscriptions.consumeIdentityCheck).not.toHaveBeenCalled();
  });

  it('refuses a second open request, and gives the check back when two clicks race', async () => {
    const { service, prisma, tx, subscriptions } = setup();
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(request());
    await expect(service.request('p1', APP)).rejects.toThrow(ConflictException);
    expect(subscriptions.consumeIdentityCheck).not.toHaveBeenCalled();

    // The other click created it between the read and the lock.
    tx.candidateIdentityRequest.findFirst.mockResolvedValueOnce({ id: 'r0' });
    await expect(service.request('p1', APP)).rejects.toThrow(ConflictException);
    expect(subscriptions.releaseIdentityCheck).toHaveBeenCalledWith(
      'sub-1',
      expect.any(Date),
    );
  });

  it('may ask again after « À vérifier » or « Non vérifiée », never after « Identité vérifiée »', async () => {
    const { service, prisma } = setup();
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(
      request({ status: CandidateIdentityStatus.NOT_VERIFIED }),
    );
    await expect(service.request('p1', APP)).resolves.toMatchObject({
      status: 'REQUESTED',
    });
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(
      request({ status: CandidateIdentityStatus.VERIFIED }),
    );
    await expect(service.request('p1', APP)).rejects.toThrow(ConflictException);
  });
});

describe('the candidate’s side', () => {
  it('asks for the WhatsApp message with the name they applied under', async () => {
    const { service, prisma, checks } = setup();
    prisma.candidateIdentityRequest.findFirst.mockResolvedValue(request());
    const card = await service.send(statusToken(APP), '+242 06 123 45 67');
    // The page's card as it now stands: never whether the number has an account.
    expect(card).toMatchObject({
      status: 'REQUESTED',
      phone: '+242061234567',
    });
    expect(checks.openForCandidate).toHaveBeenCalledWith(
      'r1',
      '+242061234567',
      {
        firstName: 'Awa',
        lastName: 'Mbemba',
      },
    );
  });

  it('answers the same whether or not the number has an account', async () => {
    const { service, prisma, checks } = setup();
    prisma.candidateIdentityRequest.findFirst.mockResolvedValue(request());
    // A verified account: the check opens.
    checks.openForCandidate.mockResolvedValueOnce({ id: 'chk-1' });
    const withAccount = await service.send(statusToken(APP), '+242061234567');
    // None: nothing is sent, and the page can't tell.
    checks.openForCandidate.mockResolvedValueOnce(null);
    const without = await service.send(statusToken(APP), '+242061234567');
    expect(without).toEqual(withAccount);
    expect(without).toMatchObject({ status: 'REQUESTED' });
  });

  it('caps the messages a day, refuses a bad number, an altered link or nothing asked', async () => {
    const { service, prisma, checks } = setup();
    prisma.candidateIdentityRequest.findFirst.mockResolvedValue(request());
    prisma.$executeRaw.mockResolvedValueOnce(0);
    await expect(
      service.send(statusToken(APP), '+242061234567'),
    ).rejects.toThrow(BadRequestException);
    await expect(service.send(statusToken(APP), 'abc')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.send(`${APP}.nope`, '+242061234567')).rejects.toThrow(
      NotFoundException,
    );
    prisma.candidateIdentityRequest.findFirst.mockResolvedValue(
      request({ expires_at: new Date(Date.now() - 1000) }),
    );
    await expect(
      service.send(statusToken(APP), '+242061234567'),
    ).rejects.toThrow(BadRequestException);
    expect(checks.openForCandidate).not.toHaveBeenCalled();
  });

  it('shows the card while asked, « répondu » once answered, nothing when it lapsed', async () => {
    const { service, prisma } = setup();
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(
      request({ consent_requests: 2, last_consent_at: new Date() }),
    );
    await expect(
      service.forCandidate(
        APP,
        ExternalApplicationStatus.PENDING,
        '+242061234567',
      ),
    ).resolves.toMatchObject({
      status: 'REQUESTED',
      sendsLeftToday: MAX_IDENTITY_SENDS_PER_DAY - 2,
      phone: '+242061234567',
    });
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(
      request({ status: 'TO_REVIEW', outcome: 'approved' }),
    );
    await expect(
      service.forCandidate(APP, ExternalApplicationStatus.PENDING, null),
    ).resolves.toMatchObject({ status: 'ANSWERED', phone: null });
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(
      request({ status: 'NOT_VERIFIED', outcome: 'expired' }),
    );
    await expect(
      service.forCandidate(APP, ExternalApplicationStatus.PENDING, null),
    ).resolves.toBeNull();
    // Withdrawn meanwhile: nothing left to confirm.
    prisma.candidateIdentityRequest.findFirst.mockResolvedValueOnce(request());
    await expect(
      service.forCandidate(APP, ExternalApplicationStatus.WITHDRAWN, null),
    ).resolves.toBeNull();
  });
});

describe('outcomes', () => {
  const settled = async (check: Record<string, unknown>) => {
    const ctx = setup();
    ctx.prisma.identityCheck.findUnique.mockResolvedValue(check);
    ctx.prisma.candidateIdentityRequest.findUnique.mockResolvedValue({
      id: 'r1',
    });
    await ctx.service.onCheckSettled({ checkId: 'c1' });
    return ctx;
  };

  it.each([
    ['accept', 'VERIFIED'],
    ['review', 'TO_REVIEW'],
    ['reject', 'NOT_VERIFIED'],
  ])(
    'turns an approval scored %s into %s and tells the business',
    async (recommendation, status) => {
      const { prisma, events } = await settled({
        status: IdentityCheckStatus.COMPLETED,
        declined: false,
        result: { recommendation, score: 90, match: {} },
      });
      expect(prisma.candidateIdentityRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'r1', status: 'REQUESTED' },
        data: expect.objectContaining({ status, outcome: 'approved' }),
      });
      const [, payload] = events.emit.mock.calls[0];
      expect(payload.recipientId).toBe('p1');
      // The outcome only: no score, no match, no reason.
      expect(payload.input).toEqual({
        type: 'CANDIDATE_IDENTITY_RESULT',
        applicationId: APP,
        jobOfferId: 'o1',
        jobTitle: 'Comptable',
        workerName: 'Awa Mbemba',
        result: status,
      });
    },
  );

  it('reads a refusal as « Non vérifiée », and leaves a lapsed message open', async () => {
    const declined = await settled({
      status: IdentityCheckStatus.NOT_COMPLETED,
      declined: true,
      result: null,
    });
    expect(
      declined.prisma.candidateIdentityRequest.updateMany,
    ).toHaveBeenCalledWith({
      where: { id: 'r1', status: 'REQUESTED' },
      data: expect.objectContaining({
        status: 'NOT_VERIFIED',
        outcome: 'declined',
      }),
    });

    const lapsed = await settled({
      status: IdentityCheckStatus.NOT_COMPLETED,
      declined: null,
      result: null,
    });
    expect(
      lapsed.prisma.candidateIdentityRequest.updateMany,
    ).not.toHaveBeenCalled();
    expect(lapsed.events.emit).not.toHaveBeenCalled();
  });

  it('closes requests nobody answered and gives their check back, once', async () => {
    const { service, prisma, subscriptions, events } = setup();
    const taken = new Date('2026-12-01T09:00:00Z');
    prisma.candidateIdentityRequest.findMany.mockResolvedValue([
      { id: 'r1', subscription_id: 'sub-1', created_at: taken },
      { id: 'r2', subscription_id: 'sub-1', created_at: taken },
    ]);
    prisma.candidateIdentityRequest.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(service.closeExpired()).resolves.toBe(1);
    expect(subscriptions.releaseIdentityCheck).toHaveBeenCalledTimes(1);
    expect(subscriptions.releaseIdentityCheck).toHaveBeenCalledWith(
      'sub-1',
      taken,
    );
    expect(events.emit.mock.calls[0][1].input.result).toBe('NOT_VERIFIED');
  });
});

describe('helpers', () => {
  it('reads a typed number as E.164, or refuses it', () => {
    expect(candidatePhone(' +242 06-123.45.67 ')).toBe('+242061234567');
    expect(candidatePhone('06 12')).toBeNull();
  });

  it('shows the business the latest request, or nothing', () => {
    expect(businessIdentityView(undefined)).toBeNull();
    expect(
      businessIdentityView({
        status: CandidateIdentityStatus.TO_REVIEW,
        created_at: new Date('2026-12-01T09:00:00Z'),
        expires_at: new Date('2026-12-08T09:00:00Z'),
        decided_at: new Date('2026-12-02T09:00:00Z'),
      }),
    ).toEqual({
      status: 'TO_REVIEW',
      requestedAt: '2026-12-01T09:00:00.000Z',
      expiresAt: '2026-12-08T09:00:00.000Z',
      decidedAt: '2026-12-02T09:00:00.000Z',
    });
  });

  it('tells the candidate the business never sees their documents', () => {
    const html = identityRequestEmail({
      firstName: 'Awa',
      businessName: 'KAMOA',
      jobTitle: 'Comptable',
      url: 'https://business.rabotka.work/careers/status/x',
      expiresAt: new Date('2026-12-15T09:00:00Z'),
    });
    expect(html).toContain('ne reçoit pas vos documents');
    expect(html).toContain('15 décembre');
  });
});
