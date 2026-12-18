import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { HelpEmbeddingsService } from '../rag/retrieval/embeddings.service';
import { TypesenseClient } from './typesense.client';
import {
  WORKERS_SEARCH_ALIAS,
  WORKERS_SEARCH_COLLECTION,
  WORKERS_SYNONYMS,
  WORKER_SYNONYMS,
  workersSearchSchema,
} from './worker-search.config';
import {
  workerDocument,
  workerHash,
  workerPassage,
  type WorkerDocument,
  type WorkerSource,
} from './worker-document';

/** Workers whose row changed, read per sweep. */
const CHANGED_BATCH = 100;
/**
 * Workers checked again per sweep, oldest first: what changed elsewhere than
 * their row (portfolio, missions) is caught within a few hours.
 */
const RECHECK_BATCH = 50;
const RECHECK_AFTER_HOURS = 6;
/** Passages embedded per sweep: a few seconds of the shared embedder, no more. */
const EMBED_BATCH = 32;
/**
 * Passages per call to the embedder: ~0.8s each in production, so a call
 * stays well inside its 30s timeout even when VoVa is using it too.
 */
const EMBED_REQUEST = 8;

type Row = { id: string; search_hash: string | null };

/**
 * Keeps the Typesense workers index in step with Postgres, by a sweep, never
 * in a request. No hook to forget: a worker is looked at again when their row
 * changes (`updated_at` past `search_indexed_at`: profile, CV, verification,
 * status, deletion) and every few hours anyway; they are written only when
 * their document changed (`search_hash`).
 *
 * Without TYPESENSE_URL / TYPESENSE_API_KEY nothing runs and search stays on
 * Postgres. Without the shared embedder (VOVA_EMBEDDER_URL) documents go in
 * without vectors — words only — and get them once it is there.
 */
@Injectable()
export class WorkerSearchIndexService {
  private readonly logger = new Logger(WorkerSearchIndexService.name);
  private readonly client: TypesenseClient | null;
  private ready: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly embeddings: HelpEmbeddingsService,
    config: ConfigService,
  ) {
    const url = config.get<string>('TYPESENSE_URL')?.trim();
    const key = config.get<string>('TYPESENSE_API_KEY')?.trim();
    this.client = url && key ? new TypesenseClient(url, key) : null;
  }

  configured(): boolean {
    return this.client !== null;
  }

  /**
   * The synonyms and the collection of this version. A collection created
   * here starts empty: every worker is sent to it again, and the alias moves
   * once they are all in (`swapWhenFilled`).
   */
  private ensure(): Promise<void> {
    const client = this.client;
    if (!client) return Promise.resolve();
    this.ready ??= (async () => {
      await client.upsertSynonymSet(WORKERS_SYNONYMS, WORKER_SYNONYMS);
      if (!(await client.getCollection(WORKERS_SEARCH_COLLECTION))) {
        await client.createCollection(
          workersSearchSchema(WORKERS_SEARCH_COLLECTION),
        );
        await this.prisma.$executeRaw`
          UPDATE profiles SET search_hash = NULL, search_indexed_at = NULL
          WHERE profile_type = 'WORKER'`;
        this.logger.log(
          `Worker search: created ${WORKERS_SEARCH_COLLECTION}, every worker queued`,
        );
      }
    })().catch((err) => {
      this.ready = null;
      throw err;
    });
    return this.ready;
  }

  /** Writes the workers waiting for it; returns how many were looked at. */
  async indexPending(): Promise<number> {
    const client = this.client;
    if (!client) return 0;
    await this.ensure();

    // Written without vectors while the embedder was away: theirs now.
    const vectorless = this.embeddings.isRemote()
      ? Prisma.sql`UNION
      (SELECT id, search_hash FROM profiles
       WHERE profile_type = 'WORKER' AND search_hash LIKE 'kw:%'
       ORDER BY search_indexed_at ASC
       LIMIT ${EMBED_BATCH})`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<Row[]>`
      (SELECT id, search_hash FROM profiles
       WHERE profile_type = 'WORKER'
         AND (search_indexed_at IS NULL OR updated_at > search_indexed_at)
       ORDER BY search_indexed_at ASC NULLS FIRST
       LIMIT ${CHANGED_BATCH})
      UNION
      (SELECT id, search_hash FROM profiles
       WHERE profile_type = 'WORKER'
         AND search_indexed_at < now() - make_interval(hours => ${RECHECK_AFTER_HOURS})
       ORDER BY search_indexed_at ASC
       LIMIT ${RECHECK_BATCH})
      ${vectorless}`;
    if (rows.length === 0) {
      await this.swapWhenFilled();
      return 0;
    }

    const sources = await this.load(rows.map((r) => r.id));
    const stored = new Map(rows.map((r) => [r.id, r.search_hash]));
    const withVectors = this.embeddings.isRemote();

    const gone: string[] = [];
    const unchanged: string[] = [];
    const changed: {
      id: string;
      hash: string;
      doc: WorkerDocument;
      passage: string | null;
    }[] = [];
    for (const row of rows) {
      const src = sources.get(row.id);
      if (!src) {
        gone.push(row.id);
        continue;
      }
      const doc = workerDocument(src);
      const hash = workerHash(doc, withVectors);
      if (hash === stored.get(row.id)) unchanged.push(row.id);
      else changed.push({ id: row.id, hash, doc, passage: workerPassage(doc) });
    }

    // The embedder is shared: the rest waits for the next sweep, unstamped.
    const batch = withVectors ? changed.slice(0, EMBED_BATCH) : changed;
    const vectors = new Map<string, number[]>();
    if (withVectors) {
      const toEmbed = batch.filter((c) => c.passage !== null);
      for (let i = 0; i < toEmbed.length; i += EMBED_REQUEST) {
        const chunk = toEmbed.slice(i, i + EMBED_REQUEST);
        try {
          const out = await this.embeddings.embedPassages(
            chunk.map((c) => c.passage!),
          );
          chunk.forEach((c, j) => vectors.set(c.id, out[j]));
        } catch (err) {
          // Words only for the rest; their `kw:` hash brings them back for
          // their vector once the embedder answers (`vectorless`).
          this.logger.warn(
            `Worker search: embedder unavailable, indexing words only (${err instanceof Error ? err.message : String(err)})`,
          );
          for (const c of toEmbed.slice(i)) c.hash = workerHash(c.doc, false);
          break;
        }
      }
    }
    if (batch.length > 0) {
      await client.upsertDocuments(
        WORKERS_SEARCH_COLLECTION,
        batch.map((c) => {
          const embedding = vectors.get(c.id);
          return embedding ? { ...c.doc, embedding } : { ...c.doc };
        }),
      );
    }
    if (gone.length > 0) {
      await client.deleteDocuments(WORKERS_SEARCH_COLLECTION, gone);
    }

    // Raw SQL: Prisma's @updatedAt would move `updated_at` past the stamp and
    // send the worker straight back here.
    for (const c of batch) {
      await this.prisma.$executeRaw`
        UPDATE profiles SET search_hash = ${c.hash}, search_indexed_at = now()
        WHERE id = ${c.id}::uuid`;
    }
    const stampOnly = [...unchanged, ...gone];
    if (stampOnly.length > 0) {
      await this.prisma.$executeRaw`
        UPDATE profiles SET search_indexed_at = now(),
          search_hash = CASE WHEN id::text = ANY(${gone}::text[]) THEN NULL ELSE search_hash END
        WHERE id::text = ANY(${stampOnly}::text[])`;
    }
    return rows.length;
  }

  /**
   * Live workers, as search reads them; a profile that is not one (archived,
   * deleted, an employer) is absent, and leaves the index.
   */
  private async load(ids: string[]): Promise<Map<string, WorkerSource>> {
    const profiles = await this.prisma.profile.findMany({
      where: {
        id: { in: ids },
        profile_type: 'WORKER',
        status: 'ACTIVE',
        deleted_at: null,
      },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        description: true,
        country_code: true,
        verification_status: true,
        reliability_score: true,
        categories: { select: { category: { select: { name: true } } } },
        portfolio_items: {
          select: { description: true },
          orderBy: { position: 'asc' },
        },
        applications: {
          where: { status: { in: ['ACCEPTED', 'END'] } },
          select: { job_offer: { select: { title: true } } },
          orderBy: { created_at: 'desc' },
          take: 10,
        },
        cvs: {
          where: { deleted_at: null },
          select: { cv_text: true },
          orderBy: { created_at: 'desc' },
          take: 1,
        },
      },
    });
    return new Map(
      profiles.map((p) => [
        p.id,
        {
          id: p.id,
          first_name: p.first_name,
          last_name: p.last_name,
          description: p.description,
          country_code: p.country_code,
          verification_status: p.verification_status,
          reliability_score: p.reliability_score,
          trades: p.categories.map((c) => c.category.name),
          missions: p.applications.map((a) => a.job_offer?.title ?? ''),
          portfolio: p.portfolio_items.map((i) => i.description),
          cv: p.cvs[0]?.cv_text ?? null,
        },
      ]),
    );
  }

  /**
   * Points the alias at this version's collection once every live worker is
   * in it, then drops the one it pointed at before.
   */
  private async swapWhenFilled(): Promise<void> {
    const client = this.client;
    if (!client) return;
    const current = await client.getAlias(WORKERS_SEARCH_ALIAS);
    if (current === WORKERS_SEARCH_COLLECTION) return;
    const [{ waiting }] = await this.prisma.$queryRaw<{ waiting: bigint }[]>`
      SELECT count(*) AS waiting FROM profiles
      WHERE profile_type = 'WORKER' AND status = 'ACTIVE' AND deleted_at IS NULL
        AND (search_hash IS NULL OR search_indexed_at IS NULL)`;
    if (Number(waiting) > 0) return;
    await client.upsertAlias(WORKERS_SEARCH_ALIAS, WORKERS_SEARCH_COLLECTION);
    this.logger.log(
      `Worker search: ${WORKERS_SEARCH_ALIAS} → ${WORKERS_SEARCH_COLLECTION}`,
    );
    if (current) await client.dropCollection(current);
  }

  /**
   * Removes documents whose profile is no longer a live worker (deleted for
   * good, say): what the sweep cannot see. Returns how many went.
   */
  async reconcile(): Promise<number> {
    const client = this.client;
    if (!client) return 0;
    await this.ensure();
    const ids = await client.exportIds(WORKERS_SEARCH_COLLECTION);
    if (ids.length === 0) return 0;
    const live = new Set<string>();
    for (let i = 0; i < ids.length; i += 1_000) {
      const chunk = ids.slice(i, i + 1_000);
      const rows = await this.prisma.profile.findMany({
        where: {
          id: { in: chunk },
          profile_type: 'WORKER',
          status: 'ACTIVE',
          deleted_at: null,
        },
        select: { id: true },
      });
      for (const r of rows) live.add(r.id);
    }
    const orphans = ids.filter((id) => !live.has(id));
    let removed = 0;
    for (let i = 0; i < orphans.length; i += 200) {
      removed += await client.deleteDocuments(
        WORKERS_SEARCH_COLLECTION,
        orphans.slice(i, i + 200),
      );
    }
    return removed;
  }
}
