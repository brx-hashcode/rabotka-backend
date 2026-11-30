import { applyAdminStatusToSiblings } from '../person-status';

type Sibling = {
  id: string;
  status: string;
  suspension_source: string | null;
  verification_status: string;
};

function tx(siblings: Sibling[]) {
  return {
    profile: {
      findMany: jest.fn().mockResolvedValue(siblings),
      update: jest.fn().mockResolvedValue({}),
    },
  };
}

const employer = (over: Partial<Sibling> = {}): Sibling => ({
  id: 'e',
  status: 'ACTIVE',
  suspension_source: null,
  verification_status: 'VERIFIED',
  ...over,
});

describe("an admin's decision covers the person's other account", () => {
  it('looks for the live sibling of the same person', async () => {
    const t = tx([]);
    await applyAdminStatusToSiblings(t as never, 'w', 'BANNED', null);
    expect(t.profile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { not: 'w' },
          deleted_at: null,
          person: { profiles: { some: { id: 'w' } } },
        },
      }),
    );
    expect(t.profile.update).not.toHaveBeenCalled();
  });

  it('suspends an active or pending sibling, with the same reason', async () => {
    for (const status of ['ACTIVE', 'PENDING_ACTIVATION']) {
      const t = tx([employer({ status })]);
      await applyAdminStatusToSiblings(t as never, 'w', 'SUSPENDED', 'Fraude');
      expect(t.profile.update).toHaveBeenCalledWith({
        where: { id: 'e' },
        data: expect.objectContaining({
          status: 'SUSPENDED',
          suspension_reason: 'Fraude',
          suspension_source: 'ADMIN',
        }),
      });
    }
  });

  it('leaves a sibling already suspended or banned as it is', async () => {
    const t = tx([
      employer({ status: 'SUSPENDED', suspension_source: 'UNPAID_PENALTIES' }),
    ]);
    await applyAdminStatusToSiblings(t as never, 'w', 'SUSPENDED', 'Fraude');
    expect(t.profile.update).not.toHaveBeenCalled();
  });

  it('bans the sibling, keeping its own suspension', async () => {
    const t = tx([
      employer({ status: 'SUSPENDED', suspension_source: 'UNPAID_PENALTIES' }),
    ]);
    await applyAdminStatusToSiblings(t as never, 'w', 'BANNED', null);
    expect(t.profile.update).toHaveBeenCalledWith({
      where: { id: 'e' },
      data: { status: 'BANNED' },
    });
  });

  describe('lifting', () => {
    it('releases a sibling the admin held: active once verified, else pending', async () => {
      for (const [verification, expected] of [
        ['VERIFIED', 'ACTIVE'],
        ['PENDING', 'PENDING_ACTIVATION'],
      ]) {
        const t = tx([
          employer({
            status: 'SUSPENDED',
            suspension_source: 'ADMIN',
            verification_status: verification,
          }),
        ]);
        await applyAdminStatusToSiblings(t as never, 'w', 'ACTIVE', null);
        expect(t.profile.update).toHaveBeenCalledWith({
          where: { id: 'e' },
          data: {
            status: expected,
            suspension_reason: null,
            suspended_at: null,
            suspension_source: null,
          },
        });
      }
    });

    it('sends a banned worker back to its own penalty suspension', async () => {
      const t = tx([
        employer({ status: 'BANNED', suspension_source: 'UNPAID_PENALTIES' }),
      ]);
      await applyAdminStatusToSiblings(t as never, 'w', 'ACTIVE', null);
      expect(t.profile.update).toHaveBeenCalledWith({
        where: { id: 'e' },
        data: { status: 'SUSPENDED' },
      });
    });

    it('never lifts a suspension the admin did not make', async () => {
      const t = tx([
        employer({
          status: 'SUSPENDED',
          suspension_source: 'REPEATED_CANCELLATIONS',
        }),
      ]);
      await applyAdminStatusToSiblings(t as never, 'w', 'ACTIVE', null);
      expect(t.profile.update).not.toHaveBeenCalled();
    });
  });
});
