import { foldText } from '../shared/text';

/**
 * Query expansion for the corpus.
 *
 * This is what replaced the jargon lexicon the original spec called for. That
 * design existed to make an internal Slavic term (`zakaz`) retrievable; the
 * term appears nowhere in this platform — not in the schema, the bot, the
 * client, or any user-facing string — so expanding it would have been
 * scaffolding for a word nobody types.
 *
 * What users *do* type is French without accents, French misspelled, and the
 * everyday word rather than the product's word. That is the real gap between a
 * question and the corpus, and it is what these entries close.
 *
 * Each key is matched against the FOLDED query, so `penalite`, `pénalité` and
 * `PÉNALITÉ` are one entry, not three.
 */
const ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  // The product's word vs. the street's word.
  ['boulot', ['mission', 'travail', 'offre']],
  ['job', ['mission', 'travail', 'offre']],
  ['taf', ['mission', 'travail']],
  ['emploi', ['mission', 'offre']],
  ['annonce', ['offre', 'mission']],
  ['patron', ['recruteur', 'employeur']],
  ['employeur', ['recruteur']],
  ['ouvrier', ['travailleur']],
  ['candidat', ['travailleur', 'candidature']],

  // Money, which is most of what support is asked about.
  ['argent', ['paiement', 'credit', 'portefeuille']],
  ['sous', ['argent', 'paiement']],
  ['prix', ['tarif', 'frais']],
  ['cout', ['tarif', 'frais']],
  ['payer', ['paiement', 'tarif']],
  ['rembourse', ['credit', 'conversion', 'expiration']],
  ['momo', ['mobile money', 'paiement']],
  ['airtel', ['mobile money', 'paiement']],
  ['orange money', ['mobile money', 'paiement']],

  // The mechanisms, named the way people name them.
  ['numero', ['contact', 'deblocage']],
  ['telephone', ['contact', 'deblocage']],
  ['debloquer', ['deblocage', 'contact']],
  ['amende', ['penalite']],
  ['sanction', ['penalite']],
  ['bloque', ['penalite', 'blocage', 'compte']],
  ['note', ['evaluation', 'score de fiabilite']],
  ['etoile', ['evaluation', 'note']],
  ['papier', ['kyc', 'verification', 'piece identite']],
  ['carte identite', ['kyc', 'verification']],
  ['cni', ['kyc', 'verification', 'piece identite']],
  ['selfie', ['kyc', 'verification']],
  ['verifie', ['kyc', 'verification']],
  ['inscription', ['inscrire', 'compte', 'profil']],
  ['probleme', ['reclamation', 'litige', 'support']],
  ['plainte', ['reclamation', 'litige']],
  ['arnaque', ['litige', 'reclamation', 'securite']],
  ['aide', ['support', 'assistance']],
  ['parler', ['support', 'humain', 'equipe']],
  ['quelqu un', ['support', 'humain']],
  ['humain', ['support', 'equipe']],
  ['conseiller', ['support', 'equipe']],
  ['reference', ['offre', 'mission', 'retrouver']],
  ['credibilite', ['score de fiabilite', 'confiance', 'evaluation']],
  ['confiance', ['score de fiabilite', 'credibilite']],
  ['serieux', ['score de fiabilite', 'credibilite']],
  ['portfolio', ['realisations', 'photos', 'travaux']],
  ['realisation', ['portfolio', 'photos']],
  ['optimiser', ['profil', 'completer', 'ameliorer']],
  ['ameliorer', ['profil', 'score de fiabilite']],
  ['refuse', ['kyc', 'verification', 'motif', 'rejet']],
  ['rejete', ['kyc', 'verification', 'motif']],

  // Publishing, said the way a recruiter says it.
  //
  // « Je veux créer un job » retrieved the PORTFOLIO article and logged a gap:
  // `job` expands to mission/travail/offre, all worker vocabulary, and nothing
  // reached the one article that answers it — « Comment publier une mission »,
  // which is written around *publier* and *annonce*. The recruiter's whole
  // intent was invisible to the corpus.
  //
  // Multi-word triggers where the verb is ambiguous: « créer » alone also
  // starts « créer un compte », which is a different article entirely.
  ['creer un job', ['publier', 'annonce', 'recruteur']],
  ['creer une offre', ['publier', 'annonce']],
  ['creer une mission', ['publier', 'annonce']],
  ['creer un emploi', ['publier', 'annonce', 'recruteur']],
  ['creer du travail', ['publier', 'annonce', 'recruteur']],
  ['poster', ['publier', 'annonce', 'offre']],
  ['publier', ['annonce', 'offre', 'mission']],
  ['recruter', ['publier', 'annonce', 'travailleur']],
  ['embaucher', ['recruter', 'publier', 'annonce']],
  ['engager quelqu un', ['recruter', 'publier', 'annonce']],
  ['besoin de quelqu un', ['recruter', 'publier', 'annonce']],
  // Sécurité du compte et vie privée. Les gens écrivent « piraté » ou
  // « on a pris mon compte », jamais « compromission ».
  ['pirate', ['securite', 'compte', 'usurpation']],
  ['hacke', ['securite', 'compte', 'usurpation']],
  ['vole', ['securite', 'compte', 'usurpation']],
  ['usurpation', ['securite', 'identite', 'compte']],
  ['faux profil', ['usurpation', 'securite']],
  ['hameconnage', ['securite', 'lien', 'arnaque']],
  ['phishing', ['securite', 'lien', 'arnaque']],
  ['lien suspect', ['securite', 'arnaque']],
  ['mot de passe', ['securite', 'compte']],
  // Données personnelles. « RGPD » revient souvent par habitude, même hors UE.
  ['mes donnees', ['donnees personnelles', 'confidentialite']],
  ['vie privee', ['donnees personnelles', 'confidentialite']],
  ['rgpd', ['donnees personnelles', 'confidentialite']],
  ['confidentialite', ['donnees personnelles']],
  ['supprimer mon compte', ['donnees personnelles', 'reclamation']],
  ['cgu', ['conditions', 'donnees personnelles']],

  // Everything below was missing from the corpus until 2026-12-07, when VoVa
  // told a company « Rabotka n'est pas un ATS ». Short triggers carry spaces
  // on both sides: they match a whole word only (`expandQuery` pads the
  // query), so « ats » is not found in « résultats », nor « chat » in « achat ».

  // Rabotka Business, the organisations' ATS.
  [' ats ', ['rabotka business', 'logiciel de recrutement', 'entreprise']],
  ['logiciel de recrutement', ['rabotka business', 'ats']],
  ['outil de recrutement', ['rabotka business', 'ats']],
  ['business', ['rabotka business', 'organisations']],
  ['entreprise', ['rabotka business', 'organisations']],
  ['societe', ['entreprise', 'rabotka business']],
  [' ong ', ['organisations', 'rabotka business']],
  ['analyse de cv', ['rabotka business', 'cv']],
  ['page carriere', ['rabotka business', 'entreprise']],
  [' demo', ['demonstration', 'demander une demo', 'rabotka business']],
  ['demonstration', ['demo', 'rabotka business']],
  // Company offers and interviews, on the candidate's side.
  [' cdi ', ['offre d emploi', 'entreprise', 'rabotka business']],
  [' cdd ', ['offre d emploi', 'entreprise', 'rabotka business']],
  [' stage ', ['offre d emploi', 'entreprise']],
  ['entretien', ['invitation', 'creneau', 'visio']],
  ['visio', ['entretien', 'invitation']],
  // The worker's own CV.
  [' cv ', ['mon cv', 'curriculum']],
  ['curriculum', ['cv', 'mon cv']],
  ['linkedin', ['mon cv', 'profil linkedin']],
  // Field agents. « agent » with a leading space: « argent » must not match.
  [' agent', ['agents rabotka', 'agent de terrain']],
  ['demarcheur', ['agents rabotka', 'agent de terrain']],
  // Parrainage.
  ['parrain', ['parrainage', 'code de parrainage']],
  ['filleul', ['parrainage']],
  ['inviter un ami', ['parrainage']],
  ['code ami', ['parrainage']],
  // Announcements on WhatsApp.
  [' stop ', ['arreter les annonces', 'reprendre']],
  ['desabonner', ['arreter les annonces', 'stop']],
  ['trop de messages', ['arreter les annonces', 'stop']],
  ['spam', ['arreter les annonces', 'stop']],
  // The in-app chat.
  ['discussion', ['messages', 'masquage']],
  [' chat ', ['discussion']],
  ['masque', ['discussion', 'masquage']],
  ['censure', ['discussion', 'masquage']],
  // Countries and currencies.
  ['dollar', ['monnaie', 'pays']],
  ['devise', ['monnaie', 'pays']],
  ['monnaie', ['pays', 'fcfa']],
  ['autre pays', ['pays', 'monnaie']],
  ['etranger', ['pays', 'autre pays']],
  [' rdc ', ['pays', 'dollars']],
  ['kinshasa', ['pays', 'dollars']],
  ['teletravail', ['pays']],
  // Documents.
  ['contrat', ['contrat de mission', 'pdf']],
  [' recu ', ['recu', 'facture']],
  ['facture', ['mes factures', 'recu']],
  // Two accounts on one number.
  ['deux comptes', ['ajouter un compte', 'changer de compte']],
  ['changer de compte', ['deux comptes', 'ajouter un compte']],
  ['autre compte', ['deux comptes', 'changer de compte']],
  ['aussi recruter', ['ajouter un compte', 'deux comptes']],
  ['aussi travailler', ['ajouter un compte', 'deux comptes']],
];

/**
 * Appends the aliases whose trigger appears in the query.
 *
 * Additive on purpose — the user's own words are the strongest signal and are
 * never replaced, only supplemented. Deterministic and free: no model call, so
 * it cannot fail, time out, or fall over to a second provider.
 */
export function expandQuery(query: string): string {
  const folded = foldText(query);
  if (!folded) return query;

  // Padded so a trigger written with spaces around it matches a whole word.
  const padded = ` ${folded} `;
  const additions = new Set<string>();
  for (const [trigger, expansions] of ALIASES) {
    if (!padded.includes(trigger)) continue;
    for (const term of expansions) {
      if (!folded.includes(foldText(term))) additions.add(term);
    }
  }

  // Accent-folded forms of the accented words, and only those.
  //
  // The dense leg is largely indifferent to accents; the SPARSE leg is not — it
  // matches tokens, and «pénalités» and «penalites» are two different ones. A
  // user typing without accents would otherwise lose the lexical half of the
  // search against a corpus written with them, and vice versa.
  //
  // Only the accented words are folded, rather than appending the whole query
  // again: a duplicated query doubles every term's frequency for no gain and
  // makes the logged query twice as hard to read.
  for (const word of query.split(/\s+/)) {
    const strippedWord = word.replace(/[^\p{L}\p{N}]/gu, '');
    if (!strippedWord) continue;
    const foldedWord = foldText(strippedWord);
    if (foldedWord && foldedWord !== strippedWord.toLowerCase()) {
      additions.add(foldedWord);
    }
  }

  if (additions.size === 0) return query;
  return `${query} ${[...additions].join(' ')}`;
}
