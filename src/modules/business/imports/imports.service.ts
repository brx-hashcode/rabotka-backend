import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExternalApplicationOrigin,
  JobOfferStatus,
  OfferQuestionKind,
} from '@prisma/client';
import ExcelJS from 'exceljs';

import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { emailKey, phoneKey } from '../careers/also-applied';
import {
  CANDIDATE_FIELDS,
  checkCandidates,
  type CandidateRow,
} from './candidates-import';
import { allSynonyms, mappingFrom, type Issue } from './import-fields';
import { SHEET_IMPORT_SOURCE } from './sheet-import-source';
import { readSheet, type Sheet } from './spreadsheet-reader';

const OPEN: JobOfferStatus[] = [
  JobOfferStatus.ACTIVE,
  JobOfferStatus.PARTIALLY_FILLED,
];

/** The rows the preview shows; the counts cover them all. */
const PREVIEW_ROWS = 50;

export type SheetFile = { buffer: Buffer; originalname: string };
export type TemplateFormat = 'xlsx' | 'csv';

/** A row not imported: its line, its cells as written, and why. */
type Rejected = { line: number; cells: string[]; issues: Issue[] };

/**
 * « Importer un fichier Excel »: a spreadsheet the business already has,
 * read, matched to Rabotka's fields (the app may change the match), shown
 * row by row, then imported. Nothing is kept between the two calls: the
 * file is sent again and read again. Nobody is told they were imported.
 */
@Injectable()
export class ImportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The empty file to fill in: the columns read, one example row. */
  async candidatesTemplate(format: TemplateFormat) {
    const header = ['Prénom', 'Nom', 'E-mail', 'Téléphone', 'Ville'];
    const example = [
      ...CANDIDATE_FIELDS.filter((f) => f.example).map((f) => f.example),
      'Brazzaville',
    ];
    return templateFile('candidats', header, example, format);
  }

  async previewCandidates(
    profileId: string,
    offerId: string,
    file: SheetFile | undefined,
    mappingRaw: string | undefined,
    keepOthers: boolean,
  ) {
    const { sheet, mapping, rows } = await this.candidates(
      profileId,
      offerId,
      file,
      mappingRaw,
      keepOthers,
    );
    return {
      headers: sheet.headers,
      // « Exemple : Grâce » beside each column: its first filled cell.
      samples: sheet.headers.map(
        (_, i) => sheet.rows.find((r) => r[i] !== '')?.[i].slice(0, 80) ?? '',
      ),
      mapping,
      counts: counts(rows),
      rows: rows.slice(0, PREVIEW_ROWS).map(rowView),
      rejected: rejected(sheet, rows),
    };
  }

  /**
   * The rows that passed become candidates of the offer, PENDING and without
   * a CV, in one statement. A duplicate that slipped in meanwhile (the same
   * address on the offer) is skipped by the database, not failed.
   */
  async importCandidates(
    profileId: string,
    offerId: string,
    file: SheetFile | undefined,
    mappingRaw: string | undefined,
    keepOthers: boolean,
  ) {
    const { sheet, rows, offer } = await this.candidates(
      profileId,
      offerId,
      file,
      mappingRaw,
      keepOthers,
    );
    const due = rows.filter((r) => r.status === 'ok');
    const ids = due.map(() => randomUUID());
    if (due.length > 0) {
      await this.prisma.externalApplication.createMany({
        data: due.map((r, i) => ({
          id: ids[i],
          job_offer_id: offer.id,
          origin: ExternalApplicationOrigin.IMPORT,
          source: SHEET_IMPORT_SOURCE,
          first_name: r.firstName,
          last_name: r.lastName,
          email: r.email,
          phone: r.phone,
          // The file's other columns, on the card as « réponses ».
          answers: r.extras.map((x) => ({
            label: x.label,
            kind:
              x.value.length > 200
                ? OfferQuestionKind.LONG_TEXT
                : OfferQuestionKind.SHORT_TEXT,
            value: x.value,
            passed: null,
          })),
        })),
        skipDuplicates: true,
      });
    }
    const created = await this.prisma.externalApplication.findMany({
      where: { id: { in: ids } },
      select: { id: true, first_name: true, last_name: true },
      orderBy: { created_at: 'asc' },
    });
    const createdIds = new Set(created.map((c) => c.id));
    // Taken by the database as a duplicate: said so, like the others.
    const lost = due.filter((_, i) => !createdIds.has(ids[i]));
    for (const r of lost) {
      r.status = 'duplicate';
      r.issues.push({ code: 'alreadyCandidate' });
    }
    return {
      offerId: offer.id,
      created: created.map((c) => ({
        id: c.id,
        firstName: c.first_name,
        lastName: c.last_name,
      })),
      counts: counts(rows),
      rejected: rejected(sheet, rows),
    };
  }

  private async candidates(
    profileId: string,
    offerId: string,
    file: SheetFile | undefined,
    mappingRaw: string | undefined,
    keepOthers: boolean,
  ) {
    if (!file) throw new BadRequestException('Ajoutez un fichier.');
    const offer = await this.prisma.jobOffer.findFirst({
      where: {
        id: offerId,
        employer_id: profileId,
        deleted_at: null,
        status: { in: OPEN },
      },
      select: { id: true },
    });
    if (!offer) throw new NotFoundException('Cette offre ne recrute plus.');
    const sheet = await readSheet(
      file.buffer,
      file.originalname,
      allSynonyms(CANDIDATE_FIELDS),
    );
    const mapping = mappingFrom(mappingRaw, sheet.headers, CANDIDATE_FIELDS);
    const rows = checkCandidates(
      sheet,
      mapping,
      await this.knownCandidates(offer.id),
      keepOthers,
    );
    return { sheet, mapping, rows, offer };
  }

  /** The offer's candidates already: careers page, imported CVs, imports. */
  private async knownCandidates(offerId: string) {
    const rows = await this.prisma.externalApplication.findMany({
      where: { job_offer_id: offerId },
      select: { email: true, phone: true },
    });
    const emails = new Set<string>();
    const phones = new Set<string>();
    for (const r of rows) {
      const e = emailKey(r.email);
      const p = phoneKey(r.phone);
      if (e) emails.add(e);
      if (p) phones.add(p);
    }
    return { emails, phones };
  }
}

function counts(rows: { status: CandidateRow['status'] }[]) {
  return {
    total: rows.length,
    ok: rows.filter((r) => r.status === 'ok').length,
    duplicate: rows.filter((r) => r.status === 'duplicate').length,
    error: rows.filter((r) => r.status === 'error').length,
  };
}

function rowView(r: CandidateRow) {
  return {
    line: r.line,
    firstName: r.firstName,
    lastName: r.lastName,
    email: r.email,
    phone: r.phone,
    extras: r.extras.length,
    status: r.status,
    issues: r.issues,
  };
}

/** Every row left out, with its cells: the app offers them back as a file. */
function rejected(sheet: Sheet, rows: CandidateRow[]): Rejected[] {
  return rows.flatMap((r, i) =>
    r.status === 'ok'
      ? []
      : [{ line: r.line, cells: sheet.rows[i], issues: r.issues }],
  );
}

/** The template: a header like Rabotka's exports, numbers kept as text. */
async function templateFile(
  name: string,
  header: string[],
  example: string[],
  format: TemplateFormat,
): Promise<{ body: Buffer; contentType: string; fileName: string }> {
  const fileName = `rabotka-modele-${name}.${format}`;
  if (format === 'csv') {
    const cell = (v: string) =>
      /[;"\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
    const text = `\uFEFF${[header, example].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
    return {
      body: Buffer.from(text, 'utf-8'),
      contentType: 'text/csv; charset=utf-8',
      fileName,
    };
  }
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Rabotka';
  const sheet = workbook.addWorksheet(name.slice(0, 31));
  const head = sheet.addRow(header);
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0FA84C' },
    };
  });
  sheet.addRow(example);
  header.forEach((h, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = Math.max(h.length, example[i]?.length ?? 0, 12) + 4;
    // « 06 123 45 67 » stays as typed: Excel would make it a number.
    column.numFmt = '@';
  });
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  return {
    body: Buffer.from(await workbook.xlsx.writeBuffer()),
    contentType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName,
  };
}
