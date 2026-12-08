import { alsoApplied, emailKey, phoneKey } from '../also-applied';

const other = (
  id: string,
  jobOfferId: string,
  at: string,
  contact: { email?: string; phone?: string },
) => ({
  id,
  jobOfferId,
  offerTitle: `Offre ${jobOfferId}`,
  appliedAt: new Date(at),
  email: contact.email ?? null,
  phone: contact.phone ?? null,
});

describe('also applied', () => {
  it('matches a number typed with its country code and one read off a CV', () => {
    expect(phoneKey('+242 06 123 45 67')).toBe(phoneKey('06 123 45 67'));
    expect(phoneKey('+243 812 345 678')).toBe(phoneKey('0812345678'));
    expect(phoneKey('1234567')).toBeNull();
    expect(phoneKey(null)).toBeNull();
  });

  it('matches an e-mail whatever its case', () => {
    expect(emailKey(' Awa@Example.com ')).toBe('awa@example.com');
    expect(emailKey('pas un email')).toBeNull();
  });

  it('lists the other offers, newest first, once each, never their own', () => {
    const map = alsoApplied(
      [{ id: 'a', jobOfferId: 'o1', email: 'awa@example.com', phone: null }],
      [
        other('a', 'o1', '2026-12-01', { email: 'awa@example.com' }),
        other('b', 'o1', '2026-12-02', { email: 'AWA@example.com' }),
        other('c', 'o2', '2026-03-10', { email: 'awa@example.com' }),
        other('d', 'o3', '2026-11-05', { email: 'awa@example.com' }),
        other('e', 'o3', '2026-11-06', { email: 'awa@example.com' }),
        other('f', 'o4', '2026-12-05', { email: 'someone@example.com' }),
      ],
    );
    expect(map.get('a')).toEqual([
      {
        offerId: 'o3',
        offerTitle: 'Offre o3',
        appliedAt: new Date('2026-11-06').toISOString(),
      },
      {
        offerId: 'o2',
        offerTitle: 'Offre o2',
        appliedAt: new Date('2026-03-10').toISOString(),
      },
    ]);
  });

  it('finds an imported CV by its number, and stops at three offers', () => {
    const map = alsoApplied(
      [
        { id: 'a', jobOfferId: 'o1', email: null, phone: '+242061234567' },
        { id: 'z', jobOfferId: 'o1', email: null, phone: null },
      ],
      ['o2', 'o3', 'o4', 'o5'].map((o, i) =>
        other(`x${i}`, o, `2026-0${i + 1}-01`, { phone: '06 123 45 67' }),
      ),
    );
    expect(map.get('a')?.map((x) => x.offerId)).toEqual(['o5', 'o4', 'o3']);
    expect(map.has('z')).toBe(false);
  });
});
