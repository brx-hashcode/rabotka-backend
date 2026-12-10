import { closesInDays, isNewOffer, offerSummary } from '../offer-summary';

describe('offerSummary', () => {
  it('skips the company presentation and keeps the first paragraph', () => {
    expect(
      offerSummary(
        'Qui sommes-nous\nUne fintech de Brazzaville.\n\nVos missions\n**Concevoir** les écrans de paiement.\n\n- Figma\n- React',
      ),
    ).toBe('Concevoir les écrans de paiement.');
  });

  it('clips a long paragraph at a word', () => {
    const summary = offerSummary(`${'mot '.repeat(80)}fin.`)!;
    expect(summary.length).toBeLessThanOrEqual(180);
    expect(summary.endsWith('…')).toBe(true);
    expect(summary).not.toMatch(/mo…$/);
  });

  it('falls back to the points of a description made only of a list', () => {
    expect(
      offerSummary(
        'Profil recherché\n- Bac+3\n- 2 ans d’expérience\n- Permis B',
      ),
    ).toBe('Bac+3 · 2 ans d’expérience · Permis B');
  });

  it('is null for an empty description', () => {
    expect(offerSummary('')).toBeNull();
    expect(offerSummary(null)).toBeNull();
  });
});

describe('isNewOffer', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

  it('is new for 7 days', () => {
    expect(isNewOffer(daysAgo(0), now)).toBe(true);
    expect(isNewOffer(daysAgo(6.9), now)).toBe(true);
    expect(isNewOffer(daysAgo(7), now)).toBe(false);
  });
});

describe('closesInDays', () => {
  const now = new Date('2026-12-10T12:00:00Z');

  it('rounds up, and stops at 0 once past', () => {
    expect(closesInDays(null, now)).toBeNull();
    expect(closesInDays(new Date('2026-12-10T18:00:00Z'), now)).toBe(1);
    expect(closesInDays(new Date('2026-12-13T12:00:00Z'), now)).toBe(3);
    expect(closesInDays(new Date('2026-12-09T12:00:00Z'), now)).toBe(0);
  });
});
