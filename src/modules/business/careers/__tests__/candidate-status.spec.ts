import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  ExternalApplicationOrigin,
  ExternalApplicationStatus,
  InterviewMode,
  InterviewStatus,
} from '@prisma/client';
import {
  CandidateStatusService,
  candidateStatus,
} from '../candidate-status.service';
import { CLOSED_OFFER_REFUSAL } from '../refuse-closed-offer';
import {
  applicationOfStatusToken,
  statusToken,
  statusUrl,
} from '../status-link';

const ID = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const OTHER = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';

describe('status link', () => {
  const env = process.env.JWT_SECRET;
  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
  });
  afterAll(() => {
    process.env.JWT_SECRET = env;
  });

  it('reads back the application it was made for', () => {
    expect(applicationOfStatusToken(statusToken(ID))).toBe(ID);
  });

  it('refuses a link bent to another application or altered', () => {
    const [, sig] = statusToken(ID).split('.');
    expect(applicationOfStatusToken(`${OTHER}.${sig}`)).toBeNull();
    expect(applicationOfStatusToken(`${ID}.${sig.slice(1)}x`)).toBeNull();
    expect(applicationOfStatusToken(ID)).toBeNull();
    expect(applicationOfStatusToken('not-a-uuid.abc')).toBeNull();
    expect(applicationOfStatusToken(`${statusToken(ID)}.extra`)).toBeNull();
  });

  it('depends on the secret', () => {
    expect(applicationOfStatusToken(statusToken(ID, 'a'), 'b')).toBeNull();
  });

  it('is only for someone who applied, and never throws for a missing secret', () => {
    expect(
      statusUrl({ id: ID, origin: ExternalApplicationOrigin.CAREERS }),
    ).toMatch(new RegExp(`/carrieres/suivi/${ID}\\.`));
    expect(
      statusUrl({ id: ID, origin: ExternalApplicationOrigin.IMPORT }),
    ).toBeNull();
    delete process.env.JWT_SECRET;
    expect(
      statusUrl({ id: ID, origin: ExternalApplicationOrigin.CAREERS }),
    ).toBeNull();
    process.env.JWT_SECRET = 'test-secret';
  });
});

describe('candidateStatus', () => {
  const base = {
    status: ExternalApplicationStatus.PENDING,
    refusal_message: null,
    viewed_at: null,
    shortlisted_at: null,
    interviews: 0,
  };

  it('says « reçue » until the team does something with it', () => {
    expect(candidateStatus(base)).toBe('RECEIVED');
    expect(candidateStatus({ ...base, viewed_at: new Date() })).toBe(
      'REVIEWING',
    );
    expect(candidateStatus({ ...base, interviews: 1 })).toBe('REVIEWING');
  });

  it('never tells a shortlist apart from a review', () => {
    expect(candidateStatus({ ...base, shortlisted_at: new Date() })).toBe(
      'REVIEWING',
    );
  });

  it('tells a closed offer from a refusal', () => {
    const refused = { ...base, status: ExternalApplicationStatus.REFUSED };
    expect(candidateStatus(refused)).toBe('NOT_RETAINED');
    expect(
      candidateStatus({ ...refused, refusal_message: CLOSED_OFFER_REFUSAL }),
    ).toBe('CLOSED');
  });

  it('says retained and withdrawn as they are', () => {
    expect(
      candidateStatus({ ...base, status: ExternalApplicationStatus.RETAINED }),
    ).toBe('RETAINED');
    expect(
      candidateStatus({ ...base, status: ExternalApplicationStatus.WITHDRAWN }),
    ).toBe('WITHDRAWN');
  });
});

describe('CandidateStatusService', () => {
  const env = process.env.JWT_SECRET;
  beforeAll(() => {
    process.env.JWT_SECRET = 'test-secret';
  });
  afterAll(() => {
    process.env.JWT_SECRET = env;
  });

  const row = (over: Record<string, unknown> = {}) => ({
    id: ID,
    job_offer_id: 'o1',
    origin: ExternalApplicationOrigin.CAREERS,
    first_name: 'Awa',
    last_name: 'Mbemba',
    status: ExternalApplicationStatus.PENDING,
    refusal_message: null,
    created_at: new Date('2026-12-01T09:00:00Z'),
    viewed_at: null,
    shortlisted_at: new Date('2026-12-02T09:00:00Z'),
    retained_at: null,
    refused_at: null,
    withdrawn_at: null,
    job_offer: {
      employer_id: 'p1',
      title: 'Comptable',
      description: 'Le poste',
      reference: 'RBT-1',
      city: 'Pointe-Noire',
      is_remote: false,
      deleted_at: null,
    },
    interviews: [
      {
        starts_at: new Date('2026-12-10T10:00:00Z'),
        duration_minutes: 30,
        mode: InterviewMode.VIDEO,
        location: 'https://meet',
        status: InterviewStatus.CONFIRMED,
      },
      {
        starts_at: new Date('2026-12-09T10:00:00Z'),
        duration_minutes: 30,
        mode: InterviewMode.IN_PERSON,
        location: 'Siège',
        status: InterviewStatus.CANCELLED,
      },
    ],
    ...over,
  });

  const setup = (application: ReturnType<typeof row> | null) => {
    const prisma = {
      externalApplication: {
        findUnique: jest.fn().mockResolvedValue(application),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      interview: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      business: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'KAMOA',
          public_slug: 'kamoa',
          profile: { avatar_url: null },
        }),
      },
    };
    const events = { emit: jest.fn() };
    const identity = { forCandidate: jest.fn().mockResolvedValue(null) };
    const letters = { forCandidate: jest.fn().mockResolvedValue(null) };
    const references = { forCandidate: jest.fn().mockResolvedValue(null) };
    const tests = { forCandidate: jest.fn().mockResolvedValue(null) };
    const service = new CandidateStatusService(
      prisma as never,
      events as never,
      identity as never,
      letters as never,
      references as never,
      tests as never,
    );
    return { prisma, events, service, identity };
  };

  it('shows the application in the candidate’s words, without cancelled interviews or a video link', async () => {
    const { service } = setup(row());
    const view = await service.view(statusToken(ID));
    expect(view.status).toBe('REVIEWING');
    expect(view.canWithdraw).toBe(true);
    expect(view.business).toEqual({
      name: 'KAMOA',
      slug: 'kamoa',
      logoUrl: null,
    });
    expect(view.interviews).toEqual([
      expect.objectContaining({ mode: 'VIDEO', location: null }),
    ]);
    expect(JSON.stringify(view)).not.toMatch(/shortlist/i);
  });

  it('is a 404 for an altered link, an import or a deleted offer', async () => {
    await expect(setup(row()).service.view(`${ID}.nope`)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      setup(row({ origin: ExternalApplicationOrigin.IMPORT })).service.view(
        statusToken(ID),
      ),
    ).rejects.toThrow(NotFoundException);
    await expect(
      setup(
        row({ job_offer: { ...row().job_offer, deleted_at: new Date() } }),
      ).service.view(statusToken(ID)),
    ).rejects.toThrow(NotFoundException);
  });

  it('withdraws a pending application, cancels upcoming interviews and tells the business', async () => {
    const { service, prisma, events } = setup(row());
    await service.withdraw(statusToken(ID));
    expect(prisma.externalApplication.updateMany).toHaveBeenCalledWith({
      where: { id: ID, status: ExternalApplicationStatus.PENDING },
      data: {
        status: ExternalApplicationStatus.WITHDRAWN,
        withdrawn_at: expect.any(Date),
      },
    });
    expect(prisma.interview.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ external_application_id: ID }),
        data: { status: InterviewStatus.CANCELLED },
      }),
    );
    expect(events.emit).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        recipientId: 'p1',
        input: expect.objectContaining({
          type: 'APPLICATION_WITHDRAWN',
          workerName: 'Awa Mbemba',
        }),
      }),
    );
  });

  it('refuses once someone has decided, and does nothing twice', async () => {
    const decided = setup(row({ status: ExternalApplicationStatus.REFUSED }));
    decided.prisma.externalApplication.updateMany.mockResolvedValue({
      count: 0,
    });
    await expect(decided.service.withdraw(statusToken(ID))).rejects.toThrow(
      BadRequestException,
    );
    expect(decided.events.emit).not.toHaveBeenCalled();

    const again = setup(row({ status: ExternalApplicationStatus.WITHDRAWN }));
    const view = await again.service.withdraw(statusToken(ID));
    expect(view.status).toBe('WITHDRAWN');
    expect(again.prisma.externalApplication.updateMany).not.toHaveBeenCalled();
  });
});
