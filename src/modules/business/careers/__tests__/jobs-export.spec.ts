import {
  JOBS_EXPORT_VERSION,
  jobsExport,
  jobsExportCsv,
  jobsExportYaml,
  type JobsExportOffer,
} from '../jobs-export';

const offer = (over: Partial<JobsExportOffer> = {}): JobsExportOffer => ({
  reference: 'RBT-ABCDE',
  title: 'Gestionnaire de comptes',
  summary: 'Suivre les comptes de nos partenaires.',
  description: 'Le poste\n\nSuivre les comptes : relances, factures.',
  employmentType: 'CDD',
  category: 'Vente de fruits & légumes',
  city: 'Kinshasa',
  countryCode: 'CD',
  country: 'Congo-Kinshasa',
  remote: false,
  positions: 2,
  amount: 350000,
  currency: 'XAF',
  paymentFlow: 'MONTHLY',
  publishedAt: '2026-12-09T10:00:00.000Z',
  closesAt: null,
  ...over,
});

const NOW = new Date('2026-12-11T12:00:00.000Z');
const BASE = 'https://business.rabotka.work';

describe('jobsExport', () => {
  it('carries the version, the company page and a link per offer', () => {
    const data = jobsExport(
      { name: 'ZuaFood', slug: 'zuafood' },
      [offer()],
      BASE,
      NOW,
    );

    expect(data.version).toBe(JOBS_EXPORT_VERSION);
    expect(data.generatedAt).toBe('2026-12-11T12:00:00.000Z');
    expect(data.company).toEqual({
      name: 'ZuaFood',
      slug: 'zuafood',
      url: 'https://business.rabotka.work/careers/zuafood',
    });
    expect(data.jobs[0].url).toBe(
      'https://business.rabotka.work/careers/zuafood/RBT-ABCDE',
    );
    // Applications from it land as « Votre site web ».
    expect(data.jobs[0].applyUrl).toBe(
      'https://business.rabotka.work/careers/zuafood/RBT-ABCDE/apply?source=site',
    );
    expect(data.jobs[0].amount).toBe(350000);
  });
});

describe('jobsExportCsv', () => {
  const csv = (o: JobsExportOffer) =>
    jobsExportCsv(
      jobsExport({ name: 'ZuaFood', slug: 'zuafood' }, [o], BASE, NOW),
    );

  it('is one header and one row per offer, with a BOM and CRLF', () => {
    const text = csv(offer());
    expect(text.startsWith('\uFEFFreference,title,url,applyUrl,')).toBe(true);
    expect(text.split('\r\n').filter(Boolean)).toHaveLength(2);
  });

  it('quotes a cell holding a comma, a quote or a line break', () => {
    const text = csv(offer({ title: 'Chef, cuisine "du monde"' }));
    expect(text).toContain('"Chef, cuisine ""du monde"""');
    expect(text).toContain(
      '"Le poste\n\nSuivre les comptes : relances, factures."',
    );
  });

  it('leaves an unknown value empty, not « null »', () => {
    const text = csv(offer({ amount: null, city: null }));
    expect(text).not.toContain('null');
  });

  it('keeps a cell that would start a formula as text', () => {
    expect(csv(offer({ title: '=HYPERLINK("x")' }))).toContain(
      `"'=HYPERLINK(""x"")"`,
    );
  });
});

describe('jobsExportYaml', () => {
  const yaml = (offers: JobsExportOffer[]) =>
    jobsExportYaml(
      jobsExport({ name: 'ZuaFood', slug: 'zuafood' }, offers, BASE, NOW),
    );

  it('writes every string double-quoted, so no text can change the structure', () => {
    const text = yaml([
      offer({ title: 'Chef: cuisine # 1', description: 'a\nb' }),
    ]);
    expect(text).toContain('  - reference: "RBT-ABCDE"');
    expect(text).toContain('    title: "Chef: cuisine # 1"');
    expect(text).toContain('    description: "a\\nb"');
  });

  it('writes numbers, booleans and nulls bare', () => {
    const text = yaml([offer({ closesAt: null })]);
    expect(text).toContain('    remote: false');
    expect(text).toContain('    amount: 350000');
    expect(text).toContain('    closesAt: null');
  });

  it('says an empty list when nothing is open', () => {
    expect(yaml([])).toContain('jobs: []');
  });
});
