import { QDRANT_COLLECTION_PREFIX } from '../qdrant/qdrant.config';
import type {
  TypesenseCollectionSchema,
  TypesenseField,
} from './typesense.client';

/**
 * « Trouver des profils » on Typesense: ranked, typo-tolerant, one word is
 * enough, synonyms, and meaning through our own e5 vectors (1024d, the shared
 * embedder). Dev and prod share the instance, so names carry the env prefix.
 *
 * Search reads the alias; the sweep fills `WORKERS_SEARCH_COLLECTION`. When
 * the version changes a new collection is filled in the background and the
 * alias moves to it once every worker is in, so search never sees a half
 * index.
 *
 * 1 → first schema
 */
export const WORKERS_SEARCH_VERSION = 1;
export const WORKERS_SEARCH_ALIAS = `${QDRANT_COLLECTION_PREFIX}workers_search`;
export const WORKERS_SEARCH_COLLECTION = `${WORKERS_SEARCH_ALIAS}_v${WORKERS_SEARCH_VERSION}`;
export const WORKERS_SYNONYMS = `${QDRANT_COLLECTION_PREFIX}workers_synonyms`;
export const WORKERS_SEARCH_DIM = 1024;

/** `country_code` of a worker who gave none: in every country's scope, as in Postgres. */
export const NO_COUNTRY = 'none';

/**
 * What a search reads, strongest first, and how much each weighs: a trade or
 * a mission says what someone does more surely than a sentence of their CV.
 */
export const QUERY_BY = [
  'trades',
  'missions',
  'description',
  'cv',
  'portfolio',
  'name',
];
export const QUERY_BY_WEIGHTS = [15, 12, 10, 6, 6, 4];

const text = (name: string, type = 'string'): TypesenseField => ({
  name,
  type,
  locale: 'fr',
  stem: true,
  optional: true,
});

export function workersSearchSchema(name: string): TypesenseCollectionSchema {
  return {
    name,
    synonym_sets: [WORKERS_SYNONYMS],
    default_sorting_field: 'reliability_score',
    fields: [
      text('name'),
      text('trades', 'string[]'),
      text('missions', 'string[]'),
      text('description'),
      text('cv'),
      text('portfolio'),
      { name: 'country_code', type: 'string', facet: true },
      { name: 'verified', type: 'int32' },
      { name: 'reliability_score', type: 'int32' },
      {
        name: 'embedding',
        type: 'float[]',
        num_dim: WORKERS_SEARCH_DIM,
        vec_dist: 'cosine',
        optional: true,
      },
    ],
  };
}

/**
 * Words people use for the same job. Folded (no accents, lowercase), the way
 * Typesense compares them. Each group is two-way.
 */
export const WORKER_SYNONYMS: { id: string; synonyms: string[] }[] = [
  {
    id: 'dev',
    synonyms: ['developpeur', 'dev', 'programmeur', 'developer', 'codeur'],
  },
  {
    id: 'frontend',
    synonyms: ['frontend', 'front-end', 'front end', 'integrateur web'],
  },
  { id: 'backend', synonyms: ['backend', 'back-end', 'back end'] },
  { id: 'fullstack', synonyms: ['fullstack', 'full-stack', 'full stack'] },
  {
    id: 'mobile',
    synonyms: [
      'android',
      'ios',
      'flutter',
      'react native',
      'developpeur mobile',
    ],
  },
  { id: 'informatique', synonyms: ['informatique', 'it', 'informaticien'] },
  {
    id: 'chauffeur',
    synonyms: ['chauffeur', 'conducteur', 'driver', 'livreur'],
  },
  {
    id: 'menage',
    synonyms: [
      'menage',
      'nettoyage',
      'femme de menage',
      'agent d entretien',
      'technicien de surface',
    ],
  },
  {
    id: 'nounou',
    synonyms: ['nounou', 'baby-sitter', 'babysitter', 'garde d enfants'],
  },
  {
    id: 'cuisinier',
    synonyms: ['cuisinier', 'cuisiniere', 'chef cuisinier', 'cook'],
  },
  {
    id: 'securite',
    synonyms: ['gardien', 'vigile', 'agent de securite', 'sentinelle'],
  },
  {
    id: 'electricien',
    synonyms: ['electricien', 'electricite', 'electricity'],
  },
  { id: 'plombier', synonyms: ['plombier', 'plomberie', 'plumber'] },
  { id: 'macon', synonyms: ['macon', 'maconnerie', 'btp', 'construction'] },
  { id: 'comptable', synonyms: ['comptable', 'comptabilite', 'accountant'] },
  {
    id: 'secretaire',
    synonyms: [
      'secretaire',
      'assistante administrative',
      'assistant administratif',
    ],
  },
  {
    id: 'commercial',
    synonyms: ['commercial', 'vendeur', 'vendeuse', 'sales'],
  },
  { id: 'graphiste', synonyms: ['graphiste', 'designer', 'infographiste'] },
  {
    id: 'marketing',
    synonyms: ['marketing', 'community manager', 'marketing digital'],
  },
  {
    id: 'enseignant',
    synonyms: ['enseignant', 'professeur', 'prof', 'formateur', 'repetiteur'],
  },
  {
    id: 'infirmier',
    synonyms: ['infirmier', 'infirmiere', 'aide-soignant', 'aide soignante'],
  },
];
