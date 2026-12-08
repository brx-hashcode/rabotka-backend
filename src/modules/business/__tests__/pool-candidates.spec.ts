import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PoolCandidatesService } from '../pool-candidates.service';

const future = new Date(Date.now() + 30 * 24 * 3600 * 1000);
const past = new Date(Date.now() - 3600 * 1000);

function make() {
  const prisma: any = {
    externalApplication: {
      findFirst: jest.fn().mockResolvedValue({ pool_expires_at: future }),
      findFirstOrThrow: jest.fn().mockResolvedValue({
        first_name: 'Jean',
        email: 'jean@example.com',
        job_offer_id: 'o-old',
      }),
    },
    cvScreeningResume: {
      findFirst: jest.fn().mockResolvedValue({
        cv_text: 'CV',
        expires_at: future,
        screening: { expires_at: future },
      }),
      findFirstOrThrow: jest.fn().mockResolvedValue({
        candidate: { name: 'Awa Mbemba', email: 'awa@example.com' },
      }),
    },
    businessTalent: {
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    jobOffer: {
      findFirst: jest.fn().mockResolvedValue({
        title: 'Caissière',
        status: 'ACTIVE',
        reference: 'RBT-1',
        employer: { business: { name: 'KAMOA', public_slug: 'kamoa' } },
      }),
    },
  };
  const mail: any = { sendMail: jest.fn().mockResolvedValue({ jobId: 'j' }) };
  const layout: any = {
    wrap: jest.fn((html: string) => Promise.resolve(html)),
  };
  // No embedder by default: search stays by keyword.
  const index: any = { search: jest.fn().mockResolvedValue(null) };
  return {
    service: new PoolCandidatesService(prisma, mail, layout, index),
    prisma,
    mail,
    index,
  };
}

describe('PoolCandidatesService', () => {
  it('searches by keyword when plain-words search is unavailable', async () => {
    const { service, prisma, index } = make();
    prisma.$queryRaw = jest.fn().mockResolvedValue([{ id: 'r1' }]);
    const rows = jest
      .spyOn(service as any, 'cvRows')
      .mockResolvedValue([{ id: 'r1' }]);
    const res = await service.search('p1', { q: 'comptable', source: 'cv' });
    expect(index.search).toHaveBeenCalledWith('p1', 'comptable');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(rows).toHaveBeenCalledWith('p1', ['r1']);
    expect(res).toEqual({ items: [{ id: 'r1' }], page: 1, hasMore: false });
  });

  it('ranks words and meaning together, only among rows SQL allows', async () => {
    const { service, prisma, index } = make();
    index.search.mockResolvedValue([
      { key: 'cv-2', score: 0.9 },
      { key: 'cv-gone', score: 0.88 },
    ]);
    // SQL re-checks every hit: « cv-gone » (another business, expired) is not returned.
    prisma.$queryRaw = jest.fn().mockResolvedValue([
      { id: 'ea-1', key: 'cv-1', keyword: true },
      { id: 'ea-2', key: 'cv-2', keyword: true },
      { id: 'ea-3', key: null, keyword: false },
    ]);
    const rows = jest
      .spyOn(service as any, 'externalRows')
      .mockResolvedValue([]);
    await service.search('p1', {
      q: 'comptable Pointe-Noire',
      source: 'external',
    });
    expect(rows).toHaveBeenCalledWith('p1', ['ea-2', 'ea-1']);
  });

  it('does not ask for meaning without a query', async () => {
    const { service, prisma, index } = make();
    prisma.$queryRaw = jest.fn().mockResolvedValue([]);
    jest.spyOn(service as any, 'cvRows').mockResolvedValue([]);
    await service.search('p1', { source: 'cv' });
    expect(index.search).not.toHaveBeenCalled();
  });

  it('keeps a careers candidate only within their consent, and only its own', async () => {
    const { service, prisma } = make();
    await expect(
      service.save('biz', 'external', 'e1', {
        note: ' Bon profil ',
        tags: ['caisse', 'Caisse'],
      }),
    ).resolves.toEqual({
      kept: true,
      note: 'Bon profil',
      tags: ['caisse'],
    });
    expect(prisma.externalApplication.findFirst.mock.calls[0][0].where).toEqual(
      {
        id: 'e1',
        job_offer: { employer_id: 'biz' },
      },
    );

    prisma.externalApplication.findFirst.mockResolvedValueOnce({
      pool_expires_at: null,
    });
    await expect(
      service.save('biz', 'external', 'e2', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    prisma.externalApplication.findFirst.mockResolvedValueOnce({
      pool_expires_at: past,
    });
    await expect(
      service.save('biz', 'external', 'e3', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    prisma.externalApplication.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.save('other', 'external', 'e1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('keeps an analysed CV only while it is kept', async () => {
    const { service, prisma } = make();
    prisma.cvScreeningResume.findFirst.mockResolvedValueOnce({
      cv_text: null,
      expires_at: future,
      screening: { expires_at: future },
    });
    await expect(service.save('biz', 'cv', 'r1', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.save('biz', 'cv', 'r1', {})).resolves.toMatchObject({
      kept: true,
    });
    expect(prisma.businessTalent.upsert.mock.calls[0][0].create).toMatchObject({
      employer_id: 'biz',
      cv_resume_id: 'r1',
    });
  });

  it('invites by e-mail to an open offer, with its careers-page link', async () => {
    const { service, mail } = make();
    await expect(service.invite('biz', 'cv', 'r1', 'o1')).resolves.toEqual({
      invited: true,
    });
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.to).toBe('awa@example.com');
    expect(sent.html).toContain('/carrieres/kamoa/RBT-1?source=invitation');
    expect(sent.html).toContain('Bonjour Awa');
  });

  it('invites in English to an offer written in English', async () => {
    const { service, prisma, mail } = make();
    prisma.jobOffer.findFirst.mockResolvedValue({
      title: 'Cashier',
      description:
        'We are looking for a cashier to join our team. You will welcome customers and handle payments.',
      status: 'ACTIVE',
      reference: 'RBT-1',
      employer: { business: { name: 'KAMOA', public_slug: 'kamoa' } },
    });
    await service.invite('biz', 'cv', 'r1', 'o1');
    const sent = mail.sendMail.mock.calls[0][0];
    expect(sent.subject).toBe('KAMOA invites you to apply · Cashier');
    expect(sent.html).toContain('Hello Awa');
    expect(sent.html).toContain('/carrieres/kamoa/RBT-1?source=invitation');
  });

  it('refuses an offer they already applied to, a closed one, and no careers page', async () => {
    const { service, prisma } = make();
    await expect(
      service.invite('biz', 'external', 'e1', 'o-old'),
    ).rejects.toBeInstanceOf(ConflictException);
    prisma.jobOffer.findFirst.mockResolvedValueOnce({
      title: 'x',
      status: 'FILLED',
      reference: 'R',
      employer: { business: { name: 'K', public_slug: 'k' } },
    });
    await expect(
      service.invite('biz', 'cv', 'r1', 'o1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    prisma.jobOffer.findFirst.mockResolvedValueOnce({
      title: 'x',
      status: 'ACTIVE',
      reference: 'R',
      employer: { business: { name: 'K', public_slug: null } },
    });
    await expect(
      service.invite('biz', 'cv', 'r1', 'o1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
