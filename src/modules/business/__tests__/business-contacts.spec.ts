import { BusinessContactsService } from '../business-contacts.service';

const worker = (first: string, direct_phone: string | null = null) => ({
  first_name: first,
  last_name: 'K.',
  avatar_url: null,
  phone: '+242060000000',
  direct_phone,
  email: null,
  city: 'Brazzaville',
  category: { name: 'Nettoyage' },
});

describe('BusinessContactsService', () => {
  it('lists each worker once, latest unlock first, with every live offer', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        worker_id: 'w1',
        origin: 'MISSION',
        unlocked_at: new Date('2026-10-20'),
        job_offer: { id: 'o2', title: 'Serveur', deleted_at: null },
        worker: worker('Awa'),
      },
      {
        worker_id: 'w2',
        origin: 'DIRECT',
        unlocked_at: new Date('2026-10-10'),
        job_offer: null,
        worker: worker('Paul'),
      },
      {
        worker_id: 'w1',
        origin: 'MISSION',
        unlocked_at: new Date('2026-10-01'),
        job_offer: { id: 'o1', title: 'Agent', deleted_at: null },
        worker: worker('Awa'),
      },
      {
        worker_id: 'w1',
        origin: 'MISSION',
        unlocked_at: new Date('2026-09-01'),
        job_offer: { id: 'o0', title: 'Supprimée', deleted_at: new Date() },
        worker: worker('Awa'),
      },
    ]);
    const service = new BusinessContactsService(
      { contactRecord: { findMany } } as never,
      {} as never,
    );

    const list = await service.list('biz');

    // A worker archived or banned leaves the list; a suspended one stays.
    expect(findMany.mock.calls[0][0].where).toEqual({
      employer_id: 'biz',
      worker: { deleted_at: null, status: { not: 'BANNED' } },
    });
    expect(list.map((c) => c.workerId)).toEqual(['w1', 'w2']);
    expect(list[0].unlockedAt).toBe('2026-10-20T00:00:00.000Z');
    expect(list[0].offers.map((o) => o.id)).toEqual(['o2', 'o1']);
    expect(list[1].offers).toEqual([]);
  });

  it('lists every contact obtained, with no cap and whatever the plan', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    // Any call on the plan would throw: an ended plan must not hide contacts.
    const subscriptions = new Proxy(
      {},
      {
        get: () => {
          throw new Error('the plan was consulted');
        },
      },
    );
    const service = new BusinessContactsService(
      { contactRecord: { findMany } } as never,
      subscriptions as never,
    );

    await expect(service.list('biz')).resolves.toEqual([]);
    expect(findMany.mock.calls[0][0]).not.toHaveProperty('take');
  });

  it('gives the call number apart from the WhatsApp one, only when it differs', async () => {
    const at = new Date('2026-10-20');
    const findMany = jest.fn().mockResolvedValue([
      {
        worker_id: 'w1',
        origin: 'DIRECT',
        unlocked_at: at,
        job_offer: null,
        worker: worker('Awa', '+242050000000'),
      },
      {
        worker_id: 'w2',
        origin: 'DIRECT',
        unlocked_at: at,
        job_offer: null,
        worker: worker('Paul', '+242060000000'),
      },
    ]);
    const service = new BusinessContactsService(
      { contactRecord: { findMany } } as never,
      {} as never,
    );

    const [awa, paul] = await service.list('biz');

    expect(awa).toMatchObject({
      phone: '+242060000000',
      directPhone: '+242050000000',
    });
    expect(paul.directPhone).toBeNull();
  });

  describe('unlock', () => {
    const record = {
      worker_id: 'w1',
      origin: 'DIRECT',
      unlocked_at: new Date('2026-10-26'),
      job_offer: null,
      worker: worker('Awa'),
    };
    const setup = (opts: {
      existing?: boolean;
      covered?: boolean;
      worker?: boolean;
      applicant?: boolean;
      status?: string;
      businessCountry?: string | null;
      workerCountry?: string | null;
    }) => {
      const findMany = jest
        .fn()
        .mockResolvedValueOnce(opts.existing ? [record] : [])
        .mockResolvedValue([record]);
      const create = jest.fn();
      const prisma = {
        contactRecord: { findMany, create },
        profile: {
          findUnique: jest.fn().mockResolvedValue({
            status: opts.status ?? 'ACTIVE',
            suspension_reason: null,
            country_code: opts.businessCountry ?? null,
            business: { country_code: opts.businessCountry ?? null },
          }),
          findFirst: jest
            .fn()
            .mockResolvedValue(
              opts.worker === false
                ? null
                : { id: 'w1', country_code: opts.workerCountry ?? null },
            ),
        },
        application: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              opts.applicant
                ? [{ id: 'a1', worker_id: 'w1', job_offer_id: 'o1' }]
                : [],
            ),
        },
        $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
          fn({ contactRecord: { create } }),
      };
      const subs = {
        assertFeature: jest.fn(),
        consumeDirectUnlock: jest.fn().mockResolvedValue(opts.covered ?? true),
      };
      return {
        service: new BusinessContactsService(prisma as never, subs as never),
        create,
        subs,
      };
    };

    it('reveals a worker on one unit of the quota', async () => {
      const { service, create, subs } = setup({});
      const res = await service.unlock('biz', 'w1');
      expect(create.mock.calls[0][0].data).toMatchObject({
        employer_id: 'biz',
        worker_id: 'w1',
        origin: 'DIRECT',
        amount: 0,
      });
      expect(subs.consumeDirectUnlock).toHaveBeenCalledWith(
        'biz',
        create.mock.calls[0][0].data.id,
        expect.anything(),
      );
      expect(res).toMatchObject({
        spent: true,
        contact: { workerId: 'w1', phone: '+242060000000' },
      });
    });

    it('opens an applicant without the search feature nor a contact spent', async () => {
      const { service, create, subs } = setup({
        applicant: true,
        covered: false,
      });
      expect(await service.unlock('biz', 'w1')).toMatchObject({
        spent: false,
        contact: { workerId: 'w1', phone: '+242060000000' },
      });
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0][0].data).toMatchObject({
        origin: 'DIRECT',
        amount: 0,
        application_id: 'a1',
        job_offer_id: 'o1',
      });
      expect(subs.assertFeature).not.toHaveBeenCalled();
      expect(subs.consumeDirectUnlock).not.toHaveBeenCalled();
    });

    it('gives an already unlocked worker back without spending', async () => {
      const { service, create, subs } = setup({ existing: true });
      expect(await service.unlock('biz', 'w1')).toMatchObject({ spent: false });
      expect(create).not.toHaveBeenCalled();
      expect(subs.assertFeature).not.toHaveBeenCalled();
    });

    it.each(['SUSPENDED', 'BANNED'])(
      'reveals nobody new to a %s business, applicant or not',
      async (status) => {
        for (const applicant of [false, true]) {
          const { service, create } = setup({ status, applicant });
          await expect(service.unlock('biz', 'w1')).rejects.toMatchObject({
            response: { code: 'ACCOUNT_NOT_ACTIVE', accountStatus: status },
          });
          expect(create).not.toHaveBeenCalled();
        }
      },
    );

    it('still gives a blocked business the contacts it already has', async () => {
      const { service } = setup({ existing: true, status: 'SUSPENDED' });
      expect(await service.unlock('biz', 'w1')).toMatchObject({ spent: false });
    });

    describe('country', () => {
      it("reveals a worker of the business's own country", async () => {
        const { service, create } = setup({
          businessCountry: 'CG',
          workerCountry: 'CG',
        });
        await service.unlock('biz', 'w1');
        expect(create).toHaveBeenCalledTimes(1);
      });

      it('refuses a worker of another country by default, spending nothing', async () => {
        const { service, create, subs } = setup({
          businessCountry: 'CG',
          workerCountry: 'CD',
        });
        await expect(service.unlock('biz', 'w1')).rejects.toThrow('autre pays');
        expect(create).not.toHaveBeenCalled();
        expect(subs.consumeDirectUnlock).not.toHaveBeenCalled();
      });

      it('reveals them once the business searched that country, explicitly', async () => {
        for (const request of [{ countries: ['CD'] }, { allCountries: true }]) {
          const { service, create } = setup({
            businessCountry: 'CG',
            workerCountry: 'CD',
          });
          await service.unlock('biz', 'w1', request);
          expect(create).toHaveBeenCalledTimes(1);
        }
      });

      it('still refuses when the filter names other countries than theirs', async () => {
        const { service } = setup({
          businessCountry: 'CG',
          workerCountry: 'CD',
        });
        await expect(
          service.unlock('biz', 'w1', { countries: ['CM'] }),
        ).rejects.toThrow('autre pays');
      });

      it('reveals a worker with no country', async () => {
        const { service, create } = setup({
          businessCountry: 'CG',
          workerCountry: null,
        });
        await service.unlock('biz', 'w1');
        expect(create).toHaveBeenCalledTimes(1);
      });

      it('opens an applicant from another country: they came to it', async () => {
        const { service, create } = setup({
          businessCountry: 'CG',
          workerCountry: 'CD',
          applicant: true,
        });
        await service.unlock('biz', 'w1');
        expect(create).toHaveBeenCalledTimes(1);
      });
    });

    it('refuses past the quota, and an inactive worker', async () => {
      await expect(
        setup({ covered: false }).service.unlock('biz', 'w1'),
      ).rejects.toThrow('contacts inclus');
      await expect(
        setup({ worker: false }).service.unlock('biz', 'w1'),
      ).rejects.toThrow('plus actif');
    });
  });
});
