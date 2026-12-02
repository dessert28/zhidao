/* ------------------------------------------------------------------
 * pgvector 存储层 —— 知识库向量
 * 依据：docs/09 §5 的 kb_chunk 表设计
 *
 * ============ 这一层是可选的 ============
 *
 * 默认走内存 BM25（零依赖、评委不用起 Docker）。
 * 这里实现了 pgvector 持久化向量检索，但**连不上就不启用** ——
 * 由 `isAvailable()` 探测，Retrieval Agent 据此决定走单路还是双路。
 *
 * ============ 向量维度自适应 ============
 *
 * 接入云端 Embedding API 后，向量维度随模型变化（如 text-embedding-v3
 * 默认 1024 维、text-embedding-3-small 默认 1536 维、本地哈希 512 维）。
 * `ensureSchema()` 根据 `embedBatchWithFallback()` 实际返回的 `dim`
 * 建表；若已有旧表维度不一致，则重建表再灌入，避免 pgvector 维度冲突。
 * ------------------------------------------------------------------ */

import {
  EMBED_DIM,
  embedBatchWithFallback,
  embedWithFallback,
  toPgVector,
  type EmbedSource,
} from './embed';
import type { KbDoc } from './kb';
import { KB_DOCS } from './kb';

/** 连接串。与 docker-compose 的 PGVECTOR_* 对应 */
function connString(): string {
  return (
    process.env.PGVECTOR_URL ??
    `postgresql://${process.env.PGVECTOR_USER ?? 'zhidao'}:${
      process.env.PGVECTOR_PASSWORD ?? 'zhidao'
    }@localhost:${process.env.PGVECTOR_PORT ?? '5432'}/${process.env.PGVECTOR_DB ?? 'zhidao'}`
  );
}

/** 只有显式开启才尝试连接 —— 见文件头"可选"说明 */
function enabled(): boolean {
  return (process.env.PGVECTOR_ENABLED ?? '').toLowerCase() === 'true';
}

interface PgLike {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  end: () => Promise<void>;
}

let clientPromise: Promise<PgLike | null> | null = null;
/** 当前 kb_chunk 表的向量维度，防止查询端降级后与表维度不一致导致 SQL 报错 */
let activeStoreDim: number | null = null;

async function getClient(): Promise<PgLike | null> {
  if (!enabled()) return null;

  clientPromise ??= (async () => {
    try {
      // 动态 import：pg 只在开启时才需要，不拖累默认路径
      const { default: pg } = await import('pg');
      const client = new pg.Client({ connectionString: connString() });
      await client.connect();
      return client as unknown as PgLike;
    } catch {
      // 连不上就当没启用 —— 降级是默认行为
      return null;
    }
  })();

  return clientPromise;
}

/** 文档拼装为向量化输入文本（与内存向量路保持一致） */
export function docToEmbedText(doc: KbDoc): string {
  return `${doc.title} ${doc.content} ${doc.tags.join(' ')}`;
}

/** 向量检索是否可用（连得上且表已建好） */
export async function isAvailable(): Promise<boolean> {
  const c = await getClient();
  if (!c) return false;
  try {
    await c.query('SELECT 1 FROM kb_chunk LIMIT 1');
    return true;
  } catch {
    return false;
  }
}

/**
 * 建表 + 灌入知识库向量。
 *
 * <p>幂等：维度一致时表用 IF NOT EXISTS、行用 ON CONFLICT 覆盖；
 * 若切换了嵌入模型导致维度变化（如 512 → 1024），自动重建表。
 */
export async function ensureSchema(): Promise<boolean> {
  const c = await getClient();
  if (!c) return false;

  try {
    const { vectors, dim } = await embedBatchWithFallback(KB_DOCS.map(docToEmbedText));
    const targetDim = dim > 0 ? dim : EMBED_DIM;

    await c.query('CREATE EXTENSION IF NOT EXISTS vector');

    // 检查已存在表的向量列维度是否匹配，不匹配则重建
    const colCheck = await c.query(
      `SELECT format_type(a.atttypid, a.atttypmod) AS col_type
         FROM pg_attribute a
         JOIN pg_class cl ON a.attrelid = cl.oid
        WHERE cl.relname = 'kb_chunk' AND a.attname = 'embedding' AND NOT a.attisdropped`,
    );
    const existingType = (colCheck.rows[0] as { col_type?: string } | undefined)?.col_type;
    if (existingType && existingType !== `vector(${targetDim})`) {
      await c.query('DROP TABLE IF EXISTS kb_chunk');
    }

    await c.query(`
      CREATE TABLE IF NOT EXISTS kb_chunk (
        doc_id      TEXT PRIMARY KEY,
        source      TEXT NOT NULL,
        title       TEXT NOT NULL,
        content     TEXT NOT NULL,
        departments TEXT[] NOT NULL DEFAULT '{}',
        tags        TEXT[] NOT NULL DEFAULT '{}',
        embedding   vector(${targetDim}) NOT NULL
      )
    `);

    for (let i = 0; i < KB_DOCS.length; i++) {
      const doc = KB_DOCS[i]!;
      const vec = toPgVector(vectors[i]!);
      await c.query(
        `INSERT INTO kb_chunk (doc_id, source, title, content, departments, tags, embedding)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (doc_id) DO UPDATE
           SET title=$3, content=$4, departments=$5, tags=$6, embedding=$7`,
        [doc.docId, doc.source, doc.title, doc.content, doc.departments, doc.tags, vec],
      );
    }

    activeStoreDim = targetDim;
    return true;
  } catch (err) {
    console.warn('[pgvector] 建表或灌数据失败:', err instanceof Error ? err.message : err);
    return false;
  }
}

export interface VectorHit {
  doc: KbDoc;
  /** 余弦相似度，-1~1，越大越像 */
  similarity: number;
  /** 向量来源：云端真嵌入或本地哈希降级 */
  source?: EmbedSource;
}

/**
 * 向量召回 Top-N。
 *
 * <p>用 `<=>` 余弦距离（1 - 相似度），ORDER BY 升序即最相似。
 * 返回结构刻意与 BM25 的 `SearchHit` 对齐（doc + 分数），
 * 这样 RRF 融合时不用为两路写两套适配。
 */
export async function searchVector(query: string, limit = 8): Promise<VectorHit[]> {
  const c = await getClient();
  if (!c) return [];

  try {
    const { vector, source, dim } = await embedWithFallback(query);
    if (activeStoreDim !== null && dim !== activeStoreDim) {
      return [];
    }

    const vec = toPgVector(vector);
    const r = await c.query(
      `SELECT doc_id, source, title, content, departments, tags,
              1 - (embedding <=> $1) AS similarity
         FROM kb_chunk
        ORDER BY embedding <=> $1
        LIMIT $2`,
      [vec, limit],
    );

    return (r.rows as Array<Record<string, unknown>>).map((row) => ({
      doc: {
        docId: row.doc_id as string,
        source: row.source as string,
        title: row.title as string,
        content: row.content as string,
        departments: (row.departments as string[]) ?? [],
        tags: (row.tags as string[]) ?? [],
      },
      similarity: Number(row.similarity),
      source,
    }));
  } catch {
    return [];
  }
}

/** 供测试/运维：清空表 */
export async function reset(): Promise<void> {
  activeStoreDim = null;
  const c = await getClient();
  if (!c) return;
  await c.query('TRUNCATE kb_chunk').catch(() => undefined);
}
