import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OfferLetterService } from '../offer-letter.service';
import { statusToken } from '../status-link';

jest.mock('../retain-seat', () => ({
  ...jest.requireActual('../retain-seat'),
  retainSeat: jest.fn(),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { retainSeat } = require('../retain-seat') as {
  retainSeat: jest.Mock;
};

const APP = '11111111-1111-4111-8111-111111111111';

const application = (over: Record<string, unknown> = {}) => ({
  id: APP,
  origin: 'CAREERS',
  status: 'PENDING',
  email: 'ada+test@example.com',
  first_name: 'Ada',
  last_name: 'Lovelace',
  job_offer_id: 'o1',
  job_offer: {
    title: 'Comptable',
    description: 'Tenir la comptabilité.',
    employment_type: 'CDI',
    amount: new Prisma.Decimal(250000),
    currency: 'XAF',
    payment_flow: 'MONTHLY',
    status: 'ACTIVE',
    deleted_at: null,
    address: 'Pointe-Noire',
    is_remote: false,
    employer_id: 'biz-profile',
  },
  ...over,
});

const letter = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  created_at: new Date(),
  position: 'Comptable',
  contract_type: 'CDI',
  start_date: null,
  amount: new Prisma.Decimal(250000),
  currency: 'XAF',
  payment_flow: 'MONTHLY',
  conditions: null,
  hours: null,
  probation: null,
  paid_leave: null,
  benefits: null,
  signer_name: null,
  language: 'fr',
  status: 'SENT',
  expires_at: new Date(Date.now() + 86_400_000),
  answered_at: null,
  answer_message: null,
  ...over,
});

function setup(app = application(), latest: unknown = null) {
  const tx = {
    offerLetter: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    externalApplication: {
      findFirst: jest.fn().mockResolvedValue(app),
      findUnique: jest.fn().mockResolvedValue(app),
    },
    offerLetter: {
      findFirst: jest.fn().mockResolvedValue(latest),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(letter({ ...data, id: 'l2' })),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'b1', name: 'Kamoa', profile: null }),
    },
    businessMember: {
      findFirst: jest.fn().mockResolvedValue({ name: 'Awa Mbemba' }),
    },
    profile: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ first_name: 'Jean', last_name: 'Kamoa' }),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const mail = { sendMail: jest.fn().mockResolvedValue(undefined) };
  const layout = { wrap: jest.fn((html: string) => Promise.resolve(html)) };
  const events = { emit: jest.fn() };
  const service = new OfferLetterService(
    prisma as never,
    mail as never,
    layout as never,
    events as never,
  );
  return { service, prisma, tx, mail, events };
}

const told = (events: { emit: jest.Mock }) =>
  events.emit.mock.calls.map(
    ([, p]: [string, { input: { type: string; result: string } }]) =>
      `${p.input.type}:${p.input.result}`,
  );

const SECRET = process.env.JWT_SECRET;
beforeAll(() => {
  process.env.JWT_SECRET = 'test-secret';
});
afterAll(() => {
  process.env.JWT_SECRET = SECRET;
});
beforeEach(() => retainSeat.mockReset().mockResolvedValue(undefined));

describe('OfferLetterService', () => {
  it('starts a new proposition from the offer', async () => {
    const { service } = setup();
    const card = await service.forBusiness('biz-profile', APP);
    expect(card.current).toBeNull();
    expect(card.blocked).toBeNull();
    expect(card.draft).toEqual({
      position: 'Comptable',
      contractType: 'CDI',
      amount: 250000,
      currency: 'XAF',
      paymentFlow: 'MONTHLY',
      expiresInDays: 7,
    });
  });

  it('sends it in the offer’s currency, e-mails the candidate, and leaves the application as it was', async () => {
    const { service, prisma, mail } = setup();
    await service.send('biz-profile', APP, {
      position: ' Comptable senior ',
      contractType: 'CDI',
      amount: 300000,
      paymentFlow: 'MONTHLY',
      startDate: '2027-01-05',
    });
    const { data } = prisma.offerLetter.create.mock.calls[0][0];
    expect(data).toMatchObject({
      position: 'Comptable senior',
      currency: 'XAF',
      amount: 300000,
      language: 'fr',
    });
    expect(retainSeat).not.toHaveBeenCalled();
    expect(mail.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada+test@example.com',
        subject: 'Kamoa vous fait une proposition d’emploi',
      }),
    );
    const html = (mail.sendMail.mock.calls[0][0] as { html: string }).html;
    expect(html.replace(/\s/g, ' ')).toContain('300 000 FCFA par mois');
  });

  it('keeps the terms stated, and who signs: the member who sent it, else the account holder', async () => {
    const { service, prisma } = setup();
    await service.send(
      'biz-profile',
      APP,
      {
        position: 'Comptable',
        contractType: 'CDI',
        hours: ' Du lundi au vendredi ',
        probation: '',
        paidLeave: '2,5 jours par mois',
        benefits: 'Transport',
      },
      { memberId: 'm1' },
    );
    expect(prisma.offerLetter.create.mock.calls[0][0].data).toMatchObject({
      hours: 'Du lundi au vendredi',
      probation: null,
      paid_leave: '2,5 jours par mois',
      benefits: 'Transport',
      signer_name: 'Awa Mbemba',
    });
    const again = setup();
    await again.service.send('biz-profile', APP, {
      position: 'Comptable',
      contractType: 'CDI',
    });
    expect(again.prisma.offerLetter.create.mock.calls[0][0].data).toMatchObject(
      { signer_name: 'Jean Kamoa' },
    );
  });

  it('drops the pay period when the pay is left to agree', async () => {
    const { service, prisma } = setup();
    await service.send('biz-profile', APP, {
      position: 'Comptable',
      contractType: 'CDI',
      amount: null,
      paymentFlow: 'MONTHLY',
    });
    const { data } = prisma.offerLetter.create.mock.calls[0][0];
    expect(data).toMatchObject({ amount: null, payment_flow: null });
  });

  it('refuses a second one while the first waits, an import, or an offer that no longer recruits', async () => {
    const input = { position: 'Comptable', contractType: 'CDI' as const };
    await expect(
      setup(application(), letter()).service.send('biz-profile', APP, input),
    ).rejects.toThrow('attend déjà');
    await expect(
      setup(application({ origin: 'IMPORT' })).service.send(
        'biz-profile',
        APP,
        input,
      ),
    ).rejects.toThrow('page carrières');
    await expect(
      setup(
        application({
          job_offer: { ...application().job_offer, status: 'FILLED' },
        }),
      ).service.send('biz-profile', APP, input),
    ).rejects.toThrow('ne recrute plus');
  });

  it('lets a retained candidate get one, even on a filled offer', async () => {
    const { service } = setup(
      application({
        status: 'RETAINED',
        job_offer: { ...application().job_offer, status: 'FILLED' },
      }),
    );
    expect((await service.forBusiness('biz-profile', APP)).blocked).toBeNull();
  });

  it('retains the candidate when they accept, with the click’s IP, and tells the business', async () => {
    const { service, tx, events } = setup(application(), letter());
    await service.answer(statusToken(APP), 'ACCEPTED', ' Merci ! ', '1.2.3.4');
    expect(tx.offerLetter.updateMany).toHaveBeenCalledWith({
      where: { id: 'l1', status: 'SENT' },
      data: expect.objectContaining({
        status: 'ACCEPTED',
        answer_ip: '1.2.3.4',
        answer_message: 'Merci !',
      }),
    });
    expect(retainSeat).toHaveBeenCalledWith(tx, APP, 'o1');
    expect(told(events)).toEqual(['OFFER_LETTER_ANSWERED:ACCEPTED']);
  });

  it('does not take a second seat for a candidate already retained', async () => {
    const { service } = setup(application({ status: 'RETAINED' }), letter());
    await service.answer(statusToken(APP), 'ACCEPTED', null, null);
    expect(retainSeat).not.toHaveBeenCalled();
  });

  it('only records a decline: the application stays where it was', async () => {
    const { service, events } = setup(application(), letter());
    await service.answer(statusToken(APP), 'DECLINED', null, null);
    expect(retainSeat).not.toHaveBeenCalled();
    expect(told(events)).toEqual(['OFFER_LETTER_ANSWERED:DECLINED']);
  });

  it('refuses an acceptance once every post went, and tells the business', async () => {
    const { service, events } = setup(application(), letter());
    retainSeat.mockRejectedValue(new ConflictException('plein'));
    await expect(
      service.answer(statusToken(APP), 'ACCEPTED', null, null),
    ).rejects.toThrow('plus disponible');
    expect(told(events)).toEqual(['OFFER_LETTER_ANSWERED:NO_SEAT']);
  });

  it('refuses an answer to an expired proposition, or once the application ended', async () => {
    await expect(
      setup(
        application(),
        letter({ expires_at: new Date(Date.now() - 1) }),
      ).service.answer(statusToken(APP), 'ACCEPTED', null, null),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      setup(application({ status: 'WITHDRAWN' }), letter()).service.answer(
        statusToken(APP),
        'ACCEPTED',
        null,
        null,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(retainSeat).not.toHaveBeenCalled();
  });

  it('expires the unanswered ones and tells the business; one whose application ended closes quietly', async () => {
    const { service, prisma, events } = setup();
    prisma.offerLetter.findMany.mockResolvedValue([
      { id: 'l1', external_application: application() },
      {
        id: 'l2',
        external_application: application({ status: 'REFUSED' }),
      },
    ]);
    expect(await service.closeExpired()).toBe(1);
    expect(prisma.offerLetter.updateMany).toHaveBeenCalledWith({
      where: { id: 'l1', status: 'SENT' },
      data: { status: 'EXPIRED' },
    });
    expect(prisma.offerLetter.updateMany).toHaveBeenCalledWith({
      where: { id: 'l2', status: 'SENT' },
      data: { status: 'CANCELLED' },
    });
    expect(told(events)).toEqual(['OFFER_LETTER_ANSWERED:EXPIRED']);
  });

  it('hides the business’s copy of the candidate’s message from the status page', async () => {
    const { service } = setup(
      application(),
      letter({ status: 'DECLINED', answer_message: 'Trop loin' }),
    );
    const view = await service.forCandidate(APP, 'PENDING');
    expect(view?.status).toBe('DECLINED');
    expect(view?.message).toBeNull();
  });
});
