/**
 * A candidature nobody in the team wrote a note, gave an opinion or rated
 * on, as a Prisma filter (application or external application). Lets the
 * automatic refusal leave such candidates alone without reading anything
 * private outside this module.
 */
export const NO_TEAM_ASSESSMENT = {
  team_notes: { none: {} },
  team_opinions: { none: {} },
  team_ratings: { none: {} },
} as const;
