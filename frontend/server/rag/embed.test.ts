/* ------------------------------------------------------------------
 * 本地向量化测试
 *
 * 这一层的性质必须测清楚，因为它容易被误认为"语义嵌入"：
 *   · 确定性：同文本 → 同向量（否则检索不可复现）
 *   · 归一化：L2 范数为 1（pgvector 余弦距离的前提）
 *   · 相关性：字面相近的文本相似度更高
 *   · 边界：空文本返回零向量，不产生 NaN
 * ------------------------------------------------------------------ */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMBED_DEFAULT_TIMEOUT_MS,
  EMBED_DIM,
  clearEmbedCache,
  cosine,
  describeEmbedConfig,
  embed,
  embedBatchWithFallback,
  embedWithFallback,
  features,
  isRemoteEmbedConfigured,
  l2Normalize,
  readEmbedConfig,
  toPgVector,
} from './embed';

describe('特征切分', () => {
  it('中文切成 bigram', () => {
    expect(features('血糖')).toContain('血糖');
    expect(features('空腹血糖')).toEqual(expect.arrayContaining(['空腹', '腹血', '血糖']));
  });

  it('单字保留（防单字查询召回不到）', () => {
    expect(features('血')).toEqual(['血']);
  });

  it('英文与数字成词，统一小写', () => {
    expect(features('HbA1c 7.8')).toEqual(expect.arrayContaining(['hba1c', '7', '8']));
  });

  it('空文本返回空特征', () => {
    expect(features('')).toEqual([]);
    expect(features('   ')).toEqual([]);
  });
});

describe('向量化', () => {
  it('维度固定', () => {
    expect(embed('血糖')).toHaveLength(EMBED_DIM);
  });

  it('确定性：同文本两次得到相同向量', () => {
    const a = embed('空腹血糖偏高怎么办');
    const b = embed('空腹血糖偏高怎么办');
    expect(a).toEqual(b);
  });

  it('L2 归一化：自相似度为 1', () => {
    const v = embed('空腹血糖偏高');
    expect(cosine(v, v)).toBeCloseTo(1, 5);
  });

  it('空文本返回零向量而不是 NaN', () => {
    const v = embed('');
    expect(v.every((x) => x === 0)).toBe(true);
    // 零向量与自己的余弦为 0（不是 1），调用方要知道这一点
    expect(cosine(v, v)).toBe(0);
  });

  it('字面相近的文本相似度更高', () => {
    const q = embed('空腹血糖偏高');
    const near = embed('空腹血糖偏高要注意什么');
    const far = embed('儿童发热什么时候去医院');
    expect(cosine(q, near)).toBeGreaterThan(cosine(q, far));
  });

  it('共享 bigram 的文本有正相似度', () => {
    const a = embed('血糖偏高');
    const b = embed('血糖控制');
    expect(cosine(a, b)).toBeGreaterThan(0);
  });

  it('完全无关的文本相似度接近 0 或为负', () => {
    const a = embed('血糖');
    const b = embed('abcxyz');
    expect(Math.abs(cosine(a, b))).toBeLessThan(0.3);
  });
});

describe('pgvector 字面量', () => {
  it('输出 [x,y,...] 格式且元素为定点小数', () => {
    const s = toPgVector(embed('血糖'));
    expect(s.startsWith('[')).toBe(true);
    expect(s.endsWith(']')).toBe(true);
    const parts = s.slice(1, -1).split(',');
    expect(parts).toHaveLength(EMBED_DIM);
    // 不能出现科学计数法 —— pgvector 不接受
    expect(s).not.toMatch(/e[-+]/i);
  });
});


const EMBED_ENV_KEYS = [
  'EMBEDDING_API_KEY',
  'EMBEDDING_PROVIDER',
  'EMBEDDING_BASE_URL',
  'EMBEDDING_MODEL',
  'EMBEDDING_DIM',
  'EMBEDDING_TIMEOUT_MS',
  'LLM_API_KEY',
  'LLM_PROVIDER',
] as const;

describe('云端 Embedding 配置读取', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of EMBED_ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    clearEmbedCache();
  });

  afterEach(() => {
    for (const k of EMBED_ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    clearEmbedCache();
    vi.unstubAllGlobals();
  });

  it('未配置 EMBEDDING_API_KEY 时返回 null，且不误复用 DeepSeek 的 LLM_API_KEY', () => {
    process.env.LLM_API_KEY = 'sk-deepseek-chat-only';
    process.env.LLM_PROVIDER = 'deepseek';
    expect(readEmbedConfig()).toBeNull();
    expect(isRemoteEmbedConfigured()).toBe(false);
    expect(describeEmbedConfig()).toBeNull();
  });

  it('.env.example 场景：LLM_PROVIDER=deepseek + EMBEDDING_PROVIDER=qwen + EMBEDDING_API_KEY 为空时绝不把 DeepSeek Key 发给 DashScope', () => {
    process.env.LLM_PROVIDER = 'deepseek';
    process.env.LLM_API_KEY = 'sk-deepseek-secret';
    process.env.EMBEDDING_PROVIDER = 'qwen';
    process.env.EMBEDDING_API_KEY = '';
    expect(readEmbedConfig()).toBeNull();
    expect(isRemoteEmbedConfigured()).toBe(false);
  });

  it('跨供应商不复用 LLM_API_KEY，同供应商且支持 embedding 时允许复用', () => {
    // 跨供应商（openai → qwen）不得复用
    process.env.LLM_PROVIDER = 'openai';
    process.env.LLM_API_KEY = 'sk-openai-only';
    process.env.EMBEDDING_PROVIDER = 'qwen';
    process.env.EMBEDDING_API_KEY = '';
    expect(readEmbedConfig()).toBeNull();

    // 同供应商（qwen → qwen）且显式指定 EMBEDDING_PROVIDER 时允许复用
    process.env.LLM_PROVIDER = 'qwen';
    process.env.LLM_API_KEY = 'sk-qwen-shared';
    process.env.EMBEDDING_PROVIDER = 'qwen';
    const cfg = readEmbedConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.apiKey).toBe('sk-qwen-shared');
    expect(cfg?.provider).toBe('qwen');
  });

  it('配置 EMBEDDING_API_KEY 时默认走 qwen 预设，describeEmbedConfig 不泄露 Key', () => {
    process.env.EMBEDDING_API_KEY = 'sk-embed-secret';
    const cfg = readEmbedConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.provider).toBe('qwen');
    expect(cfg?.baseURL).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
    expect(cfg?.model).toBe('text-embedding-v3');
    expect(cfg?.timeoutMs).toBe(EMBED_DEFAULT_TIMEOUT_MS);
    expect(isRemoteEmbedConfigured()).toBe(true);

    const desc = describeEmbedConfig();
    expect(desc).toEqual({
      provider: 'qwen',
      model: 'text-embedding-v3',
      baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    });
    expect(JSON.stringify(desc)).not.toContain('sk-embed-secret');
  });

  it('支持自定义 provider、baseURL、model、dimensions、timeoutMs', () => {
    process.env.EMBEDDING_API_KEY = 'sk-custom';
    process.env.EMBEDDING_PROVIDER = 'openai';
    process.env.EMBEDDING_BASE_URL = 'https://proxy.example.com/v1/';
    process.env.EMBEDDING_MODEL = 'text-embedding-3-large';
    process.env.EMBEDDING_DIM = '1024';
    process.env.EMBEDDING_TIMEOUT_MS = '3500';

    const cfg = readEmbedConfig();
    expect(cfg).toEqual({
      apiKey: 'sk-custom',
      provider: 'openai',
      baseURL: 'https://proxy.example.com/v1',
      model: 'text-embedding-3-large',
      dimensions: 1024,
      timeoutMs: 3500,
    });
  });
});

describe('云端真嵌入 + 自动降级（mocked fetch）', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const k of EMBED_ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    clearEmbedCache();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const k of EMBED_ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    clearEmbedCache();
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it('未配置 Key 时直接回落到本地哈希，不发网络请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await embedWithFallback('空腹血糖偏高');
    expect(res.source).toBe('hash');
    expect(res.dim).toBe(EMBED_DIM);
    expect(res.vector).toEqual(embed('空腹血糖偏高'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('OpenAI 兼容 /embeddings 成功返回并做 L2 归一化，且命中缓存不重复请求', async () => {
    process.env.EMBEDDING_API_KEY = 'sk-test-key';
    process.env.EMBEDDING_BASE_URL = 'https://embed.test/v1';
    process.env.EMBEDDING_MODEL = 'text-embedding-v3';
    process.env.EMBEDDING_DIM = '4';

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ index: 0, embedding: [3, 4, 0, 0] }],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await embedWithFallback('葡萄糖偏高');
    expect(first.source).toBe('api');
    expect(first.dim).toBe(4);
    expect(first.vector).toEqual(l2Normalize([3, 4, 0, 0]));
    expect(cosine(first.vector, first.vector)).toBeCloseTo(1, 5);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://embed.test/v1/embeddings');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test-key');
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'text-embedding-v3',
      input: ['葡萄糖偏高'],
      dimensions: 4,
    });

    // 第二次相同文本走缓存
    const second = await embedWithFallback('葡萄糖偏高');
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('批量嵌入支持乱序 index 还原、分批请求（>10 条）与混合空文本', async () => {
    process.env.EMBEDDING_API_KEY = 'sk-test-key';
    process.env.EMBEDDING_BASE_URL = 'https://embed.test/v1';

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { input: string[] };
      // 刻意倒序返回 data，验证按 index 重排
      const data = body.input
        .map((text, idx) => ({
          index: idx,
          embedding: [idx + 1, text.length, 0],
        }))
        .reverse();
      return {
        ok: true,
        status: 200,
        json: async () => ({ data }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const texts = [
      ...Array.from({ length: 12 }, (_, i) => `医学查询${i}`),
      '   ', // 混入空文本
    ];
    const res = await embedBatchWithFallback(texts);

    expect(res.source).toBe('api');
    expect(res.dim).toBe(3);
    expect(res.vectors).toHaveLength(13);
    // 12 条非空文本分 2 批（10 + 2）
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 非空向量均已归一化
    for (let i = 0; i < 12; i++) {
      expect(cosine(res.vectors[i]!, res.vectors[i]!)).toBeCloseTo(1, 5);
    }
    // 空文本位置保持同维度零向量
    expect(res.vectors[12]).toEqual([0, 0, 0]);
  });

  it('空文本与空数组不触发远端请求且不产生 NaN', async () => {
    process.env.EMBEDDING_API_KEY = 'sk-test-key';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const emptySingle = await embedWithFallback('   ');
    expect(emptySingle.source).toBe('hash');
    expect(emptySingle.dim).toBe(EMBED_DIM);
    expect(emptySingle.vector.every((x) => x === 0)).toBe(true);

    const emptyBatch = await embedBatchWithFallback([]);
    expect(emptyBatch.vectors).toEqual([]);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['HTTP 401', async () => ({ ok: false, status: 401, json: async () => ({}) })],
    ['HTTP 500', async () => ({ ok: false, status: 500, json: async () => ({}) })],
    ['超时 AbortError', async () => { throw new DOMException('The operation was aborted', 'TimeoutError'); }],
    ['网络异常', async () => { throw new TypeError('fetch failed'); }],
    ['响应格式异常', async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) })],
    ['向量含 NaN', async () => ({ ok: true, status: 200, json: async () => ({ data: [{ index: 0, embedding: [Number.NaN, 1] }] }) })],
  ])('%s 时自动回落到本地哈希且不抛错', async (_label, impl) => {
    process.env.EMBEDDING_API_KEY = 'sk-test-key';
    vi.stubGlobal('fetch', vi.fn().mockImplementation(impl));

    const res = await embedWithFallback('高血压就诊准备');
    expect(res.source).toBe('hash');
    expect(res.dim).toBe(EMBED_DIM);
    expect(res.vector).toEqual(embed('高血压就诊准备'));
    expect(warnSpy).toHaveBeenCalled();
  });
});
