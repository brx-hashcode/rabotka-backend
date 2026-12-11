import ExcelJS from 'exceljs';

import { CANDIDATE_FIELDS, checkCandidates } from '../candidates-import';
import {
  allSynonyms,
  mappingFrom,
  parsePhone,
  suggestMapping,
} from '../import-fields';
import {
  cellText,
  csvGrid,
  readSheet,
  SHEET_MAX_ROWS,
  toSheet,
} from '../spreadsheet-reader';

const synonyms = allSynonyms(CANDIDATE_FIELDS);
const none = { emails: new Set<string>(), phones: new Set<string>() };

async function xlsx(rows: ExcelJS.CellValue[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Feuille 1');
  for (const r of rows) sheet.addRow(r);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe('csvGrid', () => {
  it('reads Excel’s French CSV: `;`, quotes, line breaks inside a cell', () => {
    const text =
      'Prénom;Nom;Note\r\n"Grâce";Mabiala;"Dit ""oui""; rappeler\nlundi"\r\n';
    expect(csvGrid(text)).toEqual([
      ['Prénom', 'Nom', 'Note'],
      ['Grâce', 'Mabiala', 'Dit "oui"; rappeler\nlundi'],
    ]);
  });

  it('finds the comma separator, and a tab', () => {
    expect(csvGrid('a,b,"c,d"\n1,2,3')).toEqual([
      ['a', 'b', 'c,d'],
      ['1', '2', '3'],
    ]);
    expect(csvGrid('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

describe('readSheet', () => {
  it('reads a UTF-8 CSV with its BOM', async () => {
    const sheet = await readSheet(
      Buffer.from('\uFEFFPrénom;E-mail\r\nGrâce;g@x.cg\r\n', 'utf-8'),
      'liste.csv',
      synonyms,
    );
    expect(sheet.headers).toEqual(['Prénom', 'E-mail']);
    expect(sheet.rows).toEqual([['Grâce', 'g@x.cg']]);
    expect(sheet.lines).toEqual([2]);
  });

  it('reads a Windows-1252 CSV (Excel’s older « CSV »)', async () => {
    const latin = Buffer.from([
      0x50, 0x72, 0xe9, 0x6e, 0x6f, 0x6d, 0x0d, 0x0a, 0x47, 0x72, 0xe2, 0x63,
      0x65,
    ]);
    const sheet = await readSheet(latin, 'liste.csv');
    expect(sheet.headers).toEqual(['Prénom']);
    expect(sheet.rows).toEqual([['Grâce']]);
  });

  it('reads an .xlsx: dates as days, formulas by their value, never run', async () => {
    const buffer = await xlsx([
      ['Prénom', 'Nom', 'Embauche', 'Total'],
      [
        'Grâce',
        { richText: [{ text: 'Ma' }, { text: 'biala' }] },
        new Date(Date.UTC(2026, 2, 4)),
        { formula: 'HYPERLINK("http://x","clic")', result: 'clic' },
      ],
    ]);
    const sheet = await readSheet(buffer, 'liste.xlsx', synonyms);
    expect(sheet.rows).toEqual([['Grâce', 'Mabiala', '2026-03-04', 'clic']]);
  });

  it('finds the header under a title, as in Rabotka’s own exports', async () => {
    const buffer = await xlsx([
      ['Candidats — Chauffeur'],
      ['Du 1er au 30 novembre'],
      [],
      ['Nom', 'Prénom', 'Téléphone'],
      ['Mabiala', 'Grâce', '+242 06 123 45 67'],
    ]);
    const sheet = await readSheet(buffer, 'export.xlsx', synonyms);
    expect(sheet.headers).toEqual(['Nom', 'Prénom', 'Téléphone']);
    expect(sheet.lines).toEqual([5]);
  });

  it('refuses an old .xls and an empty file', async () => {
    await expect(
      readSheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'vieux.xls'),
    ).rejects.toThrow(/\.xls/);
    await expect(
      readSheet(Buffer.from(' \r\n;;\r\n'), 'x.csv'),
    ).rejects.toThrow(/vide/);
  });

  it('refuses a file over the row limit', () => {
    const grid = [
      ['Nom'],
      ...Array.from({ length: SHEET_MAX_ROWS + 1 }, (_, i) => [`n${i}`]),
    ];
    expect(() => toSheet(grid)).toThrow(/lignes/);
  });

  it('refuses a broken .xlsx', async () => {
    const buffer = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(40)]);
    await expect(readSheet(buffer, 'x.xlsx')).rejects.toThrow(/ne se lit pas/);
  });
});

describe('cellText', () => {
  it('reads booleans, numbers, links and errors', () => {
    expect(cellText(true)).toBe('oui');
    expect(cellText(612345678)).toBe('612345678');
    expect(cellText({ text: 'Site', hyperlink: 'https://x' })).toBe('Site');
    expect(cellText({ error: '#N/A' })).toBe('');
  });
});

describe('suggestMapping / mappingFrom', () => {
  it('matches French and English headers, accents and case aside', () => {
    expect(
      suggestMapping(
        ['PRENOM', 'Nom', 'Adresse e-mail', 'Tél.', 'Ville'],
        CANDIDATE_FIELDS,
      ),
    ).toEqual({
      fullName: null,
      firstName: 0,
      lastName: 1,
      email: 2,
      phone: 3,
    });
    expect(
      suggestMapping(['Full name', 'Email', 'Mobile'], CANDIDATE_FIELDS),
    ).toEqual({
      fullName: 0,
      firstName: null,
      lastName: null,
      email: 1,
      phone: 2,
    });
  });

  it('keeps a sent mapping within the file, one field per column', () => {
    const headers = ['A', 'B', 'C'];
    expect(
      mappingFrom(
        JSON.stringify({ firstName: 0, lastName: 0, email: 7, phone: 'x' }),
        headers,
        CANDIDATE_FIELDS,
      ),
    ).toEqual({
      fullName: null,
      firstName: 0,
      lastName: null,
      email: null,
      phone: null,
    });
    expect(() => mappingFrom('{nope', headers, CANDIDATE_FIELDS)).toThrow();
  });
});

describe('parsePhone', () => {
  it('keeps a number as written, Excel’s scientific notation undone', () => {
    expect(parsePhone('+242 06 123 45 67')).toBe('+242 06 123 45 67');
    expect(parsePhone('6.1234567E7')).toBe('61234567');
    expect(parsePhone('12 34')).toEqual({
      code: 'invalidPhone',
      field: 'phone',
    });
    expect(parsePhone('')).toBeNull();
  });
});

describe('checkCandidates', () => {
  const sheet = toSheet([
    ['Nom complet', 'E-mail', 'Téléphone', 'Ville', 'Expérience'],
    ['Grâce Mabiala', 'Grace@X.cg', '', 'Pointe-Noire', '5 ans'],
    ['', 'sans.nom@x.cg', '', '', ''],
    ['Jean Bouesso', '', '', '', ''],
    ['Paul Ngoma', 'pas-une-adresse', '', '', ''],
    ['Grâce M.', 'grace@x.cg', '', '', ''],
    ['Déjà Là', '', '06 555 44 33', '', ''],
  ]);
  const mapping = suggestMapping(sheet.headers, CANDIDATE_FIELDS);

  it('checks each row: name, a way to reach them, duplicates', () => {
    const rows = checkCandidates(
      sheet,
      mapping,
      { emails: new Set(), phones: new Set(['065554433']) },
      true,
    );
    expect(
      rows.map((r) => [r.line, r.status, r.issues.map((i) => i.code)]),
    ).toEqual([
      [2, 'ok', []],
      [3, 'error', ['needName']],
      [4, 'error', ['needContact']],
      [5, 'error', ['invalidEmail']],
      [6, 'duplicate', ['repeatedInFile']],
      [7, 'duplicate', ['alreadyCandidate']],
    ]);
    expect(rows[0]).toMatchObject({
      firstName: 'Grâce',
      lastName: 'Mabiala',
      email: 'grace@x.cg',
      phone: null,
      extras: [
        { label: 'Ville', value: 'Pointe-Noire' },
        { label: 'Expérience', value: '5 ans' },
      ],
    });
  });

  it('leaves the other columns out when asked', () => {
    const [first] = checkCandidates(sheet, mapping, none, false);
    expect(first.extras).toEqual([]);
  });

  it('prefers first and last name columns to the full name', () => {
    const s = toSheet([
      ['Prénom', 'Nom', 'Nom complet', 'Tel'],
      ['Grâce', 'Mabiala', 'G. M.', '06 123 45 67'],
    ]);
    const [row] = checkCandidates(
      s,
      suggestMapping(s.headers, CANDIDATE_FIELDS),
      none,
      true,
    );
    expect(row).toMatchObject({
      firstName: 'Grâce',
      lastName: 'Mabiala',
      extras: [],
    });
  });
});
