import {
  GEO_MATCH_SCORE,
  haversineKm,
  placeProximityScore,
  proximityScore,
} from '../../../common/services/geocoding/geo.utils';
import { reliabilityMark } from './applicant-assessment';
import type { BasicCv, BasicCvPart } from './basic-cv-score';
import { RULES_DEFAULTS, type RulesSettings } from './rules-settings';

export { RULES_DEFAULTS, type RulesSettings };

/**
 * The « Score Rabotka » of a Rabotka applicant: how well they fit the offer,
 * worked out from what Rabotka knows for certain — their trades, where they
 * live, the missions they completed here, their reliability and ratings. No
 * model reads anything: the same facts always give the same score, and every
 * mark can be explained in one line. The AI analysis, when there is one, only
 * adds a summary next to it.
 *
 * A criterion Rabotka knows nothing about is left out (null), never counted
 * as zero: an unknown city is not a distance, and a newcomer has no history
 * rather than a bad one.
 */

export type RulesOffer = {
  categoryId: string | null;
  isRemote: boolean;
  countryCode: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
};

export type RulesApplicant = {
  categoryIds: string[];
  countryCode: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  reliabilityScore: number | null;
  ratingAvg: number | null;
  ratingCount: number;
  /** The trade of each mission they completed on Rabotka (null: none set). */
  completedMissions: (string | null)[];
  /** Their answers' points out of 100; null when no question is scored. */
  answersScore?: number | null;
  /** Their « Test pratique », out of 100; null until one is handed in. */
  testScore?: number | null;
};

export type RulesPlace = 'SAME_CITY' | 'SAME_COUNTRY' | 'OTHER_COUNTRY';

export type RulesPart =
  | {
      key: 'trade';
      mark: number | null;
      weight: number;
      /** Null: the offer names no trade. */
      matched: boolean | null;
    }
  | {
      key: 'experience';
      mark: number | null;
      weight: number;
      /** Completed missions in the offer's trade, and in other trades. */
      direct: number;
      related: number;
    }
  | {
      key: 'location';
      mark: number | null;
      weight: number;
      remote: boolean;
      /** Straight-line distance when both sides are geocoded. */
      km: number | null;
      /** The declared places, when there are no coordinates. */
      place: RulesPlace | null;
    }
  | {
      key: 'answers';
      mark: number | null;
      weight: number;
    }
  | {
      /** The candidate's « Test pratique », out of 100. */
      key: 'test';
      mark: number | null;
      weight: number;
    }
  | {
      key: 'reliability';
      mark: number | null;
      weight: number;
      reliability: number | null;
      rating: number | null;
      ratings: number;
    };

export type RulesScore = {
  /** 0–100; null when Rabotka knows nothing to score on. */
  score: number | null;
  parts: RulesPart[];
};

const clamp = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

/** Work in another trade counts half: years in a shop are not years of accounting. */
const RELATED_SHARE = 0.5;

function tradePart(
  offer: RulesOffer,
  a: RulesApplicant,
  weight: number,
): RulesPart {
  if (!offer.categoryId)
    return { key: 'trade', mark: null, weight, matched: null };
  const matched = a.categoryIds.includes(offer.categoryId);
  return { key: 'trade', mark: matched ? 100 : 0, weight, matched };
}

function experiencePart(
  offer: RulesOffer,
  a: RulesApplicant,
  weight: number,
  saturation: number,
): RulesPart {
  // An offer with no trade: every mission is work in the trade.
  const direct = offer.categoryId
    ? a.completedMissions.filter((c) => c === offer.categoryId).length
    : a.completedMissions.length;
  const related = a.completedMissions.length - direct;
  if (direct + related === 0) {
    return { key: 'experience', mark: null, weight, direct, related };
  }
  const effective = direct + related * RELATED_SHARE;
  const mark = clamp(
    (1 - Math.exp(-effective / Math.max(0.5, saturation))) * 100,
  );
  return { key: 'experience', mark, weight, direct, related };
}

const geocoded = (lat: number | null, lng: number | null) =>
  typeof lat === 'number' &&
  typeof lng === 'number' &&
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  !(lat === 0 && lng === 0);

function locationPart(
  offer: RulesOffer,
  a: RulesApplicant,
  weight: number,
  halfLifeKm: number,
): RulesPart {
  const base = { key: 'location' as const, weight };
  if (offer.isRemote) {
    return { ...base, mark: null, remote: true, km: null, place: null };
  }
  if (
    geocoded(offer.latitude, offer.longitude) &&
    geocoded(a.latitude, a.longitude)
  ) {
    const km = haversineKm(
      { lat: offer.latitude!, lng: offer.longitude! },
      { lat: a.latitude!, lng: a.longitude! },
    );
    return {
      ...base,
      mark: clamp(proximityScore(km, Math.max(1, halfLifeKm)) * 100),
      remote: false,
      km: Math.round(km * 10) / 10,
      place: null,
    };
  }
  const coarse = placeProximityScore(
    { countryCode: offer.countryCode, city: offer.city },
    { countryCode: a.countryCode, city: a.city },
  );
  // No country on one side: not a distance.
  if (coarse === GEO_MATCH_SCORE.UNKNOWN) {
    return { ...base, mark: null, remote: false, km: null, place: null };
  }
  const place: RulesPlace =
    coarse === GEO_MATCH_SCORE.SAME_CITY
      ? 'SAME_CITY'
      : coarse === GEO_MATCH_SCORE.SAME_COUNTRY
        ? 'SAME_COUNTRY'
        : 'OTHER_COUNTRY';
  return { ...base, mark: clamp(coarse * 100), remote: false, km: null, place };
}

function reliabilityPart(a: RulesApplicant, weight: number): RulesPart {
  const rating =
    a.ratingCount > 0 && a.ratingAvg !== null
      ? Math.round(a.ratingAvg * 10) / 10
      : null;
  // A profile starts at 100: until it has completed or been rated on
  // anything, that number says nothing yet.
  const known = a.ratingCount > 0 || a.completedMissions.length > 0;
  return {
    key: 'reliability',
    mark: known ? reliabilityMark(a) : null,
    weight,
    reliability: known ? a.reliabilityScore : null,
    rating,
    ratings: a.ratingCount,
  };
}

export function rulesScore(
  offer: RulesOffer,
  applicant: RulesApplicant,
  settings: RulesSettings = RULES_DEFAULTS,
): RulesScore {
  const w = settings.weights;
  const parts: RulesPart[] = [
    tradePart(offer, applicant, w.trade),
    experiencePart(offer, applicant, w.experience, settings.missionsSaturation),
    locationPart(offer, applicant, w.location, settings.halfLifeKm),
    reliabilityPart(applicant, w.reliability),
    {
      key: 'answers',
      mark:
        typeof applicant.answersScore === 'number'
          ? clamp(applicant.answersScore)
          : null,
      weight: w.answers,
    },
    {
      key: 'test',
      mark:
        typeof applicant.testScore === 'number'
          ? clamp(applicant.testScore)
          : null,
      weight: w.test,
    },
  ];
  return weighted(parts);
}

/** The known marks' weighted mean; a criterion with no mark is left out. */
function weighted<P extends { mark: number | null; weight: number }>(
  parts: P[],
): { score: number | null; parts: P[] } {
  let sum = 0;
  let weights = 0;
  for (const p of parts) {
    if (p.mark === null || p.weight <= 0) continue;
    sum += p.mark * p.weight;
    weights += p.weight;
  }
  return { score: weights === 0 ? null : Math.round(sum / weights), parts };
}

/**
 * The Score Rabotka of a careers-page candidate: Rabotka has no profile for
 * them, so only what they gave counts — their answers' points, their « Test
 * pratique » (ATS plan, item 0 point 4 and item 11) and what their CV says
 * about the offer, found without a model (basic-cv-score.ts). Null when none
 * is scored.
 */
export function outsideRulesScore(
  applicant: {
    answersScore: number | null;
    testScore: number | null;
    cv?: BasicCv | null;
  },
  settings: RulesSettings = RULES_DEFAULTS,
): {
  score: number | null;
  parts: { key: string; mark: number | null; weight: number }[];
} {
  const mark = (n: number | null) => (typeof n === 'number' ? clamp(n) : null);
  const w = settings.weights;
  const cvWeight: Record<BasicCvPart['key'], number> = {
    trade: w.trade,
    skills: w.skills,
    keywords: w.skills,
    experience: w.experience,
    location: w.location,
  };
  return weighted([
    ...(applicant.cv?.parts ?? []).map((p) => ({
      key: p.key,
      mark: mark(p.mark),
      weight: cvWeight[p.key] ?? 0,
    })),
    { key: 'answers', mark: mark(applicant.answersScore), weight: w.answers },
    { key: 'test', mark: mark(applicant.testScore), weight: w.test },
  ]);
}
