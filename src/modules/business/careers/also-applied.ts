/**
 * « A déjà postulé à … » on a candidate's card: the same person among the
 * business's other offers, careers-page or imported CV alike (ATS plan,
 * item 12). A notice only — nothing is merged.
 */

/** At most this many other offers on one card. */
export const ALSO_APPLIED_MAX = 3;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function emailKey(email: string | null | undefined): string | null {
  const e = email?.trim().toLowerCase();
  return e && EMAIL.test(e) ? e : null;
}

/**
 * A number as its last 9 digits: the national number in Congo and DR Congo,
 * so « +242 06 123 45 67 » (careers page) and « 06 123 45 67 » (read off a
 * CV) are the same person. Fewer than 8 digits is not a number to match by.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-9) : null;
}

type Candidate = {
  id: string;
  jobOfferId: string;
  email: string | null;
  phone: string | null;
};
export type OtherApplication = Candidate & {
  offerTitle: string;
  appliedAt: Date;
};
export type AlsoApplied = {
  offerId: string;
  offerTitle: string;
  appliedAt: string;
};

/**
 * For each listed candidate, the other offers the same person applied to,
 * newest first, one entry per offer: same e-mail or same number. Never their
 * own offer (one person, one application there).
 */
export function alsoApplied(
  listed: Candidate[],
  others: OtherApplication[],
): Map<string, AlsoApplied[]> {
  const byEmail = new Map<string, OtherApplication[]>();
  const byPhone = new Map<string, OtherApplication[]>();
  const push = (
    m: Map<string, OtherApplication[]>,
    k: string | null,
    o: OtherApplication,
  ) => {
    if (!k) return;
    const list = m.get(k);
    if (list) list.push(o);
    else m.set(k, [o]);
  };
  for (const o of others) {
    push(byEmail, emailKey(o.email), o);
    push(byPhone, phoneKey(o.phone), o);
  }
  const out = new Map<string, AlsoApplied[]>();
  for (const c of listed) {
    const e = emailKey(c.email);
    const p = phoneKey(c.phone);
    const found = [
      ...(e ? (byEmail.get(e) ?? []) : []),
      ...(p ? (byPhone.get(p) ?? []) : []),
    ]
      .filter((o) => o.id !== c.id && o.jobOfferId !== c.jobOfferId)
      .sort((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime());
    const seen = new Set<string>();
    const list: AlsoApplied[] = [];
    for (const o of found) {
      if (seen.has(o.jobOfferId)) continue;
      seen.add(o.jobOfferId);
      list.push({
        offerId: o.jobOfferId,
        offerTitle: o.offerTitle,
        appliedAt: o.appliedAt.toISOString(),
      });
      if (list.length === ALSO_APPLIED_MAX) break;
    }
    if (list.length) out.set(c.id, list);
  }
  return out;
}
