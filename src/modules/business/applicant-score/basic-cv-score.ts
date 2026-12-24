import { fold } from '../cv-screening/cv-grid';
import { MIN_TEXT_CHARS } from '../cv-screening/cv-files';
import { CITIES, SKILLS, TRADES, type LexiconEntry } from './cv-lexicon';

/**
 * What a careers-page CV says about the offer, worked out without a model: the
 * trade, the skills the offer names, its own words, the years it asks for and
 * its town. Uses no « CV inclus », so a business that has none left still has
 * its candidates sorted. It finds words, it does not understand them: it says
 * so on the card (« Sans IA ») and never refuses anyone.
 *
 * As for the Score Rabotka, what cannot be known is left out (null), never
 * counted as zero. The marks are stored; the weights apply on reading.
 */

export type BasicCvOffer = {
  title: string;
  description: string;
  note: string | null;
  categoryName: string | null;
  city: string | null;
  isRemote: boolean;
};

export type BasicCvPart =
  | { key: 'trade'; mark: number | null }
  /** `found` and `missing`: keys of the lexicon. */
  | { key: 'skills'; mark: number | null; found: string[]; missing: string[] }
  | { key: 'keywords'; mark: number | null; found: number; asked: number }
  /** In months. */
  | {
      key: 'experience';
      mark: number | null;
      found: number | null;
      asked: number | null;
    }
  | { key: 'location'; mark: number | null };

export type BasicCv = {
  /** False: a photo, a scan or an empty file. Only the AI analysis can read it. */
  readable: boolean;
  parts: BasicCvPart[];
};

/** Fewer, and how much of the list is found says too little. */
const MIN_SKILLS = 2;
const MIN_KEYWORDS = 8;
/** A good CV repeats this share of the offer's words, never all of them. */
const FULL_KEYWORDS = 0.35;
/** The trade shown in another town: worth less, not nothing. */
const OTHER_TOWN = 40;

const cache = new Map<string, RegExp>();

/** Whole words, the last one singular or plural, hyphen or space alike. */
function count(text: string, term: string): number {
  let re = cache.get(term);
  if (!re) {
    const body = term
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/[ -]/g, '[ -]');
    re = new RegExp(`(?<![\\p{L}\\p{N}])${body}s?(?![\\p{L}\\p{N}#+])`, 'gu');
    cache.set(term, re);
  }
  return [...text.matchAll(re)].length;
}

const has = (text: string, term: string) => count(text, term) > 0;

const named = (text: string, e: LexiconEntry) =>
  e.terms.some((t) => has(text, t));

const STOP = new Set(
  (
    'alors apres aucun aussi autre autres avant avec avoir bien bonne bonnes bons cadre candidat candidate candidats candidature candidatures cela celle celui certain chaque charge chargee ' +
    'chez comme competence competences contrat dans date depuis deux disponible disponibilite donc dont duree elle elles emploi encore entre entreprise equipe est etes etre experience experiences faire ' +
    'fait fonction fonctions forme formation homme horaires ideal idealement ils jour jours leur leurs lieu mais mission missions mois moins nos notre nous offre offres ' +
    'par pas pendant personne personnes peut plus plusieurs poste postes pour pouvoir principale principales profil profils quand que quel quelle qui quoi recherche recherchons recrute recrutement recrutons ' +
    'rejoignez rejoindre requis requise requises responsabilites salaire sans savoir selon sera serez seront ses soit solide solides son sont sous souhaite souhaitee sur taches tel telle temps toujours tous tout toute toutes travail travailler tres une vers vos votre vous ' +
    'about also and are our can for from have job must not the their they this will with work you your who what we be is of to in on as at or an team role skills ability required years year ans annee annees ' +
    'junior senior confirme confirmee debutant debutante urgent temporaire stage stagiaire interim'
  ).split(' '),
);

/** Drops plurals and the endings that change with the gender. */
function stem(word: string): string {
  const w = word.replace(/[sx]$/, '');
  if (w.length < 5) return w;
  return w.replace(/(euse|eur|trice|teur|iere|ier|ienne|ien|ee|e)$/, '');
}

function words(text: string): string[] {
  return text
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

/** Title words that say a rank, not a trade. */
const RANK = new Set(
  'agent assistant assistante responsable chef gestionnaire technicien technicienne charge chargee prestataire dirigeant dirigeante operateur aide employe manager'
    .split(' ')
    .map(stem),
);

/** The top of a CV: its title and its summary. */
const HEAD_CHARS = 300;

/**
 * How present a trade is in a CV: its title or several mentions, the person's
 * work; one mention in passing, half of it.
 */
function prominence(cv: string, terms: string[]): number {
  const head = cv.slice(0, HEAD_CHARS);
  if (terms.some((t) => has(head, t))) return 100;
  let n = 0;
  for (const t of terms) n += count(cv, t);
  return n === 0 ? 0 : n === 1 ? 50 : n === 2 ? 75 : 100;
}

function tradePart(offer: BasicCvOffer, cv: string): BasicCvPart {
  const title = fold(offer.title);
  const category = fold(offer.categoryName ?? '');
  const groupsOf = (text: string) =>
    TRADES.filter((g) => g.some((t) => has(text, t)));
  // The title says the work better than the category it was filed under.
  const byTitle = groupsOf(title);
  const groups = byTitle.length > 0 ? byTitle : groupsOf(category);
  if (groups.length > 0) {
    const terms = [...new Set(groups.flat())];
    return { key: 'trade', mark: prominence(cv, terms) };
  }
  const all = [...new Set(words(title))];
  const precise = all.filter((w) => !RANK.has(w));
  const asked = precise.length > 0 ? precise : all;
  if (asked.length === 0) return { key: 'trade', mark: null };
  const inCv = new Set(words(cv));
  const found = asked.filter((w) => inCv.has(w)).length;
  return { key: 'trade', mark: Math.round((found / asked.length) * 100) };
}

function skillsPart(offer: string, cv: string): BasicCvPart {
  const asked = SKILLS.filter((e) => named(offer, e));
  const found = asked.filter((e) => named(cv, e));
  return {
    key: 'skills',
    mark:
      asked.length < MIN_SKILLS
        ? null
        : Math.round((found.length / asked.length) * 100),
    found: found.map((e) => e.key),
    missing: asked.filter((e) => !found.includes(e)).map((e) => e.key),
  };
}

function keywordsPart(offer: string, cv: string): BasicCvPart {
  const asked = [...new Set(words(offer))];
  const inCv = new Set(words(cv));
  const found = asked.filter((w) => inCv.has(w)).length;
  return {
    key: 'keywords',
    mark:
      asked.length < MIN_KEYWORDS
        ? null
        : Math.min(
            100,
            Math.round((found / asked.length / FULL_KEYWORDS) * 100),
          ),
    found,
    asked: asked.length,
  };
}

const NUMBER: Record<string, number> = {
  un: 1,
  une: 1,
  one: 1,
  deux: 2,
  two: 2,
  trois: 3,
  three: 3,
  quatre: 4,
  four: 4,
  cinq: 5,
  five: 5,
  six: 6,
  sept: 7,
  huit: 8,
  dix: 10,
  ten: 10,
};
const N = `(\\d{1,2}|${Object.keys(NUMBER).join('|')})`;
const YEARS = '(?:ans?|annees?|years?)';
/** « 3 ans d'expérience », « expérience de 3 ans », « 2 à 5 ans d'expérience ». */
const STATED = [
  new RegExp(
    `\\b${N}\\+?(?: ?(?:a|-|to|ou) ?\\d{1,2})? ?${YEARS}(?: \\S+){0,3}? (?:d')?experience`,
    'g',
  ),
  new RegExp(
    `\\bexperience(?: \\S+){0,6}? ${N}\\+?(?: ?(?:a|-|to|ou) ?\\d{1,2})? ?${YEARS}\\b`,
    'g',
  ),
];

/** The most years a text states, in months; null when it states none. */
function statedMonths(text: string): number | null {
  const found = STATED.flatMap((re) =>
    [...text.matchAll(re)].map((m) => NUMBER[m[1]] ?? Number(m[1])),
  ).filter((n) => n > 0 && n <= 45);
  return found.length > 0 ? Math.max(...found) * 12 : null;
}

const MONTHS =
  'janv|fevr|fev|mars|avr|mai|juin|juil|aout|sept|oct|nov|dec|jan|feb|mar|apr|may|jun|jul|aug|sep'.split(
    '|',
  );
const MONTH_NUMBER = [
  1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9,
];
const DAY = `(?:(\\d{1,2})[/.]|(${MONTHS.join('|')})[a-z]*\\.? ?)?`;
const RANGE = new RegExp(
  `(?<![\\d/])${DAY}((?:19|20)\\d{2})\\s?(?:-|a|au|to|jusqu'a|/)\\s?(?:${DAY}((?:19|20)\\d{2})|(aujourd'hui|ce jour|present|en cours|actuel\\w*|now|today|current))(?!\\d)`,
  'g',
);
/** A period near one of these is studies, not work. */
const STUDIES =
  /\b(licence|master|bachelor|baccalaureat|bac|bts|dut|cap|bep|universite|university|lycee|college|ecole|school|faculte|diplome|degree|doctorat|certificat|etudes)\b/;

/** The months covered by the periods of work a CV lists, each once. */
function workedMonths(cv: string, now: Date): number | null {
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const covered = new Set<number>();
  for (const m of cv.matchAll(RANGE)) {
    const near = cv.slice(
      Math.max(0, m.index - 50),
      m.index + m[0].length + 50,
    );
    if (STUDIES.test(near)) continue;
    const month = (n?: string, name?: string) =>
      n
        ? Number(n)
        : name
          ? MONTH_NUMBER[MONTHS.findIndex((x) => name.startsWith(x))]
          : null;
    const from = Number(m[3]) * 12 + ((month(m[1], m[2]) ?? 1) - 1);
    const to = m[7]
      ? today
      : Math.min(today, Number(m[6]) * 12 + ((month(m[4], m[5]) ?? 12) - 1));
    if (to < from || to - from > 45 * 12) continue;
    for (let i = from; i <= to; i++) covered.add(i);
  }
  return covered.size > 0 ? covered.size : null;
}

function experiencePart(offer: string, cv: string, now: Date): BasicCvPart {
  const asked = statedMonths(offer);
  const found = Math.max(statedMonths(cv) ?? 0, workedMonths(cv, now) ?? 0);
  return {
    key: 'experience',
    // No dates in the CV: unknown, not a beginner.
    mark:
      asked === null || found === 0
        ? null
        : Math.min(100, Math.round((found / asked) * 100)),
    found: found || null,
    asked,
  };
}

function locationPart(offer: BasicCvOffer, cv: string): BasicCvPart {
  const city = fold(offer.city ?? '');
  const mark =
    offer.isRemote || !city
      ? null
      : has(cv, city)
        ? 100
        : CITIES.some((c) => c !== city && has(cv, c))
          ? OTHER_TOWN
          : null;
  return { key: 'location', mark };
}

export function basicCv(
  offer: BasicCvOffer,
  cvText: string,
  now = new Date(),
): BasicCv {
  if (cvText.trim().length < MIN_TEXT_CHARS) {
    return { readable: false, parts: [] };
  }
  const cv = fold(cvText);
  const asked = fold(
    [offer.title, offer.description, offer.note ?? ''].join('\n'),
  );
  const trade = tradePart(offer, cv);
  const experience = experiencePart(asked, cv, now);
  return {
    readable: true,
    parts: [
      trade,
      skillsPart(asked, cv),
      keywordsPart(asked, cv),
      // Years in another trade are not the years asked for: the trade's mark
      // already says so.
      trade.mark === 0 ? { ...experience, mark: null } : experience,
      locationPart(offer, cv),
    ],
  };
}

/** A lexicon key as the reader's language says it. */
export function skillLabel(key: string, language: 'fr' | 'en'): string {
  return SKILLS.find((s) => s.key === key)?.[language] ?? key;
}

/** What is stored, checked: a shape from another version reads as none. */
export function storedBasicCv(value: unknown): BasicCv | null {
  const v = value as BasicCv | null;
  return v && typeof v.readable === 'boolean' && Array.isArray(v.parts)
    ? v
    : null;
}

/** Once the CV is deleted: the marks stay, what quotes it goes. */
export function forgetBasicCv(value: unknown): BasicCv | null {
  const cv = storedBasicCv(value);
  return (
    cv && {
      ...cv,
      parts: cv.parts.map((p) =>
        p.key === 'skills' ? { ...p, found: [], missing: [] } : p,
      ),
    }
  );
}

/** As the business reads it: why the CV got its marks. */
export function basicCvView(cv: BasicCv | null) {
  if (!cv) return null;
  const skills = cv.parts.find((p) => p.key === 'skills');
  const experience = cv.parts.find((p) => p.key === 'experience');
  const labels = (keys: string[] = []) =>
    keys.map((k) => ({ fr: skillLabel(k, 'fr'), en: skillLabel(k, 'en') }));
  return {
    /** False: a photo or a scan, for the AI analysis only. */
    readable: cv.readable,
    marks: cv.parts.flatMap((p) =>
      p.mark === null ? [] : [{ key: p.key, mark: p.mark }],
    ),
    found: labels(skills?.found),
    missing: labels(skills?.missing),
    /** In months; null when the offer asks for none or the CV shows none. */
    experience:
      experience && experience.asked !== null && experience.found !== null
        ? { found: experience.found, asked: experience.asked }
        : null,
  };
}
