import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EmploymentType } from '@prisma/client';
import { alertOfToken, alertToken } from '../alert-link';
import { CareersAlertsService } from '../careers-alerts.service';
import {
  alertDigestEmail,
  alertDigestSubject,
  DIGEST_MAX_LISTED,
  type DigestOffer,
} from '../../../mail/templates/careers-alert';

const ID = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';
const OTHER = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
const CAT = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-12-08T07:00:00Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const env = process.env.JWT_SECRET;
beforeAll(() => {
  process.env.JWT_SECRET = 'test-secret';
});
afterAll(() => {
  process.env.JWT_SECRET = env;
});

describe('alert links', () => {
  it('read back the alert they were made for, for their own use only', () => {
    expect(alertOfToken('confirm', alertToken('confirm', ID))).toBe(ID);
    expect(alertOfToken('stop', alertToken('stop', ID))).toBe(ID);
    // A confirmation link can't stop anything, and the other way round.
    expect(alertOfToken('stop', alertToken('confirm', ID))).toBeNull();
    expect(alertOfToken('confirm', alertToken('stop', ID))).toBeNull();
  });

  it('refuse a link bent to another alert or altered', () => {
    const [, sig] = alertToken('stop', ID).split('.');
    expect(alertOfToken('stop', `${OTHER}.${sig}`)).toBeNull();
    expect(alertOfToken('stop', `${ID}.${sig.slice(1)}x`)).toBeNull();
    expect(alertOfToken('stop', ID)).toBeNull();
    expect(alertOfToken('stop', 'nope.abc')).toBeNull();
  });
});

describe('the digest e-mail', () => {
  const offer = (title: string): DigestOffer => ({
    title,
    url: `https://business.rabotka.work/carrieres/acme/${title}`,
    employmentType: EmploymentType.CDI,
    isRemote: false,
    city: 'Brazzaville',
    countryName: 'Congo',
  });

  it('names the offer when there is one, counts them otherwise', () => {
    expect(alertDigestSubject('Acme', [offer('Comptable')], 'fr')).toBe(
      'Acme recrute : Comptable',
    );
    expect(alertDigestSubject('Acme', [offer('A'), offer('B')], 'en')).toBe(
      'Acme: 2 new jobs',
    );
  });

  it('lists ten at most, then points to the page, with a way to stop', () => {
    const offers = Array.from({ length: DIGEST_MAX_LISTED + 3 }, (_, i) =>
      offer(`Poste-${i}`),
    );
    const html = alertDigestEmail({
      businessName: 'Acme <script>',
      offers,
      careersUrl: 'https://business.rabotka.work/carrieres/acme',
      stopUrl: 'https://business.rabotka.work/carrieres/alertes/arreter/x',
      language: 'fr',
    });
    expect(html).toContain('Poste-9');
    expect(html).not.toContain('Poste-10');
    expect(html).toContain('Et 3 autres sur sa page carrières.');
    expect(html).toContain('Ne plus recevoir ces e-mails');
    expect(html).toContain('Brazzaville, Congo · CDI');
    expect(html).not.toContain('<script>');
  });
});

describe('CareersAlertsService', () => {
  const business = {
    id: 'b1',
    profile_id: 'p1',
    name: 'Acme',
    description: 'Nous recrutons à Brazzaville.',
    public_slug: 'acme',
  };

  function setup(alert: Record<string, unknown> | null = null) {
    const prisma = {
      business: { findFirst: jest.fn().mockResolvedValue(business) },
      jobOffer: { findMany: jest.fn().mockResolvedValue([]) },
      careersAlert: {
        findUnique: jest.fn().mockResolvedValue(alert),
        upsert: jest.fn().mockResolvedValue({ id: ID }),
        update: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const mail = { sendMail: jest.fn().mockResolvedValue({ jobId: '1' }) };
    const layout = { wrap: jest.fn((html: string) => Promise.resolve(html)) };
    const service = new CareersAlertsService(
      prisma as never,
      mail as never,
      layout as never,
    );
    return { service, prisma, mail };
  }

  describe('subscribe', () => {
    it('saves the address lower-cased and sends the confirmation', async () => {
      const { service, prisma, mail } = setup();
      await expect(
        service.subscribe('acme', { email: ' Ada@Example.com ' }, NOW),
      ).resolves.toEqual({ sent: true });
      expect(prisma.careersAlert.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            email: 'ada@example.com',
            category_id: null,
            confirm_sent_at: NOW,
          }),
        }),
      );
      const sent = mail.sendMail.mock.calls[0][0];
      expect(sent.to).toBe('ada@example.com');
      expect(sent.html).toContain(
        `/carrieres/alertes/confirmer/${alertToken('confirm', ID)}`,
      );
    });

    it('answers the same, and sends nothing, for an address already confirmed', async () => {
      const { service, prisma, mail } = setup({
        id: ID,
        confirmed_at: ago(48),
        confirm_sent_at: ago(49),
      });
      await expect(
        service.subscribe('acme', { email: 'ada@example.com' }, NOW),
      ).resolves.toEqual({ sent: true });
      expect(prisma.careersAlert.upsert).not.toHaveBeenCalled();
      expect(mail.sendMail).not.toHaveBeenCalled();
    });

    it('sends one confirmation an hour at most', async () => {
      const { service, mail } = setup({
        id: ID,
        confirmed_at: null,
        confirm_sent_at: new Date(NOW.getTime() - 10 * 60_000),
      });
      await service.subscribe('acme', { email: 'ada@example.com' }, NOW);
      expect(mail.sendMail).not.toHaveBeenCalled();

      const later = setup({
        id: ID,
        confirmed_at: null,
        confirm_sent_at: ago(2),
      });
      await later.service.subscribe('acme', { email: 'ada@example.com' }, NOW);
      expect(later.mail.sendMail).toHaveBeenCalledTimes(1);
    });

    it('only takes a métier the business recruits for', async () => {
      const { service, prisma } = setup();
      prisma.jobOffer.findMany.mockResolvedValue([
        { category: { id: CAT, name: 'Comptabilité' } },
      ]);
      await expect(
        service.subscribe('acme', { email: 'a@b.co', categoryId: OTHER }, NOW),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.subscribe(
        'acme',
        { email: 'a@b.co', categoryId: CAT },
        NOW,
      );
      expect(prisma.careersAlert.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ category_id: CAT }),
        }),
      );
    });

    it('has no form for a business that is not live', async () => {
      const { service, prisma } = setup();
      prisma.business.findFirst.mockResolvedValue(null);
      await expect(
        service.subscribe('ghost', { email: 'a@b.co' }, NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('confirm and stop', () => {
    it('confirms once, starting the digests from now', async () => {
      const { service, prisma } = setup({
        id: ID,
        confirmed_at: null,
        business: { name: 'Acme', public_slug: 'acme' },
      });
      await expect(
        service.confirm(alertToken('confirm', ID), NOW),
      ).resolves.toEqual({
        confirmed: true,
        businessName: 'Acme',
        slug: 'acme',
      });
      expect(prisma.careersAlert.update).toHaveBeenCalledWith({
        where: { id: ID },
        data: { confirmed_at: NOW, last_sent_at: NOW },
      });
    });

    it('refuses a stop link as a confirmation, and a link whose alert is gone', async () => {
      const { service } = setup(null);
      await expect(
        service.confirm(alertToken('stop', ID)),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.confirm(alertToken('confirm', ID)),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deletes the alert, and says the same the second time', async () => {
      const { service, prisma } = setup({ business: { name: 'Acme' } });
      await expect(service.stop(alertToken('stop', ID))).resolves.toEqual({
        stopped: true,
        businessName: 'Acme',
      });
      expect(prisma.careersAlert.deleteMany).toHaveBeenCalledWith({
        where: { id: ID },
      });
      prisma.careersAlert.findUnique.mockResolvedValue(null);
      await expect(service.stop(alertToken('stop', ID))).resolves.toEqual({
        stopped: true,
        businessName: null,
      });
      await expect(
        service.stop(alertToken('confirm', ID)),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('sendDigests', () => {
    const offer = (ref: string, hoursAgo: number, category: string | null) => ({
      reference: ref,
      title: `Poste ${ref}`,
      employment_type: EmploymentType.CDD,
      is_remote: false,
      city: 'Pointe-Noire',
      country_name: 'Congo',
      category_id: category,
      created_at: ago(hoursAgo),
    });

    it('sends each alert what is new since its last e-mail, in its métier', async () => {
      const { service, prisma, mail } = setup();
      prisma.careersAlert.groupBy.mockResolvedValue([{ business_id: 'b1' }]);
      prisma.careersAlert.findMany
        .mockResolvedValueOnce([
          // Everything since yesterday's digest.
          {
            id: 'a1',
            email: 'a@x.co',
            category_id: null,
            confirmed_at: ago(100),
            last_sent_at: ago(24),
          },
          // Only its métier.
          {
            id: 'a2',
            email: 'b@x.co',
            category_id: CAT,
            confirmed_at: ago(100),
            last_sent_at: ago(24),
          },
          // Confirmed an hour ago: older offers are not news to it.
          {
            id: 'a3',
            email: 'c@x.co',
            category_id: null,
            confirmed_at: ago(1),
            last_sent_at: ago(1),
          },
        ])
        .mockResolvedValueOnce([]);
      prisma.jobOffer.findMany.mockResolvedValue([
        offer('R2', 5, CAT),
        offer('R1', 10, null),
      ]);

      await expect(service.sendDigests(NOW)).resolves.toBe(2);

      // The cursor moves for those written to, before the mail goes.
      expect(prisma.careersAlert.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['a1', 'a2'] } },
        data: { last_sent_at: NOW },
      });
      const byTo = Object.fromEntries(
        mail.sendMail.mock.calls.map(([m]) => [m.to, m]),
      );
      expect(byTo['a@x.co'].subject).toBe('Acme : 2 nouvelles offres');
      expect(byTo['b@x.co'].subject).toBe('Acme recrute : Poste R2');
      expect(byTo['c@x.co']).toBeUndefined();
      expect(byTo['a@x.co'].html).toContain('/carrieres/acme/R2?source=alerte');
      expect(byTo['a@x.co'].headers['List-Unsubscribe']).toContain(
        `/public/careers/alerts/${alertToken('stop', 'a1')}/stop`,
      );
      expect(byTo['a@x.co'].headers['List-Unsubscribe-Post']).toBe(
        'List-Unsubscribe=One-Click',
      );
      // Unconfirmed sign-ups older than a week go.
      expect(prisma.careersAlert.deleteMany).toHaveBeenCalledWith({
        where: {
          confirmed_at: null,
          created_at: { lt: new Date(NOW.getTime() - 7 * 86_400_000) },
        },
      });
    });

    it('sends nothing for a business no longer live', async () => {
      const { service, prisma, mail } = setup();
      prisma.careersAlert.groupBy.mockResolvedValue([{ business_id: 'b1' }]);
      prisma.business.findFirst.mockResolvedValue(null);
      await expect(service.sendDigests(NOW)).resolves.toBe(0);
      expect(mail.sendMail).not.toHaveBeenCalled();
    });
  });
});
