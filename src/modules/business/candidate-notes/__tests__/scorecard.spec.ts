import {
  initialCriteria,
  ratingsForReport,
  scorecardView,
  type Rated,
  type Rater,
} from '../scorecard';

const AT = new Date('2026-12-08T10:00:00Z');
const C = [
  { id: 'c1', label: 'Excel' },
  { id: 'c2', label: 'Communication' },
];
const people = new Map<string, Rater>([
  ['me', { id: 'me', name: 'Awa', role: 'RECRUITER' }],
  ['ben', { id: 'ben', name: 'Ben', role: 'REVIEWER' }],
]);
const r = (
  memberId: string,
  criterionId: string,
  rating: number,
  at = AT,
): Rated => ({ memberId, criterionId, rating, comment: null, at });

describe('the first criteria of an offer', () => {
  it('takes what the CV grid weighs most, heaviest first', () => {
    const grid = [
      { kind: 'FIT', label: 'Comptabilité', importance: 3 },
      { kind: 'MUST', label: 'Permis B' },
      { kind: 'FIT', label: ' Excel  avancé ', importance: 5 },
      { kind: 'FIT', label: 'Anglais', importance: 3 },
      { kind: 'FIT', label: 'Excel avancé', importance: 1 },
    ];
    expect(initialCriteria(grid, 'fr')).toEqual([
      'Excel avancé',
      'Comptabilité',
      'Anglais',
    ]);
  });

  it('falls back on defaults in the offer’s language', () => {
    expect(initialCriteria(null, 'fr')).toContain('Motivation');
    expect(initialCriteria([{ kind: 'FIT', label: 'Excel' }], 'en')).toEqual([
      'Job skills',
      'Experience',
      'Communication',
      'Motivation',
      'Teamwork',
    ]);
  });
});

describe('what a member sees of a scorecard', () => {
  it('hides the team until you rated every criterion', () => {
    const rows = [r('ben', 'c1', 5), r('ben', 'c2', 4), r('me', 'c1', 3)];
    const v = scorecardView(C, rows, people, 'me');
    expect(v.complete).toBe(false);
    expect(v.raters).toBe(2);
    expect(v.mine).toEqual([{ criterionId: 'c1', rating: 3, comment: null }]);
    expect(v.team).toBeNull();
    // Nothing of Ben's leaks through.
    expect(JSON.stringify(v)).not.toContain('Ben');
  });

  it('shows averages and everyone’s ratings once you are done, yours first', () => {
    const rows = [
      r('ben', 'c1', 5, new Date('2026-12-08T11:00:00Z')),
      r('ben', 'c2', 4),
      r('me', 'c1', 3),
      r('me', 'c2', 2),
    ];
    const v = scorecardView(C, rows, people, 'me');
    expect(v.complete).toBe(true);
    expect(v.team?.average).toBe(3.5);
    expect(v.team?.criteria).toEqual([
      { criterionId: 'c1', average: 4, count: 2 },
      { criterionId: 'c2', average: 3, count: 2 },
    ]);
    expect(v.team?.members.map((m) => m.member.name)).toEqual(['Awa', 'Ben']);
    expect(v.team?.members[1].at).toBe('2026-12-08T11:00:00.000Z');
  });

  it('leaves out a criterion taken off the grid', () => {
    const rows = [r('me', 'c1', 4), r('me', 'c2', 4), r('me', 'old', 1)];
    const v = scorecardView(C, rows, people, 'me');
    expect(v.mine).toHaveLength(2);
    expect(v.team?.average).toBe(4);
  });

  it('is never complete on an empty grid', () => {
    expect(scorecardView([], [], people, 'me').complete).toBe(false);
  });
});

describe('the ratings the interview report reads', () => {
  it('gives an average per rated criterion, no names', () => {
    expect(
      ratingsForReport(C, [
        { criterionId: 'c1', rating: 4 },
        { criterionId: 'c1', rating: 5 },
      ]),
    ).toEqual([{ label: 'Excel', average: 4.5, count: 2 }]);
  });
});
