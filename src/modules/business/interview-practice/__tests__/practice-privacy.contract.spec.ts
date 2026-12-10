import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * « S'entraîner à l'entretien » is the candidate's alone: the business is
 * never shown a session, its answers or its score. So nothing outside this
 * module reads the practice tables — a new business screen that did would
 * have to change this test, and say why.
 */
const SRC = join(__dirname, '..', '..', '..', '..');
const MODULE = join(__dirname, '..');
const DELEGATES = /\.(interviewPractice|interviewPracticeAnswer)\b/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith('.ts') && !path.includes(`${sep}__tests__${sep}`)
      ? [path]
      : [];
  });
}

describe('practice privacy', () => {
  it('no code outside the practice module reads practice sessions', () => {
    const readers = files(SRC)
      .filter((f) => !f.startsWith(MODULE))
      .filter((f) => DELEGATES.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f));
    expect(readers).toEqual([]);
  });
});
