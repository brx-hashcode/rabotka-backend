/**
 * Opens the accounts still waiting on their KYC review, now that unverified
 * profiles may work (`profiles.unverified_can_work`, phase 3 of AUDIT_PAYS.md).
 *
 * New sign-ups open ACTIVE on their own, and a waiting account is opened by
 * its next WhatsApp message; this does the rest at once: every non-business
 * PENDING_ACTIVATION profile, refused dossiers included, becomes ACTIVE.
 * A business keeps waiting for its organisation to be approved.
 *
 * Each opened profile is re-indexed by the next vector scan
 * (`vector_indexed_at` cleared): the sweep dropped its point while it was not
 * ACTIVE, so it is back in the suggestions once indexed.
 *
 * Refuses to run while the switch is off: those profiles could not work.
 *
 * DRY RUN BY DEFAULT: nothing is written without `--apply`. An applied run
 * writes a journal of the previous values, and `--revert=<journal> --apply`
 * puts them back (only on rows still as this script left them).
 *
 * Invoke tsx directly, NOT through pnpm (see backfill-profile-country.ts).
 *
 * Usage:
 *   node_modules/.bin/tsx scripts/activate-pending-profiles.ts           # report
 *   node_modules/.bin/tsx scripts/activate-pending-profiles.ts --apply   # write + journal
 *   node_modules/.bin/tsx scripts/activate-pending-profiles.ts --revert=activate-pending-<stamp>.json --apply
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { AccountStatus, PrismaClient } from '@prisma/client';

config({ path: '.env.local' });
config({ path: '.env' });

const APPLY = process.argv.includes('--apply');
const REVERT = process.argv
  .find((a) => a.startsWith('--revert='))
  ?.slice('--revert='.length);

const SWITCH_KEY = 'profiles.unverified_can_work';

type Change = {
  profileId: string;
  profileType: string;
  verification: string;
  before: { activated_at: string | null; vector_indexed_at: string | null };
};

async function switchIsOn(prisma: PrismaClient): Promise<boolean> {
  const row = await prisma.systemConfig.findUnique({
    where: { key: SWITCH_KEY },
    select: { value: true },
  });
  // Unset reads as on, like SystemConfigService.unverifiedCanWork.
  return row?.value !== 'false';
}

async function pendingChanges(prisma: PrismaClient): Promise<Change[]> {
  const rows = await prisma.profile.findMany({
    where: {
      status: AccountStatus.PENDING_ACTIVATION,
      is_business: false,
      deleted_at: null,
    },
    select: {
      id: true,
      profile_type: true,
      verification_status: true,
      activated_at: true,
      vector_indexed_at: true,
    },
    orderBy: { created_at: 'asc' },
  });
  return rows.map((r) => ({
    profileId: r.id,
    profileType: r.profile_type,
    verification: r.verification_status,
    before: {
      activated_at: r.activated_at?.toISOString() ?? null,
      vector_indexed_at: r.vector_indexed_at?.toISOString() ?? null,
    },
  }));
}

function report(changes: Change[]) {
  const by = new Map<string, number>();
  for (const c of changes) {
    const k = `${c.profileType} ${c.verification}`;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  console.log(`${changes.length} waiting non-business profile(s):`);
  for (const [k, n] of [...by].sort()) console.log(`  ${k}: ${n}`);
}

async function apply(prisma: PrismaClient, changes: Change[]) {
  const journal = `activate-pending-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(journal, JSON.stringify(changes, null, 2));
  const now = new Date();
  let written = 0;
  for (const c of changes) {
    // Guarded on the status read: an account suspended or opened since keeps
    // its own state.
    const { count } = await prisma.profile.updateMany({
      where: { id: c.profileId, status: AccountStatus.PENDING_ACTIVATION },
      data: {
        status: AccountStatus.ACTIVE,
        activated_at: c.before.activated_at
          ? new Date(c.before.activated_at)
          : now,
        vector_indexed_at: null,
      },
    });
    written += count;
  }
  console.log(
    `\n${written}/${changes.length} profile(s) opened. Journal: ${journal}`,
  );
}

async function revert(prisma: PrismaClient, file: string) {
  const changes = JSON.parse(readFileSync(file, 'utf8')) as Change[];
  console.log(
    `${changes.length} change(s) in ${file}` +
      (APPLY ? '' : ' — dry run, add --apply'),
  );
  if (!APPLY) return;
  let written = 0;
  for (const c of changes) {
    // Only rows still ACTIVE: one suspended or banned since keeps that.
    const { count } = await prisma.profile.updateMany({
      where: { id: c.profileId, status: AccountStatus.ACTIVE },
      data: {
        status: AccountStatus.PENDING_ACTIVATION,
        activated_at: c.before.activated_at
          ? new Date(c.before.activated_at)
          : null,
        vector_indexed_at: null,
      },
    });
    written += count;
  }
  console.log(`${written}/${changes.length} profile(s) put back to waiting.`);
}

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    if (REVERT) return await revert(prisma, REVERT);

    if (!(await switchIsOn(prisma))) {
      console.log(
        `${SWITCH_KEY} is off: unverified profiles may not work, nothing to open.`,
      );
      return;
    }
    const changes = await pendingChanges(prisma);
    if (changes.length === 0) {
      console.log('Nothing to do.');
      return;
    }
    report(changes);
    if (!APPLY) {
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
