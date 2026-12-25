import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * Every link the backend builds into the business app (`/app/<page>`, mostly
 * for e-mails) opens a page that exists there. Two kept their French address
 * when the app moved to English ones, and « Renouveler » opened « Page
 * introuvable ».
 *
 * The pages of rabotka-business, src/app/[locale]/(site)/app/: add one here
 * when the app gets it.
 */
const PAGES = new Set([
  'applications',
  'candidates',
  'careers-page',
  'claims',
  'cv-screening',
  'interviews',
  'invoices',
  'jobs',
  'messages',
  'missions',
  'organization',
  'pay',
  'search',
  'subscription',
  'talent-pool',
  'team',
]);

const SRC = join(__dirname, '..', '..');
const LINK =
  /\$\{(?:businessDashboardUrl\(\)|appUrlFor\('business'\))\}\/([a-z-]+)/g;

function links(): { file: string; page: string }[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    .flatMap((file) =>
      [...readFileSync(join(SRC, file), 'utf8').matchAll(LINK)].map((m) => ({
        file,
        page: m[1],
      })),
    );
}

describe('links into the business app', () => {
  it('open a page that exists', () => {
    const found = links();
    expect(found.length).toBeGreaterThan(10);
    expect(found.filter((l) => !PAGES.has(l.page))).toEqual([]);
  });
});
