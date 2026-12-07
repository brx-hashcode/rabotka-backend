import {
  RULES_DEFAULTS,
  rulesScore,
  type RulesApplicant,
  type RulesOffer,
  type RulesPart,
} from '../rules-score';

const offer: RulesOffer = {
  categoryId: 'compta',
  isRemote: false,
  countryCode: 'CG',
  city: 'Brazzaville',
  latitude: -4.2634,
  longitude: 15.2429,
};

const applicant = (over: Partial<RulesApplicant> = {}): RulesApplicant => ({
  categoryIds: ['compta'],
  countryCode: 'CG',
  city: 'Brazzaville',
  latitude: -4.2634,
  longitude: 15.2429,
  reliabilityScore: 90,
  ratingAvg: 4.5,
  ratingCount: 4,
  completedMissions: ['compta', 'compta', 'compta'],
  ...over,
});

const part = <K extends RulesPart['key']>(
  parts: RulesPart[],
  key: K,
): Extract<RulesPart, { key: K }> =>
  parts.find((p) => p.key === key) as Extract<RulesPart, { key: K }>;

describe('rulesScore', () => {
  it('counts the answers’ points when the offer scores its questions, and leaves them out otherwise', () => {
    const withAnswers = rulesScore(offer, applicant({ answersScore: 40 }));
    expect(part(withAnswers.parts, 'answers')).toMatchObject({
      mark: 40,
      weight: 30,
    });
    expect(
      part(rulesScore(offer, applicant()).parts, 'answers').mark,
    ).toBeNull();
    expect(withAnswers.score!).toBeLessThan(
      rulesScore(offer, applicant()).score!,
    );
  });

  it('gives the same score for the same facts, with no model', () => {
    expect(rulesScore(offer, applicant())).toEqual(
      rulesScore(offer, applicant()),
    );
  });

  it('marks the trade 100 when it matches, 0 when not, and leaves it out when the offer names none', () => {
    expect(part(rulesScore(offer, applicant()).parts, 'trade')).toMatchObject({
      mark: 100,
      matched: true,
    });
    expect(
      part(
        rulesScore(offer, applicant({ categoryIds: ['vente'] })).parts,
        'trade',
      ),
    ).toMatchObject({ mark: 0, matched: false });
    expect(
      part(
        rulesScore({ ...offer, categoryId: null }, applicant()).parts,
        'trade',
      ),
    ).toMatchObject({ mark: null, matched: null });
  });

  it('counts missions in another trade at half, and saturates', () => {
    const exp = (missions: (string | null)[]) =>
      part(
        rulesScore(offer, applicant({ completedMissions: missions })).parts,
        'experience',
      );
    // 3 missions in the trade: 1 - e^-1 ≈ 63.
    expect(exp(['compta', 'compta', 'compta'])).toMatchObject({
      mark: 63,
      direct: 3,
      related: 0,
    });
    // 3 elsewhere weigh 1.5: less than 3 in the trade.
    expect(exp(['vente', 'vente', null]).mark!).toBeLessThan(63);
    expect(exp(['vente', 'vente', null])).toMatchObject({
      direct: 0,
      related: 3,
    });
    expect(exp(Array(30).fill('compta')).mark).toBe(100);
  });

  it('leaves experience and reliability out for a newcomer, rather than scoring them zero or 100', () => {
    const r = rulesScore(
      offer,
      applicant({
        completedMissions: [],
        ratingCount: 0,
        ratingAvg: null,
        reliabilityScore: 100,
      }),
    );
    expect(part(r.parts, 'experience').mark).toBeNull();
    expect(part(r.parts, 'reliability').mark).toBeNull();
    // Scored on what is known: the trade and the place.
    expect(r.score).toBe(100);
  });

  it('scores proximity by distance when both sides are geocoded', () => {
    const near = part(rulesScore(offer, applicant()).parts, 'location');
    expect(near).toMatchObject({ mark: 100, km: 0 });
    // Pointe-Noire is ~390 km away: next to nothing.
    const far = part(
      rulesScore(
        offer,
        applicant({
          latitude: -4.7692,
          longitude: 11.8664,
          city: 'Pointe-Noire',
        }),
      ).parts,
      'location',
    );
    expect(far.km!).toBeGreaterThan(350);
    expect(far.mark!).toBeLessThan(5);
  });

  it('falls back on the declared city and country, and never calls an unknown place a distance', () => {
    const noCoords = { latitude: null, longitude: null };
    const loc = (a: Partial<RulesApplicant>) =>
      part(
        rulesScore(offer, applicant({ ...noCoords, ...a })).parts,
        'location',
      );
    expect(loc({})).toMatchObject({ mark: 85, place: 'SAME_CITY' });
    expect(loc({ city: 'Dolisie' })).toMatchObject({
      mark: 45,
      place: 'SAME_COUNTRY',
    });
    expect(loc({ countryCode: 'CD' })).toMatchObject({
      mark: 10,
      place: 'OTHER_COUNTRY',
    });
    expect(loc({ countryCode: null })).toMatchObject({
      mark: null,
      place: null,
    });
  });

  it('leaves the place out of a remote offer', () => {
    expect(
      part(
        rulesScore({ ...offer, isRemote: true }, applicant()).parts,
        'location',
      ),
    ).toMatchObject({ mark: null, remote: true });
  });

  it('is the weighted mean of what is known, with the admin weights', () => {
    // Trade 100, experience 63, location 100, reliability 90·0.6 + 90·0.4 = 90.
    const r = rulesScore(offer, applicant());
    expect(r.score).toBe(
      Math.round((100 * 40 + 63 * 30 + 100 * 15 + 90 * 15) / 100),
    );
    const tradeOnly = rulesScore(offer, applicant(), {
      ...RULES_DEFAULTS,
      weights: { trade: 1, experience: 0, location: 0, reliability: 0 },
    });
    expect(tradeOnly.score).toBe(100);
  });

  it('has no score when Rabotka knows nothing to score on', () => {
    const r = rulesScore(
      { ...offer, categoryId: null, isRemote: true },
      applicant({ completedMissions: [], ratingCount: 0, ratingAvg: null }),
    );
    expect(r.score).toBeNull();
  });
});
