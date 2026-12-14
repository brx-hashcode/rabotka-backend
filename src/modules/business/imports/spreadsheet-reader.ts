import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';

/**
 * A spreadsheet a business sends to import (candidates, its pool, offers,
 * staff): its first sheet as text, header first. Excel's .xlsx or a .csv
 * (Excel in French writes `;`, the rest of the world `,`). A formula is
 * never run: its last value, as Excel saved it, is what is read.
 */

/** The file itself; the multer limit stops a larger one before it is read. */
export const SHEET_MAX_BYTES = 5 * 1024 * 1024;
/** Rows of data at most in one file. */
export const SHEET_MAX_ROWS = 2000;
/** Columns read at most; the rest are ignored. */
export const SHEET_MAX_COLUMNS = 50;
/** One cell, at most: a longer one is cut. */
const CELL_MAX = 5000;
/** An .xlsx is a zip: what it may hold once unpacked (a zip bomb is refused). */
const XLSX_MAX_UNPACKED = 100 * 1024 * 1024;

export type Sheet = {
  /** The header row, as written (trimmed); an empty one is `Colonne N`. */
  headers: string[];
  /** The rows after it, as long as the header, every cell a string. */
  rows: string[][];
  /** Each row's line in the file (1 is the first), as the business finds it. */
  lines: number[];
};

const TOO_MANY = `Ce fichier dépasse ${SHEET_MAX_ROWS} lignes : coupez-le en plusieurs fichiers.`;
const UNREADABLE =
  'Ce fichier ne se lit pas : enregistrez-le en Excel (.xlsx) ou en CSV, puis réessayez.';

export async function readSheet(
  buffer: Buffer,
  fileName: string,
  /** The field labels the header should hold: it finds a header below a title. */
  synonyms: string[] = [],
): Promise<Sheet> {
  const xlsx = buffer.subarray(0, 4).equals(Buffer.from('PK\x03\x04'));
  if (/\.xls$/i.test(fileName) && !xlsx) {
    throw new BadRequestException(
      'Les anciens fichiers Excel (.xls) ne sont pas lus : enregistrez-le en .xlsx ou en CSV.',
    );
  }
  const grid = xlsx ? await xlsxGrid(buffer) : csvGrid(textOf(buffer));
  return toSheet(grid, synonyms);
}

/** The grid, a header found and every row cut or padded to its width. */
export function toSheet(grid: string[][], synonyms: string[] = []): Sheet {
  const filled = grid
    .map((cells, i) => ({ cells, line: i + 1 }))
    .filter((r) => r.cells.some((c) => c !== ''));
  const rows = filled.map((r) => r.cells);
  if (rows.length === 0) {
    throw new BadRequestException('Ce fichier est vide.');
  }
  const at = headerIndex(rows, synonyms);
  const head = rows[at].slice(0, SHEET_MAX_COLUMNS);
  // Trailing empty header cells with nothing under them: not columns.
  let width = head.length;
  const data = rows.slice(at + 1);
  while (
    width > 0 &&
    head[width - 1] === '' &&
    data.every((r) => (r[width - 1] ?? '') === '')
  ) {
    width--;
  }
  if (width === 0) throw new BadRequestException('Ce fichier est vide.');
  if (data.length > SHEET_MAX_ROWS) throw new BadRequestException(TOO_MANY);
  return {
    headers: head
      .slice(0, width)
      .map((h, i) => (h === '' ? `Colonne ${i + 1}` : h)),
    rows: data.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')),
    lines: filled.slice(at + 1).map((r) => r.line),
  };
}

/**
 * The header: within the first ten rows, the one naming the most expected
 * fields; failing that, the first with two filled cells (a title line above
 * the table, as Rabotka's own exports have, is passed over).
 */
function headerIndex(rows: string[][], synonyms: string[]): number {
  const known = new Set(synonyms.map(headerKey));
  const top = rows.slice(0, 10);
  let best = -1;
  let bestHits = 0;
  top.forEach((r, i) => {
    const hits = r.filter((c) => known.has(headerKey(c))).length;
    if (hits > bestHits) {
      best = i;
      bestHits = hits;
    }
  });
  if (best >= 0) return best;
  const filled = top.findIndex((r) => r.filter((c) => c !== '').length >= 2);
  return filled >= 0 ? filled : 0;
}

/** « Prénom » and « prenom », « E-mail » and « email »: the same header. */
export function headerKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

// ---------------------------------------------------------------- CSV

/** UTF-8 (with or without its BOM), else Windows-1252: what Excel writes. */
function textOf(buffer: Buffer): string {
  if (buffer.includes(0)) throw new BadRequestException(UNREADABLE);
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  const text = utf8.includes('�')
    ? new TextDecoder('windows-1252').decode(buffer)
    : utf8;
  return text.replace(/^\uFEFF/, '');
}

/** `;`, `,` or a tab: the one the first line holds most, outside quotes. */
function separatorOf(text: string): string {
  const firstLine: string[] = [];
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted) firstLine.push(ch);
  }
  const count = (s: string) => firstLine.filter((c) => c === s).length;
  return [';', ',', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a));
}

/** RFC 4180: quoted cells may hold the separator, quotes ("") and line breaks. */
export function csvGrid(text: string): string[][] {
  const sep = separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(clean(cell));
    cell = '';
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
    if (rows.length > SHEET_MAX_ROWS + 10) {
      throw new BadRequestException(TOO_MANY);
    }
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (ch === sep) endCell();
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

// ---------------------------------------------------------------- XLSX

async function xlsxGrid(buffer: Buffer): Promise<string[][]> {
  assertUnpackedSize(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw new BadRequestException(UNREADABLE);
  }
  const sheet = workbook.worksheets.find((s) => s.state !== 'hidden');
  if (!sheet) throw new BadRequestException('Ce fichier est vide.');
  if (sheet.actualRowCount > SHEET_MAX_ROWS + 10) {
    throw new BadRequestException(TOO_MANY);
  }
  const grid: string[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row, n) => {
    const cells: string[] = [];
    for (let c = 1; c <= Math.min(row.cellCount, SHEET_MAX_COLUMNS); c++) {
      cells.push(clean(cellText(row.getCell(c).value)));
    }
    grid[n - 1] = cells;
  });
  return Array.from(grid, (r) => r ?? []);
}

/** A cell's value as the business sees it; a date as YYYY-MM-DD. */
export function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return isoDay(value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'oui' : 'non';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((r) => r.text).join('');
    }
    // A formula: its saved result, never the formula itself.
    if ('formula' in value || 'sharedFormula' in value) {
      const result = (value as { result?: ExcelJS.CellValue }).result;
      return result === undefined ? '' : cellText(result);
    }
    if ('hyperlink' in value) {
      const v = value as { text?: unknown; hyperlink?: unknown };
      return typeof v.text === 'string'
        ? v.text
        : cellText(v.text as ExcelJS.CellValue);
    }
    if ('error' in value) return '';
  }
  return '';
}

/** Excel keeps a date as midnight UTC of that day. */
function isoDay(d: Date): string {
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function clean(text: string): string {
  return (
    text
      // Control characters a cell may carry (pasted from another tool): never wanted.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim()
      .slice(0, CELL_MAX)
  );
}

/**
 * The zip's central directory, read before unpacking anything: the sizes
 * its entries claim, summed. A ZIP64 entry (over 4 GB) is refused outright.
 */
function assertUnpackedSize(buffer: Buffer): void {
  const tooBig = new BadRequestException(
    'Ce fichier est trop volumineux une fois ouvert : coupez-le en plusieurs fichiers.',
  );
  // End of central directory: 22 bytes, plus a comment of up to 64 KB.
  let eocd = -1;
  for (
    let i = buffer.length - 22;
    i >= Math.max(0, buffer.length - 65_557);
    i--
  ) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new BadRequestException(UNREADABLE);
  const entries = buffer.readUInt16LE(eocd + 10);
  let at = buffer.readUInt32LE(eocd + 16);
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) {
      throw new BadRequestException(UNREADABLE);
    }
    const size = buffer.readUInt32LE(at + 24);
    if (size === 0xffffffff) throw tooBig;
    total += size;
    if (total > XLSX_MAX_UNPACKED) throw tooBig;
    at +=
      46 +
      buffer.readUInt16LE(at + 28) +
      buffer.readUInt16LE(at + 30) +
      buffer.readUInt16LE(at + 32);
  }
}
