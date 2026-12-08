import { EmploymentType, PaymentFlow } from '@prisma/client';
import {
  benchmarkable,
  benchmarkRange,
  comparableFlows,
  inFlow,
  quantile,
  roundBenchmark,
} from '../pay-benchmark';
import { PayBenchmarkService } from '../pay-benchmark.service';

const MIN = { offers: 5, employers: 3 };
const offer = (
  amount: number,
  employer: string,
  flow = PaymentFlow.MONTHLY,
) => ({
  amount,
  payment_flow: flow,
  employer_id: employer,
});

describe('pay benchmark helpers', () => {
  it('counts contracts only, never a mission', () => {
    expect(benchmarkable(EmploymentType.CDI)).toBe(true);
    expect(benchmarkable(EmploymentType.STAGE)).toBe(true);
    expect(benchmarkable(EmploymentType.MISSION)).toBe(false);
  });

  it('compares a month with a year, nothing else across periods', () => {
    expect(comparableFlows(PaymentFlow.MONTHLY)).toEqual([
      PaymentFlow.MONTHLY,
      PaymentFlow.YEARLY,
    ]);
    expect(comparableFlows(PaymentFlow.DAILY)).toEqual([PaymentFlow.DAILY]);
    expect(inFlow(1_200_000, PaymentFlow.YEARLY, PaymentFlow.MONTHLY)).toBe(
      100_000,
    );
    expect(inFlow(100_000, PaymentFlow.MONTHLY, PaymentFlow.YEARLY)).toBe(
      1_200_000,
    );
    expect(inFlow(10_000, PaymentFlow.DAILY, PaymentFlow.MONTHLY)).toBeNull();
  });

  it('interpolates quartiles', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantile([10], 0.75)).toBe(10);
  });

  it('rounds to three significant digits, so no offer is quoted exactly', () => {
    expect(roundBenchmark(247_321)).toBe(247_000);
    expect(roundBenchmark(1_456_789)).toBe(1_460_000);
    expect(roundBenchmark(85.4)).toBe(85);
    expect(roundBenchmark(0)).toBe(0);
  });

  it('gives the range of enough offers from enough employers', () => {
    const rows = [
      offer(100_000, 'a'),
      offer(150_000, 'b'),
      offer(200_000, 'c'),
      offer(250_000, 'a'),
      offer(3_600_000, 'b', PaymentFlow.YEARLY), // 300 000 a month
    ];
    expect(benchmarkRange(rows, PaymentFlow.MONTHLY, MIN)).toEqual({
      low: 150_000,
      median: 200_000,
      high: 250_000,
      offers: 5,
    });
  });

  it('shows nothing below the thresholds: too few offers, or too few employers', () => {
    const four = [1, 2, 3, 4].map((i) => offer(i * 100_000, `e${i}`));
    expect(benchmarkRange(four, PaymentFlow.MONTHLY, MIN)).toBeNull();
    const twoEmployers = [1, 2, 3, 4, 5].map((i) =>
      offer(i * 100_000, i % 2 ? 'a' : 'b'),
    );
    expect(benchmarkRange(twoEmployers, PaymentFlow.MONTHLY, MIN)).toBeNull();
  });
});

function make(rowsPerCall: ReturnType<typeof offer>[][]) {
  const findMany = jest.fn();
  for (const rows of rowsPerCall) {
    findMany.mockResolvedValueOnce(
      rows.map((r) => ({ ...r, amount: { toString: () => String(r.amount) } })),
    );
  }
  findMany.mockResolvedValue([]);
  const prisma: any = { jobOffer: { findMany } };
  const config: any = {
    getPayBenchmarkThresholds: jest.fn().mockResolvedValue(MIN),
  };
  return { service: new PayBenchmarkService(prisma, config), findMany };
}

const enough = [1, 2, 3, 4, 5].map((i) =>
  offer(i * 100_000, ['a', 'b', 'c'][i % 3]),
);
const query = {
  category: 'cat-1',
  employmentType: EmploymentType.CDI,
  paymentFlow: PaymentFlow.MONTHLY,
  currency: 'xaf',
  country: 'cg',
  city: 'Pointe-Noire',
};

describe('PayBenchmarkService', () => {
  const now = new Date('2026-12-08T12:00:00Z');

  it('uses the city when it has enough offers, never the business’s own', async () => {
    const { service, findMany } = make([enough]);
    const got = await service.forOffer('me', query, now);
    expect(got).toMatchObject({
      scope: 'CITY',
      median: 300_000,
      offers: 5,
      currency: 'XAF',
    });
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      employer_id: { not: 'me' },
      deleted_at: null,
      category_id: 'cat-1',
      employment_type: 'CDI',
      currency: 'XAF',
      country_code: 'CG',
      payment_flow: { in: ['MONTHLY', 'YEARLY'] },
      created_at: { gte: new Date('2025-12-08T12:00:00Z') },
      city: { equals: 'Pointe-Noire', mode: 'insensitive' },
    });
  });

  it('falls back to the country when the city has too few', async () => {
    const { service, findMany } = make([enough.slice(0, 2), enough]);
    await expect(service.forOffer('me', query, now)).resolves.toMatchObject({
      scope: 'COUNTRY',
    });
    expect(findMany.mock.calls[1][0].where).not.toHaveProperty('city');
  });

  it('says nothing for a mission, or when even the country has too few', async () => {
    const mission = make([enough]);
    await expect(
      mission.service.forOffer(
        'me',
        { ...query, employmentType: EmploymentType.MISSION },
        now,
      ),
    ).resolves.toBeNull();
    expect(mission.findMany).not.toHaveBeenCalled();

    const few = make([[], enough.slice(0, 3)]);
    await expect(few.service.forOffer('me', query, now)).resolves.toBeNull();
  });
});
