import { BasicCvService, basicCvPending } from '../basic-cv.service';

const row = (id: string) => ({
  id,
  cv_storage_key: `k-${id}`,
  cv_storage_bucket: 'b',
  cv_mime_type: 'text/plain',
  job_offer: {
    title: 'Comptable',
    description: 'Comptabilité, Excel et anglais.',
    note: null,
    city: null,
    is_remote: false,
    category: null,
  },
});

function make(rows: ReturnType<typeof row>[]) {
  const prisma: any = {
    externalApplication: {
      findMany: jest.fn().mockResolvedValue(rows),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const storage: any = {
    download: jest.fn((key: string) =>
      key === 'k-gone'
        ? Promise.reject(new Error('no such file'))
        : Promise.resolve({
            body: [Buffer.from('Comptable. Excel. '.repeat(20))],
          }),
    ),
  };
  return { service: new BasicCvService(prisma, storage), prisma };
}

describe('BasicCvService', () => {
  it('scores the waiting CVs of recruiting offers, whatever the plan', async () => {
    const { service, prisma } = make([row('a1')]);
    await expect(service.sweep()).resolves.toBe(1);
    const { where } = prisma.externalApplication.findMany.mock.calls[0][0];
    expect(where).toMatchObject({
      cv_basic_at: null,
      cv_removed_at: null,
      status: 'PENDING',
      job_offer: { status: { in: ['ACTIVE', 'PARTIALLY_FILLED'] } },
    });
    const [, saved] = prisma.externalApplication.updateMany.mock.calls.map(
      ([x]: any) => x,
    );
    // Not if it was deleted meanwhile.
    expect(saved.where).toEqual({ id: 'a1', cv_removed_at: null });
    expect(saved.data.cv_basic.readable).toBe(true);
  });

  it('a file that cannot be fetched holds up nobody, and counts a try', async () => {
    const { service, prisma } = make([row('gone'), row('a2')]);
    await expect(service.sweep()).resolves.toBe(1);
    expect(prisma.externalApplication.updateMany).toHaveBeenCalledWith({
      where: { id: 'gone' },
      data: { cv_basic_tries: { increment: 1 } },
    });
  });

  it('is pending only while it can still come', () => {
    const a = {
      cv_basic_at: null,
      cv_basic_tries: 0,
      cv_storage_key: 'k',
      cv_removed_at: null,
      status: 'PENDING' as const,
      cv_resume: null,
      job_offer: { status: 'ACTIVE' },
    };
    expect(basicCvPending(a)).toBe(true);
    expect(basicCvPending({ ...a, cv_basic_at: new Date() })).toBe(false);
    expect(basicCvPending({ ...a, cv_basic_tries: 2 })).toBe(false);
    expect(basicCvPending({ ...a, job_offer: { status: 'FILLED' } })).toBe(
      false,
    );
    expect(basicCvPending({ ...a, cv_resume: { status: 'SCORED' } })).toBe(
      false,
    );
  });
});
