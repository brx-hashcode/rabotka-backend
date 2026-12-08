import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ScorecardService } from '../scorecard.service';

const actor = {
  businessId: 'b1',
  profileId: 'p1',
  member: { id: 'me', name: 'Awa', role: 'RECRUITER' },
} as never;
const target = {
  kind: 'external',
  id: 'a1',
  jobOfferId: 'o1',
  cvResumeId: null,
  where: { external_application_id: 'a1' },
};
const CRITERIA = [
  { id: 'c1', label: 'Excel' },
  { id: 'c2', label: 'Communication' },
];

function setup(criteria = CRITERIA) {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    offerCriterion: {
      count: jest.fn().mockResolvedValue(0),
      createMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    criterionRating: { findMany: jest.fn().mockResolvedValue([]) },
    jobOffer: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        title: 'Comptable',
        description: 'Tenir les comptes',
      }),
    },
    cvGrid: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const prisma = {
    jobOffer: { findFirst: jest.fn().mockResolvedValue({ id: 'o1' }) },
    offerCriterion: { findMany: jest.fn().mockResolvedValue(criteria) },
    criterionRating: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const notes = { target: jest.fn().mockResolvedValue(target) };
  return {
    prisma,
    tx,
    notes,
    service: new ScorecardService(prisma as never, notes as never),
  };
}

describe('ScorecardService', () => {
  it('makes an offer’s first criteria once, in its language', async () => {
    const { prisma, tx, service } = setup();
    prisma.offerCriterion.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(CRITERIA);
    await expect(service.criteria(actor, 'o1')).resolves.toEqual(CRITERIA);
    expect(tx.$executeRaw).toHaveBeenCalled();
    const made = tx.offerCriterion.createMany.mock.calls[0][0].data;
    expect(made[0]).toEqual({
      job_offer_id: 'o1',
      label: 'Compétences pour le poste',
      position: 0,
    });
  });

  it('does not make them again when the business already had some', async () => {
    const { prisma, tx, service } = setup();
    prisma.offerCriterion.findMany.mockResolvedValue([]);
    tx.offerCriterion.count.mockResolvedValue(2);
    await service.criteria(actor, 'o1');
    expect(tx.offerCriterion.createMany).not.toHaveBeenCalled();
  });

  it('refuses an offer of another business', async () => {
    const { prisma, service } = setup();
    prisma.jobOffer.findFirst.mockResolvedValue(null);
    await expect(service.criteria(actor, 'o9')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('edits the grid: kept ones renamed, rated ones archived, the rest deleted, new ones made', async () => {
    const { tx, service } = setup([
      ...CRITERIA,
      { id: 'c3', label: 'Anglais' },
    ]);
    tx.criterionRating.findMany.mockResolvedValue([{ criterion_id: 'c2' }]);
    await service.setCriteria(actor, 'o1', [
      { id: 'c1', label: '  Excel avancé ' },
      { label: 'Rigueur' },
    ]);
    expect(tx.offerCriterion.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c2'] } },
      data: { archived_at: expect.any(Date) },
    });
    expect(tx.offerCriterion.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['c3'] } },
    });
    expect(tx.offerCriterion.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { label: 'Excel avancé', position: 0 },
    });
    expect(tx.offerCriterion.create).toHaveBeenCalledWith({
      data: { job_offer_id: 'o1', label: 'Rigueur', position: 1 },
    });
  });

  it('refuses twice the same criterion, or one it does not know', async () => {
    const { service } = setup();
    await expect(
      service.setCriteria(actor, 'o1', [
        { label: 'Excel' },
        { label: 'excel' },
      ]),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.setCriteria(actor, 'o1', [{ id: 'zz', label: 'Excel' }]),
    ).rejects.toThrow(BadRequestException);
  });

  it('rates, takes a rating back, and returns the scorecard as you now see it', async () => {
    const { prisma, service } = setup();
    prisma.criterionRating.findMany.mockResolvedValue([
      {
        member_id: 'me',
        criterion_id: 'c1',
        rating: 4,
        comment: 'Solide',
        updated_at: new Date(),
        member: { id: 'me', name: 'Awa', role: 'RECRUITER' },
      },
    ]);
    const view = await service.rate(actor, 'external', 'a1', [
      { criterionId: 'c1', rating: 4, comment: '  Solide ' },
      { criterionId: 'c2', rating: null },
    ]);
    expect(prisma.criterionRating.create).toHaveBeenCalledWith({
      data: {
        member_id: 'me',
        criterion_id: 'c1',
        external_application_id: 'a1',
        business_id: 'b1',
        rating: 4,
        comment: 'Solide',
      },
    });
    expect(prisma.criterionRating.deleteMany).toHaveBeenCalledWith({
      where: {
        member_id: 'me',
        criterion_id: 'c2',
        external_application_id: 'a1',
      },
    });
    expect(view.mine).toEqual([
      { criterionId: 'c1', rating: 4, comment: 'Solide' },
    ]);
    expect(view.complete).toBe(false);
    expect(view.offerId).toBe('o1');
  });

  it('refuses a criterion no longer on the grid', async () => {
    const { prisma, service } = setup();
    await expect(
      service.rate(actor, 'external', 'a1', [
        { criterionId: 'old', rating: 3 },
      ]),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.criterionRating.create).not.toHaveBeenCalled();
  });
});
