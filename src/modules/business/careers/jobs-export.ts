import { inertText } from '../report/table-files';

/**
 * A business's open offers for an integrator: the same list as its careers
 * page, in a shape that does not move when the page does.
 *
 * VERSIONED. An integrator writes code against these field names once; a
 * change that renames or removes one is a new `version`, never a quiet edit.
 * Adding a field is fine.
 */
export const JOBS_EXPORT_VERSION = 1;

export interface JobsExportOffer {
  reference: string;
  title: string;
  summary: string | null;
  description: string;
  employmentType: string;
  category: string | null;
  city: string | null;
  countryCode: string | null;
  country: string | null;
  remote: boolean;
  positions: number | null;
  /** A number; null: « à discuter ». Never formatted here. */
  amount: number | null;
  currency: string;
  paymentFlow: string | null;
  publishedAt: string;
  closesAt: string | null;
}

export interface JobsExport {
  version: number;
  generatedAt: string;
  company: { name: string; slug: string; url: string };
  jobs: (JobsExportOffer & { url: string; applyUrl: string })[];
}

export function jobsExport(
  company: { name: string; slug: string },
  offers: JobsExportOffer[],
  baseUrl: string,
  now: Date,
): JobsExport {
  const page = `${baseUrl}/careers/${encodeURIComponent(company.slug)}`;
  return {
    version: JOBS_EXPORT_VERSION,
    generatedAt: now.toISOString(),
    company: { name: company.name, slug: company.slug, url: page },
    jobs: offers.map((o) => {
      const url = `${page}/${encodeURIComponent(o.reference)}`;
      return {
        ...o,
        url,
        // « Votre site web » in the business's applications: the integrator's
        // site is the business's own site.
        applyUrl: `${url}/apply?source=site`,
      };
    }),
  };
}

/** The columns, in order: the CSV header and the YAML keys say the same. */
const COLUMNS = [
  'reference',
  'title',
  'url',
  'applyUrl',
  'employmentType',
  'category',
  'city',
  'countryCode',
  'country',
  'remote',
  'positions',
  'amount',
  'currency',
  'paymentFlow',
  'publishedAt',
  'closesAt',
  'summary',
  'description',
] as const;

type Value = string | number | boolean | null;

/**
 * One row per offer, RFC 4180: commas, double quotes, CRLF, and a BOM so a
 * spreadsheet keeps the accents. A cell that would start a formula is kept as
 * text (the offers are the business's, but its team is many people).
 */
export function jobsExportCsv(data: JobsExport): string {
  const cell = (v: Value) => {
    if (v === null) return '';
    const text = typeof v === 'string' ? inertText(v) : String(v);
    return /[,"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [
    COLUMNS.join(','),
    ...data.jobs.map((j) => COLUMNS.map((c) => cell(j[c])).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * YAML without a library: every string is written double-quoted with JSON's
 * escaping, which YAML reads as the same string, so no text — a « : », a
 * « # », a line break — can change the structure.
 */
export function jobsExportYaml(data: JobsExport): string {
  const scalar = (v: Value) =>
    v === null ? 'null' : typeof v === 'string' ? JSON.stringify(v) : String(v);
  const lines = [
    `version: ${data.version}`,
    `generatedAt: ${scalar(data.generatedAt)}`,
    'company:',
    `  name: ${scalar(data.company.name)}`,
    `  slug: ${scalar(data.company.slug)}`,
    `  url: ${scalar(data.company.url)}`,
  ];
  if (data.jobs.length === 0) {
    lines.push('jobs: []');
  } else {
    lines.push('jobs:');
    for (const job of data.jobs) {
      COLUMNS.forEach((c, i) => {
        lines.push(`${i === 0 ? '  - ' : '    '}${c}: ${scalar(job[c])}`);
      });
    }
  }
  return `${lines.join('\n')}\n`;
}
