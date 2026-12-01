import {
  canonicalPhone,
  pickProfile,
  profileIdForEmail,
  profileIdForPhone,
  setActiveProfile,
  setPersonEmail,
  siblingProfileIds,
} from '../person';

const at = (iso: string) => new Date(iso);
const profile = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  deleted_at: null as Date | null,
  created_at: at('2026-01-01'),
  ...over,
});

describe('pickProfile', () => {
  const worker = profile('w', { created_at: at('2026-01-01') });
  const employer = profile('e', { created_at: at('2026-06-01') });

  it('is the primary profile, the first created, with none chosen', () => {
    expect(pickProfile(null, [employer, worker])).toBe('w');
  });

  it('is the chosen profile while it is live', () => {
    expect(pickProfile('e', [worker, employer])).toBe('e');
  });

  it('falls back to the primary one when the chosen one is gone', () => {
    expect(pickProfile('gone', [worker, employer])).toBe('w');
    expect(
      pickProfile('e', [worker, { ...employer, deleted_at: at('2026-11-02') }]),
    ).toBe('w');
  });

  it('makes the other profile primary once the first is archived', () => {
    expect(
      pickProfile(null, [
        { ...worker, deleted_at: at('2026-11-02') },
        employer,
      ]),
    ).toBe('e');
  });

  it('still answers with an archived profile when nothing is live', () => {
    expect(
      pickProfile(null, [profile('w', { deleted_at: at('2026-11-02') })]),
    ).toBe('w');
    expect(pickProfile(null, [])).toBeNull();
  });
});

describe('profileIdForPhone', () => {
  function db(person: unknown, legacy: unknown[] = []) {
    return {
      person: { findUnique: jest.fn().mockResolvedValue(person) },
      profile: { findMany: jest.fn().mockResolvedValue(legacy) },
    };
  }
  const both = {
    active_profile_id: 'e',
    profiles: [
      profile('w', { created_at: at('2026-01-01') }),
      profile('e', { created_at: at('2026-06-01') }),
    ],
  };

  it('signs in on the primary profile, whatever was switched to', async () => {
    const d = db(both);
    await expect(
      profileIdForPhone(d as never, '00242 06-123 45 67'),
    ).resolves.toBe('w');
    expect(d.person.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { phone: '+242061234567' } }),
    );
    expect(d.profile.findMany).not.toHaveBeenCalled();
  });

  it('gives the bot the profile last switched to', async () => {
    await expect(
      profileIdForPhone(db(both) as never, '+242061234567', 'active'),
    ).resolves.toBe('e');
  });

  it('falls back to a profile holding the number in another spelling', async () => {
    const d = db(null, [profile('w')]);
    await expect(profileIdForPhone(d as never, '242061234567')).resolves.toBe(
      'w',
    );
    expect(d.profile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phone: { in: ['242061234567', '+242061234567'] } },
      }),
    );
  });

  it('is nobody for an unknown or empty number', async () => {
    await expect(
      profileIdForPhone(db(null) as never, '+242000'),
    ).resolves.toBeNull();
    await expect(
      profileIdForPhone(db(null) as never, '  '),
    ).resolves.toBeNull();
  });
});

describe('the other helpers', () => {
  it('writes numbers as toE164 does', () => {
    expect(canonicalPhone('whatsapp:+242 06 123 45 67')).toBe('+242061234567');
  });

  it("lists the person's other live profiles", async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 'e' }]);
    await expect(
      siblingProfileIds({ profile: { findMany } } as never, 'w'),
    ).resolves.toEqual(['e']);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        id: { not: 'w' },
        deleted_at: null,
        person: { profiles: { some: { id: 'w' } } },
      },
      select: { id: true },
    });
  });

  it('records the profile last used only when it changes', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    await setActiveProfile({ person: { updateMany } } as never, 'e');
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        profiles: { some: { id: 'e' } },
        OR: [{ active_profile_id: null }, { active_profile_id: { not: 'e' } }],
      },
      data: { active_profile_id: 'e' },
    });
  });
});

describe('profileIdForEmail', () => {
  const db = (person: unknown, legacy: unknown[] = []) =>
    ({
      person: { findUnique: jest.fn().mockResolvedValue(person) },
      profile: { findMany: jest.fn().mockResolvedValue(legacy) },
    }) as any;

  it("signs an address in as its person's primary profile", async () => {
    const d = db({
      profiles: [
        profile('e', { created_at: at('2026-06-01') }),
        profile('w', { created_at: at('2026-01-01') }),
      ],
    });
    await expect(profileIdForEmail(d, ' Awa@Example.com ')).resolves.toBe('w');
    expect(d.person.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: 'awa@example.com' } }),
    );
  });

  it('falls back to the profiles for an address its person lacks', async () => {
    const d = db(null, [profile('p')]);
    await expect(profileIdForEmail(d, 'awa@example.com')).resolves.toBe('p');
  });

  it('is nobody for no address', async () => {
    await expect(profileIdForEmail(db(null), '  ')).resolves.toBeNull();
  });
});

describe('setPersonEmail', () => {
  it("writes the person's address and every profile's copy, normalised", async () => {
    const d = {
      person: { update: jest.fn().mockResolvedValue({}) },
      profile: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    } as any;

    await setPersonEmail(d, 'person-1', ' Awa@Example.com ');

    expect(d.person.update).toHaveBeenCalledWith({
      where: { id: 'person-1' },
      data: { email: 'awa@example.com' },
    });
    expect(d.profile.updateMany).toHaveBeenCalledWith({
      where: { person_id: 'person-1' },
      data: { email: 'awa@example.com' },
    });
  });

  it('clears it for both on an empty address', async () => {
    const d = {
      person: { update: jest.fn().mockResolvedValue({}) },
      profile: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    } as any;

    await setPersonEmail(d, 'person-1', '');

    expect(d.person.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { email: null } }),
    );
  });
});
