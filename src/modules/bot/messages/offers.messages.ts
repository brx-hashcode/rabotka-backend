import { formatOfferMoney } from '../../../common/services/fx/offer-currency';
import { APP_TIMEZONE } from '../utils/parse-date-time';

export type OfferListItem = {
  id: string;
  reference?: string;
  title: string;
  description: string;
  scheduled_at: Date;
  amount: number | null;
  /** ISO currency of `amount` (the offer's own); XAF when absent. */
  currency?: string;
  payment_flow: string | null;
  address: string;
  note: string | null;
  quantity?: number;
  acceptedCount?: number;
  status: string;
  employerScore?: number | null;
};

export function formatPaymentFlow(flow: string | null): string {
  if (!flow) return '';
  const map: Record<string, string> = {
    HOURLY: 'par heure',
    DAILY: 'par jour',
    MONTHLY: 'par mois',
    YEARLY: 'par an',
    // Reads as "15 000 FCFA la tâche".
    TASK: 'la tâche',
  };
  return map[flow] ?? flow;
}

export function formatAmount(
  amount: number | null,
  flow: string | null,
  currency = 'XAF',
): string {
  if (amount == null || amount === 0) return 'A négocier';
  const flowLabel = formatPaymentFlow(flow);
  const flowSuffix = flowLabel ? ` ${flowLabel}` : '';
  return `${formatOfferMoney(amount, currency)}${flowSuffix}`;
}

function formatDate(d: Date | string): string {
  return new Date(d).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: APP_TIMEZONE,
  });
}

function employerScoreStars(score: number): string {
  if (score >= 90) return '⭐⭐⭐';
  if (score >= 75) return '⭐⭐';
  if (score >= 60) return '⭐';
  return '⚠️';
}

function formatEmployerScore(score: number | null | undefined): string {
  if (score == null) return '';
  return `*Fiabilité employeur*: ${employerScoreStars(score)} (${score}/100)`;
}

export function jobOfferToOfferListItem(offer: {
  id: string;
  reference?: string;
  title: string;
  description: string;
  scheduled_at: Date;
  amount: number | null;
  currency?: string;
  payment_flow: string | null;
  address: string;
  note: string | null;
  quantity: number;
  acceptedCount?: number;
  status: string;
  employer?: { reliability_score?: number | null } | null;
}): OfferListItem {
  return {
    id: offer.id,
    reference: offer.reference,
    title: offer.title,
    description: offer.description,
    scheduled_at: offer.scheduled_at,
    amount: offer.amount,
    currency: offer.currency,
    payment_flow: offer.payment_flow,
    address: offer.address,
    note: offer.note,
    quantity: offer.quantity,
    acceptedCount: offer.acceptedCount ?? 0,
    status: offer.status,
    employerScore: offer.employer?.reliability_score ?? null,
  };
}
