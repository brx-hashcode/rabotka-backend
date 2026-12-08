import { Injectable } from '@nestjs/common';
import { JobOfferStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import type { PayBenchmarkQueryDto } from './dto/pay-benchmark.dto';
import {
  BENCHMARK_MONTHS,
  BENCHMARK_SAMPLE,
  benchmarkable,
  benchmarkRange,
  comparableFlows,
  type BenchmarkRange,
} from './pay-benchmark';

export type PayBenchmark = BenchmarkRange & {
  /** CITY: the offers of that city; COUNTRY: too few there, the whole country's. */
  scope: 'CITY' | 'COUNTRY';
  currency: string;
  paymentFlow: PayBenchmarkQueryDto['paymentFlow'];
};

/**
 * What offers published on Rabotka pay for the same métier, type, period and
 * currency over the last 12 months: the city's when enough, else the
 * country's. Never the asking business's own offers, never below the
 * anonymity thresholds (SystemConfig), never a mission.
 */
@Injectable()
export class PayBenchmarkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: SystemConfigService,
  ) {}

  async forOffer(
    profileId: string,
    q: PayBenchmarkQueryDto,
    now = new Date(),
  ): Promise<PayBenchmark | null> {
    if (!benchmarkable(q.employmentType)) return null;
    const min = await this.config.getPayBenchmarkThresholds();
    const since = new Date(now);
    since.setMonth(since.getMonth() - BENCHMARK_MONTHS);
    const base: Prisma.JobOfferWhereInput = {
      employer_id: { not: profileId },
      deleted_at: null,
      // A cancelled offer may never have been meant.
      status: { not: JobOfferStatus.CANCELLED },
      created_at: { gte: since },
      category_id: q.category,
      employment_type: q.employmentType,
      currency: q.currency.toUpperCase(),
      payment_flow: { in: comparableFlows(q.paymentFlow) },
      amount: { gt: 0 },
      country_code: q.country.toUpperCase(),
    };
    const levels: {
      scope: PayBenchmark['scope'];
      where: Prisma.JobOfferWhereInput;
    }[] = [
      ...(q.city?.trim()
        ? [
            {
              scope: 'CITY' as const,
              where: {
                ...base,
                city: { equals: q.city.trim(), mode: 'insensitive' as const },
              },
            },
          ]
        : []),
      { scope: 'COUNTRY', where: base },
    ];
    for (const level of levels) {
      const rows = await this.prisma.jobOffer.findMany({
        where: level.where,
        select: { amount: true, payment_flow: true, employer_id: true },
        orderBy: { created_at: 'desc' },
        take: BENCHMARK_SAMPLE,
      });
      const range = benchmarkRange(
        rows.flatMap((r) =>
          r.amount !== null && r.payment_flow
            ? [
                {
                  amount: Number(r.amount),
                  payment_flow: r.payment_flow,
                  employer_id: r.employer_id,
                },
              ]
            : [],
        ),
        q.paymentFlow,
        min,
      );
      if (range) {
        return {
          ...range,
          scope: level.scope,
          currency: q.currency.toUpperCase(),
          paymentFlow: q.paymentFlow,
        };
      }
    }
    return null;
  }
}
