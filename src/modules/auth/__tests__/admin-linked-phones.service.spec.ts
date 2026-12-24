import { createHash } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  AdminLinkedPhonesService,
  MAX_LINKED_PHONES,
} from '../admin-linked-phones.service';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const future = () => new Date(Date.now() + 60_000);
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function makePrisma() {
  return {
    user: { findUnique: jest.fn() },
    adminLinkedPhone: {
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      delete: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
  };
}

describe('AdminLinkedPhonesService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: AdminLinkedPhonesService;

  beforeEach(() => {
    prisma = makePrisma();
    service = new AdminLinkedPhonesService(prisma as any);
  });

  describe('link()', () => {
    it('needs two-step sign-in: a link is useless without it', async () => {
      prisma.user.findUnique.mockResolvedValue({ totp_enabled: false });
      await expect(service.link('u-1', {})).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.adminLinkedPhone.create).not.toHaveBeenCalled();
    });

    it('stores only the hash of the secret, for 90 days, with what the phone looked like', async () => {
      prisma.user.findUnique.mockResolvedValue({ totp_enabled: true });
      const { token } = await service.link('u-1', {
        userAgent: IPHONE,
        ip: '41.202.17.88',
        country: 'CG',
        city: 'Brazzaville',
      });
      expect(token.length).toBeGreaterThanOrEqual(40);
      const data = prisma.adminLinkedPhone.create.mock.calls[0][0].data;
      expect(data.token_hash).toBe(sha(token));
      expect(JSON.stringify(data)).not.toContain(token);
      expect(data).toMatchObject({
        user_id: 'u-1',
        browser: 'Safari',
        os: 'iPhone',
        country: 'CG',
        city: 'Brazzaville',
      });
      const days = (data.expires_at.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(89.9);
      expect(days).toBeLessThanOrEqual(90);
    });

    it('keeps the existing link when this phone is already linked to the same admin', async () => {
      prisma.user.findUnique.mockResolvedValue({ totp_enabled: true });
      prisma.adminLinkedPhone.findUnique.mockResolvedValue({
        id: 'p-1',
        user_id: 'u-1',
        expires_at: future(),
        user: { is_active: true, deleted_at: null },
      });
      const { token } = await service.link('u-1', {}, 'old-secret');
      expect(token).toBe('old-secret');
      expect(prisma.adminLinkedPhone.create).not.toHaveBeenCalled();
    });

    it(`stops at ${MAX_LINKED_PHONES} phones`, async () => {
      prisma.user.findUnique.mockResolvedValue({ totp_enabled: true });
      prisma.adminLinkedPhone.count.mockResolvedValue(MAX_LINKED_PHONES);
      await expect(service.link('u-1', {})).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('resolve()', () => {
    it('finds the admin of a live link by the hash of the cookie', async () => {
      prisma.adminLinkedPhone.findUnique.mockResolvedValue({
        id: 'p-1',
        user_id: 'u-1',
        expires_at: future(),
        user: { is_active: true, deleted_at: null },
      });
      await expect(service.resolve('secret')).resolves.toEqual({
        phoneId: 'p-1',
        userId: 'u-1',
      });
      expect(prisma.adminLinkedPhone.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { token_hash: sha('secret') } }),
      );
    });

    it.each([
      ['no cookie', undefined, null],
      ['unknown', 'secret', null],
      [
        'expired',
        'secret',
        {
          id: 'p-1',
          user_id: 'u-1',
          expires_at: new Date(Date.now() - 1000),
          user: { is_active: true, deleted_at: null },
        },
      ],
      [
        'deactivated admin',
        'secret',
        {
          id: 'p-1',
          user_id: 'u-1',
          expires_at: future(),
          user: { is_active: false, deleted_at: null },
        },
      ],
      [
        'archived admin',
        'secret',
        {
          id: 'p-1',
          user_id: 'u-1',
          expires_at: future(),
          user: { is_active: true, deleted_at: new Date() },
        },
      ],
    ])('is null for %s', async (_label, token, row) => {
      prisma.adminLinkedPhone.findUnique.mockResolvedValue(row);
      await expect(service.resolve(token)).resolves.toBeNull();
    });
  });

  describe('list() and remove()', () => {
    const row = (id: string, token: string) => ({
      id,
      token_hash: sha(token),
      browser: 'Safari',
      os: 'iPhone',
      country: 'CG',
      city: null,
      created_at: new Date('2026-12-01T10:00:00Z'),
      last_used_at: null,
      expires_at: future(),
    });

    it('marks the phone the request came from, and never returns the hash', async () => {
      prisma.adminLinkedPhone.findMany.mockResolvedValue([
        row('p-1', 'a'),
        row('p-2', 'b'),
      ]);
      const phones = await service.list('u-1', 'b');
      expect(phones.map((p) => [p.id, p.current])).toEqual([
        ['p-1', false],
        ['p-2', true],
      ]);
      expect(JSON.stringify(phones)).not.toContain(sha('a'));
    });

    it("cannot remove another admin's phone", async () => {
      prisma.adminLinkedPhone.findFirst.mockResolvedValue(null);
      await expect(service.remove('u-1', 'p-9')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.adminLinkedPhone.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'p-9', user_id: 'u-1' } }),
      );
      expect(prisma.adminLinkedPhone.delete).not.toHaveBeenCalled();
    });

    it('says when the removed phone is the one asking', async () => {
      prisma.adminLinkedPhone.findFirst.mockResolvedValue(row('p-1', 'a'));
      const result = await service.remove('u-1', 'p-1', 'a');
      expect(result.removedCurrent).toBe(true);
      expect(prisma.adminLinkedPhone.delete).toHaveBeenCalledWith({
        where: { id: 'p-1' },
      });
    });
  });
});
