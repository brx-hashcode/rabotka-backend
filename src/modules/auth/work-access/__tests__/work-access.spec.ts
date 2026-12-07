import { ForbiddenException } from '@nestjs/common';
import { VerificationStatus } from '@prisma/client';
import { WorkAllowedGuard } from '../../guards/work-allowed.guard';
import {
  assertCanWork,
  canWork,
  firstAcross,
  verifiedBeforeOthers,
  verifiedFirst,
  workerVerificationWhere,
} from '../work-access';

/**
 * Phase 3: unverified profiles can work while `profiles.unverified_can_work`
 * is on. The « vérifié » badge ranks them, a business still needs its
 * organisation approved.
 */
describe('work access', () => {
  const settings = (on: boolean) => ({
    unverifiedCanWork: jest.fn().mockResolvedValue(on),
  });
  const { VERIFIED, PENDING, REJECTED, NOT_SUBMITTED } = VerificationStatus;

  describe('canWork', () => {
    it.each([PENDING, REJECTED, NOT_SUBMITTED])(
      'lets a %s person work while the switch is on',
      async (verification_status) => {
        expect(await canWork(settings(true), { verification_status })).toBe(
          true,
        );
      },
    );

    it.each([PENDING, REJECTED, NOT_SUBMITTED])(
      'stops a %s person once the switch is off',
      async (verification_status) => {
        expect(await canWork(settings(false), { verification_status })).toBe(
          false,
        );
      },
    );

    it('always lets a verified profile work, without reading the switch', async () => {
      const off = settings(false);
      expect(await canWork(off, { verification_status: VERIFIED })).toBe(true);
      expect(off.unverifiedCanWork).not.toHaveBeenCalled();
    });

    it('never lets an unapproved business work', async () => {
      expect(
        await canWork(settings(true), {
          verification_status: PENDING,
          is_business: true,
        }),
      ).toBe(false);
      expect(
        await canWork(settings(true), {
          verification_status: VERIFIED,
          is_business: true,
        }),
      ).toBe(true);
    });
  });

  it('assertCanWork answers with the KYC 403 the apps already handle', async () => {
    await expect(
      assertCanWork(settings(false), { verification_status: PENDING }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      assertCanWork(settings(true), { verification_status: PENDING }),
    ).resolves.toBeUndefined();
  });

  it('workerVerificationWhere pins VERIFIED only once the switch is off', async () => {
    expect(await workerVerificationWhere(settings(true))).toEqual({});
    expect(await workerVerificationWhere(settings(false))).toEqual({
      verification_status: VERIFIED,
    });
  });

  describe('verified first', () => {
    it('splits an open query in two, verified first', () => {
      expect(verifiedFirst({ status: 'ACTIVE' })).toEqual([
        { status: 'ACTIVE', verification_status: VERIFIED },
        { status: 'ACTIVE', verification_status: { not: VERIFIED } },
      ]);
    });

    it('keeps a query that already pins the verification whole', () => {
      const where = { verification_status: VERIFIED };
      expect(verifiedFirst(where)).toEqual([where]);
    });

    it('orders rows verified first, each group in its own order', () => {
      const rows = [
        { id: 'a', verification_status: PENDING },
        { id: 'b', verification_status: VERIFIED },
        { id: 'c', verification_status: REJECTED },
        { id: 'd', verification_status: VERIFIED },
      ];
      expect(verifiedBeforeOthers(rows).map((r) => r.id)).toEqual([
        'b',
        'd',
        'a',
        'c',
      ]);
    });

    it('firstAcross fills from the first tier, then the next', async () => {
      const rows = jest.fn((tier: string, take: number) =>
        Promise.resolve(
          (tier === 'verified' ? ['v1', 'v2'] : ['u1', 'u2'])
            .slice(0, take)
            .map((id) => ({ id })),
        ),
      );

      const out = await firstAcross(['verified', 'others'], 3, rows);

      expect(out.map((r) => r.id)).toEqual(['v1', 'v2', 'u1']);
      expect(rows).toHaveBeenNthCalledWith(2, 'others', 1);
    });

    it('firstAcross stops once the first tier fills the page', async () => {
      const rows = jest.fn(() => Promise.resolve([{ id: 'v1' }]));
      await firstAcross(['verified', 'others'], 1, rows);
      expect(rows).toHaveBeenCalledTimes(1);
    });
  });

  describe('WorkAllowedGuard', () => {
    const guardFor = (
      profile: {
        verification_status: VerificationStatus;
        is_business: boolean;
      } | null,
      on = true,
    ) => {
      const prisma = {
        profile: { findUnique: jest.fn().mockResolvedValue(profile) },
      };
      return new WorkAllowedGuard(prisma as never, settings(on) as never);
    };
    const ctx = (profileId?: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ user: profileId ? { profileId } : undefined }),
        }),
      }) as never;

    it('lets an unverified worker through while the switch is on', async () => {
      await expect(
        guardFor({
          verification_status: PENDING,
          is_business: false,
        }).canActivate(ctx('p1')),
      ).resolves.toBe(true);
    });

    it('refuses an unverified worker once the switch is off', async () => {
      await expect(
        guardFor(
          { verification_status: PENDING, is_business: false },
          false,
        ).canActivate(ctx('p1')),
      ).rejects.toThrow(ForbiddenException);
    });

    it('refuses an unapproved business whatever the switch says', async () => {
      await expect(
        guardFor({
          verification_status: PENDING,
          is_business: true,
        }).canActivate(ctx('p1')),
      ).rejects.toThrow(ForbiddenException);
    });

    it('refuses an anonymous request and an unknown profile', async () => {
      await expect(guardFor(null).canActivate(ctx())).rejects.toThrow(
        ForbiddenException,
      );
      await expect(guardFor(null).canActivate(ctx('gone'))).rejects.toThrow(
        'Profil introuvable',
      );
    });
  });
});
