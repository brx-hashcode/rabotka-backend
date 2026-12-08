import { EmploymentType, PaymentFlow } from '@prisma/client';

/**
 * « Repères de salaire » (ATS plan, item 2): what the offers published on
 * Rabotka pay for the same métier, type and period, while a business writes
 * its own. Pure: the service fetches the offers, this turns them into a range.
 */

/** Offers older than this say little about today's pay. */
export const BENCHMARK_MONTHS = 12;
/** The newest offers read per level: enough for quartiles, never a table scan. */
export const BENCHMARK_SAMPLE = 2000;
export const DEFAULT_MIN_OFFERS = 5;
export const DEFAULT_MIN_EMPLOYERS = 3;

/**
 * Contracts only: a mission's pay (a repair, a day's work) is another market,
 * so none is shown while writing one, and none is counted.
 */
export function benchmarkable(type: EmploymentType): boolean {
  return type !== EmploymentType.MISSION;
}

/**
 * The periods an offer's pay may be read in for `flow`: a monthly and a
 * yearly pay say the same thing (×12). An hour, a day or a task has no sound
 * conversion (how many days in a month?), so it is compared only with itself.
 */
export function comparableFlows(flow: PaymentFlow): PaymentFlow[] {
  return flow === PaymentFlow.MONTHLY || flow === PaymentFlow.YEARLY
    ? [PaymentFlow.MONTHLY, PaymentFlow.YEARLY]
    : [flow];
}

/** `amount` paid per `from`, as paid per `to` (only between comparable flows). */
export function inFlow(amount: number, from: PaymentFlow, to: PaymentFlow) {
  if (from === to) return amount;
  if (from === PaymentFlow.MONTHLY && to === PaymentFlow.YEARLY) {
    return amount * 12;
  }
  if (from === PaymentFlow.YEARLY && to === PaymentFlow.MONTHLY) {
    return amount / 12;
  }
  return null;
}

/** The `p` quantile (0 to 1) of sorted values, interpolated between neighbours. */
export function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * A figure as a benchmark is read: three significant digits, so it says
 * « about » and never points at one offer's exact amount (247 300 → 247 000).
 */
export function roundBenchmark(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 2);
  return Math.round(n / step) * step;
}

export type BenchmarkOffer = {
  amount: number;
  payment_flow: PaymentFlow;
  employer_id: string;
};

export type BenchmarkRange = {
  low: number;
  median: number;
  high: number;
  /** How many offers it comes from. */
  offers: number;
};

/**
 * The 25th, 50th and 75th percentiles of these offers' pay in `flow`, or null
 * when they are too few, or from too few employers, to stay anonymous.
 */
export function benchmarkRange(
  rows: BenchmarkOffer[],
  flow: PaymentFlow,
  min: { offers: number; employers: number },
): BenchmarkRange | null {
  const amounts: number[] = [];
  const employers = new Set<string>();
  for (const r of rows) {
    const a = inFlow(r.amount, r.payment_flow, flow);
    if (a === null || !(a > 0)) continue;
    amounts.push(a);
    employers.add(r.employer_id);
  }
  if (amounts.length < min.offers || employers.size < min.employers) {
    return null;
  }
  amounts.sort((a, b) => a - b);
  return {
    low: roundBenchmark(quantile(amounts, 0.25)),
    median: roundBenchmark(quantile(amounts, 0.5)),
    high: roundBenchmark(quantile(amounts, 0.75)),
    offers: amounts.length,
  };
}
