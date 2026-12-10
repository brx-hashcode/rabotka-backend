import { BadRequestException } from '@nestjs/common';
import {
  AUTO_REFUSE_ACTION,
  autoRefuseColumns,
  autoRefuseView,
  automationMessage,
  daysAgo,
} from '../automations';
import { AutomationsService } from '../automations.service';

describe('automations helpers', () => {
  it('saves a message trimmed, null when empty, never with contact details', () => {
    expect(automationMessage('  Bonjour {prenom}  ')).toBe('Bonjour {prenom}');
    expect(automationMessage('   ')).toBeNull();
    expect(automationMessage(null)).toBeNull();
    expect(automationMessage('abcdef', 3)).toBe('abc');
    expect(() => automationMessage('Appelez le 06 612 34 56')).toThrow(
      BadRequestException,
    );
  });

  it('keeps the delay between 3 and 60 days, and null turns it off', () => {
    expect(autoRefuseColumns({ days: 5, message: ' Merci ' })).toEqual({
      auto_refuse_days: 5,
      auto_refuse_message: 'Merci',
    });
    expect(autoRefuseColumns(null)).toEqual({
      auto_refuse_days: null,
      auto_refuse_message: null,
    });
    for (const days of [0, 2, 61, 4.5]) {
      expect(() => autoRefuseColumns({ days })).toThrow(BadRequestException);
    }
  });

  it('reads back what the offer form shows', () => {
    expect(
      autoRefuseView({ auto_refuse_days: 7, auto_refuse_message: null }),
    ).toEqual({ days: 7, message: null });
    expect(
      autoRefuseView({ auto_refuse_days: null, auto_refuse_message: 'x' }),
    ).toBeNull();
  });

  it('counts days back from now', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    expect(daysAgo(3, now).toISOString()).toBe('2026-12-05T12:00:00.000Z');
  });
});

function make() {
  const prisma: any = {
    jobOffer: { findMany: jest.fn().mockResolvedValue([]) },
    application: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    externalApplication: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    businessActivity: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
    },
    business: {
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const applications: any = { reject: jest.fn().mockResolvedValue({}) };
  const careers: any = {
    refuse: jest.fn().mockResolvedValue({ refused: true }),
  };
  const messages: any = { send: jest.fn().mockResolvedValue({}) };
  const events: any = { emit: jest.fn() };
  const service = new AutomationsService(
    prisma,
    applications,
    careers,
    messages,
    events,
  );
  return { service, prisma, applications, careers, messages, events };
}

const OFFER = {
  id: 'o1',
  title: 'Comptable',
  employer_id: 'biz-profile',
  auto_refuse_days: 5,
  auto_refuse_message:
    'Bonjour {prenom}, merci pour le poste {poste} chez {entreprise}.',
  employer: { business: { id: 'b1', name: 'Acme' } },
};

describe('AutomationsService.refuseKnockedOut', () => {
  const now = new Date('2026-12-08T12:00:00Z');

  it('refuses untouched knocked-out candidates past the delay, both kinds, as automatic', async () => {
    const { service, prisma, applications, careers } = make();
    prisma.jobOffer.findMany.mockResolvedValue([OFFER]);
    prisma.application.findMany.mockResolvedValue([
      { id: 'a1', worker: { first_name: 'Awa' } },
    ]);
    prisma.externalApplication.findMany.mockResolvedValue([
      { id: 'e1', first_name: 'Jean' },
    ]);

    await expect(service.refuseKnockedOut(now)).resolves.toBe(2);

    // Only offers with it on, still recruiting.
    expect(prisma.jobOffer.findMany.mock.calls[0][0].where).toMatchObject({
      auto_refuse_days: { not: null },
      deleted_at: null,
    });
    // Knocked out, applied before the delay, and nothing the team did.
    const where = prisma.application.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      job_offer_id: 'o1',
      knocked_out: true,
      created_at: { lte: daysAgo(5, now) },
      viewed_at: null,
      shortlisted_at: null,
      status: 'PENDING',
      interviews: { none: {} },
      team_notes: { none: {} },
      team_opinions: { none: {} },
      team_ratings: { none: {} },
      conversations: { none: {} },
    });
    expect(
      prisma.externalApplication.findMany.mock.calls[0][0].where,
    ).toMatchObject({
      knocked_out: true,
      status: 'PENDING',
      identity_requests: { none: {} },
      offer_letters: { none: {} },
    });

    expect(applications.reject).toHaveBeenCalledWith(
      'a1',
      'biz-profile',
      'Bonjour Awa, merci pour le poste Comptable chez Acme.',
      { automatic: true },
    );
    expect(careers.refuse).toHaveBeenCalledWith(
      'biz-profile',
      'e1',
      'Bonjour Jean, merci pour le poste Comptable chez Acme.',
      { automatic: true },
    );
    // The Historique says « Refus automatique », with nobody behind it.
    expect(prisma.businessActivity.create).toHaveBeenCalledWith({
      data: {
        business_id: 'b1',
        member_id: null,
        action: AUTO_REFUSE_ACTION,
        target_id: 'a1',
      },
    });
  });

  it('leaves a candidate anyone in the team acted on', async () => {
    const { service, prisma, applications, careers } = make();
    prisma.jobOffer.findMany.mockResolvedValue([OFFER]);
    prisma.application.findMany.mockResolvedValue([
      { id: 'a1', worker: { first_name: 'Awa' } },
    ]);
    prisma.externalApplication.findMany.mockResolvedValue([
      { id: 'e1', first_name: 'Jean' },
    ]);
    prisma.businessActivity.findMany.mockResolvedValue([{ target_id: 'e1' }]);

    await expect(service.refuseKnockedOut(now)).resolves.toBe(1);
    expect(prisma.businessActivity.findMany.mock.calls[0][0].where).toEqual({
      business_id: 'b1',
      target_id: { in: ['a1', 'e1'] },
    });
    expect(applications.reject).toHaveBeenCalledTimes(1);
    expect(careers.refuse).not.toHaveBeenCalled();
  });

  it('sends the usual refusal when the offer has no message, and skips what fails', async () => {
    const { service, prisma, applications, careers } = make();
    prisma.jobOffer.findMany.mockResolvedValue([
      { ...OFFER, auto_refuse_message: null },
    ]);
    prisma.application.findMany.mockResolvedValue([
      { id: 'a1', worker: { first_name: 'Awa' } },
      { id: 'a2', worker: { first_name: 'Paul' } },
    ]);
    applications.reject
      .mockRejectedValueOnce(new Error('decided meanwhile'))
      .mockResolvedValueOnce({});
    careers.refuse.mockResolvedValue({ refused: false });

    await expect(service.refuseKnockedOut(now)).resolves.toBe(1);
    expect(applications.reject).toHaveBeenLastCalledWith(
      'a2',
      'biz-profile',
      undefined,
      { automatic: true },
    );
    expect(prisma.businessActivity.create).toHaveBeenCalledTimes(1);
  });

  it('skips an offer whose employer is not a business', async () => {
    const { service, prisma } = make();
    prisma.jobOffer.findMany.mockResolvedValue([
      { ...OFFER, employer: { business: null } },
    ]);
    await expect(service.refuseKnockedOut(now)).resolves.toBe(0);
    expect(prisma.application.findMany).not.toHaveBeenCalled();
  });
});

describe('AutomationsService « Message de présélection »', () => {
  it('sends the organisation’s message to those just shortlisted', async () => {
    const { service, prisma, messages } = make();
    prisma.business.findUnique.mockResolvedValue({
      shortlist_message: 'Bonne nouvelle {prenom} !',
    });
    await service.onShortlisted({
      profileId: 'biz-profile',
      offerId: 'o1',
      rabotka: ['a1'],
      external: ['e1'],
    });
    expect(messages.send).toHaveBeenCalledWith(
      { profileId: 'biz-profile' },
      'o1',
      { body: 'Bonne nouvelle {prenom} !', rabotka: ['a1'], external: ['e1'] },
    );
  });

  it('sends nothing when it is off, and never throws', async () => {
    const { service, prisma, messages } = make();
    prisma.business.findUnique.mockResolvedValue({ shortlist_message: null });
    await service.onShortlisted({
      profileId: 'biz-profile',
      offerId: 'o1',
      rabotka: ['a1'],
      external: [],
    });
    expect(messages.send).not.toHaveBeenCalled();

    prisma.business.findUnique.mockResolvedValue({ shortlist_message: 'Hi' });
    messages.send.mockRejectedValue(new Error('down'));
    await expect(
      service.onShortlisted({
        profileId: 'biz-profile',
        offerId: 'o1',
        rabotka: ['a1'],
        external: [],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('AutomationsService « Rappel hebdomadaire »', () => {
  it('tells each business with it on how many candidates waited over a week', async () => {
    const { service, prisma, events } = make();
    const now = new Date('2026-12-07T07:00:00Z');
    prisma.business.findMany.mockResolvedValue([
      { profile_id: 'p1' },
      { profile_id: 'p2' },
    ]);
    prisma.application.count.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
    prisma.externalApplication.count
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(0);

    await expect(service.remindWaiting(now)).resolves.toBe(1);
    expect(prisma.business.findMany.mock.calls[0][0].where).toEqual({
      waiting_reminder: true,
      deleted_at: null,
    });
    expect(prisma.application.count.mock.calls[0][0].where).toMatchObject({
      job_offer: { employer_id: 'p1' },
      created_at: { lte: daysAgo(7, now) },
    });
    // p2 has nobody waiting: no notification.
    expect(events.emit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(events.emit.mock.calls[0])).toContain(
      '"type":"APPLICATIONS_WAITING"',
    );
  });
});

describe('AutomationsService settings', () => {
  it('saves only what was sent, and refuses contact details', async () => {
    const { service, prisma } = make();
    prisma.business.findUnique.mockResolvedValue({
      shortlist_message: null,
      waiting_reminder: false,
    });
    await service.set('p1', { waitingReminder: true });
    expect(prisma.business.update.mock.calls[0][0].data).toEqual({
      waiting_reminder: true,
    });
    await service.set('p1', { shortlistMessage: '  ' });
    expect(prisma.business.update.mock.calls[1][0].data).toEqual({
      shortlist_message: null,
    });
    await expect(
      service.set('p1', { shortlistMessage: 'écrivez à a@b.com' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
