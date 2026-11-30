import { ExchangeRateService } from '../exchange-rate.service';
import { DEFAULT_FX_RULES } from './fake-fx';

const NOW = new Date('2026-11-07T12:00:00Z');

function setup(rows: { currency: string; per_xaf: number; as_of: Date }[]) {
  const prisma = {
    exchangeRate: {
      findMany: jest.fn(({ where }: { where: { as_of: { gte: Date } } }) =>
        Promise.resolve(rows.filter((r) => r.as_of >= where.as_of.gte)),
      ),
    },
    $executeRaw: jest.fn(() => Promise.resolve(2)),
  };
  const systemConfig = {
    getFxRules: jest.fn().mockResolvedValue(DEFAULT_FX_RULES),
  };
  return {
    service: new ExchangeRateService(prisma as never, systemConfig as never),
    prisma,
  };
}

describe('ExchangeRateService', () => {
  it('prices the CFA francs at 1 without any stored rate', async () => {
    const { service } = setup([]);
    await expect(service.quote(1000, 'XOF', 0, NOW)).resolves.toMatchObject({
      amount: 1000,
      perXaf: 1,
    });
  });

  it('converts with a fresh rate', async () => {
    const { service } = setup([
      { currency: 'USD', per_xaf: 0.001701, as_of: new Date('2026-11-07') },
    ]);
    await expect(service.quote(1000, 'USD', 2, NOW)).resolves.toMatchObject({
      currency: 'USD',
      // 1.701 → $2: cents above .50 round up to the next dollar.
      amount: 2,
    });
  });

  it('does not price with a rate older than the limit', async () => {
    const { service } = setup([
      { currency: 'USD', per_xaf: 0.0017, as_of: new Date('2026-11-01') },
    ]);
    await expect(service.quote(1000, 'USD', 2, NOW)).resolves.toBeNull();
  });

  it('stores a feed, leaving the CFA francs out', async () => {
    const { service, prisma } = setup([]);
    const result = await service.refresh(() =>
      Promise.resolve({
        rates: { XAF: 1, XOF: 1, USD: 0.0017, CDF: 3.97 },
        asOf: NOW,
        source: 'test',
      }),
    );
    expect(result).toEqual({ source: 'test', count: 2 });
    // One statement for the whole feed, the rates as text.
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [sql, source, asOf, currencies, rates] = prisma.$executeRaw.mock
      .calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('?')).toMatch(/ON CONFLICT \(currency\) DO UPDATE/);
    expect([source, asOf, currencies, rates]).toEqual([
      'test',
      NOW,
      ['USD', 'CDF'],
      ['0.0017', '3.97'],
    ]);
  });

  it('keeps the stored rates when no feed answers', async () => {
    const { service, prisma } = setup([]);
    await expect(service.refresh(() => Promise.resolve(null))).resolves.toBe(
      null,
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
