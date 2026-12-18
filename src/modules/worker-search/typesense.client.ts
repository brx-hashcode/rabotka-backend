/**
 * The few Typesense calls worker search needs, over plain HTTP (Typesense 30.x).
 * No SDK: a dozen endpoints, and every one of them is one `fetch`.
 *
 * Reached on the internal network only (http://typesense:8108 in production);
 * the key never leaves the backend.
 */

export type TypesenseField = {
  name: string;
  type: string;
  facet?: boolean;
  optional?: boolean;
  sort?: boolean;
  index?: boolean;
  locale?: string;
  stem?: boolean;
  num_dim?: number;
  vec_dist?: 'cosine' | 'ip';
};

export type TypesenseCollectionSchema = {
  name: string;
  fields: TypesenseField[];
  default_sorting_field?: string;
  synonym_sets?: string[];
};

export type TypesenseSearch = Record<string, string | number | boolean>;

export type TypesenseHit<D> = {
  document: D;
  text_match?: number;
  text_match_info?: {
    num_tokens_dropped?: number;
    tokens_matched?: number;
    fields_matched?: number;
  };
  vector_distance?: number;
  hybrid_search_info?: { rank_fusion_score?: number };
};

export type TypesenseResult<D> = {
  found: number;
  hits: TypesenseHit<D>[];
  facet_counts?: {
    field_name: string;
    counts: { value: string; count: number }[];
  }[];
};

export class TypesenseError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'TypesenseError';
  }
}

export class TypesenseClient {
  private readonly base: string;

  constructor(
    url: string,
    private readonly apiKey: string,
  ) {
    this.base = url.replace(/\/+$/, '');
  }

  private async call<T>(
    method: string,
    path: string,
    opts: { body?: string; json?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      'X-TYPESENSE-API-KEY': this.apiKey,
    };
    let body: string | undefined = opts.body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (body !== undefined) {
      headers['Content-Type'] = 'text/plain';
    }
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new TypesenseError(
        `Typesense ${method} ${path.split('?')[0]} → ${res.status}: ${text.slice(0, 300)}`,
        res.status,
      );
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  async health(timeoutMs = 2_000): Promise<boolean> {
    try {
      const r = await this.call<{ ok?: boolean }>('GET', '/health', {
        timeoutMs,
      });
      return r?.ok === true;
    } catch {
      return false;
    }
  }

  /** The collection's schema, or null when it does not exist. */
  async getCollection(name: string): Promise<{ name: string } | null> {
    try {
      return await this.call('GET', `/collections/${encodeURIComponent(name)}`);
    } catch (err) {
      if (err instanceof TypesenseError && err.status === 404) return null;
      throw err;
    }
  }

  async createCollection(schema: TypesenseCollectionSchema): Promise<void> {
    await this.call('POST', '/collections', { json: schema });
  }

  async dropCollection(name: string): Promise<void> {
    try {
      await this.call(
        'DELETE',
        `/collections/${encodeURIComponent(name)}?compact_store=true`,
      );
    } catch (err) {
      if (err instanceof TypesenseError && err.status === 404) return;
      throw err;
    }
  }

  /** The collection an alias points at, or null. */
  async getAlias(name: string): Promise<string | null> {
    try {
      const r = await this.call<{ collection_name: string }>(
        'GET',
        `/aliases/${encodeURIComponent(name)}`,
      );
      return r.collection_name;
    } catch (err) {
      if (err instanceof TypesenseError && err.status === 404) return null;
      throw err;
    }
  }

  async upsertAlias(name: string, collection: string): Promise<void> {
    await this.call('PUT', `/aliases/${encodeURIComponent(name)}`, {
      json: { collection_name: collection },
    });
  }

  async upsertSynonymSet(
    name: string,
    items: { id: string; synonyms: string[]; root?: string }[],
  ): Promise<void> {
    await this.call('PUT', `/synonym_sets/${encodeURIComponent(name)}`, {
      json: { items },
    });
  }

  /**
   * Upserts documents. Typesense answers 200 whatever happened, one JSON line
   * per document: a failed line is an error here.
   */
  async upsertDocuments(
    collection: string,
    docs: Record<string, unknown>[],
  ): Promise<void> {
    if (docs.length === 0) return;
    const out = await this.call<string | Record<string, unknown>>(
      'POST',
      `/collections/${encodeURIComponent(collection)}/documents/import?action=upsert`,
      {
        body: docs.map((d) => JSON.stringify(d)).join('\n'),
        timeoutMs: 60_000,
      },
    );
    const lines =
      typeof out === 'string'
        ? out.split('\n').filter(Boolean)
        : [JSON.stringify(out)];
    const failed = lines
      .map((l) => JSON.parse(l) as { success: boolean; error?: string })
      .filter((l) => !l.success);
    if (failed.length > 0) {
      throw new TypesenseError(
        `Typesense import: ${failed.length}/${docs.length} failed (${failed[0].error ?? 'unknown'})`,
      );
    }
  }

  async deleteDocuments(collection: string, ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const filter = `id:[${ids.map((id) => `\`${id}\``).join(',')}]`;
    const r = await this.call<{ num_deleted: number }>(
      'DELETE',
      `/collections/${encodeURIComponent(collection)}/documents?filter_by=${encodeURIComponent(filter)}`,
    );
    return r?.num_deleted ?? 0;
  }

  /** Every document id of a collection. */
  async exportIds(collection: string): Promise<string[]> {
    const out = await this.call<string | { id: string }>(
      'GET',
      `/collections/${encodeURIComponent(collection)}/documents/export?include_fields=id`,
      { timeoutMs: 60_000 },
    );
    if (typeof out !== 'string') return out?.id ? [out.id] : [];
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as { id: string }).id);
  }

  /**
   * Several searches in one POST: the only way to send a 1024-float vector,
   * which would not fit in a GET.
   */
  async multiSearch<D>(
    searches: TypesenseSearch[],
    timeoutMs = 3_000,
  ): Promise<TypesenseResult<D>[]> {
    const r = await this.call<{
      results: (TypesenseResult<D> & { error?: string; code?: number })[];
    }>('POST', '/multi_search', { json: { searches }, timeoutMs });
    return r.results.map((res) => {
      if (res.error) {
        throw new TypesenseError(`Typesense search: ${res.error}`, res.code);
      }
      return res;
    });
  }
}

/** A value inside a filter_by clause: backticks keep commas and spaces literal. */
export function filterValue(value: string): string {
  return `\`${value.replace(/`/g, '')}\``;
}
