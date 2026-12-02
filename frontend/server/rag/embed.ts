/* ------------------------------------------------------------------
 * 向量化层 —— 云端 OpenAI 兼容 Embedding API + 本地 FNV-1a 哈希自动降级
 *
 * ============ 为什么从纯哈希升级为「真嵌入 + 哈希降级」 ============
 *
 * 早期曾尝试端侧 Xenova ONNX 模型（bge-small-zh-v1.5 / MiniLM），
 * 但当时 ModelScope 镜像仓库缺少导出好的 ONNX 权重，因此先用
 * 「FNV-1a 带符号哈希 + 中文 bigram」把 pgvector 与 RRF 链路跑通。
 *
 * 哈希向量的局限是**不懂语义同义改写**（"血糖" vs "葡萄糖" 对不上）。
 * 现在接入云端 OpenAI 兼容 `/embeddings` 接口（DashScope 通义 /
 * OpenAI / SiliconFlow / 本地 Ollama 均可），同时保留本地哈希作为
 * 零依赖降级路径：
 *   · 配置了 EMBEDDING_API_KEY → 调云端真嵌入，输出 L2 归一化语义向量
 *   · 未配置 Key / 超时 / HTTP 错 / 响应异常 → 自动回落哈希向量，绝不抛错
 *
 * 这样既解决了语义检索能力，又守住了「无 Key 也能完整运行」的底线。
 * ------------------------------------------------------------------ */

/** 本地哈希向量固定维度。512 维在 20 条知识库上足够，且落库体积小 */
export const EMBED_DIM = 512;

/** 云端 embedding 请求默认超时（毫秒） */
export const EMBED_DEFAULT_TIMEOUT_MS = 8_000;

/** 单次批量请求的最大文本数（DashScope text-embedding-v3 单批上限为 10） */
const MAX_BATCH_SIZE = 10;

/** 内存缓存最大条目数，防止长驻进程内存无限增长 */
const MAX_CACHE_ENTRIES = 512;

/** 支持 /embeddings 的常见 OpenAI 兼容服务商预设 */
const EMBED_PRESETS: Record<string, { baseURL: string; model: string }> = {
  qwen: {
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'text-embedding-v3',
  },
  openai: {
    baseURL: 'https://api.openai.com/v1',
    model: 'text-embedding-3-small',
  },
  siliconflow: {
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'BAAI/bge-m3',
  },
  ollama: {
    baseURL: 'http://localhost:11434/v1',
    model: 'bge-m3',
  },
};

export type EmbedSource = 'api' | 'hash';

export interface EmbedConfig {
  apiKey: string;
  provider: string;
  baseURL: string;
  model: string;
  /** 可选输出维度（部分模型如 text-embedding-v3 / text-embedding-3-small 支持） */
  dimensions?: number;
  timeoutMs: number;
}

export interface EmbedResult {
  vector: number[];
  source: EmbedSource;
  dim: number;
}

export interface EmbedBatchResult {
  vectors: number[][];
  source: EmbedSource;
  dim: number;
}

/* ============================ 配置读取 ============================ */

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * 读取云端 Embedding API 配置。返回 null 表示未配置（自动走本地哈希）。
 *
 * <p>安全边界：
 *   · 优先读 `EMBEDDING_API_KEY`；空串与未定义同等对待。
 *   · 绝不把 DeepSeek / Moonshot 的 `LLM_API_KEY` 或其他供应商的 Key 跨商发送：
 *     仅当 `LLM_PROVIDER` 本身支持 `/embeddings`（qwen / openai / siliconflow / ollama）
 *     且与目标嵌入供应商一致、并显式配置了嵌入项时，才允许回退复用 `LLM_API_KEY`。
 */
export function readEmbedConfig(): EmbedConfig | null {
  const explicitKey = (process.env.EMBEDDING_API_KEY ?? '').trim();
  const explicitProvider = (process.env.EMBEDDING_PROVIDER ?? '').trim().toLowerCase();
  const explicitBaseURL = (process.env.EMBEDDING_BASE_URL ?? '').trim();
  const explicitModel = (process.env.EMBEDDING_MODEL ?? '').trim();

  const llmProvider = (process.env.LLM_PROVIDER ?? 'deepseek').trim().toLowerCase();
  const llmSupportsEmbed = Object.prototype.hasOwnProperty.call(EMBED_PRESETS, llmProvider);
  const sameProvider = !explicitProvider || explicitProvider === llmProvider;
  const hasExplicitEmbedOptIn =
    Boolean(explicitProvider) || Boolean(explicitBaseURL) || Boolean(explicitModel);
  const canFallbackToLlmKey = llmSupportsEmbed && sameProvider && hasExplicitEmbedOptIn;

  const apiKey = explicitKey || (canFallbackToLlmKey ? (process.env.LLM_API_KEY ?? '').trim() : '');
  if (!apiKey) return null;

  const preset = explicitProvider ? EMBED_PRESETS[explicitProvider] : undefined;
  let provider: string;
  let baseURL: string;
  let model: string;

  if (preset) {
    provider = explicitProvider;
    baseURL = explicitBaseURL || preset.baseURL;
    model = explicitModel || preset.model;
  } else if (explicitBaseURL) {
    provider = explicitProvider || 'custom';
    baseURL = explicitBaseURL;
    model = explicitModel || 'text-embedding-3-small';
  } else {
    const fallbackPreset = EMBED_PRESETS.qwen!;
    provider = explicitProvider || 'qwen';
    baseURL = fallbackPreset.baseURL;
    model = explicitModel || fallbackPreset.model;
  }

  const dimensions = parsePositiveInt(process.env.EMBEDDING_DIM);
  const timeoutMs = parsePositiveInt(process.env.EMBEDDING_TIMEOUT_MS) ?? EMBED_DEFAULT_TIMEOUT_MS;

  return {
    apiKey,
    provider,
    baseURL: baseURL.replace(/\/+$/, ''),
    model,
    ...(dimensions !== undefined ? { dimensions } : {}),
    timeoutMs,
  };
}

/** 是否已配置云端真嵌入 API */
export function isRemoteEmbedConfigured(): boolean {
  return readEmbedConfig() !== null;
}

/** 供健康检查与脚本展示用：绝不暴露 apiKey */
export function describeEmbedConfig(): {
  provider: string;
  model: string;
  baseURL: string;
  dimensions?: number;
} | null {
  const cfg = readEmbedConfig();
  if (!cfg) return null;
  return {
    provider: cfg.provider,
    model: cfg.model,
    baseURL: cfg.baseURL,
    ...(cfg.dimensions !== undefined ? { dimensions: cfg.dimensions } : {}),
  };
}

/* ============================ 本地哈希向量（同步、零依赖） ============================ */

/**
 * 中文 bigram + 英文词 → 特征桶。
 *
 * <p>hash 用 FNV-1a：实现简单、分布均匀、无依赖。
 * 不要用 `str.length` 之类做桶号 —— 那会导致大量碰撞。
 */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    // 乘 16777619，用位移避免溢出成负数
    h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
  }
  return h >>> 0;
}

/** 把文本切成特征：中文 bigram + 单个汉字（防单字查询）+ 英文/数字词 */
export function features(text: string): string[] {
  const out: string[] = [];
  const normalized = text.toLowerCase();

  // 中文段：bigram
  for (const run of normalized.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (run.length === 1) {
      out.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      out.push(run.slice(i, i + 2));
    }
  }

  // 英文与数字
  for (const w of normalized.match(/[a-z0-9]+/g) ?? []) {
    out.push(w);
  }

  return out;
}

/** L2 归一化：把向量缩放到单位长度；零向量原样返回，避免 NaN */
export function l2Normalize(v: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i]!;
    normSq += x * x;
  }
  const norm = Math.sqrt(normSq);
  if (norm === 0 || !Number.isFinite(norm)) return v.map(() => 0);
  return v.map((x) => x / norm);
}

/**
 * 文本 → 归一化向量（同步本地哈希实现）。
 *
 * <p>用**带符号哈希**（同一特征固定落到某个桶，符号也固定）：
 * 纯计数哈希在大文本上会把桶和得很平均，反而失去区分度；
 * 带符号让不同特征的贡献可以相消，保留方向信息。
 *
 * <p>最后做 L2 归一化 —— pgvector 的余弦距离要求单位向量，
 * 否则长度会污染相似度。
 */
export function embed(text: string): number[] {
  const v = new Array<number>(EMBED_DIM).fill(0);

  for (const f of features(text)) {
    const h = fnv1a(f);
    const idx = h % EMBED_DIM;
    // 用 hash 的高位决定符号，让不同特征能相消
    const sign = (h & 0x80000000) !== 0 ? 1 : -1;
    v[idx]! += sign;
  }

  return l2Normalize(v);
}

/** 余弦相似度（向量已归一化，等价于点积；维度不一致时返回 0 防止 NaN） */
export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** 转成 pgvector 的字面量格式：[0.1,0.2,...] */
export function toPgVector(v: number[]): string {
  return `[${v.map((x) => x.toFixed(6)).join(',')}]`;
}

/* ============================ 云端真嵌入 + 自动降级 ============================ */

const embedCache = new Map<string, number[]>();

function cacheKey(cfg: EmbedConfig, text: string): string {
  return `${cfg.baseURL}|${cfg.model}|${cfg.dimensions ?? ''}|${text}`;
}

function setCacheEntry(key: string, vec: number[]): void {
  if (embedCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = embedCache.keys().next().value;
    if (oldest !== undefined) embedCache.delete(oldest);
  }
  embedCache.set(key, vec);
}

/** 清空内存向量缓存（供测试隔离用） */
export function clearEmbedCache(): void {
  embedCache.clear();
}

interface OpenAiEmbeddingResponse {
  data?: Array<{
    index?: number;
    embedding?: unknown;
  }>;
}

/**
 * 调用 OpenAI 兼容 `POST {baseURL}/embeddings` 接口。
 * 失败时抛错，由外层 `embedBatchWithFallback` 捕获并降级到哈希。
 */
async function fetchEmbeddingsBatch(cfg: EmbedConfig, inputs: string[]): Promise<number[][]> {
  const url = `${cfg.baseURL}/embeddings`;
  const payload: Record<string, unknown> = {
    model: cfg.model,
    input: inputs,
  };
  if (cfg.dimensions !== undefined) {
    payload.dimensions = cfg.dimensions;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(cfg.timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const body = (await res.json()) as OpenAiEmbeddingResponse;
  if (!body || !Array.isArray(body.data) || body.data.length !== inputs.length) {
    throw new Error('malformed embeddings response: data length mismatch');
  }

  // OpenAI 协议不保证 data 按 index 顺序返回，显式按 index 排序
  const ordered = [...body.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const out: number[][] = [];
  let expectedDim = -1;

  for (const item of ordered) {
    const raw = item?.embedding;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error('malformed embeddings response: empty vector');
    }
    const vec = raw as number[];
    if (expectedDim === -1) expectedDim = vec.length;
    else if (vec.length !== expectedDim) {
      throw new Error('malformed embeddings response: inconsistent vector dimensions');
    }
    for (let i = 0; i < vec.length; i++) {
      if (typeof vec[i] !== 'number' || !Number.isFinite(vec[i])) {
        throw new Error('malformed embeddings response: non-finite value');
      }
    }
    out.push(l2Normalize(vec));
  }

  return out;
}

function hashBatchFallback(texts: string[]): EmbedBatchResult {
  return {
    vectors: texts.map((t) => embed(t)),
    source: 'hash',
    dim: EMBED_DIM,
  };
}

/**
 * 批量文本向量化：优先调云端 OpenAI 兼容 Embedding API，
 * 未配置 Key / 超时 / HTTP 错 / 响应格式异常时自动回落到本地哈希。
 *
 * <p>保证：
 *   · 永不抛异常
 *   · 返回的每个向量均已 L2 归一化（空文本为零向量）且维度统一为 `dim`
 *   · 重复文本自动命中进程内缓存
 */
export async function embedBatchWithFallback(texts: string[]): Promise<EmbedBatchResult> {
  if (texts.length === 0) {
    const cfg = readEmbedConfig();
    return {
      vectors: [],
      source: cfg ? 'api' : 'hash',
      dim: cfg?.dimensions ?? EMBED_DIM,
    };
  }

  const cfg = readEmbedConfig();
  if (!cfg) {
    return hashBatchFallback(texts);
  }

  // 检查哪些是非空且未命中缓存的文本
  const resolved = new Array<number[] | null>(texts.length).fill(null);
  const missingTexts: string[] = [];
  const missingIndicesByText = new Map<string, number[]>();
  let detectedDim = 0;

  for (let i = 0; i < texts.length; i++) {
    const t = texts[i]!;
    if (!t.trim()) continue; // 空文本不发给 API（多数服务商对空串报 400）
    const cached = embedCache.get(cacheKey(cfg, t));
    if (cached) {
      resolved[i] = cached;
      if (detectedDim === 0) detectedDim = cached.length;
      continue;
    }
    let indices = missingIndicesByText.get(t);
    if (!indices) {
      indices = [];
      missingIndicesByText.set(t, indices);
      missingTexts.push(t);
    }
    indices.push(i);
  }

  // 全是空文本 → 不发请求，直接走哈希零向量
  if (detectedDim === 0 && missingTexts.length === 0) {
    return hashBatchFallback(texts);
  }

  try {
    for (let offset = 0; offset < missingTexts.length; offset += MAX_BATCH_SIZE) {
      const chunk = missingTexts.slice(offset, offset + MAX_BATCH_SIZE);
      const chunkVectors = await fetchEmbeddingsBatch(cfg, chunk);

      for (let j = 0; j < chunk.length; j++) {
        const text = chunk[j]!;
        const vec = chunkVectors[j]!;
        if (detectedDim === 0) detectedDim = vec.length;
        else if (vec.length !== detectedDim) {
          throw new Error('inconsistent embedding dimensions across batches');
        }
        setCacheEntry(cacheKey(cfg, text), vec);
        for (const idx of missingIndicesByText.get(text) ?? []) {
          resolved[idx] = vec;
        }
      }
    }

    const dim = detectedDim || EMBED_DIM;
    const vectors = resolved.map((v) => v ?? new Array<number>(dim).fill(0));
    return { vectors, source: 'api', dim };
  } catch (err) {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    // 绝不记录 apiKey 或输入文本（可能含患者症状）
    console.warn('[rag/embed] 云端向量接口不可用，已自动回落到本地哈希向量:', reason.slice(0, 160));
    return hashBatchFallback(texts);
  }
}

/**
 * 单条文本向量化：优先调云端 OpenAI 兼容 Embedding API，失败自动回落本地哈希。
 * 永不抛异常。
 */
export async function embedWithFallback(text: string): Promise<EmbedResult> {
  if (!text.trim()) {
    return { vector: embed(text), source: 'hash', dim: EMBED_DIM };
  }
  const batch = await embedBatchWithFallback([text]);
  return {
    vector: batch.vectors[0]!,
    source: batch.source,
    dim: batch.dim,
  };
}
