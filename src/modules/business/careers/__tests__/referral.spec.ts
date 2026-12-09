import {
  newReferrerCode,
  REFERRAL_SOURCE,
  REFERRER_CODE_LENGTH,
  referrerCodeOf,
  referrerSource,
  resolveReferral,
} from '../referral';

const db = (found: { id: string } | null) => {
  const findFirst = jest.fn().mockResolvedValue(found);
  return { db: { businessReferrer: { findFirst } } as never, findFirst };
};

describe('cooptation links', () => {
  it('draws codes a link and the apply form accept', () => {
    for (let i = 0; i < 50; i++) {
      const code = newReferrerCode();
      expect(code).toHaveLength(REFERRER_CODE_LENGTH);
      expect(code).not.toMatch(/[01ilo]/);
      const source = referrerSource(code);
      // The careers form's own rule for `?source=` (candidate-source.ts, apply.dto.ts).
      expect(source).toMatch(/^[a-z0-9-]{1,30}$/);
      expect(referrerCodeOf(source)).toBe(code);
    }
  });

  it('reads a code only from a ref- source', () => {
    expect(referrerCodeOf('linkedin')).toBeNull();
    expect(referrerCodeOf('ref-abc')).toBeNull();
    expect(referrerCodeOf(null)).toBeNull();
    expect(referrerCodeOf('ref-abcdefgh')).toBe('abcdefgh');
  });

  it('names the referrer still on this business’s list', async () => {
    const { db: d, findFirst } = db({ id: 'r1' });
    await expect(resolveReferral(d, 'b1', 'ref-abcdefgh')).resolves.toEqual({
      source: REFERRAL_SOURCE,
      referrerId: 'r1',
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { code: 'abcdefgh', business_id: 'b1', archived_at: null },
      }),
    );
  });

  it('keeps a removed or foreign link as cooptation, nobody named', async () => {
    const { db: d } = db(null);
    await expect(resolveReferral(d, 'b1', 'ref-abcdefgh')).resolves.toEqual({
      source: REFERRAL_SOURCE,
      referrerId: null,
    });
  });

  it('leaves any other source as it came, without asking the database', async () => {
    const { db: d, findFirst } = db({ id: 'r1' });
    await expect(resolveReferral(d, 'b1', 'whatsapp')).resolves.toEqual({
      source: 'whatsapp',
      referrerId: null,
    });
    await expect(resolveReferral(d, 'b1', undefined)).resolves.toEqual({
      source: null,
      referrerId: null,
    });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('reads a French key from a page opened before 2026-12-09 in English', async () => {
    const { db: d } = db(null);
    expect(REFERRAL_SOURCE).toBe('referral');
    for (const [fr, en] of [
      ['alerte', 'alert'],
      ['carrieres', 'careers'],
      ['cooptation', 'referral'],
    ]) {
      await expect(resolveReferral(d, 'b1', fr)).resolves.toEqual({
        source: en,
        referrerId: null,
      });
    }
  });
});
