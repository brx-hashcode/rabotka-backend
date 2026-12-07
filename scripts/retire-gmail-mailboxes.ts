/**
 * Retires the Gmail connections of « Analyse de CV », made by OAuth before
 * mailboxes were read over IMAP: each token is revoked at Google, then its
 * row deleted. The businesses connect their mailbox again, with an address
 * and an application password (docs/rabotka-backend/mailbox-cv-import.md).
 *
 * Revoking needs no Google client id or secret, only MAILBOX_TOKEN_KEY to
 * open the sealed tokens. A token that cannot be opened (another key) is not
 * revoked, but its row is still deleted: it can no longer be used by us.
 *
 * DRY RUN BY DEFAULT: nothing is revoked or deleted without `--apply`.
 * Prints row and business ids only, never an address or a token.
 *
 * Invoke tsx directly, NOT through pnpm (see backfill-profile-country.ts).
 *
 * Usage:
 *   node_modules/.bin/tsx scripts/retire-gmail-mailboxes.ts           # report
 *   node_modules/.bin/tsx scripts/retire-gmail-mailboxes.ts --apply   # revoke + delete
 */
import { config } from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { MailProvider, PrismaClient } from '@prisma/client';
import { MailboxCrypto } from '../src/modules/business/mailbox/mailbox-crypto';
import { revokeGoogleToken } from '../src/modules/business/mailbox/google-revoke';

config({ path: '.env.local' });
config({ path: '.env' });

const APPLY = process.argv.includes('--apply');

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const key = process.env.MAILBOX_TOKEN_KEY;
    const crypto = key ? new MailboxCrypto(key) : null;
    const rows = await prisma.businessMailbox.findMany({
      where: { provider: MailProvider.GMAIL },
      select: { id: true, business_id: true, refresh_token_enc: true },
      orderBy: { created_at: 'asc' },
    });
    console.log(
      `${rows.length} Gmail mailbox(es) to retire${APPLY ? '' : ' (dry run: --apply to act)'}.`,
    );
    if (!crypto) {
      console.log('MAILBOX_TOKEN_KEY is not set: tokens will not be revoked.');
    }

    let revoked = 0;
    let deleted = 0;
    for (const row of rows) {
      let token: string | null = null;
      try {
        token =
          crypto && row.refresh_token_enc
            ? crypto.open(row.refresh_token_enc)
            : null;
      } catch {
        token = null;
      }
      console.log(
        `  ${row.id} business ${row.business_id}: ${token ? 'revoke + delete' : 'delete (token unreadable)'}`,
      );
      if (!APPLY) continue;
      if (token) {
        const ok = await revokeGoogleToken(token).catch(() => false);
        if (ok) revoked++;
        else console.log(`    revoke failed for ${row.id}; deleting anyway`);
      }
      await prisma.businessMailbox.delete({ where: { id: row.id } });
      deleted++;
    }
    if (APPLY) console.log(`Revoked ${revoked}, deleted ${deleted}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
