import type { PrismaService } from '../../common/services/prisma/prisma.service';
import { personOf } from './linkedin/linkedin.service';

/**
 * Who may use what a team member connected (a mailbox, a WhatsApp number).
 *
 * Each connection belongs to its person: the member who connected it, or
 * « holder » for the account holder. That person uses it; the team does too
 * once it is shared, except the Évaluateurs, who run no CV analysis. The
 * account holder and the Administrateurs may also disconnect the others'.
 */

/** Who the caller is in the team: the account holder, or a member's role. */
export type TeamRole = 'HOLDER' | 'ADMIN' | 'RECRUITER' | 'REVIEWER';

/** Whether the caller uses a connection: its own, or one shared with the team. */
export function mayRead(
  owned: { person: string; shared: boolean },
  person: string,
  role: TeamRole | null,
): boolean {
  if (owned.person === person) return true;
  return owned.shared && role !== null && role !== 'REVIEWER';
}

/** Whether the role may disconnect what someone else connected. */
export const mayManageOthers = (role: TeamRole | null): boolean =>
  role === 'HOLDER' || role === 'ADMIN';

/** The caller in the team: the holder (no member), or its role; null when removed. */
export async function teamRoleOf(
  prisma: PrismaService,
  businessId: string,
  memberId?: string,
): Promise<TeamRole | null> {
  if (!memberId) return 'HOLDER';
  const member = await prisma.businessMember.findFirst({
    where: { id: memberId, business_id: businessId, removed_at: null },
    select: { role: true },
  });
  return member?.role ?? null;
}

/** The names of the people who connected something (the holder's too). */
export async function teamNames(
  prisma: PrismaService,
  businessId: string,
  persons: string[],
): Promise<Map<string, string>> {
  const ids = persons.filter((p) => p !== personOf(undefined));
  const members = await prisma.businessMember.findMany({
    where: {
      business_id: businessId,
      OR: [{ id: { in: ids } }, { is_owner: true }],
    },
    select: { id: true, name: true, is_owner: true },
  });
  const names = new Map<string, string>();
  for (const m of members) {
    names.set(m.id, m.name);
    if (m.is_owner) names.set(personOf(undefined), m.name);
  }
  return names;
}
