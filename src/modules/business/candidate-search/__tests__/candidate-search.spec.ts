import {
  PASSAGE_MAX,
  candidatePassage,
  closeHits,
  rankHybrid,
} from '../candidate-search';

describe('candidatePassage', () => {
  it('says who the person is at work, never their name or contact', () => {
    const text = candidatePassage({
      name: 'Awa Mbemba',
      email: 'awa@example.com',
      phone: '+242 06 000 00 00',
      currentTitle: 'Comptable',
      city: 'Pointe-Noire',
      yearsExperience: 5.4,
      experiences: [
        { title: 'Comptable', employer: 'KAMOA' },
        { title: 'Caissière' },
        { employer: 'sans poste' },
      ],
    });
    expect(text).toBe(
      "Comptable. Pointe-Noire. 5 ans d'expérience. Parcours : Comptable (KAMOA), Caissière",
    );
    expect(text).not.toMatch(/Awa|example|242/);
  });

  it('is null when there is nothing to embed', () => {
    expect(candidatePassage(null)).toBeNull();
    expect(
      candidatePassage({ yearsExperience: 0, currentTitle: '  ' }),
    ).toBeNull();
  });

  it('stays within what the embedder reads, cut on a word', () => {
    const text = candidatePassage({
      currentTitle: 'Agent',
      experiences: Array.from({ length: 6 }, () => ({
        title: 'mot '.repeat(40),
      })),
    })!;
    expect(text.length).toBeLessThanOrEqual(PASSAGE_MAX);
    expect(text.endsWith('mot…')).toBe(true);
  });
});

describe('closeHits', () => {
  // A pool around 0.84, as e5 scores any query.
  const pool = (top: number[]) => [
    ...top.map((score, i) => ({ key: `top${i}`, score })),
    ...Array.from({ length: 10 }, (_, i) => ({ key: `p${i}`, score: 0.84 })),
  ];

  it('keeps the hits close to the best one when it stands out', () => {
    const hits = closeHits(pool([0.885, 0.88, 0.876, 0.86]));
    expect(hits.map((h) => h.key)).toEqual(['top0', 'top1', 'top2']);
  });

  it('keeps nothing when nothing stands out: the search stays by keyword', () => {
    expect(closeHits(pool([0.865, 0.864, 0.861]))).toEqual([]);
  });

  it('keeps nothing in a pool too small to judge', () => {
    expect(closeHits([{ score: 0.9 }, { score: 0.8 }])).toEqual([]);
    expect(closeHits([])).toEqual([]);
  });
});

describe('rankHybrid', () => {
  it('puts found by words and meaning first, then either', () => {
    const ranked = rankHybrid(
      [
        { id: 'words-only', key: 'k1', keyword: true },
        { id: 'both', key: 'k2', keyword: true },
        { id: 'meaning-only', key: 'k3', keyword: false },
        { id: 'neither', key: 'k4', keyword: false },
        { id: 'no-cv', key: null, keyword: true },
      ],
      [
        { key: 'k3', score: 0.9 },
        { key: 'k2', score: 0.85 },
      ],
    );
    expect(ranked[0]).toBe('both');
    expect(ranked).toEqual(
      expect.arrayContaining(['words-only', 'meaning-only', 'no-cv']),
    );
    expect(ranked).not.toContain('neither');
    expect(ranked).toHaveLength(4);
  });

  it('keeps the newest first among equals', () => {
    expect(
      rankHybrid(
        [
          { id: 'new', key: null, keyword: false },
          { id: 'a', key: 'x', keyword: false },
          { id: 'b', key: 'y', keyword: false },
        ],
        [
          { key: 'y', score: 0.8 },
          { key: 'x', score: 0.9 },
        ],
      ),
    ).toEqual(['a', 'b']);
  });
});
