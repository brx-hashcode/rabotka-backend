import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HelpEmbeddingsService } from '../rag/retrieval/embeddings.service';
import {
  TypesenseClient,
  type TypesenseResult,
  type TypesenseSearch,
} from './typesense.client';
import {
  QUERY_BY,
  QUERY_BY_WEIGHTS,
  WORKERS_SEARCH_ALIAS,
} from './worker-search.config';
import {
  countryFilter,
  meaningCut,
  mergeTiers,
  type Match,
} from './worker-document';

/** Typesense's largest page. */
const PAGE = 250;
/** Profiles matching every word, at most: past this nobody pages further. */
const MAX_EXACT = 1_000;
/** Close profiles, at most. */
const MAX_CLOSE = PAGE;
/** Profiles the meaning cut is measured on. */
const MEANING_POOL = 100;
/**
 * The share of meaning in the close list's ranking (Typesense rank fusion).
 * Meaning only runs when no profile has every word, and then a profile with
 * one weak word of the query (« eau ») should not outrank the plumber.
 */
const MEANING_WEIGHT = 0.6;
/** A query waits this long for its vector, then goes on by words. */
const EMBED_TIMEOUT_MS = 1_500;

/**
 * Relevance in a few bands, then the badge, then reliability: inside a band
 * the trusted profile comes first, as on the Postgres search.
 */
const SORT =
  '_text_match(buckets: 4):desc,verified:desc,reliability_score:desc';

type IdDoc = { id: string };

/**
 * « Trouver des profils » on Typesense. Returns ranked ids only: the caller
 * applies its own filters (verification, trade, reliability, rating, city,
 * own profiles) in Postgres, and builds the cards from there — Postgres stays
 * the truth, the index only orders.
 *
 * Null whenever Typesense can't answer (not configured, not filled yet, down,
 * slow): the caller searches Postgres instead.
 */
@Injectable()
export class WorkerSearchService {
  private readonly logger = new Logger(WorkerSearchService.name);
  private readonly client: TypesenseClient | null;
  /** The alias exists (the first fill is done); checked again until it does. */
  private live = false;

  constructor(
    private readonly embeddings: HelpEmbeddingsService,
    config: ConfigService,
  ) {
    const url = config.get<string>('TYPESENSE_URL')?.trim();
    const key = config.get<string>('TYPESENSE_API_KEY')?.trim();
    this.client = url && key ? new TypesenseClient(url, key) : null;
  }

  private async ready(): Promise<TypesenseClient | null> {
    const client = this.client;
    if (!client) return null;
    if (!this.live)
      this.live = (await client.getAlias(WORKERS_SEARCH_ALIAS)) !== null;
    return this.live ? client : null;
  }

  private base(q: string, filter: string | null): TypesenseSearch {
    return {
      collection: WORKERS_SEARCH_ALIAS,
      q,
      query_by: QUERY_BY.join(','),
      query_by_weights: QUERY_BY_WEIGHTS.join(','),
      include_fields: 'id',
      sort_by: SORT,
      per_page: PAGE,
      ...(filter ? { filter_by: filter } : {}),
    };
  }

  /**
   * Every word found (typos, forms and synonyms allowed), up to MAX_EXACT.
   * Typo variants are always tried, not only when nothing matched as typed:
   * else « developer » in a CV counts for « developpeur » in one country and
   * not in all of them.
   */
  private strict(q: string, filter: string | null, page = 1): TypesenseSearch {
    return {
      ...this.base(q, filter),
      drop_tokens_threshold: 0,
      typo_tokens_threshold: PAGE,
      page,
    };
  }

  /** The query's vector, or null: no embedder here, or too slow this time. */
  private async vector(q: string): Promise<number[] | null> {
    if (!this.embeddings.isRemote()) return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.embeddings.embedQuery(q),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), EMBED_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      this.logger.warn(
        `Worker search: no query vector, words only (${err instanceof Error ? err.message : String(err)})`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The workers for `q` in the scope, best first: those with every word, then
   * the close ones (some of the words, or near in meaning).
   */
  async search(
    q: string,
    scope: readonly string[] | null,
  ): Promise<{ id: string; match: Match }[] | null> {
    try {
      const client = await this.ready();
      if (!client) return null;
      const filter = countryFilter(scope);

      const [first] = await client.multiSearch<IdDoc>([this.strict(q, filter)]);
      const exact = first.hits.map((h) => h.document.id);
      if (first.found > PAGE) {
        const pages = Math.min(Math.ceil(first.found / PAGE), MAX_EXACT / PAGE);
        const more = await client.multiSearch<IdDoc>(
          Array.from({ length: pages - 1 }, (_, i) =>
            this.strict(q, filter, i + 2),
          ),
          5_000,
        );
        for (const r of more) exact.push(...r.hits.map((h) => h.document.id));
        // Plenty that have every word: close ones would never be reached.
        return mergeTiers(exact, []);
      }

      // Meaning only when no profile has every word: on short worker
      // profiles e5 ranks a cleaner above the React developer for « react »
      // (2026-12-18, local pool), but finds the plumbers for « réparer une
      // fuite d'eau », where words find nothing.
      const vector = exact.length === 0 ? await this.vector(q) : null;
      let vectorQuery: string | null = null;
      if (vector) {
        const literal = `[${vector.join(',')}]`;
        const [pool] = await client.multiSearch<IdDoc>([
          {
            collection: WORKERS_SEARCH_ALIAS,
            q: '*',
            vector_query: `embedding:(${literal}, k:${MEANING_POOL})`,
            include_fields: 'id',
            per_page: MEANING_POOL,
            ...(filter ? { filter_by: filter } : {}),
          },
        ]);
        const cut = meaningCut(pool.hits.map((h) => h.vector_distance ?? 2));
        this.logger.log(
          `Worker search meaning: pool=${pool.hits.length} best=${cut.best?.toFixed(3) ?? '-'} median=${cut.median?.toFixed(3) ?? '-'} cut=${cut.maxDistance?.toFixed(3) ?? 'none'}`,
        );
        if (cut.maxDistance !== null) {
          vectorQuery = `embedding:(${literal}, k:${MAX_CLOSE}, alpha:${MEANING_WEIGHT}, distance_threshold:${cut.maxDistance.toFixed(4)})`;
        }
      }

      const notExact = exact.length
        ? `id:!=[${exact.map((id) => `\`${id}\``).join(',')}]`
        : null;
      const closeFilter =
        [filter, notExact].filter(Boolean).join(' && ') || null;
      const [loose] = await client.multiSearch<IdDoc>(
        [
          {
            ...this.base(q, closeFilter),
            // Drop words until enough profiles come, trying every subset.
            drop_tokens_threshold: PAGE,
            exhaustive_search: true,
            ...(vectorQuery ? { vector_query: vectorQuery } : {}),
          },
        ],
        5_000,
      );
      return mergeTiers(
        exact,
        loose.hits.map((h) => h.document.id),
      );
    } catch (err) {
      this.live = false;
      this.logger.warn(
        `Worker search on Typesense failed, Postgres instead: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Ids having every word of each query, in a scope, for the « widen » counts:
   * one round trip for all. Null when Typesense can't answer.
   */
  async exactIds(
    queries: {
      q: string;
      scope: readonly string[] | null;
      outside?: boolean;
    }[],
  ): Promise<string[][] | null> {
    if (queries.length === 0) return [];
    try {
      const client = await this.ready();
      if (!client) return null;
      const results: TypesenseResult<IdDoc>[] = await client.multiSearch<IdDoc>(
        queries.map(({ q, scope, outside }) =>
          this.strict(q, countryFilter(scope, outside)),
        ),
      );
      return results.map((r) => r.hits.map((h) => h.document.id));
    } catch (err) {
      this.logger.warn(
        `Worker search widen counts failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
