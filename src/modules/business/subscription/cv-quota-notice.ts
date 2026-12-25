/** Share of its CVs to analyse from which a business is told few are left. */
const LOW_SHARE = 0.8;

/** What a business was told: nothing, few left (80 %), none left. */
export type CvNoticeLevel = 0 | 80 | 100;

/**
 * Where a business stands on the CVs of its period. `used` counts the plan's
 * and the packs' alike; `left` is what it can still have analysed.
 */
export function cvQuotaLevel(used: number, left: number): CvNoticeLevel {
  if (used <= 0) return 0;
  if (left <= 0) return 100;
  return used / (used + left) >= LOW_SHARE ? 80 : 0;
}

/**
 * What to do with the level found now: tell the business, only record it, or
 * nothing. Told once per level: a CV given back and used again says nothing
 * twice. It starts over when the counters do, and with a new pack — but a pack
 * just bought that still leaves few CVs is not answered by « bientôt épuisées ».
 */
export function cvNoticeStep(
  level: CvNoticeLevel,
  told: { level: number; at: Date | null },
  /** When the counters last started again. */
  countersFrom: Date,
  /** When CVs were last added to the credits (a pack, or an admin's). */
  lastCredit: Date | null,
): 'tell' | 'record' | null {
  const before = told.at !== null && told.at < countersFrom;
  const topped =
    told.at !== null && lastCredit !== null && lastCredit > told.at;
  let base = before ? 0 : told.level;
  // The pack is used up too: that is news again.
  if (topped) base = level === 100 ? 0 : Math.min(base, level);
  if (level > base) return 'tell';
  return base !== told.level ? 'record' : null;
}
