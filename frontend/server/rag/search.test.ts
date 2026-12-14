/* ------------------------------------------------------------------
 * 检索层测试
 *
 * 重点验证的不是"能搜到"，而是：
 *   1. 切分正确（中文 bigram 不会切碎，英文数字不丢）
 *   2. 排序合理（明确相关的排在前面）
 *   3. 不相关查询不该硬凑（宁可空，不可乱给）
 *   4. 重复调用结果稳定（索引缓存不能有状态泄漏）
 * ------------------------------------------------------------------ */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearEmbedCache } from './embed';
import {
  KB_SIZE,
  VECTOR_MIN_SIMILARITY_API,
  VECTOR_MIN_SIMILARITY_HASH,
  clearInMemoryVectorCache,
  getVectorMinSimilarity,
  hybridSearch,
  isEvidenceSufficient,
  rerankHits,
  search,
  searchWithSynonyms,
  tokenize,
} from './search';

describe('中文切分', () => {
  it('连续汉字切成 bigram', () => {
    expect(tokenize('空腹血糖')).toEqual(['空腹', '腹血', '血糖']);
  });

  it('单字保留单字', () => {
    expect(tokenize('痛')).toEqual(['痛']);
  });

  it('中英数字混合都能切出', () => {
    const t = tokenize('血糖 7.0 mmol');
    expect(t).toContain('血糖');
    expect(t).toContain('7');
    expect(t).toContain('mmol');
  });

  it('标点不产生 token', () => {
    const t = tokenize('头晕，恶心！');
    expect(t.every((x) => /[\u4e00-\u9fa5a-z0-9]/.test(x))).toBe(true);
  });
});

describe('检索召回', () => {
  it('「空腹血糖」召回血糖条目且排第一', () => {
    const hits = search('空腹血糖偏高');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.doc.docId).toBe('kb-001');
  });

  it('「血压高」召回血压条目', () => {
    const hits = search('血压有点高怎么办');
    expect(hits[0]?.doc.docId).toBe('kb-002');
  });

  it('「头晕」召回头晕条目', () => {
    const hits = search('最近老是头晕');
    expect(hits[0]?.doc.docId).toBe('kb-003');
  });

  it('「咳嗽」召回咳嗽条目', () => {
    const hits = search('咳嗽两周了');
    expect(hits[0]?.doc.docId).toBe('kb-008');
  });

  it('「重复检查」召回对应条目', () => {
    const hits = search('这个检查要重做吗');
    expect(hits.some((h) => h.doc.docId === 'kb-006')).toBe(true);
  });

  it('「过敏」召回过敏史条目', () => {
    const hits = search('青霉素过敏能不能用');
    expect(hits[0]?.doc.docId).toBe('kb-007');
  });
});

describe('不相关查询', () => {
  it('完全无关的输入返回空，不硬凑结果', () => {
    // 知识库里没有这个话题，应该诚实地返回空
    const hits = search('zzzz qqqq');
    expect(hits).toHaveLength(0);
  });

  it('空输入返回空', () => {
    expect(search('')).toHaveLength(0);
  });
});

describe('分数与可解释性', () => {
  it('分数归一化到 0–1', () => {
    const hits = search('血糖');
    for (const h of hits) {
      expect(h.score).toBeGreaterThanOrEqual(0);
      expect(h.score).toBeLessThanOrEqual(1);
    }
  });

  it('结果按分数降序', () => {
    const hits = search('血糖血压');
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i - 1]!.score).toBeGreaterThanOrEqual(hits[i]!.score);
    }
  });

  it('每条结果带命中词，能解释为什么召回', () => {
    const hits = search('空腹血糖');
    expect(hits[0]?.matchedTerms.length).toBeGreaterThan(0);
  });

  it('limit 生效', () => {
    expect(search('血糖', 2).length).toBeLessThanOrEqual(2);
  });
});

describe('证据充分性', () => {
  it('≥2 篇才算充分', () => {
    const one = search('空腹血糖', 1);
    expect(isEvidenceSufficient(one)).toBe(false);
  });

  it('空结果不充分', () => {
    expect(isEvidenceSufficient([])).toBe(false);
  });

  it('多篇命中算充分', () => {
    const many = search('就诊准备材料', 5);
    if (many.length >= 2) {
      expect(isEvidenceSufficient(many)).toBe(true);
    }
  });
});

describe('稳定性', () => {
  it('同一查询多次调用结果一致（索引缓存无状态泄漏）', () => {
    const a = search('空腹血糖');
    const b = search('空腹血糖');
    expect(a.map((h) => h.doc.docId)).toEqual(b.map((h) => h.doc.docId));
    expect(a.map((h) => h.score)).toEqual(b.map((h) => h.score));
  });

  it('知识库非空且条目 id 唯一', () => {
    expect(KB_SIZE).toBeGreaterThanOrEqual(10);
    const hits = search('就诊');
    const ids = hits.map((h) => h.doc.docId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});


describe('混合检索阈值与内存向量路', () => {
  const savedKey = process.env.EMBEDDING_API_KEY;
  const savedBase = process.env.EMBEDDING_BASE_URL;

  afterEach(() => {
    if (savedKey === undefined) delete process.env.EMBEDDING_API_KEY;
    else process.env.EMBEDDING_API_KEY = savedKey;
    if (savedBase === undefined) delete process.env.EMBEDDING_BASE_URL;
    else process.env.EMBEDDING_BASE_URL = savedBase;
    clearEmbedCache();
    clearInMemoryVectorCache();
    vi.unstubAllGlobals();
  });

  it('区分哈希阈值(0.08)与真嵌入阈值(0.35)', () => {
    expect(VECTOR_MIN_SIMILARITY_HASH).toBe(0.08);
    expect(VECTOR_MIN_SIMILARITY_API).toBe(0.35);
    expect(getVectorMinSimilarity('hash')).toBe(0.08);
    expect(getVectorMinSimilarity('api')).toBe(0.35);
  });

  it('API 阈值(0.35)过滤低相关向量噪声，而同分数在哈希阈值(0.08)下允许通过', async () => {
    // 构造单位向量：query = [1, 0]；kb-001 与 query 余弦 = 0.25（介于 0.08 与 0.35 之间）
    const docVectors = new Map<string, number[]>([
      ['kb-001', [0.25, Math.sqrt(1 - 0.25 * 0.25)]],
    ]);
    const queryVector = [1, 0];

    // 无 BM25 命中的查询，纯看向量门槛过滤行为
    const apiHits = await hybridSearch('zzzz', 5, {
      docVectors,
      queryVector,
      vectorSource: 'api',
    });
    expect(apiHits).toHaveLength(0);

    const hashHits = await hybridSearch('zzzz', 5, {
      docVectors,
      queryVector,
      vectorSource: 'hash',
    });
    expect(hashHits.map((h) => h.doc.docId)).toEqual(['kb-001']);
  });

  it('真语义高相似(>0.35)可在 BM25 零命中时通过向量路召回同义改写文档', async () => {
    const docVectors = new Map<string, number[]>([
      ['kb-001', [0.8, 0.6]],
      ['kb-002', [0.1, Math.sqrt(0.99)]],
    ]);
    const queryVector = [1, 0];

    // 模拟"葡萄糖数值超标"与"空腹血糖偏高"的语义召回
    const hits = await hybridSearch('葡萄糖数值超标', 5, {
      docVectors,
      queryVector,
      vectorSource: 'api',
    });
    expect(hits.map((h) => h.doc.docId)).toContain('kb-001');
    expect(hits.map((h) => h.doc.docId)).not.toContain('kb-002');
  });

  it('配置 EMBEDDING_API_KEY 但未开 pgvector 时，自动走内存真嵌入双路，并在接口异常时退回纯 BM25', async () => {
    process.env.EMBEDDING_API_KEY = 'sk-embed-mem';
    process.env.EMBEDDING_BASE_URL = 'https://embed.test/v1';

    // 1) 云端成功：让 kb-001 与查询方向完全一致，其余文档正交
    const okFetch = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { input: string[] };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: body.input.map((text, idx) => ({
            index: idx,
            embedding: text.includes('空腹血糖') || text.includes('葡萄糖') ? [1, 0] : [0, 1],
          })),
        }),
      };
    });
    vi.stubGlobal('fetch', okFetch);

    const semanticHits = await hybridSearch('葡萄糖偏高', 3);
    expect(semanticHits[0]?.doc.docId).toBe('kb-001');

    // 2) 云端失败：清空缓存并模拟 500，退回纯 BM25 且不抛错
    clearEmbedCache();
    clearInMemoryVectorCache();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }),
    );

    const fallbackHits = await hybridSearch('空腹血糖偏高', 5, { rerank: false });
    const bm25Hits = search('空腹血糖偏高', 5);
    expect(fallbackHits.map((h) => h.doc.docId)).toEqual(bm25Hits.map((h) => h.doc.docId));

    const rerankedFallbackHits = await hybridSearch('空腹血糖偏高', 5);
    expect(rerankedFallbackHits[0]?.doc.docId).toBe('kb-001');
    warnSpy.mockRestore();
  });
});

describe('Stage-2 重排 (rerankHits)', () => {
  it('口语同义词与科室/标签命中能将正确文档提升至首位', () => {
    const bm25 = search('体检单上葡萄糖指标偏高要不要去内分泌科', 8);
    const reranked = rerankHits('体检单上葡萄糖指标偏高要不要去内分泌科', bm25, 3);
    expect(reranked).toHaveLength(3);
    expect(reranked[0]?.doc.docId).toBe('kb-001');
    expect(reranked[0]?.score).toBeGreaterThanOrEqual(0.75);
    expect(reranked[0]?.matchedTerms).toContain('血糖');
  });

  it('空列表与单条候选边界处理稳定，且严格遵守 limit', () => {
    expect(rerankHits('空腹血糖', [], 5)).toEqual([]);
    const single = search('空腹血糖', 1);
    expect(rerankHits('空腹血糖', single, 5)).toEqual(single);
    const many = search('血糖', 5);
    expect(rerankHits('血糖', many, 2)).toHaveLength(2);
  });

  it('Stage-1 同义扩展召回：难口语表达可进入 Top-3 候选不再被漏掉', async () => {
    const cases: Array<[string, string]> = [
      ['小孩发高烧突然抽风惊厥怎么办', 'kb-015'],
      ['以前打青霉素起红疹喘不上气，看病时怎么跟医生说', 'kb-007'],
      ['老是觉得喘气发闷、心跳乱跳扑通扑通的挂什么科', 'kb-019'],
    ];
    for (const [q, expectedId] of cases) {
      const synHits = searchWithSynonyms(q, 10);
      expect(synHits.some((h) => h.doc.docId === expectedId), `syn:${q}`).toBe(true);
      const hybridHits = await hybridSearch(q, 3);
      expect(
        hybridHits.slice(0, 3).some((h) => h.doc.docId === expectedId),
        `hybrid:${q} -> ${hybridHits.map((h) => h.doc.docId).join(',')}`,
      ).toBe(true);
    }
  });

  it('弱相关擦边查询不被归一化拉满至 1.00，isEvidenceSufficient 诚实返回 false', async () => {
    const weakBm25 = search('检查什么东西', 5);
    expect(weakBm25.length).toBeGreaterThanOrEqual(2);
    expect(weakBm25[0]!.score).toBeLessThan(0.75);
    expect(isEvidenceSufficient(weakBm25)).toBe(false);

    const weakHybrid = await hybridSearch('检查什么东西', 5);
    expect(weakHybrid.length).toBeGreaterThanOrEqual(2);
    expect(weakHybrid[0]!.score).toBeLessThan(0.75);
    expect(isEvidenceSufficient(weakHybrid)).toBe(false);
  });

  it('准备类口语提问稳定将 kb-005（就诊前需要带的材料清单）召回至 Top-5', async () => {
    const queries = [
      '体检发现空腹血糖 6.8，去医院前要准备什么？',
      '明天第一次看病前要带什么材料',
    ];
    for (const q of queries) {
      const hits = await hybridSearch(q, 5);
      expect(
        hits.some((h) => h.doc.docId === 'kb-005'),
        `${q} -> ${hits.map((h) => h.doc.docId).join(',')}`,
      ).toBe(true);
    }
  });
});
