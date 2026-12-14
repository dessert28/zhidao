/* ------------------------------------------------------------------
 * 混合检索：BM25 + 向量双路召回 + RRF(k=60) 融合
 * 依据：docs/05 §4，docs/09 §5，docs/10 D2，docs/17 §2.1
 *
 * 召回策略（自动降级阶梯）：
 *   1. 传入预计算向量（测试 / A/B 缓存）→ 内存向量 + BM25 + RRF
 *   2. 开启 pgvector（PGVECTOR_ENABLED=true）→ pgvector + BM25 + RRF
 *   3. 配置了云端 Embedding API（无需 Docker）→ 内存真嵌入向量 + BM25 + RRF
 *   4. 均未配置 → 纯 BM25 单路（零依赖、clone 下来就能跑）
 *
 * 关于中文分词：
 *   不引 jieba 这类分词库（体积大）。
 *   中文用**二元切分（bigram）**——把"空腹血糖"切成
 *   "空腹/腹血/血糖"，配合 BM25 的 IDF 权重，效果在短文本检索上
 *   足够好，而且零依赖、可单测。
 * ------------------------------------------------------------------ */

import {
  cosine,
  embedBatchWithFallback,
  embedWithFallback,
  isRemoteEmbedConfigured,
  readEmbedConfig,
  type EmbedSource,
} from './embed';
import { KB_DOCS, type KbDoc } from './kb';
// 只引类型：VectorHit 的实现在 vector-store.ts，
// 但那个模块会 import pg（原生依赖），不该被静态引入。
import type { VectorHit } from './vector-store';

/** BM25 参数。k1 控制词频饱和，b 控制长度归一化 */
const K1 = 1.5;
const B = 0.75;

/**
 * 中文 bigram 的虚词噪声过滤。
 *
 * 为什么需要：bigram 是免词典方案，代价是会产生大量无语义的组合。
 * 实测案例：「青霉素过敏能不能用」里 `不能` 这个 bigram 在
 * 「线上问诊能解决和不能解决的问题」标题中出现多次，词频压过了
 * 真正的核心词 `过敏`，导致召回排序错误。
 *
 * 判据：bigram 的**两个字都是虚词/助词**时丢弃。
 * 只丢一个不算 —— 「过敏」「血糖」这类实词组合必须保留。
 */
const FUNCTION_CHARS = new Set([
  '的', '了', '是', '在', '和', '与', '或', '也', '都', '就', '还',
  '很', '太', '更', '最', '不', '没', '有', '能', '会', '要', '想',
  '我', '你', '他', '她', '它', '们', '这', '那', '哪', '什', '么',
  '吗', '呢', '吧', '啊', '呀', '着', '过', '得', '地', '之', '其',
  '一', '个', '些', '点', '把', '被', '让', '给', '对', '从', '到',
]);

function isNoiseBigram(gram: string): boolean {
  return gram.length === 2 && FUNCTION_CHARS.has(gram[0]!) && FUNCTION_CHARS.has(gram[1]!);
}

/**
 * 中文 + 英文混合切分。
 *
 * 中文：连续汉字切成 bigram（单字串保留单字）
 * 英文/数字：按非字母数字切，转小写
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  // 连续汉字段
  const hanRuns = text.match(/[\u4e00-\u9fa5]+/g) ?? [];
  for (const run of hanRuns) {
    if (run.length === 1) {
      if (!FUNCTION_CHARS.has(run)) tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      const gram = run.slice(i, i + 2);
      if (!isNoiseBigram(gram)) tokens.push(gram);
    }
  }
  // 英文/数字
  const latin = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  tokens.push(...latin);
  return tokens;
}

/** 预先算好的索引，模块加载时构建一次 */
interface IndexedDoc {
  doc: KbDoc;
  tokens: string[];
  /** 词 → 词频 */
  tf: Map<string, number>;
  len: number;
}

interface Index {
  docs: IndexedDoc[];
  df: Map<string, number>;
  avgLen: number;
  n: number;
}

function buildIndex(docs: KbDoc[]): Index {
  const indexed: IndexedDoc[] = docs.map((doc) => {
    // 标题权重高于正文：算 TF 时把标题重复 3 次
    const tokens = [
      ...tokenize(doc.title),
      ...tokenize(doc.title),
      ...tokenize(doc.title),
      ...tokenize(doc.content),
      ...doc.tags.flatMap((t) => [...tokenize(t), ...tokenize(t)]),
    ];
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { doc, tokens, tf, len: tokens.length };
  });

  const df = new Map<string, number>();
  for (const d of indexed) {
    for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }

  const avgLen = indexed.reduce((s, d) => s + d.len, 0) / (indexed.length || 1);
  return { docs: indexed, df, avgLen, n: indexed.length };
}

let cachedIndex: Index | null = null;
function getIndex(): Index {
  cachedIndex ??= buildIndex(KB_DOCS);
  return cachedIndex;
}

export interface SearchHit {
  doc: KbDoc;
  /** 归一化到 0–1 的相关度，便于和 docs/05 的 0.75 阈值比较 */
  score: number;
  /** 命中的关键词，用于"为什么召回这条"的可解释性 */
  matchedTerms: string[];
}

/**
 * BM25 单查询打分。
 *
 * 返回按分数降序的前 limit 条。分数做 min-max 归一化到 0–1，
 * 因为 docs/05 §4 的证据充分性判据是「最高分 ≥ 0.75」，
 * 未归一化的 BM25 分数没有固定量纲，阈值无从谈起。
 */
export function search(query: string, limit = 5): SearchHit[] {
  const idx = getIndex();
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];

  const qSet = new Set(qTokens);
  const raw: Array<{ doc: KbDoc; score: number; matched: Set<string> }> = [];

  for (const d of idx.docs) {
    let score = 0;
    const matched = new Set<string>();

    for (const term of qSet) {
      const tf = d.tf.get(term);
      if (!tf) continue;
      const df = idx.df.get(term) ?? 0;
      // BM25 IDF，加 1 防止负值
      const idf = Math.log(1 + (idx.n - df + 0.5) / (df + 0.5));
      const norm = 1 - B + B * (d.len / idx.avgLen);
      score += idf * ((tf * (K1 + 1)) / (tf + K1 * norm));
      matched.add(term);
    }

    if (score > 0) raw.push({ doc: d.doc, score, matched });
  }

  if (raw.length === 0) return [];

  raw.sort((a, b) => b.score - a.score);
  const top = raw.slice(0, limit);

  // 归一化：当原始 BM25 最高分低于下限参考值时按绝对参考分缩放，
  // 防止仅命中单一高频弱词的擦边结果被 min-max 虚高到 1.00，从而跳过自纠改写循环
  const BM25_NORM_FLOOR = 3.5;
  const max = raw[0]?.score ?? 1;
  const min = raw[raw.length - 1]?.score ?? 0;
  const span = max - min;

  if (max < BM25_NORM_FLOOR) {
    return top.map((r) => ({
      doc: r.doc,
      score: Number(Math.min(0.74, r.score / BM25_NORM_FLOOR).toFixed(2)),
      matchedTerms: [...r.matched].slice(0, 6),
    }));
  }

  return top.map((r) => ({
    doc: r.doc,
    score: span > 1e-9 ? Number(((r.score - min) / span).toFixed(2)) : 1,
    matchedTerms: [...r.matched].slice(0, 6),
  }));
}

/**
 * 证据充分性判据 —— docs/05 §4 原文：
 *   「≥2 篇文档 且 最高分 ≥ 0.75」
 */
export function isEvidenceSufficient(hits: SearchHit[]): boolean {
  return hits.length >= 2 && (hits[0]?.score ?? 0) >= 0.75;
}

/** 知识库规模，用于健康检查与答辩时说明 */
export const KB_SIZE = KB_DOCS.length;

/* ============================ 混合检索（RRF） ============================ */

/**
 * 向量路的相似度门槛（按向量来源分别标定）：
 *
 * · 本地哈希向量（VECTOR_MIN_SIMILARITY_HASH = 0.08）：
 *   稀疏高维哈希的绝对余弦普遍偏低（正确命中约 0.16，无关条目 0.02–0.05），
 *   0.08 可有效挡住"皮疹""腹泻"等无关噪声，同时不误杀正确命中。
 *
 * · 云端真语义嵌入（VECTOR_MIN_SIMILARITY_API = 0.35）：
 *   神经网络稠密语义向量（text-embedding-v3 / text-embedding-3-small / bge-m3）
 *   在中文医疗短文本上的无关文档余弦基线常在 0.20–0.30，真正语义相关通常 ≥ 0.40。
 *   若沿用 0.08 会让所有文档都通过门槛，丧失过滤作用，因此重新标定为 0.35。
 */
export const VECTOR_MIN_SIMILARITY_HASH = 0.08;
export const VECTOR_MIN_SIMILARITY_API = 0.35;

/** 根据向量来源返回对应的相似度门槛 */
export function getVectorMinSimilarity(source: EmbedSource): number {
  return source === 'api' ? VECTOR_MIN_SIMILARITY_API : VECTOR_MIN_SIMILARITY_HASH;
}

/** 文档拼装为向量化文本（与 vector-store.ts 一致） */
export function formatDocForEmbedding(doc: Pick<KbDoc, 'title' | 'content' | 'tags'>): string {
  return `${doc.title} ${doc.content} ${doc.tags.join(' ')}`;
}

/** 内存知识库向量缓存（按配置签名失效，避免切换模型后串维度） */
let inMemoryDocVectors: { sig: string; source: EmbedSource; vectors: Map<string, number[]> } | null = null;

/** 清空内存知识库向量缓存（供测试隔离用） */
export function clearInMemoryVectorCache(): void {
  inMemoryDocVectors = null;
}

async function getInMemoryDocVectors(): Promise<{
  vectors: Map<string, number[]>;
  source: EmbedSource;
}> {
  const cfg = readEmbedConfig();
  const sig = cfg ? `${cfg.baseURL}|${cfg.model}|${cfg.dimensions ?? ''}` : 'hash';
  if (inMemoryDocVectors && inMemoryDocVectors.sig === sig) {
    return { vectors: inMemoryDocVectors.vectors, source: inMemoryDocVectors.source };
  }

  const texts = KB_DOCS.map(formatDocForEmbedding);
  const { vectors, source } = await embedBatchWithFallback(texts);
  const map = new Map<string, number[]>();
  for (let i = 0; i < KB_DOCS.length; i++) {
    map.set(KB_DOCS[i]!.docId, vectors[i]!);
  }

  // 仅在真正按预期来源算出时缓存（避免云端临时故障把降级哈希长期锁死在缓存里）
  if ((cfg && source === 'api') || (!cfg && source === 'hash')) {
    inMemoryDocVectors = { sig, source, vectors: map };
  }

  return { vectors: map, source };
}

export interface InMemoryVectorSearchOptions {
  limit?: number;
  /** 预计算的文档向量（docId → 归一化向量） */
  docVectors?: Map<string, number[]>;
  /** 预计算的查询向量 */
  queryVector?: number[];
  /** 预计算向量的来源（默认 'api'） */
  vectorSource?: EmbedSource;
}

/**
 * 内存向量检索 Top-N（无需 pgvector / Docker）。
 *
 * 支持两种用法：
 *   1. 直接传 `docVectors` + `queryVector`（测试 / 离线缓存 A/B 实验）
 *   2. 不传向量 → 自动用 `embedBatchWithFallback` / `embedWithFallback` 计算并缓存
 */
export async function searchVectorInMemory(
  query: string,
  options: InMemoryVectorSearchOptions = {},
): Promise<{ hits: VectorHit[]; source: EmbedSource }> {
  const limit = options.limit ?? 8;

  let docVecs: Map<string, number[]>;
  let qVec: number[];
  let source: EmbedSource;

  if (options.docVectors) {
    docVecs = options.docVectors;
    if (options.queryVector) {
      qVec = options.queryVector;
      source = options.vectorSource ?? 'api';
    } else {
      const qRes = await embedWithFallback(query);
      qVec = qRes.vector;
      source = options.vectorSource ?? qRes.source;
    }
  } else {
    const [docRes, qRes] = await Promise.all([getInMemoryDocVectors(), embedWithFallback(query)]);
    if (docRes.source !== qRes.source) {
      // 文档路与查询路来源不一致（如一半降级），放弃本次向量召回防止维度不匹配
      return { hits: [], source: 'hash' };
    }
    docVecs = docRes.vectors;
    qVec = qRes.vector;
    source = qRes.source;
  }

  const hits: VectorHit[] = [];
  for (const doc of KB_DOCS) {
    const dv = docVecs.get(doc.docId);
    if (!dv || dv.length !== qVec.length) continue;
    hits.push({
      doc,
      similarity: cosine(qVec, dv),
      source,
    });
  }

  hits.sort((a, b) => b.similarity - a.similarity);
  return { hits: hits.slice(0, limit), source };
}

/**
 * 领域口语 ↔ 临床医学同义词表（供 Stage-1 同义扩展召回与 Stage-2 重排共用，不修改纯 BM25 基线）。
 */
export const RERANK_SYNONYMS: ReadonlyArray<[RegExp, string]> = [
  [/拉肚子|拉稀|水样便/g, '腹泻 口服补液'],
  [/高压/g, '收缩压 血压 高血压'],
  [/低压/g, '舒张压 血压 高血压'],
  [/抽风|惊厥/g, '抽搐 发热'],
  [/小孩|宝宝|小儿|婴儿|孩子/g, '儿童 儿科'],
  [/发高?烧|高烧/g, '高热 发热'],
  [/睡不着|早醒|天没亮就醒/g, '失眠 入睡困难 睡眠'],
  [/葡萄糖|血糖仪/g, '空腹血糖 血糖'],
  [/坏胆固醇/g, '低密度脂蛋白 LDL 血脂 胆固醇'],
  [/拍片|B\s*超|彩超/gi, 'CT 超声 检查'],
  [/别的医院|换家医院|外地医院/g, '外院 跨院 重复检查'],
  [/眼睛.*干|眼干/g, '干眼 眼科'],
  [/黑虫|飘来飘去|黑影/g, '飞蚊症 眼前黑影 眼科'],
  [/摔倒|滑倒/g, '跌倒 老年人 骨折'],
  [/喘气|喘不上|发闷/g, '胸闷 呼吸困难 心慌'],
  [/心跳.{0,4}跳|扑通|心慌/g, '心悸 心慌 胸闷 心血管'],
  [/打喷嚏|流鼻涕|流清涕/g, '鼻炎 过敏性鼻炎 流清涕'],
  [/大便黑|黑糊糊.*大便|柏油.*便/g, '黑便 消化'],
  [/起.{0,4}疙瘩|风疙瘩|红疹|风团/g, '皮疹 过敏 荨麻疹 风团'],
  [/青霉素|药物过敏/g, '过敏 过敏史 用药安全'],
  [/水泡|火烧/g, '带状疱疹 水疱'],
  [/降压片/g, '降压药 血压'],
  [/大便带血/g, '血便 腹泻'],
  [/头疼/g, '头痛'],
  [/肚子疼|胃疼|胃口.{0,3}疼/g, '腹痛 胃痛'],
  [/消炎药/g, '抗生素'],
  [/化验单|体检单/g, '化验 检查'],
  [/血色素/g, '血红蛋白 贫血'],
  [/肝上油多|脂肪浸润/g, '脂肪肝'],
  [/小石头|小肉疙瘩/g, '胆囊结石 胆囊息肉'],
  [/大姨妈/g, '月经 痛经'],
  [/嗡嗡响|听不清/g, '耳鸣 听力下降'],
  [/小便.{0,6}(?:刺痛|烧灼)|潜血/g, '尿频 尿痛 血尿 尿常规'],
  [/去医院前|看病前|就诊前|准备什么|要带什么|带什么材料/g, '就诊准备 材料 化验单'],
];

export function expandQuerySynonyms(query: string): string {
  const extra: string[] = [];
  for (const [pattern, clinical] of RERANK_SYNONYMS) {
    pattern.lastIndex = 0;
    if (pattern.test(query)) {
      extra.push(clinical);
    }
  }
  return extra.length > 0 ? `${query} ${extra.join(' ')}` : query;
}

/**
 * 同义扩展后的词法召回：合并原查询 BM25（精准优先）与医学同义词扩展 BM25（弥补口语表达缺口）。
 */
export function searchWithSynonyms(query: string, limit = 10): SearchHit[] {
  const rawHits = search(query, limit);
  const expanded = expandQuerySynonyms(query);
  if (expanded === query) return rawHits;

  const expHits = search(expanded, limit);
  if (expHits.length === 0) return rawHits;

  const byId = new Map<string, { doc: KbDoc; score: number; terms: Set<string> }>();
  for (const h of rawHits) {
    byId.set(h.doc.docId, {
      doc: h.doc,
      score: Math.min(1, h.score + 0.05),
      terms: new Set(h.matchedTerms),
    });
  }
  for (const h of expHits) {
    const scaled = Number((h.score * 0.9).toFixed(2));
    const existing = byId.get(h.doc.docId);
    if (existing) {
      existing.score = Math.min(1, Math.max(existing.score, scaled));
      for (const t of h.matchedTerms) existing.terms.add(t);
    } else {
      byId.set(h.doc.docId, {
        doc: h.doc,
        score: scaled,
        terms: new Set(h.matchedTerms),
      });
    }
  }

  return [...byId.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => ({
      doc: x.doc,
      score: Number(x.score.toFixed(2)),
      matchedTerms: [...x.terms].slice(0, 8),
    }));
}

/**
 * Stage-2 确定性重排器：综合 Stage-1 分数/排名、标签命中率、标题 bigram 覆盖与科室显式匹配。
 */
export function rerankHits(
  query: string,
  candidates: SearchHit[],
  limit = candidates.length,
): SearchHit[] {
  if (candidates.length === 0 || limit <= 0) return [];
  if (candidates.length === 1) return candidates.slice(0, limit);

  const expanded = expandQuerySynonyms(query);
  const expandedLower = expanded.toLowerCase();
  const qTokenSet = new Set(tokenize(expanded));

  const scored = candidates.map((hit, idx) => {
    const rankNorm = 1 - idx / (candidates.length - 1);
    const rawStage1 = Math.max(0, Math.min(1, hit.score));
    // 用排名因子微调原始 Stage-1 分数，避免低相关候选项仅因排在候选首位就被 rankNorm 凭空抬高
    const stage1Score = rawStage1 * (0.6 + 0.4 * rankNorm);

    const matchedExtra: string[] = [];

    let tagHitSum = 0;
    for (const tag of hit.doc.tags) {
      if (expandedLower.includes(tag.toLowerCase())) {
        tagHitSum += 1;
        matchedExtra.push(tag);
        continue;
      }
      const tagTokens = tokenize(tag);
      if (tagTokens.length > 0) {
        const overlap = tagTokens.filter((t) => qTokenSet.has(t)).length;
        if (overlap / tagTokens.length >= 0.5) {
          tagHitSum += 0.6 * (overlap / tagTokens.length);
          matchedExtra.push(tag);
        }
      }
    }
    const tagScore =
      hit.doc.tags.length > 0 ? Math.min(1, tagHitSum / Math.min(hit.doc.tags.length, 2.5)) : 0;

    const titleTokens = Array.from(new Set(tokenize(hit.doc.title)));
    const titleHits = titleTokens.filter((t) => qTokenSet.has(t));
    const titleScore = titleTokens.length > 0 ? titleHits.length / titleTokens.length : 0;
    matchedExtra.push(...titleHits);

    const deptMatch = hit.doc.departments.some(
      (dept) =>
        expandedLower.includes(dept.toLowerCase()) ||
        (dept === '全科医学科' && expandedLower.includes('全科')),
    );
    const deptScore = deptMatch ? 1 : 0;

    const combined = 0.5 * stage1Score + 0.25 * tagScore + 0.15 * titleScore + 0.1 * deptScore;
    return { hit, idx, combined, matchedExtra };
  });

  scored.sort((a, b) => b.combined - a.combined || a.idx - b.idx);
  const top = scored.slice(0, limit);
  const maxCombined = top[0]?.combined ?? 1;
  // 为重排归一化设置绝对分母下限，防止全弱相关候选列表的 Top-1 被强行拉满到 1.00
  const denom = Math.max(maxCombined, 0.55);

  return top.map((item) => {
    const normScore =
      denom > 1e-9
        ? Number(Math.min(1, Math.max(0, item.combined / denom)).toFixed(2))
        : item.hit.score;
    const mergedTerms = Array.from(new Set([...item.hit.matchedTerms, ...item.matchedExtra])).slice(
      0,
      8,
    );
    return {
      doc: item.hit.doc,
      score: normScore,
      matchedTerms: mergedTerms,
    };
  });
}

export interface HybridSearchOptions {
  /** 覆盖向量相似度阈值（默认按来源自动选择 HASH=0.08 / API=0.35） */
  minSimilarity?: number;
  /** 预计算的文档向量（docId → 归一化向量），传入时直接走内存向量路 */
  docVectors?: Map<string, number[]>;
  /** 预计算的查询向量（与 docVectors 配套使用） */
  queryVector?: number[];
  /** 预计算向量的来源类型，用于自动选阈值（默认 'api'） */
  vectorSource?: EmbedSource;
  /** 是否启用 Stage-2 确定性重排（默认 true） */
  rerank?: boolean;
}

export async function hybridSearch(
  query: string,
  limit = 5,
  options?: HybridSearchOptions,
): Promise<SearchHit[]> {
  // 单路 BM25 始终先跑：它是基线，也是降级路径（默认带 Stage-1 同义扩展以提高口语召回）
  const candidateLimit = Math.max(limit, 10);
  const bm25 =
    options?.rerank !== false
      ? searchWithSynonyms(query, candidateLimit)
      : search(query, Math.max(limit, 8));

  let vectorHits: VectorHit[] = [];

  if (options?.docVectors) {
    // 路径 1：调用方提供了预计算向量（单测或离线缓存 A/B）
    const res = await searchVectorInMemory(query, {
      limit: candidateLimit,
      docVectors: options.docVectors,
      queryVector: options.queryVector,
      vectorSource: options.vectorSource,
    });
    const threshold = options.minSimilarity ?? getVectorMinSimilarity(res.source);
    vectorHits = res.hits.filter((h) => h.similarity >= threshold);
  } else {
    let usedPgVector = false;
    try {
      // 路径 2：pgvector 持久化向量库（PGVECTOR_ENABLED=true）
      const { isAvailable, searchVector } = await import('./vector-store.js');
      if (await isAvailable()) {
        usedPgVector = true;
        const rawHits = await searchVector(query, candidateLimit);
        const source: EmbedSource =
          rawHits[0]?.source ?? (isRemoteEmbedConfigured() ? 'api' : 'hash');
        const threshold = options?.minSimilarity ?? getVectorMinSimilarity(source);
        vectorHits = rawHits.filter((h) => h.similarity >= threshold);
      }
    } catch {
      // 向量路挂了不影响主链路
      vectorHits = [];
    }

    // 路径 3：未开 pgvector 但配置了云端 Embedding API → 走内存真嵌入双路
    if (!usedPgVector && isRemoteEmbedConfigured()) {
      try {
        const res = await searchVectorInMemory(query, { limit: candidateLimit });
        if (res.source === 'api') {
          const threshold = options?.minSimilarity ?? VECTOR_MIN_SIMILARITY_API;
          vectorHits = res.hits.filter((h) => h.similarity >= threshold);
        }
      } catch {
        vectorHits = [];
      }
    }
  }

  let candidates: SearchHit[];

  // 没有向量结果 → 退化为纯 BM25（这就是未配置任何向量后端时的默认路径）
  if (vectorHits.length === 0) {
    candidates = bm25;
  } else {
    const { fuseRrf } = await import('./rrf.js');
    const fused = fuseRrf({
      bm25: bm25.map((h) => ({ docId: h.doc.docId, score: h.score })),
      vector: vectorHits.map((h) => ({ docId: h.doc.docId, score: h.similarity })),
    });

    // 融合后要回到 SearchHit 结构，供上层原样使用
    const byId = new Map<string, SearchHit>();
    for (const h of bm25) byId.set(h.doc.docId, h);
    for (const v of vectorHits) {
      if (!byId.has(v.doc.docId)) {
        byId.set(v.doc.docId, {
          doc: v.doc,
          // 只被向量召回的文档没有 BM25 分，用相似度作展示分
          score: Number(Math.max(0, v.similarity).toFixed(2)),
          matchedTerms: [],
        });
      }
    }

    candidates = fused
      .map((f) => byId.get(f.docId))
      .filter((h): h is SearchHit => Boolean(h));
  }

  if (options?.rerank !== false && candidates.length > 1) {
    return rerankHits(query, candidates, limit);
  }
  return candidates.slice(0, limit);
}
