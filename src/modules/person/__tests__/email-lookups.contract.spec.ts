import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { globSync } from 'glob';

/**
 * An e-mail address is a person's (people.email), shared by their worker and
 * employer profiles: "which profile is this address?" has one answer, in
 * src/modules/person/person.ts (`profileIdForEmail`). A profile query that
 * filters on `email` anywhere else picks one of the two at random.
 *
 * The business team's check is the one exception: it asks for a BUSINESS
 * profile, which is its person's only one.
 */
const ALLOWED = new Set([
  'modules/person/person.ts',
  'modules/business/team/team.service.ts',
]);

const SRC = path.join(__dirname, '..', '..', '..');

/** `email: <anything but true|false>` or the `{ email }` shorthand. */
const FILTERS_ON_EMAIL =
  /(^|[\s,{])email\s*:(?!\s*(true|false)\b)|[{,]\s*email\s*[,}]/;

/** The `where` of each profile read: `profile.findX({ ... })`. */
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

describe('e-mail lookups go through the person', () => {
  it('no profile read filters on email outside person.ts', () => {
    const offenders: string[] = [];
    for (const file of globSync('**/*.ts', {
      cwd: SRC,
      ignore: ['**/__tests__/**', '**/*.spec.ts'],
    })) {
      if (ALLOWED.has(file.split(path.sep).join('/'))) continue;
      const source = readFileSync(path.join(SRC, file), 'utf8');
      for (const call of profileReads(source)) {
        if (FILTERS_ON_EMAIL.test(call)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('catches an email filter and lets selects through', () => {
    const flagged = (code: string) =>
      profileReads(code).some((c) => FILTERS_ON_EMAIL.test(c));
    expect(flagged('db.profile.findFirst({ where: { email } })')).toBe(true);
    expect(
      flagged(
        "db.profile.findMany({ where: { email: { equals: e, mode: 'insensitive' } } })",
      ),
    ).toBe(true);
    expect(
      flagged(
        'db.profile.findUnique({ where: { id }, select: { email: true } })',
      ),
    ).toBe(false);
  });
});
