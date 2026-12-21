import {
  JOB_BOARD_MAX_PAGE,
  JOB_BOARD_PAGE,
  jobBoardFacet,
  jobBoardPage,
  jobBoardPageSize,
  jobBoardWhere,
} from '../job-board';

describe('jobBoardWhere', () => {
  it('adds nothing without filters', () => {
    expect(jobBoardWhere({})).toEqual([]);
    expect(jobBoardWhere({ q: '  ', city: '' })).toEqual([]);
  });

  it('matches title words and the city regardless of case', () => {
    expect(
      jobBoardWhere({
        q: ' comptable ',
        city: 'douala',
        category: 'finance',
        contract: 'CDI',
      }),
    ).toEqual([
      { title: { contains: 'comptable', mode: 'insensitive' } },
      { city: { equals: 'douala', mode: 'insensitive' } },
      { category: { slug: 'finance' } },
      { employment_type: 'CDI' },
    ]);
  });
});

describe('jobBoardPageSize', () => {
  it('defaults, floors and caps', () => {
    expect(jobBoardPageSize()).toBe(JOB_BOARD_PAGE);
    expect(jobBoardPageSize(0)).toBe(JOB_BOARD_PAGE);
    expect(jobBoardPageSize(7.9)).toBe(7);
    expect(jobBoardPageSize(1000)).toBe(JOB_BOARD_MAX_PAGE);
  });
});

describe('jobBoardPage', () => {
  const rows = ['a', 'b', 'c'].map((id) => ({ id }));

  it('has no next page when the extra row is missing', () => {
    expect(jobBoardPage(rows, 3)).toEqual({ items: rows, nextCursor: null });
  });

  it('cuts the extra row and points at the last one shown', () => {
    expect(jobBoardPage(rows, 2)).toEqual({
      items: rows.slice(0, 2),
      nextCursor: 'b',
    });
  });
});

describe('jobBoardFacet', () => {
  it('drops empty values and puts the most common first', () => {
    expect(
      jobBoardFacet([
        { key: 'Yaoundé', count: 1 },
        { key: null, count: 9 },
        { key: '', count: 4 },
        { key: 'Douala', count: 3 },
      ]),
    ).toEqual([
      { value: 'Douala', count: 3 },
      { value: 'Yaoundé', count: 1 },
    ]);
  });
});
