import { QDRANT_COLLECTION_PREFIX } from '../../qdrant/qdrant.config';

/**
 * « Mes profils » search in plain words (ATS plan, item 12): one point per
 * analysed CV of a business, e5 like the help corpus (multilingual, 1024d),
 * from the shared embedder only. The prefix is what QdrantService checks
 * before touching a collection.
 */
export const CANDIDATES_COLLECTION = `${QDRANT_COLLECTION_PREFIX}business_candidates`;
export const CANDIDATES_DIM = 1024;

/**
 * Bump when the payload or the passage changes: points of another version are
 * re-indexed by the sweep. Qdrant's `must` drops a point without the key, so
 * a filter on a new key over old points would return nothing.
 *
 * 1 → business_profile_id, resume_id
 */
export const CANDIDATES_SCHEMA_VERSION = 1;

/** Filtered on at every search: the business is enforced in Qdrant, never after. */
export const CANDIDATES_INDEXED_KEYS = ['business_profile_id'] as const;
