import { NotFoundException } from '@nestjs/common';
import { ReferrersService } from '../referrers.service';

const CREATED = new Date('2026-12-08T09:00:00Z');
const row = (o: Partial<{ name: string; archived_at: Date | null }> = {}) => ({
  id: 'r1',
  name: 'Awa',
  code: 'abcd2345',
  created_at: CREATED,
  archived_at: null,
  ...o,
});

function setup(found: unknown = { id: 'r1' }) {
  const prisma = {
    profile: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ is_business: true, business: { id: 'b1' } }),
    },
    businessReferrer: {
      findFirst: jest.fn().mockResolvedValue(found),
      update: jest.fn(),
    },
    externalApplication: {
      groupBy: jest.fn().mockResolvedValue([
        { referrer_id: 'r1', status: 'PENDING', _count: { _all: 2 } },
        { referrer_id: 'r1', status: 'RETAINED', _count: { _all: 1 } },
      ]),
    },
  };
  return { prisma, service: new ReferrersService(prisma as never) };
}

describe('ReferrersService', () => {
  it('returns the referrer as renamed, with what their links brought', async () => {
    const { prisma, service } = setup();
    prisma.businessReferrer.update.mockResolvedValue(row({ name: 'Awa N.' }));
    await expect(service.rename('p1', 'r1', 'Awa N.')).resolves.toEqual({
      id: 'r1',
      name: 'Awa N.',
      source: 'ref-abcd2345',
      candidates: 3,
      hired: 1,
      createdAt: CREATED.toISOString(),
      removedAt: null,
    });
  });

  it('returns the referrer as removed', async () => {
    const { prisma, service } = setup();
    const at = new Date('2026-12-08T10:00:00Z');
    prisma.businessReferrer.update.mockResolvedValue(row({ archived_at: at }));
    const removed = await service.remove('p1', 'r1');
    expect(removed.removedAt).toBe(at.toISOString());
    expect(prisma.businessReferrer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: { archived_at: expect.any(Date) },
      }),
    );
  });

  it('only touches a referrer still on this business’s list', async () => {
    const { prisma, service } = setup(null);
    await expect(service.remove('p1', 'r9')).rejects.toThrow(NotFoundException);
    expect(prisma.businessReferrer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r9', business_id: 'b1', archived_at: null },
      }),
    );
    expect(prisma.businessReferrer.update).not.toHaveBeenCalled();
  });
});
