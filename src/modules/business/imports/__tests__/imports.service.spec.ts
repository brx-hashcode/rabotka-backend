import { NotFoundException } from '@nestjs/common';
import { ExternalApplicationOrigin, OfferQuestionKind } from '@prisma/client';
import ExcelJS from 'exceljs';

import { ImportsService } from '../imports.service';

const csv = (text: string) => ({
  buffer: Buffer.from(text, 'utf-8'),
  originalname: 'candidats.csv',
});

const FILE = csv(
  [
    'Prénom;Nom;E-mail;Téléphone;Ville',
    'Grâce;Mabiala;grace@x.cg;;Pointe-Noire',
    'Jean;Bouesso;;;',
    'Déjà;Là;deja@x.cg;;',
  ].join('\r\n'),
);

const setup = () => {
  const prisma = {
    jobOffer: { findFirst: jest.fn().mockResolvedValue({ id: 'o1' }) },
    externalApplication: {
      findMany: jest
        .fn()
        // The offer's candidates already.
        .mockResolvedValueOnce([{ email: 'Deja@x.cg', phone: null }]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return { prisma, service: new ImportsService(prisma as never) };
};

describe('ImportsService — candidates into an offer', () => {
  it('previews every row without writing anything', async () => {
    const { prisma, service } = setup();
    const preview = await service.previewCandidates(
      'p1',
      'o1',
      FILE,
      undefined,
      true,
    );
    expect(preview.headers).toEqual([
      'Prénom',
      'Nom',
      'E-mail',
      'Téléphone',
      'Ville',
    ]);
    expect(preview.samples).toEqual([
      'Grâce',
      'Mabiala',
      'grace@x.cg',
      '',
      'Pointe-Noire',
    ]);
    expect(preview.mapping).toEqual({
      fullName: null,
      firstName: 0,
      lastName: 1,
      email: 2,
      phone: 3,
    });
    expect(preview.counts).toEqual({ total: 3, ok: 1, duplicate: 1, error: 1 });
    expect(preview.rows[0]).toMatchObject({ line: 2, status: 'ok', extras: 1 });
    expect(preview.rejected).toEqual([
      {
        line: 3,
        cells: ['Jean', 'Bouesso', '', '', ''],
        issues: [{ code: 'needContact' }],
      },
      {
        line: 4,
        cells: ['Déjà', 'Là', 'deja@x.cg', '', ''],
        issues: [{ code: 'alreadyCandidate' }],
      },
    ]);
    expect(prisma.externalApplication.createMany).not.toHaveBeenCalled();
    expect(prisma.jobOffer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'o1',
          employer_id: 'p1',
          deleted_at: null,
        }),
      }),
    );
  });

  it('imports the rows that passed: no CV, the other columns as answers', async () => {
    const { prisma, service } = setup();
    prisma.externalApplication.findMany.mockImplementationOnce(
      ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          where.id.in.map((id) => ({
            id,
            first_name: 'Grâce',
            last_name: 'Mabiala',
          })),
        ),
    );
    const result = await service.importCandidates(
      'p1',
      'o1',
      FILE,
      undefined,
      true,
    );
    const [{ data, skipDuplicates }] =
      prisma.externalApplication.createMany.mock.calls[0];
    expect(skipDuplicates).toBe(true);
    expect(data).toEqual([
      {
        id: expect.any(String),
        job_offer_id: 'o1',
        origin: ExternalApplicationOrigin.IMPORT,
        source: 'import-sheet',
        first_name: 'Grâce',
        last_name: 'Mabiala',
        email: 'grace@x.cg',
        phone: null,
        answers: [
          {
            label: 'Ville',
            kind: OfferQuestionKind.SHORT_TEXT,
            value: 'Pointe-Noire',
            passed: null,
          },
        ],
      },
    ]);
    expect(result.created).toEqual([
      { id: data[0].id, firstName: 'Grâce', lastName: 'Mabiala' },
    ]);
    expect(result.counts).toEqual({ total: 3, ok: 1, duplicate: 1, error: 1 });
  });

  it('says a row the database turned down was already a candidate', async () => {
    const { prisma, service } = setup();
    prisma.externalApplication.findMany.mockResolvedValueOnce([]);
    const result = await service.importCandidates(
      'p1',
      'o1',
      FILE,
      undefined,
      false,
    );
    expect(result.created).toEqual([]);
    expect(result.counts).toEqual({ total: 3, ok: 0, duplicate: 2, error: 1 });
    expect(result.rejected.map((r) => r.line)).toEqual([2, 3, 4]);
  });

  it('refuses an offer that is not the business’s, or no longer open', async () => {
    const { prisma, service } = setup();
    prisma.jobOffer.findFirst.mockResolvedValue(null);
    await expect(
      service.previewCandidates('p1', 'o1', FILE, undefined, true),
    ).rejects.toThrow(NotFoundException);
  });

  it('gives a template the import reads back', async () => {
    const { service } = setup();
    const xlsx = await service.candidatesTemplate('xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx.body as unknown as ExcelJS.Buffer);
    expect(workbook.worksheets[0].getRow(1).values).toEqual([
      undefined,
      'Prénom',
      'Nom',
      'E-mail',
      'Téléphone',
      'Ville',
    ]);
    const text = (await service.candidatesTemplate('csv')).body.toString(
      'utf-8',
    );
    expect(text).toBe(
      '\uFEFFPrénom;Nom;E-mail;Téléphone;Ville\r\nGrâce;Mabiala;grace.mabiala@example.com;+242 06 123 45 67;Brazzaville\r\n',
    );
    const preview = await service.previewCandidates(
      'p1',
      'o1',
      { buffer: xlsx.body, originalname: 'rabotka-modele-candidats.xlsx' },
      undefined,
      true,
    );
    expect(preview.counts).toMatchObject({ ok: 1, error: 0 });
  });
});
