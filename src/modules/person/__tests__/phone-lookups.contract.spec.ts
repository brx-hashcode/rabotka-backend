import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { globSync } from 'glob';

/**
 * A number is a person's, and a person may hold a worker and an employer
 * profile on it: "which profile is this number?" has one answer, in
 * src/modules/person/person.ts (`profileIdForPhone`). A profile query that
 * filters on `phone` anywhere else picks one of the two at random.
 *
 * The field agents' lookup is the one exception: it asks for the WORKER on
 * a number, which is one profile by construction.
 */
const ALLOWED = new Set([
  'modules/person/person.ts',
  'modules/field-agent/agent-lead.service.ts',
]);

const SRC = path.join(__dirname, '..', '..', '..');

/**
 * Whether a profile read filters on the phone: `phone: <anything but
 * true|false>` (a `where`, even inside a ternary) or the `{ phone }`
 * shorthand. `phone: true` is a `select` and fine.
 */
const FILTERS_ON_PHONE =
  /(^|[\s,{])phone\s*:(?!\s*(true|false)\b)|[{,]\s*phone\s*[,}]/;

/** The text of each profile read: `profile.findX({ ... })`. */
function profileReads(source: string): string[] {
  const out: string[] = [];
  const start =
    /\.profile\.(findFirst|findFirstOrThrow|findMany|findUnique|findUniqueOrThrow|count)\(\{/g;
  for (let m = start.exec(source); m; m = start.exec(source)) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (depth > 0 && i < source.length) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') depth -= 1;
      i += 1;
    }
    out.push(source.slice(m.index, i));
  }
  return out;
}

describe('phone lookups go through the person', () => {
  it('finds the source files at all', () => {
    expect(globSync('**/*.ts', { cwd: SRC }).length).toBeGreaterThan(100);
  });

  it('no profile read filters on phone outside person.ts', () => {
    const offenders: string[] = [];
    for (const file of globSync('**/*.ts', {
      cwd: SRC,
      ignore: ['**/__tests__/**', '**/*.spec.ts'],
    })) {
      if (ALLOWED.has(file.split(path.sep).join('/'))) continue;
      const source = readFileSync(path.join(SRC, file), 'utf8');
      for (const call of profileReads(source)) {
        if (FILTERS_ON_PHONE.test(call)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('the phone-lookup check itself', () => {
  it('catches a phone filter, ternary or shorthand, and lets selects through', () => {
    const flagged = (code: string) =>
      profileReads(code).some((c) => FILTERS_ON_PHONE.test(c));
    expect(
      flagged(
        'db.profile.findFirst({ where: id ? { id } : { phone: { in: [a] } }, select: { id: true } })',
      ),
    ).toBe(true);
    expect(flagged('db.profile.findUnique({ where: { phone } })')).toBe(true);
    expect(
      flagged(
        'db.profile.findUnique({ where: { id }, select: { phone: true } })',
      ),
    ).toBe(false);
  });
});
