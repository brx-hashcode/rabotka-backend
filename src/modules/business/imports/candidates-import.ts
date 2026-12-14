import { emailKey, phoneKey } from '../careers/also-applied';
import { splitName } from '../careers/imported-contact';
import {
  isIssue,
  parseEmail,
  parsePhone,
  unmappedColumns,
  type ImportField,
  type Issue,
  type Mapping,
  type RowStatus,
} from './import-fields';
import type { Sheet } from './spreadsheet-reader';

/**
 * « Importer un fichier Excel » on an offer: people the business already
 * has (another ATS, a list kept in Excel) become candidates of the offer,
 * with no CV until one is added. A name, and an e-mail or a number to reach
 * them by; any other column is kept on their card, as an answer.
 */

export type CandidateKey =
  'fullName' | 'firstName' | 'lastName' | 'email' | 'phone';

// « Nom complet » before « Nom »: a « Nom » column is a last name.
export const CANDIDATE_FIELDS: readonly ImportField<CandidateKey>[] = [
  {
    key: 'fullName',
    header: 'Nom complet',
    synonyms: [
      'Nom et prénom',
      'Nom prénom',
      'Prénom et nom',
      'Prénom nom',
      'Candidat',
      'Name',
      'Full name',
      'Candidate',
      'Candidate name',
    ],
    example: '',
  },
  {
    key: 'firstName',
    header: 'Prénom',
    synonyms: ['Prénoms', 'First name', 'Firstname', 'Given name'],
    example: 'Grâce',
  },
  {
    key: 'lastName',
    header: 'Nom',
    synonyms: [
      'Nom de famille',
      'Last name',
      'Lastname',
      'Surname',
      'Family name',
    ],
    example: 'Mabiala',
  },
  {
    key: 'email',
    header: 'E-mail',
    synonyms: [
      'Email',
      'Mail',
      'Courriel',
      'Adresse e-mail',
      'Adresse email',
      'Adresse mail',
      'Email address',
      'E-mail address',
    ],
    example: 'grace.mabiala@example.com',
  },
  {
    key: 'phone',
    header: 'Téléphone',
    synonyms: [
      'Tél',
      'Tel',
      'Tél.',
      'Numéro',
      'Numéro de téléphone',
      'Portable',
      'Mobile',
      'WhatsApp',
      'Phone',
      'Phone number',
      'Mobile phone',
    ],
    example: '+242 06 123 45 67',
  },
];

/** At most this many other columns are kept on a card. */
const EXTRAS_MAX = 20;
const NAME_MAX = 80;

export type CandidateRow = {
  /** Its line in the file. */
  line: number;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  /** The other columns, kept on the card: { label: header, value }. */
  extras: { label: string; value: string }[];
  status: RowStatus;
  issues: Issue[];
};

/** Who is already a candidate of the offer, by e-mail and by number. */
export type KnownCandidates = { emails: Set<string>; phones: Set<string> };

export function checkCandidates(
  sheet: Sheet,
  mapping: Mapping<CandidateKey>,
  known: KnownCandidates,
  /** « Garder les autres colonnes »: on the card, as answers. */
  keepOthers: boolean,
): CandidateRow[] {
  const cell = (row: string[], key: CandidateKey) => {
    const at = mapping[key];
    return at === null ? '' : (row[at] ?? '').trim();
  };
  const others = keepOthers ? unmappedColumns(sheet.headers, mapping) : [];
  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();

  return sheet.rows.map((row, i) => {
    const issues: Issue[] = [];
    let firstName = cell(row, 'firstName');
    let lastName = cell(row, 'lastName');
    if (!firstName && !lastName) {
      const split = splitName(cell(row, 'fullName'));
      firstName = split.first;
      lastName = split.last;
    }
    firstName = firstName.slice(0, NAME_MAX);
    lastName = lastName.slice(0, NAME_MAX);
    if (!firstName && !lastName) issues.push({ code: 'needName' });

    const email = parseEmail(cell(row, 'email'));
    const phone = parsePhone(cell(row, 'phone'));
    if (isIssue(email)) issues.push(email);
    if (isIssue(phone)) issues.push(phone);
    const goodEmail = isIssue(email) ? null : email;
    const goodPhone = isIssue(phone) ? null : phone;
    if (!goodEmail && !goodPhone && !isIssue(email) && !isIssue(phone)) {
      issues.push({ code: 'needContact' });
    }

    let status: RowStatus = issues.length ? 'error' : 'ok';
    if (status === 'ok') {
      const e = emailKey(goodEmail);
      const p = phoneKey(goodPhone);
      if ((e && known.emails.has(e)) || (p && known.phones.has(p))) {
        status = 'duplicate';
        issues.push({ code: 'alreadyCandidate' });
      } else if ((e && seenEmails.has(e)) || (p && seenPhones.has(p))) {
        status = 'duplicate';
        issues.push({ code: 'repeatedInFile' });
      } else {
        if (e) seenEmails.add(e);
        if (p) seenPhones.add(p);
      }
    }

    return {
      line: sheet.lines[i] ?? i + 2,
      firstName,
      lastName,
      email: goodEmail,
      phone: goodPhone,
      extras: others
        .filter((c) => (row[c] ?? '').trim() !== '')
        .slice(0, EXTRAS_MAX)
        .map((c) => ({
          label: sheet.headers[c].slice(0, 100),
          value: row[c].trim().slice(0, 2000),
        })),
      status,
      issues,
    };
  });
}
