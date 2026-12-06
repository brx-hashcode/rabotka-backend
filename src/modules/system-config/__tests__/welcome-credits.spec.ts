import {
  DEFAULT_WELCOME_CREDITS,
  parseWelcomeCredits,
  welcomeCreditFor,
} from '../welcome-credits';

describe('welcome credits per country', () => {
  const table = {
    CG: { worker: 100, employer: 500 },
    CD: { worker: 300, employer: 900 },
  };

  it('gives each configured country its own amount, per profile type', () => {
    expect(welcomeCreditFor(table, 'CG', 'worker')).toBe(100);
    expect(welcomeCreditFor(table, 'CG', 'employer')).toBe(500);
    expect(welcomeCreditFor(table, 'cd', 'worker')).toBe(300);
    expect(welcomeCreditFor(table, 'CD', 'employer')).toBe(900);
  });

  it('gives nothing (null) to a country not configured, or no country', () => {
    expect(welcomeCreditFor(table, 'NG', 'worker')).toBeNull();
    expect(welcomeCreditFor(table, null, 'worker')).toBeNull();
    expect(welcomeCreditFor(table, '', 'employer')).toBeNull();
  });

  it('seeds the countries Rabotka Business opened in, at the amounts used until now', () => {
    expect(Object.keys(DEFAULT_WELCOME_CREDITS).sort()).toEqual([
      'BJ',
      'CD',
      'CG',
      'CI',
      'CM',
      'GA',
      'KE',
      'MZ',
      'RW',
      'SL',
      'SN',
      'UG',
      'ZM',
    ]);
    for (const entry of Object.values(DEFAULT_WELCOME_CREDITS)) {
      expect(entry).toEqual({ worker: 100, employer: 500 });
    }
    // The default round-trips through the validator.
    expect(
      parseWelcomeCredits(JSON.stringify(DEFAULT_WELCOME_CREDITS)),
    ).toEqual(DEFAULT_WELCOME_CREDITS);
  });

  it.each([
    ['not JSON', '{', 'JSON valide'],
    ['an array', '[]', 'objet'],
    [
      'a lower-case code',
      '{"cg":{"worker":1,"employer":1}}',
      'Code pays invalide',
    ],
    [
      'an alpha-3 code',
      '{"COG":{"worker":1,"employer":1}}',
      'Code pays invalide',
    ],
    ['a missing amount', '{"CG":{"worker":1}}', 'employer'],
    ['a negative amount', '{"CG":{"worker":-5,"employer":1}}', 'worker'],
    ['a decimal amount', '{"CG":{"worker":1.5,"employer":1}}', 'worker'],
    ['a string amount', '{"CG":{"worker":"100","employer":1}}', 'worker'],
  ])('refuses %s', (_label, raw, message) => {
    expect(() => parseWelcomeCredits(raw)).toThrow(message);
  });

  it('accepts 0, which turns the credit off for a country', () => {
    expect(parseWelcomeCredits('{"KE":{"worker":0,"employer":0}}')).toEqual({
      KE: { worker: 0, employer: 0 },
    });
  });
});
