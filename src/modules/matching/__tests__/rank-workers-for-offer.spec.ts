import { rankWorkersForOffer } from '../rank-workers-for-offer';

const OFFER = { id: 'offer-1', employer_id: 'emp-1' };

function makeDeps(version: 'v2' | 'legacy', siblings: string[] = []) {
  return {
    prisma: {
      // The employer's own other account (people).
      profile: {
        findMany: jest.fn().mockResolvedValue(siblings.map((id) => ({ id }))),
      },
    },
    rollout: { versionFor: jest.fn().mockResolvedValue(version) },
    engine: {
      recommendWorkersForJobOffer: jest.fn().mockResolvedValue([
        { id: 'own-worker', score: 0.95 },
        { id: 'w1', score: 0.9 },
      ]),
    },
    matching: {
      findMatchingWorkersForJob: jest.fn().mockResolvedValue([
        { id: 'own-worker', score: 0.95 },
        { id: 'w1', score: 0.9 },
      ]),
    },
  };
}

const opts = {
  limit: 10,
  minScore: 0.5,
  requireVerified: () => Promise.resolve(true),
};

describe('rankWorkersForOffer', () => {
  it.each(['v2', 'legacy'] as const)(
    "drops the employer's own worker account on %s",
    async (version) => {
      const deps = makeDeps(version, ['own-worker']);

      const ranked = await rankWorkersForOffer(deps as never, OFFER, opts);

      expect(ranked.map((w) => w.id)).toEqual(['w1']);
      expect(deps.prisma.profile.findMany.mock.calls[0][0].where).toMatchObject(
        { id: { not: 'emp-1' }, deleted_at: null },
      );
    },
  );

  it('keeps everyone for an employer with a single account', async () => {
    const deps = makeDeps('legacy');

    const ranked = await rankWorkersForOffer(deps as never, OFFER, opts);

    expect(ranked.map((w) => w.id)).toEqual(['own-worker', 'w1']);
  });
});
