import type { ConfigService } from '@nestjs/config';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { HttpException } from '@nestjs/common';
import { PartnerService, Prisma, VerificationStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/services/prisma/prisma.service';
import type { OAuthAppRow } from '../../oauth/services/oauth-app.service';
import {
  InsufficientBalanceError,
  type PartnerWalletService,
} from '../../partner-wallet/partner-wallet.service';
import type { SystemConfigService } from '../../system-config/system-config.service';
import { PartnerWorkersService } from '../partner-workers.service';
import {
  decodeWorkerHandle,
  encodeWorkerHandle,
  workerHandleKeys,
} from '../worker-handle';

const SECRET = 'test-pairwise-salt';
const keys = workerHandleKeys(SECRET);

const appA = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'ZuaFood',
  is_sandbox: false,
} as unknown as OAuthAppRow;
const appB = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Other',
  is_sandbox: false,
} as unknown as OAuthAppRow;
const sandboxApp = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Test',
  is_sandbox: true,
} as unknown as OAuthAppRow;

const worker = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  first_name: 'Awa',
  last_name: 'Kouka',
  phone: '+242061234567',
  email: 'awa@example.test',
  city: 'Brazzaville',
  country_code: 'CG',
  verification_status: VerificationStatus.VERIFIED,
  rating_avg: 4.66,
  rating_count: 3,
};

function setup() {
  const reveals: { app_id: string; profile_id: string; created_at: Date }[] =
    [];
  const tx = {
    partnerContactReveal: {
      create: jest.fn(
        ({ data }: { data: { app_id: string; profile_id: string } }) => {
          if (
            reveals.some(
              (r) =>
                r.app_id === data.app_id && r.profile_id === data.profile_id,
            )
          ) {
            throw new Prisma.PrismaClientKnownRequestError('dup', {
              code: 'P2002',
              clientVersion: 'x',
            });
          }
          const row = { ...data, created_at: new Date('2026-12-23T12:00:00Z') };
          reveals.push(row);
          return row;
        },
      ),
    },
  };
  const prisma = {
    jobCategory: {
      findUnique: jest.fn(({ where }: { where: { slug: string } }) =>
        where.slug === 'plomberie' ? { id: 'cat-1' } : null,
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    // Verified first: the service pages two tiers; Awa is in the verified one.
    profile: {
      count: jest.fn(
        ({ where }: { where: { verification_status?: unknown } }) =>
          where.verification_status === VerificationStatus.VERIFIED ? 1 : 0,
      ),
      findMany: jest.fn(
        ({ where }: { where: { verification_status?: unknown } }) =>
          where.verification_status === VerificationStatus.VERIFIED
            ? [worker]
            : [],
      ),
      findFirst: jest.fn().mockResolvedValue(worker),
    },
    partnerContactReveal: {
      findMany: jest.fn(({ where }: { where: { app_id: string } }) =>
        reveals.filter((r) => r.app_id === where.app_id),
      ),
      findUnique: jest.fn(
        ({
          where,
        }: {
          where: { app_id_profile_id: { app_id: string; profile_id: string } };
        }) =>
          reveals.find(
            (r) =>
              r.app_id === where.app_id_profile_id.app_id &&
              r.profile_id === where.app_id_profile_id.profile_id,
          ) ?? null,
      ),
    },
    application: { count: jest.fn().mockResolvedValue(5) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const wallet = { chargeIn: jest.fn().mockResolvedValue(1000) };
  const events = { emit: jest.fn() };
  const systemConfig = { unverifiedCanWork: jest.fn().mockResolvedValue(true) };
  const service = new PartnerWorkersService(
    prisma as unknown as PrismaService,
    systemConfig as unknown as SystemConfigService,
    wallet as unknown as PartnerWalletService,
    { get: () => SECRET } as unknown as ConfigService,
    events as unknown as EventEmitter2,
  );
  return { service, prisma, wallet, events };
}

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpException) return err.getStatus();
    throw err;
  }
  return 200;
}

describe('worker handles', () => {
  it('round-trips for the app that received it, and only that app', () => {
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    expect(handle).toMatch(/^wk_/);
    expect(handle).not.toContain(worker.id.replace(/-/g, ''));
    expect(decodeWorkerHandle(keys, appA.id, handle)).toBe(worker.id);
    expect(decodeWorkerHandle(keys, appB.id, handle)).toBeNull();
  });

  it('is stable per app and different between apps', () => {
    expect(encodeWorkerHandle(keys, appA.id, worker.id)).toBe(
      encodeWorkerHandle(keys, appA.id, worker.id),
    );
    expect(encodeWorkerHandle(keys, appA.id, worker.id)).not.toBe(
      encodeWorkerHandle(keys, appB.id, worker.id),
    );
  });

  it('refuses a forged or altered id', () => {
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    const flipped = handle.slice(0, -2) + (handle.endsWith('A') ? 'BB' : 'AA');
    expect(decodeWorkerHandle(keys, appA.id, flipped)).toBeNull();
    expect(decodeWorkerHandle(keys, appA.id, worker.id)).toBeNull();
    expect(decodeWorkerHandle(keys, appA.id, 'wk_short')).toBeNull();
  });
});

describe('PartnerWorkersService.list', () => {
  it('lists anonymous cards: first name, initial, no phone, email or profile id', async () => {
    const { service } = setup();
    const result = await service.list(appA, {
      category: 'plomberie',
      country: 'cg',
    });
    expect(result.total).toBe(1);
    expect(result.workers[0]).toEqual({
      id: encodeWorkerHandle(keys, appA.id, worker.id),
      first_name: 'Awa',
      last_initial: 'K.',
      city: 'Brazzaville',
      country: 'CG',
      verified: true,
      rating: { average: 4.7, count: 3 },
      already_revealed: false,
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain(worker.phone);
    expect(text).not.toContain(worker.email);
    expect(text).not.toContain(worker.id);
    expect(text).not.toContain('Kouka');
  });

  it('filters on the trade (main or listed) and the country, contactable workers only', async () => {
    const { service, prisma } = setup();
    await service.list(appA, {
      category: 'plomberie',
      country: 'cg',
      city: 'brazzaville',
    });
    const where = prisma.profile.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      profile_type: 'WORKER',
      status: 'ACTIVE',
      deleted_at: null,
      country_code: 'CG',
      city: { equals: 'brazzaville', mode: 'insensitive' },
      OR: [
        { category_id: 'cat-1' },
        { categories: { some: { category_id: 'cat-1' } } },
      ],
    });
  });

  it('refuses an unknown category', async () => {
    const { service } = setup();
    expect(
      await statusOf(service.list(appA, { category: 'nope', country: 'CG' })),
    ).toBe(400);
  });

  it('gives a sandbox app fictitious workers only', async () => {
    const { service, prisma } = setup();
    const result = await service.list(sandboxApp, {
      category: 'anything',
      country: 'CG',
    });
    expect(result.workers.map((w) => w.first_name)).toEqual(['Awa', 'Jean']);
    expect(prisma.profile.findMany).not.toHaveBeenCalled();
  });
});

describe('PartnerWorkersService.contact', () => {
  it('charges and notifies the worker on the first reveal only', async () => {
    const { service, wallet, events } = setup();
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);

    const first = await service.contact(appA, handle);
    expect(first).toMatchObject({
      first_name: 'Awa',
      last_name: 'Kouka',
      phone: '+242061234567',
      email: 'awa@example.test',
      already_revealed: false,
    });
    expect(wallet.chargeIn).toHaveBeenCalledWith(
      expect.anything(),
      appA,
      PartnerService.WORKER_CONTACT,
      `contact:${appA.id}:${worker.id}`,
      { type: 'worker_contact', id: worker.id },
    );
    expect(events.emit).toHaveBeenCalledWith(
      'profile.notification.create',
      expect.objectContaining({
        recipientId: worker.id,
        input: { type: 'PARTNER_CONTACT_SHARED', appName: 'ZuaFood' },
      }),
    );

    const again = await service.contact(appA, handle);
    expect(again.already_revealed).toBe(true);
    expect(wallet.chargeIn).toHaveBeenCalledTimes(1);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("is 404 for another app's id", async () => {
    const { service, wallet } = setup();
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    expect(await statusOf(service.contact(appB, handle))).toBe(404);
    expect(wallet.chargeIn).not.toHaveBeenCalled();
  });

  it('is 404 when the worker can no longer be contacted', async () => {
    const { service, prisma } = setup();
    prisma.profile.findFirst.mockResolvedValue(null);
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    expect(await statusOf(service.contact(appA, handle))).toBe(404);
  });

  it('answers 402 with no reveal and no notice when the balance is short', async () => {
    const { service, wallet, events, prisma } = setup();
    wallet.chargeIn.mockRejectedValue(
      new InsufficientBalanceError(PartnerService.WORKER_CONTACT, 1000),
    );
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    expect(await statusOf(service.contact(appA, handle))).toBe(402);
    expect(events.emit).not.toHaveBeenCalled();
    expect(
      prisma.partnerContactReveal.findMany({
        where: { app_id: appA.id },
      }),
    ).toEqual([]);
  });

  it('gives a sandbox app the sandbox numbers, free', async () => {
    const { service, wallet } = setup();
    const { workers } = await service.list(sandboxApp, {
      category: 'x',
      country: 'CG',
    });
    const contact = await service.contact(sandboxApp, workers[0].id);
    expect(contact.phone).toBe('+242061111111');
    expect(wallet.chargeIn).not.toHaveBeenCalled();
  });
});

describe('PartnerWorkersService.detail', () => {
  const full = {
    ...worker,
    avatar_url: 'https://cdn.example/awa.jpg',
    description: '  Aide ménagère, 6 ans d’expérience.  ',
    reliability_score: 92,
    category: { slug: 'aide-a-domicile', name: 'Aide à domicile' },
    categories: [
      { category: { slug: 'aide-a-domicile', name: 'Aide à domicile' } },
      { category: { slug: 'cuisine', name: 'Cuisine' } },
    ],
    portfolio_items: [
      {
        id: 'item-uuid',
        description: 'Grand ménage',
        created_at: new Date('2026-11-01T00:00:00Z'),
        images: [{ id: 'img-uuid', image_url: 'https://cdn.example/p1.jpg' }],
      },
    ],
  };

  it('returns the profile and portfolio, never a contact or a global id', async () => {
    const { service, prisma } = setup();
    prisma.profile.findFirst.mockResolvedValue(full);
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);

    const detail = await service.detail(appA, handle);
    expect(detail).toMatchObject({
      id: handle,
      first_name: 'Awa',
      last_initial: 'K.',
      photo_url: 'https://cdn.example/awa.jpg',
      description: 'Aide ménagère, 6 ans d’expérience.',
      trades: [
        { slug: 'aide-a-domicile', name: 'Aide à domicile' },
        { slug: 'cuisine', name: 'Cuisine' },
      ],
      completed_missions: 5,
      reliability_score: 92,
      portfolio: [
        {
          description: 'Grand ménage',
          created_at: '2026-11-01T00:00:00.000Z',
          images: [{ url: 'https://cdn.example/p1.jpg' }],
        },
      ],
      already_revealed: false,
    });
    const text = JSON.stringify(detail);
    for (const secret of [
      worker.phone,
      worker.email,
      worker.id,
      'Kouka',
      'item-uuid',
      'img-uuid',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("is 404 for another app's id or a worker who cannot be reached", async () => {
    const { service, prisma } = setup();
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    expect(await statusOf(service.detail(appB, handle))).toBe(404);
    prisma.profile.findFirst.mockResolvedValue(null);
    expect(await statusOf(service.detail(appA, handle))).toBe(404);
  });

  it('says when the app already holds the contact', async () => {
    const { service, prisma } = setup();
    const handle = encodeWorkerHandle(keys, appA.id, worker.id);
    await service.contact(appA, handle);
    prisma.profile.findFirst.mockResolvedValue(full);
    expect((await service.detail(appA, handle)).already_revealed).toBe(true);
  });

  it('gives a sandbox app a fictitious profile', async () => {
    const { service, prisma } = setup();
    const { workers } = await service.list(sandboxApp, {
      category: 'x',
      country: 'CG',
    });
    const detail = await service.detail(sandboxApp, workers[0].id);
    expect(detail.first_name).toBe('Awa');
    expect(detail.portfolio).toHaveLength(1);
    expect(prisma.profile.findFirst).not.toHaveBeenCalled();
  });
});
