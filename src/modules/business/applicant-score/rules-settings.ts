/** The « Score Rabotka » settings, read from SystemConfig (rules-score.ts). */

export type RulesCriterion =
  | 'trade'
  | 'experience'
  | 'location'
  | 'reliability'
  | 'answers'
  | 'test'
  | 'skills';

export type RulesWeights = Record<RulesCriterion, number>;

export type RulesSettings = {
  weights: RulesWeights;
  /** Distance at which proximity halves, in km. */
  halfLifeKm: number;
  /** Missions (in the trade) at which experience reaches about 63/100. */
  missionsSaturation: number;
};

/** The seeded defaults: the AI profile score's own weights, plus the answers. */
export const RULES_DEFAULTS: RulesSettings = {
  weights: {
    trade: 40,
    experience: 30,
    location: 15,
    reliability: 15,
    // The points on the offer's questions: the recruiter's own say.
    answers: 30,
    // A careers-page candidate's « Test pratique » (item 11).
    test: 30,
    // A careers-page CV read without AI: the skills the offer names, and as
    // much again for the offer's other words.
    skills: 40,
  },
  halfLifeKm: 15,
  missionsSaturation: 3,
};
