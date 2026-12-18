import {
  CV_DOC_MAX,
  MEANING_MIN_POOL,
  countryFilter,
  meaningCut,
  mergeTiers,
  workerDocument,
  workerHash,
  workerPassage,
  type WorkerSource,
} from '../worker-document';
import { PASSAGE_MAX } from '../../business/candidate-search/candidate-search';

const source = (over: Partial<WorkerSource> = {}): WorkerSource => ({
  id: 'w1',
  first_name: 'Grâce',
  last_name: 'Mabiala',
  description: '  Développeuse   web, React ',
  country_code: 'cd',
  verification_status: 'VERIFIED',
  reliability_score: 87,
  trades: ['Informatique', 'Informatique', ' '],
  missions: ['Site vitrine', ''],
  portfolio: ['Boutique en ligne', null],
  cv: 'Intégratrice front-end. React, Vue.',
  ...over,
});

describe('workerDocument', () => {
  it('cleans, deduplicates and normalises what search reads', () => {
    expect(workerDocument(source())).toEqual({
      id: 'w1',
      name: 'Grâce Mabiala',
      trades: ['Informatique'],
      missions: ['Site vitrine'],
      description: 'Développeuse web, React',
      cv: 'Intégratrice front-end. React, Vue.',
      portfolio: 'Boutique en ligne',
      country_code: 'CD',
      verified: 1,
      reliability_score: 87,
    });
  });

  it('puts a worker without a country in every scope', () => {
    expect(workerDocument(source({ country_code: null })).country_code).toBe(
      'none',
    );
  });

  it('defaults reliability like the profile does, and flags the unverified', () => {
    const doc = workerDocument(
      source({ reliability_score: null, verification_status: 'PENDING' }),
    );
    expect(doc.reliability_score).toBe(100);
    expect(doc.verified).toBe(0);
  });

  it('keeps only the head of a long CV', () => {
    const cv = 'mot '.repeat(5_000);
    expect(workerDocument(source({ cv })).cv.length).toBeLessThanOrEqual(
      CV_DOC_MAX,
    );
  });
});

describe('workerPassage', () => {
  it('says what the worker does, never their name', () => {
    const passage = workerPassage(workerDocument(source()))!;
    expect(passage).toContain('Informatique');
    expect(passage).toContain('Missions : Site vitrine');
    expect(passage).not.toContain('Mabiala');
  });

  it('is capped for the embedder', () => {
    const doc = workerDocument(source({ cv: 'compétence '.repeat(500) }));
    expect(workerPassage(doc)!.length).toBeLessThanOrEqual(PASSAGE_MAX);
  });

  it('is null when there is nothing to embed', () => {
    const doc = workerDocument(
      source({
        description: '',
        trades: [],
        missions: [],
        portfolio: [],
        cv: null,
      }),
    );
    expect(workerPassage(doc)).toBeNull();
  });
});

describe('workerHash', () => {
  it('changes with the document and with the vectors', () => {
    const doc = workerDocument(source());
    expect(workerHash(doc, true)).toBe(
      workerHash(workerDocument(source()), true),
    );
    expect(workerHash(doc, true)).not.toBe(workerHash(doc, false));
    expect(workerHash(doc, true)).not.toBe(
      workerHash(workerDocument(source({ description: 'Plombier' })), true),
    );
    expect(workerHash(doc, false)).toMatch(/^kw:/);
  });
});

describe('meaningCut', () => {
  it('needs a pool to measure against', () => {
    expect(meaningCut([0.1, 0.2]).maxDistance).toBeNull();
  });

  it('is null when nothing stands out from the median', () => {
    const flat = Array.from({ length: 20 }, (_, i) => 0.15 + i * 0.0005);
    expect(meaningCut(flat).maxDistance).toBeNull();
  });

  it('keeps the profiles near the best one when it stands out', () => {
    const distances = [
      0.08,
      0.085,
      0.11,
      ...Array(MEANING_MIN_POOL + 5).fill(0.16),
    ];
    const cut = meaningCut(distances);
    expect(cut.maxDistance).toBeCloseTo(0.09, 5);
    expect(distances.filter((d) => d <= cut.maxDistance!)).toEqual([
      0.08, 0.085,
    ]);
  });
});

describe('mergeTiers', () => {
  it('lists every-word profiles first, each id once', () => {
    expect(mergeTiers(['a', 'b', 'a'], ['c', 'b', 'd'])).toEqual([
      { id: 'a', match: 'exact' },
      { id: 'b', match: 'exact' },
      { id: 'c', match: 'close' },
      { id: 'd', match: 'close' },
    ]);
  });
});

describe('countryFilter', () => {
  it('scopes to the countries and to workers without one', () => {
    expect(countryFilter(['cd'])).toBe('country_code:=[CD,none]');
  });

  it('looks outside them for « other countries »', () => {
    expect(countryFilter(['CD', 'CG'], true)).toBe(
      'country_code:!=[CD,CG,none]',
    );
  });

  it('filters nothing for every country', () => {
    expect(countryFilter(null)).toBeNull();
  });
});
