import { BadRequestException } from '@nestjs/common';
import { OfferApprovalService } from '../offer-approval.service';

const offerRow = {
  id: 'o1',
  status: 'PENDING_APPROVAL',
  approved_at: null,
  refused_at: null,
  refusal_reason: null,
  created_by_member: { id: 'm-rec', name: 'Awa Mbemba' },
  hiring_manager_member: null,
};

const setup = () => {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'b1',
        offers_need_approval: true,
        profile: { email: 'holder+test@example.com', first_name: 'Jean' },
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    businessMember: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    jobOffer: {
      findFirst: jest.fn().mockResolvedValue(offerRow),
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        title: 'Comptable',
        employer_id: 'p1',
        created_by_member: { name: 'Awa Mbemba' },
      }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        title: 'Comptable',
        created_by_member: {
          email: 'awa+test@example.com',
          name: 'Awa Mbemba',
          status: 'ACTIVE',
          emails_on: true,
          language: 'fr',
        },
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const jobOffers = { approve: jest.fn().mockResolvedValue({}) };
  const events = { emit: jest.fn() };
  const mail = { sendMail: jest.fn().mockResolvedValue({}) };
  const layout = { wrap: jest.fn((html: string) => Promise.resolve(html)) };
  const service = new OfferApprovalService(
    prisma as never,
    jobOffers as never,
    events as never,
    mail as never,
    layout as never,
  );
  return { prisma, jobOffers, events, mail, service };
};

describe('OfferApprovalService', () => {
  it('puts an approved offer online and tells the Recruteur who wrote it', async () => {
    const { jobOffers, mail, events, service } = setup();
    const view = await service.approve('p1', 'o1');
    expect(jobOffers.approve).toHaveBeenCalledWith('o1', 'p1');
    expect(mail.sendMail.mock.calls[0][0]).toMatchObject({
      to: 'awa+test@example.com',
      subject: 'Votre offre est en ligne : Comptable',
    });
    expect(events.emit).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        input: expect.objectContaining({
          type: 'OFFER_APPROVAL_DECIDED',
          approved: true,
        }),
      }),
    );
    expect(view.createdBy).toEqual({ id: 'm-rec', name: 'Awa Mbemba' });
  });

  it('sends an offer back with its reason, once, and keeps it hidden', async () => {
    const { prisma, mail, service } = setup();
    await service.refuse('p1', 'o1', '  Le salaire   manque. ');
    expect(prisma.jobOffer.updateMany.mock.calls[0][0]).toMatchObject({
      where: { status: 'PENDING_APPROVAL', refused_at: null },
      data: { refusal_reason: 'Le salaire manque.' },
    });
    expect(mail.sendMail.mock.calls[0][0].html).toContain('Le salaire manque.');

    prisma.jobOffer.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.refuse('p1', 'o1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('asks the administrators again when the Recruteur sends it back', async () => {
    const { prisma, events, service } = setup();
    await service.submit('p1', 'o1');
    expect(prisma.jobOffer.updateMany.mock.calls[0][0]).toMatchObject({
      where: { refused_at: { not: null } },
      data: { refused_at: null, refusal_reason: null },
    });
    expect(events.emit).toHaveBeenCalledWith(
      'business.offer.approval_requested',
      { offerId: 'o1' },
    );
  });

  it('tells the administrators, in-app and by e-mail, that an offer waits', async () => {
    const { prisma, mail, events, service } = setup();
    prisma.businessMember.findMany.mockResolvedValue([
      {
        email: 'admin+test@example.com',
        name: 'Jean Admin',
        is_owner: false,
        language: 'fr',
      },
    ]);
    await service.requested({ offerId: 'o1' });
    expect(prisma.businessMember.findMany.mock.calls[0][0].where).toMatchObject(
      {
        role: 'ADMIN',
      },
    );
    expect(mail.sendMail.mock.calls.map((c) => c[0].to)).toEqual([
      'holder+test@example.com',
      'admin+test@example.com',
    ]);
    expect(mail.sendMail.mock.calls[1][0]).toMatchObject({
      to: 'admin+test@example.com',
      subject: 'Une offre à valider : Comptable',
    });
    expect(events.emit.mock.calls[0][1].input).toMatchObject({
      type: 'OFFER_APPROVAL_REQUESTED',
      memberName: 'Awa Mbemba',
    });
  });

  it('takes only an active member of the team as manager', async () => {
    const { prisma, service } = setup();
    await expect(service.setManager('p1', 'o1', 'm-x')).rejects.toThrow(
      BadRequestException,
    );
    prisma.businessMember.findFirst.mockResolvedValue({ id: 'm-x' });
    await service.setManager('p1', 'o1', 'm-x');
    expect(prisma.jobOffer.updateMany.mock.calls[0][0].data).toEqual({
      hiring_manager_member_id: 'm-x',
    });
    await service.setManager('p1', 'o1', null);
    expect(prisma.jobOffer.updateMany.mock.calls[1][0].data).toEqual({
      hiring_manager_member_id: null,
    });
  });
});
