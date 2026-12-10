import { BadRequestException } from '@nestjs/common';
import {
  hiddenWhilePending,
  offerApproval,
  publishStatus,
} from '../offer-approval';

const db = (
  business: { offers_need_approval: boolean } | null,
  members: Record<string, { role: string; status?: string }>,
) =>
  ({
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue(business && { id: 'b1', ...business }),
    },
    businessMember: {
      findFirst: jest.fn(
        ({ where }: { where: { id: string; status?: string } }) => {
          const m = members[where.id];
          if (!m || (where.status && (m.status ?? 'ACTIVE') !== where.status)) {
            return Promise.resolve(null);
          }
          return Promise.resolve({ id: where.id, role: m.role });
        },
      ),
    },
  }) as never;

describe('offerApproval', () => {
  const team = {
    'm-rec': { role: 'RECRUITER' },
    'm-adm': { role: 'ADMIN' },
    'm-gone': { role: 'REVIEWER', status: 'REMOVED' },
  };

  it('makes a Recruteur wait when the organisation asks for approval', async () => {
    await expect(
      offerApproval(db({ offers_need_approval: true }, team), 'p1', {
        memberId: 'm-rec',
      }),
    ).resolves.toEqual({ pending: true, createdBy: 'm-rec', managerId: null });
  });

  it('puts the holder, Administrateurs and everyone online when it does not', async () => {
    const asks = db({ offers_need_approval: true }, team);
    expect(await offerApproval(asks, 'p1', undefined)).toMatchObject({
      pending: false,
    });
    expect(
      await offerApproval(asks, 'p1', { memberId: 'm-adm' }),
    ).toMatchObject({ pending: false, createdBy: 'm-adm' });
    expect(
      await offerApproval(db({ offers_need_approval: false }, team), 'p1', {
        memberId: 'm-rec',
      }),
    ).toMatchObject({ pending: false, createdBy: 'm-rec' });
    // A worker's own offer: no organisation.
    expect(
      await offerApproval(db(null, team), 'p1', { memberId: 'm-rec' }),
    ).toEqual({ pending: false, createdBy: null, managerId: null });
  });

  it('takes an active member as manager, never someone removed', async () => {
    const d = db({ offers_need_approval: false }, team);
    expect(await offerApproval(d, 'p1', undefined, 'm-adm')).toMatchObject({
      managerId: 'm-adm',
    });
    await expect(offerApproval(d, 'p1', undefined, 'm-gone')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('waits, or goes online as its seats say', () => {
    expect(publishStatus(true, 2)).toBe('PENDING_APPROVAL');
    expect(publishStatus(false)).toBe('ACTIVE');
    expect(publishStatus(false, 1)).toBe('PARTIALLY_FILLED');
  });

  it('shows an offer waiting for approval to its employer only', () => {
    expect(hiddenWhilePending('p1')).toEqual({
      OR: [{ status: { not: 'PENDING_APPROVAL' } }, { employer_id: 'p1' }],
    });
    expect(hiddenWhilePending(null)).toEqual({
      OR: [{ status: { not: 'PENDING_APPROVAL' } }],
    });
  });
});
