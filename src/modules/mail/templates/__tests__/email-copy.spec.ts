import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emailFooter } from '../layout';
import { everyEmail } from './every-email.fixture';

/**
 * The writing rules of the e-mails (docs/rabotka-business/lexique.md): said
 * plainly, by a person. These phrases were all in the e-mails once.
 */
const BANNED: RegExp[] = [
  // Accounts, passwords, how easy it is.
  /sans (créer de )?compte|(without|no) (creating )?(an )?account|mot de passe|password/i,
  /quelques minutes|a few minutes/i,
  // Who will or won't see an answer.
  /au recruteur seulement|recruiter only|ne (voit|verra) (jamais|pas)|never sees/i,
  // Stock phrases.
  /bonne nouvelle|good news|avec succès|successfully|n'hésitez pas|feel free|nous avons le regret|plus brefs délais|meilleurs délais|informé\(e\)|invité\(e\)/i,
  /(merci de|merci pour) votre (confiance|compréhension|patience)|thank you for your (trust|understanding)/i,
  /petit rappel|quick reminder/i,
  // Internal words.
  /\bKYC\b|débloquer/i,
  /\p{Extended_Pictographic}/u,
  / — |&mdash;/,
];

/** The visible text: comments, attributes and `&copy;`-like marks aside. */
const text = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;|’/g, "'")
    .replace(/\s+/g, ' ');

describe('the copy of every e-mail', () => {
  const emails = everyEmail();

  it.each(emails.map((e) => [`${e.name} [${e.language}]`, e] as const))(
    '%s',
    (_name, e) => {
      for (const banned of BANNED) {
        expect(text(e.html)).not.toMatch(banned);
        if (e.subject) expect(e.subject).not.toMatch(banned);
      }
      // A link that goes nowhere, a figure nobody measured.
      expect(e.html).not.toMatch(/href="#"|benchmark/i);
      expect(e.html).not.toMatch(/undefined|\[object|NaN|Invalid Date/);
      // Two sentences joined by a semicolon (entities aside).
      expect(text(e.html).replace(/&#?\w+;/g, '')).not.toContain(';');
    },
  );

  it('covers every template of the folder', () => {
    const fixture = readFileSync(
      join(__dirname, 'every-email.fixture.ts'),
      'utf8',
    );
    const files = readdirSync(join(__dirname, '..'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => f.replace(/\.ts$/, ''))
      .filter(
        (f) =>
          !['index', 'layout', 'logo-asset', 'social-icons-asset'].includes(f),
      );
    for (const f of files) expect(fixture).toContain(`'../${f}'`);
  });

  it('does not claim the reader uses Rabotka: a candidate or a referee may not', () => {
    for (const language of ['fr', 'en'] as const) {
      expect(emailFooter(undefined, 'business', language)).not.toMatch(
        /parce que vous utilisez|because you use/,
      );
    }
  });
});
