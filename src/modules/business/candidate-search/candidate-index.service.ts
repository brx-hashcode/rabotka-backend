import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { QdrantService, retryTransient } from '../../qdrant/qdrant.service';
import { HelpEmbeddingsService } from '../../rag/retrieval/embeddings.service';
import {
  CANDIDATES_COLLECTION,
  CANDIDATES_DIM,
  CANDIDATES_INDEXED_KEYS,
  CANDIDATES_SCHEMA_VERSION,
} from './candidate-search.config';
import { candidatePassage, closeHits } from './candidate-search';

/** CVs embedded per sweep: a few seconds of the shared embedder, no more. */
export const INDEX_BATCH = 16;
/** Semantic hits read per search, before the cut. */
const SEARCH_LIMIT = 100;
/** Points read per page when looking for those to remove. */
const SCROLL_PAGE = 500;

type Pending = {
  id: string;
  candidate: unknown;
  profile_id: string;
};

/**
 * The business_candidates vectors (ATS plan, item 12). Written by a sweep,
 * never in a request: a CV analysed (or analysed again) has no
 * `search_indexed_at` and is embedded within minutes, the back catalogue a
 * batch at a time. A CV forgotten (« Supprimer le CV », its plan's limit, the
 * talent pool's end) or deleted loses its point on the hourly prune: a
 * vector made from a CV goes with it.
 *
 * Only through the shared embedder (VOVA_EMBEDDER_URL): without it, search
 * stays by keyword and nothing is indexed, rather than loading the model
 * into the API.
 */
@Injectable()
export class CandidateIndexService {
  private readonly logger = new Logger(CandidateIndexService.name);
  private ready: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly qdrant: QdrantService,
    private readonly embeddings: HelpEmbeddingsService,
  ) {}

  /** Whether plain-words search can run here. */
  available(): boolean {
    return this.embeddings.isRemote();
  }

  /** Embeds the CVs waiting for it; returns how many were done. */
  async indexPending(limit = INDEX_BATCH): Promise<number> {
    if (!this.available()) return 0;
    const rows = await this.prisma.$queryRaw<Pending[]>`
      SELECT r.id, r.candidate, b.profile_id
      FROM cv_screening_resumes r
      JOIN cv_screenings s ON s.id = r.screening_id
      JOIN businesses b ON b.id = s.business_id
      WHERE r.status::text = 'SCORED' AND r.cv_text IS NOT NULL
        AND r.removed_at IS NULL AND r.search_indexed_at IS NULL
        -- A Rabotka applicant's CV is never in « Mes profils »' search.
        AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.cv_resume_id = r.id)
      ORDER BY r.created_at DESC
      LIMIT ${limit}`;
    if (rows.length === 0) return 0;

    const withText = rows
      .map((r) => ({ ...r, text: candidatePassage(r.candidate) }))
      .filter((r): r is Pending & { text: string } => r.text !== null);
    if (withText.length > 0) {
      await this.ensureCollection();
      const vectors = await this.embeddings.embedPassages(
        withText.map((r) => r.text),
      );
      await retryTransient(() =>
        this.qdrant.getClient().upsert(CANDIDATES_COLLECTION, {
          wait: true,
          points: withText.map((r, i) => ({
            id: r.id,
            vector: { dense: vectors[i] },
            payload: {
              business_profile_id: r.profile_id,
              resume_id: r.id,
              schema_version: CANDIDATES_SCHEMA_VERSION,
            },
          })),
        }),
      );
    }
    // Those with nothing to embed too: not picked up again every sweep.
    await this.prisma.cvScreeningResume.updateMany({
      where: { id: { in: rows.map((r) => r.id) }, search_indexed_at: null },
      data: { search_indexed_at: new Date() },
    });
    return rows.length;
  }

  /**
   * Removes the points of CVs forgotten or deleted, and sends those of an
   * older schema back to be indexed. Returns how many points went.
   */
  async prune(): Promise<number> {
    if (!(await this.collectionExists())) return 0;
    const client = this.qdrant.getClient();
    let removed = 0;

    // Forgotten: the text is gone, so must the vector made from it.
    const forgotten = await this.prisma.cvScreeningResume.findMany({
      where: {
        search_indexed_at: { not: null },
        OR: [{ cv_text: null }, { removed_at: { not: null } }],
      },
      select: { id: true },
      take: 1000,
    });
    if (forgotten.length > 0) {
      const ids = forgotten.map((r) => r.id);
      await retryTransient(() =>
        client.delete(CANDIDATES_COLLECTION, { points: ids, wait: true }),
      );
      await this.prisma.cvScreeningResume.updateMany({
        where: { id: { in: ids } },
        data: { search_indexed_at: null },
      });
      removed += ids.length;
    }

    // Deleted rows (an imported CV deleted, a screening removed) and old
    // schemas: read from the collection itself.
    let offset: string | number | undefined;
    do {
      const page = await retryTransient(() =>
        client.scroll(CANDIDATES_COLLECTION, {
          limit: SCROLL_PAGE,
          with_payload: ['schema_version'],
          with_vector: false,
          ...(offset !== undefined ? { offset } : {}),
        }),
      );
      const ids = page.points.map((p) => String(p.id));
      if (ids.length > 0) {
        const live = await this.prisma.cvScreeningResume.findMany({
          where: {
            id: { in: ids },
            search_indexed_at: { not: null },
            cv_text: { not: null },
            removed_at: null,
          },
          select: { id: true },
        });
        const liveIds = new Set(live.map((r) => r.id));
        const gone = ids.filter((id) => !liveIds.has(id));
        if (gone.length > 0) {
          await retryTransient(() =>
            client.delete(CANDIDATES_COLLECTION, { points: gone, wait: true }),
          );
          removed += gone.length;
        }
        const stale = page.points
          .filter(
            (p) =>
              liveIds.has(String(p.id)) &&
              (p.payload as { schema_version?: number } | null)
                ?.schema_version !== CANDIDATES_SCHEMA_VERSION,
          )
          .map((p) => String(p.id));
        if (stale.length > 0) {
          await this.prisma.cvScreeningResume.updateMany({
            where: { id: { in: stale } },
            data: { search_indexed_at: null },
          });
        }
      }
      const next = page.next_page_offset;
      offset =
        typeof next === 'string' || typeof next === 'number' ? next : undefined;
    } while (offset !== undefined);
    return removed;
  }

  /**
   * The business's CVs closest in meaning to `q`, best first, cut to those
   * worth showing. Null when plain-words search can't run (no embedder, no
   * collection yet, a timeout): the caller stays with keywords.
   */
  async search(
    profileId: string,
    q: string,
  ): Promise<{ key: string; score: number }[] | null> {
    if (!this.available()) return null;
    try {
      const vector = await this.embeddings.embedQuery(q);
      const result = await retryTransient(() =>
        this.qdrant.getFastClient().query(CANDIDATES_COLLECTION, {
          query: vector,
          using: 'dense',
          limit: SEARCH_LIMIT,
          with_payload: false,
          filter: {
            must: [{ key: 'business_profile_id', match: { value: profileId } }],
          },
        }),
      );
      return closeHits(
        result.points.map((p) => ({ key: String(p.id), score: p.score })),
      );
    } catch (err) {
      this.logger.warn(
        `Plain-words search unavailable, keywords only: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private async collectionExists(): Promise<boolean> {
    const { collections } = await retryTransient(() =>
      this.qdrant.getClient().getCollections(),
    );
    return collections.some((c) => c.name === CANDIDATES_COLLECTION);
  }

  /** The collection and its keyword index, once per process. */
  private ensureCollection(): Promise<void> {
    this.ready ??= (async () => {
      const client = this.qdrant.getClient();
      if (!(await this.collectionExists())) {
        try {
          await retryTransient(() =>
            client.createCollection(CANDIDATES_COLLECTION, {
              vectors: { dense: { size: CANDIDATES_DIM, distance: 'Cosine' } },
            }),
          );
          this.logger.log(`Created ${CANDIDATES_COLLECTION}`);
        } catch (err: unknown) {
          // 409: created meanwhile by the other process.
          if ((err as { status?: number })?.status !== 409) throw err;
        }
      }
      for (const field of CANDIDATES_INDEXED_KEYS) {
        try {
          await retryTransient(() =>
            client.createPayloadIndex(CANDIDATES_COLLECTION, {
              field_name: field,
              field_schema: 'keyword',
            }),
          );
        } catch (err: unknown) {
          const status = (err as { status?: number })?.status;
          if (status !== 409 && status !== 400) throw err;
        }
      }
    })().catch((err: unknown) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }
}
