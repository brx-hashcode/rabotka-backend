/**
 * Puts existing rows in line with the country rules (AUDIT_PAYS.md, §5):
 *
 * - `phone`    profiles with no country get the one their WhatsApp number's
 *              calling code names (as sign-up now does), when it names one;
 * - `business` an owner profile whose country differs from its business's
 *              takes the business's (the one the owner edits).
 *
 * Every changed row is re-indexed by the next vector scan
 * (`vector_indexed_at` cleared), so its search point carries the country too.
 *
 * DRY RUN BY DEFAULT: nothing is written without `--apply`. An applied run
 * writes a journal of the previous values, and `--revert=<journal>` puts them
 * back (only on rows nobody changed since).
 *
 * Invoke tsx directly, NOT through pnpm (see backfill-profile-country.ts).
 *
 * Usage:
 *   node_modules/.bin/tsx scripts/fix-country-data.ts                  # report both steps
 *   node_modules/.bin/tsx scripts/fix-country-data.ts --only=phone     # one step
 *   node_modules/.bin/tsx scripts/fix-country-data.ts --apply          # write + journal
 *   node_modules/.bin/tsx scripts/fix-country-data.ts --revert=country-fix-<stamp>.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { countryOfPhone } from '../src/modules/geo/dial-codes';

config({ path: '.env.local' });
config({ path: '.env' });

const APPLY = process.argv.includes('--apply');
const ONLY = process.argv
  .find((a) => a.startsWith('--only='))
  ?.slice('--only='.length);
const REVERT = process.argv
  .find((a) => a.startsWith('--revert='))
  ?.slice('--revert='.length);

type Change = {
  step: 'phone' | 'business';
  profileId: string;
  before: { country_code: string | null; country_name: string | null };
  after: { country_code: string; country_name: string };
};

const COUNTRY_NAMES = new Map(
  (
    JSON.parse(
      readFileSync(
        join(
          __dirname,
          '..',
          'src',
          'modules',
          'geo',
          'data',
          'geo-dataset.json',
        ),
        'utf8',
      ),
    ) as { countries: { code: string; name: string }[] }
  ).countries.map((c) => [c.code, c.name]),
);

async function phoneChanges(prisma: PrismaClient): Promise<Change[]> {
  const rows = await prisma.profile.findMany({
    where: { country_code: null, deleted_at: null },
    select: {
      id: true,
      country_name: true,
      person: { select: { phone: true } },
    },
  });
  const changes: Change[] = [];
  let unknown = 0;
  for (const row of rows) {
    const code = countryOfPhone(row.person.phone);
    const name = code ? COUNTRY_NAMES.get(code) : undefined;
    if (!code || !name) {
      unknown += 1;
      continue;
    }
    changes.push({
      step: 'phone',
      profileId: row.id,
      before: { country_code: null, country_name: row.country_name },
      after: { country_code: code, country_name: name },
    });
  }
  console.log(
    `phone: ${rows.length} profile(s) without a country; ${changes.length} resolvable from the number, ${unknown} left as they are (unknown or shared calling code).`,
  );
  return changes;
}

async function businessChanges(prisma: PrismaClient): Promise<Change[]> {
  const rows = await prisma.business.findMany({
    where: { country_code: { not: null }, deleted_at: null },
    select: {
      country_code: true,
      profile: { select: { id: true, country_code: true, country_name: true } },
    },
  });
  const changes: Change[] = [];
  for (const b of rows) {
    const code = b.country_code!.trim().toUpperCase();
    if (b.profile.country_code === code) continue;
    changes.push({
      step: 'business',
      profileId: b.profile.id,
      before: {
        country_code: b.profile.country_code,
        country_name: b.profile.country_name,
      },
      after: {
        country_code: code,
        country_name: COUNTRY_NAMES.get(code) ?? code,
      },
    });
  }
  console.log(
    `business: ${changes.length} owner profile(s) whose country differs from their business's.`,
  );
  return changes;
}

async function apply(prisma: PrismaClient, changes: Change[]) {
  const journal = `country-fix-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(journal, JSON.stringify(changes, null, 2));
  let written = 0;
  for (const c of changes) {
    // Guarded on the value read: a profile edited since keeps its edit.
    const { count } = await prisma.profile.updateMany({
      where: { id: c.profileId, country_code: c.before.country_code },
      data: { ...c.after, vector_indexed_at: null },
    });
    written += count;
  }
  console.log(
    `\n${written}/${changes.length} profile(s) updated. Journal: ${journal}`,
  );
}

async function revert(prisma: PrismaClient, file: string) {
  const changes = JSON.parse(readFileSync(file, 'utf8')) as Change[];
  console.log(
    `${changes.length} change(s) in ${file}` + (APPLY ? '' : ' — dry run'),
  );
  if (!APPLY) return;
  let written = 0;
  for (const c of changes) {
    const { count } = await prisma.profile.updateMany({
      where: { id: c.profileId, country_code: c.after.country_code },
      data: { ...c.before, vector_indexed_at: null },
    });
    written += count;
  }
  console.log(`${written}/${changes.length} profile(s) reverted.`);
}

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    if (REVERT) return await revert(prisma, REVERT);

    const changes = [
      ...(ONLY && ONLY !== 'phone' ? [] : await phoneChanges(prisma)),
      ...(ONLY && ONLY !== 'business' ? [] : await businessChanges(prisma)),
    ];
    if (changes.length === 0) {
      console.log('Nothing to do.');
      return;
    }
    if (!APPLY) {
      for (const c of changes.slice(0, 15)) {
        console.log(
          `  [${c.step}] ${c.profileId}: ${c.before.country_code ?? '∅'} → ${c.after.country_code}`,
        );
      }
      if (changes.length > 15)
        console.log(`  … and ${changes.length - 15} more`);
      console.log('\nDry run: nothing written. Add --apply to write.');
      return;
    }
    await apply(prisma, changes);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
