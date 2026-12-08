/* ------------------------------------------------------------------
 * pnpm rag:ab —— RAG 检索策略 A/B 评测脚本
 *
 * 依据：docs/17-国赛精进计划.md §2.1
 *
 * 对比全量 45 条知识库、同一组 60 条医疗导诊查询下检索策略的表现：
 *   1. BM25 单路
 *   2. 哈希向量单路（FNV-1a 中文 bigram，512 维）
 *   3. BM25 + 哈希向量 (RRF k=60)
 *   4. BM25 + 哈希 RRF + Stage-2 重排
 *   5. 真嵌入单路（OpenAI 兼容 Embedding API 或 --cache 预计算向量）
 *   6. BM25 + 真嵌入 (RRF k=60)
 *   7. BM25 + 真嵌入 RRF + Stage-2 重排
 *
 * 用法：
 *   cd frontend
 *   pnpm rag:ab                                   # 无 Key 自动跑离线基线
 *   pnpm rag:ab -- --save-cache rag-cache.json    # 配好 EMBEDDING_API_KEY 后落盘缓存
 *   pnpm rag:ab -- --cache rag-cache.json         # 离线复现真嵌入完整 5 路对比表
 *   pnpm rag:ab -- --k 60 --api-threshold 0.35    # 覆盖 RRF k 或相似度阈值
 * ------------------------------------------------------------------ */

import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import type { SearchHit } from '../server/rag/search.js';

type QueryCategory = 'exact' | 'synonym' | 'triage_prep';

interface EvalQuery {
  id: string;
  category: QueryCategory;
  query: string;
  expectedDocIds: string[];
  /** 仅用于案例对比展示的简短说明 */
  note?: string;
}

interface RankedHit {
  docId: string;
  score: number;
}

interface StrategyMetrics {
  name: string;
  skippedReason?: string;
  recallAt1: number;
  recallAt3: number;
  mrrAt3: number;
  avgLatencyMs: number;
  byCategory: Record<QueryCategory, { count: number; recallAt1: number; recallAt3: number; mrrAt3: number }>;
  /** queryId -> top-3 hits */
  results: Map<string, RankedHit[]>;
}

interface EmbeddingCacheFile {
  version: 1;
  generatedAt: string;
  model: string;
  dim: number;
  docs: Record<string, number[]>;
  queries: Record<string, number[]>;
}

interface CliOptions {
  cachePath?: string;
  saveCachePath?: string;
  rrfK?: number;
  hashThreshold?: number;
  apiThreshold?: number;
  help: boolean;
}

const CATEGORY_LABELS: Record<QueryCategory, string> = {
  exact: '精确术语',
  synonym: '同义/口语改写',
  triage_prep: '症状分诊与准备',
};

/**
 * 60 条医疗导诊评测查询（覆盖全部 45 条知识库条目）。
 *
 * 分三类：
 *   - exact (20): 精确/近精确术语查询，BM25 与哈希向量基线应表现良好
 *   - synonym (24): 同义改写/口语表达，bigram 与哈希向量容易漏召回
 *   - triage_prep (16): 症状分诊与就诊准备类真实患者提问
 */
const EVAL_QUERIES: readonly EvalQuery[] = [
  // ---------- 1. 精确术语 (10) ----------
  {
    id: 'q01',
    category: 'exact',
    query: '空腹血糖 6.8 mmol/L 需要看什么科',
    expectedDocIds: ['kb-001'],
  },
  {
    id: 'q02',
    category: 'exact',
    query: '收缩压 148 舒张压 95 高血压就诊前要准备什么',
    expectedDocIds: ['kb-002'],
  },
  {
    id: 'q03',
    category: 'exact',
    query: '反复头晕伴耳鸣和视物旋转怎么准备就诊',
    expectedDocIds: ['kb-003'],
  },
  {
    id: 'q04',
    category: 'exact',
    query: '上腹部疼痛伴反酸烧心该怎么看病',
    expectedDocIds: ['kb-004'],
  },
  {
    id: 'q05',
    category: 'exact',
    query: '咳嗽超过两周还有黄痰应该挂呼吸内科吗',
    expectedDocIds: ['kb-008'],
  },
  {
    id: 'q06',
    category: 'exact',
    query: '感冒发烧能不能自己吃家里的抗生素',
    expectedDocIds: ['kb-011'],
  },
  {
    id: 'q07',
    category: 'exact',
    query: '成人发热 38.5 度什么时候要去医院',
    expectedDocIds: ['kb-012'],
  },
  {
    id: 'q08',
    category: 'exact',
    query: '体检发现转氨酶升高需要多久复查',
    expectedDocIds: ['kb-020'],
  },
  {
    id: 'q09',
    category: 'exact',
    query: '持续失眠早醒一个月挂神经内科还是心理科',
    expectedDocIds: ['kb-018'],
  },
  {
    id: 'q10',
    category: 'exact',
    query: '线上问诊能帮我开处方和调药剂量吗',
    expectedDocIds: ['kb-010'],
  },

  // ---------- 2. 同义改写 / 口语表达 (12) ----------
  {
    id: 'q11',
    category: 'synonym',
    query: '体检单上葡萄糖指标偏高要不要去内分泌科',
    expectedDocIds: ['kb-001'],
    note: '葡萄糖指标 ↔ 空腹血糖',
  },
  {
    id: 'q12',
    category: 'synonym',
    query: '家里老人高压 155 低压 98 自己减半降压片行不行',
    expectedDocIds: ['kb-002', 'kb-009'],
    note: '高压/低压/降压片 ↔ 收缩压/舒张压/降压药',
  },
  {
    id: 'q13',
    category: 'synonym',
    query: '拉肚子水样便怕脱水怎么补水',
    expectedDocIds: ['kb-013'],
    note: '拉肚子/补水 ↔ 腹泻/口服补液',
  },
  {
    id: 'q14',
    category: 'synonym',
    query: '小孩发高烧突然抽风惊厥怎么办',
    expectedDocIds: ['kb-015'],
    note: '小孩/抽风惊厥 ↔ 儿童发热/抽搐',
  },
  {
    id: 'q15',
    category: 'synonym',
    query: '以前打青霉素起红疹喘不上气，看病时怎么跟医生说',
    expectedDocIds: ['kb-007'],
    note: '打青霉素起红疹喘不上气 ↔ 过敏史表达',
  },
  {
    id: 'q16',
    category: 'synonym',
    query: '上个月在别的医院拍过CT和抽血，换家医院还要重新做吗',
    expectedDocIds: ['kb-006', 'kb-005'],
    note: '别的医院/重新做 ↔ 外院/重复检查时效',
  },
  {
    id: 'q17',
    category: 'synonym',
    query: '半夜老是睡不着觉、天没亮就醒、白天特别困',
    expectedDocIds: ['kb-018'],
    note: '睡不着觉/天没亮就醒 ↔ 失眠/入睡困难/早醒',
  },
  {
    id: 'q18',
    category: 'synonym',
    query: '老是觉得喘气发闷、心跳乱跳扑通扑通的挂什么科',
    expectedDocIds: ['kb-019'],
    note: '喘气发闷/心跳乱跳 ↔ 胸闷/心慌/心悸',
  },
  {
    id: 'q19',
    category: 'synonym',
    query: '最近总拉黑糊糊的柏油大便，吃饱后胃口那块疼',
    expectedDocIds: ['kb-004'],
    note: '黑糊糊大便/胃口那块疼 ↔ 黑便/上腹部疼痛',
  },
  {
    id: 'q20',
    category: 'synonym',
    query: '身上起了一片小红疙瘩痒得厉害，要不要先拍照片',
    expectedDocIds: ['kb-014'],
    note: '小红疙瘩 ↔ 皮疹/红斑',
  },
  {
    id: 'q21',
    category: 'synonym',
    query: '膝盖酸痛加上腰直不起来，腿还有点发麻看什么科',
    expectedDocIds: ['kb-017'],
    note: '膝盖酸痛/腰直不起来 ↔ 腰痛与关节痛',
  },
  {
    id: 'q22',
    category: 'synonym',
    query: '查体说肝功指标高了，复查前几天能不能喝酒健身',
    expectedDocIds: ['kb-020'],
    note: '查体/肝功指标/健身 ↔ 体检/转氨酶/剧烈运动',
  },

  // ---------- 3. 症状分诊与就诊准备 (8) ----------
  {
    id: 'q23',
    category: 'triage_prep',
    query: '第一次去外院看病需要提前带哪些证件和资料',
    expectedDocIds: ['kb-005'],
  },
  {
    id: 'q24',
    category: 'triage_prep',
    query: '高血压和二型糖尿病病情稳定后一般隔多久去复查一次',
    expectedDocIds: ['kb-009'],
  },
  {
    id: 'q25',
    category: 'triage_prep',
    query: '半边脑袋一跳一跳地疼还怕见光，应该挂哪科',
    expectedDocIds: ['kb-016'],
  },
  {
    id: 'q26',
    category: 'triage_prep',
    query: '两个月大的小宝宝发烧37.9度可以在家先观察吗',
    expectedDocIds: ['kb-015'],
  },
  {
    id: 'q27',
    category: 'triage_prep',
    query: '低头转头天旋地转，需要提前记录哪些发病情况',
    expectedDocIds: ['kb-003'],
  },
  {
    id: 'q28',
    category: 'triage_prep',
    query: '病毒性风寒感冒发烧需要吃消炎药吗',
    expectedDocIds: ['kb-011'],
  },
  {
    id: 'q29',
    category: 'triage_prep',
    query: '全身出红疹还发烧，挂皮肤科还是感染科',
    expectedDocIds: ['kb-014'],
  },
  {
    id: 'q30',
    category: 'triage_prep',
    query: '突发剧烈炸裂样头痛并且脖子发硬是不是急症',
    expectedDocIds: ['kb-016'],
  },

  // ---------- 4. 扩充评测集 q31–q60（覆盖 kb-021..kb-045） ----------
  // exact (+10)
  {
    id: 'q31',
    category: 'exact',
    query: '体检发现甲状腺结节 TI-RADS 分级低风险怎么随访',
    expectedDocIds: ['kb-021'],
  },
  {
    id: 'q32',
    category: 'exact',
    query: '做无痛胃肠镜前阿司匹林要不要停药',
    expectedDocIds: ['kb-023'],
  },
  {
    id: 'q33',
    category: 'exact',
    query: '碳13呼气试验查出幽门螺杆菌阳性挂什么科',
    expectedDocIds: ['kb-025'],
  },
  {
    id: 'q34',
    category: 'exact',
    query: '体检心电图提示窦性心律不齐和偶发早搏怎么挂号',
    expectedDocIds: ['kb-027'],
  },
  {
    id: 'q35',
    category: 'exact',
    query: '颈动脉超声发现颈动脉斑块和内中膜增厚看什么科',
    expectedDocIds: ['kb-028'],
  },
  {
    id: 'q36',
    category: 'exact',
    query: '全麻手术前早晨降压药能不能喝水送服',
    expectedDocIds: ['kb-031'],
  },
  {
    id: 'q37',
    category: 'exact',
    query: '体检肿瘤标志物 CEA 轻度升高要复查吗',
    expectedDocIds: ['kb-034'],
  },
  {
    id: 'q38',
    category: 'exact',
    query: '过敏性鼻炎老打喷嚏流清涕能一直用滴鼻液吗',
    expectedDocIds: ['kb-039'],
  },
  {
    id: 'q39',
    category: 'exact',
    query: '备孕期慢性病日常药物和叶酸怎么去妇科咨询',
    expectedDocIds: ['kb-041'],
  },
  {
    id: 'q40',
    category: 'exact',
    query: '儿童急性腹泻怎么喂口服补液盐',
    expectedDocIds: ['kb-044'],
  },

  // synonym (+12)
  {
    id: 'q41',
    category: 'synonym',
    query: '体检说坏胆固醇偏高要不要吃他汀，抽血要空腹几小时',
    expectedDocIds: ['kb-024'],
    note: '坏胆固醇 ↔ 低密度脂蛋白 LDL-C',
  },
  {
    id: 'q42',
    category: 'synonym',
    query: '大脚趾头关节突然又红又肿又痛，化验说嘌呤代谢高是痛风吗',
    expectedDocIds: ['kb-022'],
    note: '大脚趾红肿/嘌呤高 ↔ 足拇趾红肿热痛/血尿酸',
  },
  {
    id: 'q43',
    category: 'synonym',
    query: '照肺部螺旋 CT 说有个磨玻璃小阴影要紧吗，多久复查',
    expectedDocIds: ['kb-026'],
    note: '磨玻璃小阴影 ↔ 胸部CT肺结节',
  },
  {
    id: 'q44',
    category: 'synonym',
    query: '做 B 超说肝上油多有点轻度脂肪浸润，要不要买护肝片',
    expectedDocIds: ['kb-029'],
    note: '肝上油多/护肝片 ↔ 脂肪肝/保肝药',
  },
  {
    id: 'q45',
    category: 'synonym',
    query: '胆囊里长了个小石头和一个小肉疙瘩平时不疼怎么复查',
    expectedDocIds: ['kb-030'],
    note: '胆囊小石头/肉疙瘩 ↔ 胆囊结石/胆囊息肉',
  },
  {
    id: 'q46',
    category: 'synonym',
    query: '老是想小便还刺痛烧灼感，尿检说有潜血看什么科',
    expectedDocIds: ['kb-032'],
    note: '小便刺痛/潜血 ↔ 尿频尿痛/尿常规隐血',
  },
  {
    id: 'q47',
    category: 'synonym',
    query: '血常规说血色素低还有缺铁，是不是自己买点补铁剂吃',
    expectedDocIds: ['kb-033'],
    note: '血色素低/补铁剂 ↔ 血红蛋白/铁蛋白偏低',
  },
  {
    id: 'q48',
    category: 'synonym',
    query: '一只耳朵突然嗡嗡响听不清声音已经一天了怎么办',
    expectedDocIds: ['kb-035'],
    note: '耳朵嗡嗡响/听不清 ↔ 耳鸣/单侧听力下降',
  },
  {
    id: 'q49',
    category: 'synonym',
    query: '眼睛前面总有小黑虫蚊子一样飘来飘去还干涩挂什么科',
    expectedDocIds: ['kb-036'],
    note: '小黑虫飘来飘去 ↔ 飞蚊症/眼前黑影',
  },
  {
    id: 'q50',
    category: 'synonym',
    query: '腰部一侧火烧一样刺痛还长了一串小水泡挂什么科',
    expectedDocIds: ['kb-037'],
    note: '单侧火烧刺痛水泡 ↔ 带状疱疹/成簇水疱',
  },
  {
    id: 'q51',
    category: 'synonym',
    query: '身上经常起一团团风疙瘩很痒，去医院前风团消了怎么办',
    expectedDocIds: ['kb-038'],
    note: '起风疙瘩 ↔ 荨麻疹风团',
  },
  {
    id: 'q52',
    category: 'synonym',
    query: '绝经后老是腰背酸痛变矮了，是不是吃点钙片就行',
    expectedDocIds: ['kb-040'],
    note: '腰背酸痛变矮 ↔ 骨密度/骨质疏松',
  },

  // triage_prep (+8)
  {
    id: 'q53',
    category: 'triage_prep',
    query: '打完疫苗第二天低烧 37.8 度胳膊红肿能热敷吗',
    expectedDocIds: ['kb-042'],
  },
  {
    id: 'q54',
    category: 'triage_prep',
    query: '大姨妈推迟十几天没来还比以前痛经厉害挂妇科要准备什么',
    expectedDocIds: ['kb-043'],
  },
  {
    id: 'q55',
    category: 'triage_prep',
    query: '家里老人滑倒在地上喊胯骨疼还吃着阿司匹林能直接扶起来吗',
    expectedDocIds: ['kb-045'],
  },
  {
    id: 'q56',
    category: 'triage_prep',
    query: '准备吹气查幽门螺杆菌前几天吃过胃药会影响结果吗',
    expectedDocIds: ['kb-025'],
  },
  {
    id: 'q57',
    category: 'triage_prep',
    query: '散瞳查完眼底飞蚊症当天自己能开车回家吗',
    expectedDocIds: ['kb-036'],
  },
  {
    id: 'q58',
    category: 'triage_prep',
    query: '体检发现甲状腺小包块还声音嘶哑要尽快看哪个科',
    expectedDocIds: ['kb-021'],
  },
  {
    id: 'q59',
    category: 'triage_prep',
    query: '宝宝拉稀半天没尿哭起来也没眼泪是不是脱水急症',
    expectedDocIds: ['kb-044'],
  },
  {
    id: 'q60',
    category: 'triage_prep',
    query: '皮肤起风团同时觉得嗓子发紧喘不过气要去急诊吗',
    expectedDocIds: ['kb-038'],
  },
];

/** 用于报告底部案例对比的 8 条典型同义改写查询 */
const CASE_STUDY_IDS = ['q11', 'q14', 'q15', 'q17', 'q18', 'q41', 'q49', 'q50'] as const;

/** 与 verify-llm.ts 保持一致的极简 .env 加载器 */
function loadEnvFile(file: string): boolean {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch {
    return false;
  }
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    const value = t.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--cache' && argv[i + 1]) {
      opts.cachePath = argv[++i];
    } else if (arg === '--save-cache' && argv[i + 1]) {
      opts.saveCachePath = argv[++i];
    } else if (arg === '--k' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) opts.rrfK = n;
    } else if (arg === '--hash-threshold' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) opts.hashThreshold = n;
    } else if (arg === '--api-threshold' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) opts.apiThreshold = n;
    }
  }
  return opts;
}

function printHelp(): void {
  console.log(`用法：pnpm rag:ab [-- 选项]

选项：
  --cache <path>            从预计算 JSON 缓存加载真嵌入向量（离线复现完整对比）
  --save-cache <path>       将本次远端真嵌入向量保存到 JSON 文件供后续离线复现
  --k <number>              RRF 平滑常数 k（默认 60）
  --hash-threshold <number> 哈希向量最低相似度门槛（默认使用 search.ts 导出值）
  --api-threshold <number>  真嵌入最低相似度门槛（默认使用 search.ts 导出值）
  -h, --help                显示本帮助信息
`);
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function fmtNum(v: number, digits = 3): string {
  return v.toFixed(digits);
}

function evaluateStrategy(
  name: string,
  queries: readonly EvalQuery[],
  runQuery: (q: EvalQuery) => RankedHit[],
): StrategyMetrics {
  let hits1 = 0;
  let hits3 = 0;
  let mrrSum = 0;
  let totalMs = 0;

  const byCategory: StrategyMetrics['byCategory'] = {
    exact: { count: 0, recallAt1: 0, recallAt3: 0, mrrAt3: 0 },
    synonym: { count: 0, recallAt1: 0, recallAt3: 0, mrrAt3: 0 },
    triage_prep: { count: 0, recallAt1: 0, recallAt3: 0, mrrAt3: 0 },
  };
  const results = new Map<string, RankedHit[]>();

  for (const q of queries) {
    const t0 = performance.now();
    const hits = runQuery(q);
    totalMs += performance.now() - t0;

    const top3 = hits.slice(0, 3);
    results.set(q.id, top3);

    const expected = new Set(q.expectedDocIds);
    const r1 = top3[0] && expected.has(top3[0].docId) ? 1 : 0;
    const firstIdx = top3.findIndex((h) => expected.has(h.docId));
    const r3 = firstIdx !== -1 ? 1 : 0;
    const mrr = firstIdx !== -1 ? 1 / (firstIdx + 1) : 0;

    hits1 += r1;
    hits3 += r3;
    mrrSum += mrr;

    const bucket = byCategory[q.category];
    bucket.count += 1;
    bucket.recallAt1 += r1;
    bucket.recallAt3 += r3;
    bucket.mrrAt3 += mrr;
  }

  const n = queries.length || 1;
  for (const cat of Object.keys(byCategory) as QueryCategory[]) {
    const b = byCategory[cat];
    if (b.count > 0) {
      b.recallAt1 /= b.count;
      b.recallAt3 /= b.count;
      b.mrrAt3 /= b.count;
    }
  }

  return {
    name,
    recallAt1: hits1 / n,
    recallAt3: hits3 / n,
    mrrAt3: mrrSum / n,
    avgLatencyMs: totalMs / n,
    byCategory,
    results,
  };
}

function makeSkippedMetrics(name: string, reason: string): StrategyMetrics {
  return {
    name,
    skippedReason: reason,
    recallAt1: 0,
    recallAt3: 0,
    mrrAt3: 0,
    avgLatencyMs: 0,
    byCategory: {
      exact: { count: 0, recallAt1: 0, recallAt3: 0, mrrAt3: 0 },
      synonym: { count: 0, recallAt1: 0, recallAt3: 0, mrrAt3: 0 },
      triage_prep: { count: 0, recallAt1: 0, recallAt3: 0, mrrAt3: 0 },
    },
    results: new Map(),
  };
}

function rankByVector(
  queryVec: number[],
  docVecs: Array<{ docId: string; vector: number[] }>,
  cosineFn: (a: number[], b: number[]) => number,
  minSimilarity: number,
  limit = 8,
): RankedHit[] {
  const scored: RankedHit[] = [];
  for (const d of docVecs) {
    if (d.vector.length !== queryVec.length) continue;
    const sim = cosineFn(queryVec, d.vector);
    if (sim >= minSimilarity) {
      scored.push({ docId: d.docId, score: sim });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

function formatTop3(hits: RankedHit[] | undefined, expected: readonly string[]): string {
  if (!hits || hits.length === 0) return '— (无命中)';
  const exp = new Set(expected);
  return hits
    .slice(0, 3)
    .map((h) => `${exp.has(h.docId) ? '✔' : '✘'}${h.docId}`)
    .join(', ');
}

async function main(): Promise<number> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return 0;
  }

  // 必须在动态 import server/rag/* 之前加载 .env
  const envPath = resolve(process.cwd(), '.env');
  loadEnvFile(envPath);

  const { KB_DOCS } = await import('../server/rag/kb.js');
  const {
    search,
    searchWithSynonyms,
    rerankHits,
    formatDocForEmbedding,
    VECTOR_MIN_SIMILARITY_HASH,
    VECTOR_MIN_SIMILARITY_API,
  } = await import('../server/rag/search.js');
  const {
    EMBED_DIM,
    embed,
    cosine,
    embedBatchWithFallback,
    isRemoteEmbedConfigured,
    describeEmbedConfig,
  } = await import('../server/rag/embed.js');
  const { fuseRrf, RRF_K } = await import('../server/rag/rrf.js');

  // 校验所有 expectedDocIds 均存在于 KB_DOCS
  const validDocIds = new Set(KB_DOCS.map((d) => d.docId));
  const docById = new Map(KB_DOCS.map((d) => [d.docId, d]));
  const docTitleById = new Map(KB_DOCS.map((d) => [d.docId, d.title]));
  for (const q of EVAL_QUERIES) {
    for (const id of q.expectedDocIds) {
      if (!validDocIds.has(id)) {
        throw new Error(`评测集 ${q.id} 引用了不存在的知识库文档 ID：${id}`);
      }
    }
  }

  const buildRrfCandidates = (bm25Hits: SearchHit[], vecHits: RankedHit[]): SearchHit[] => {
    if (vecHits.length === 0) return bm25Hits;
    const fused = fuseRrf(
      {
        bm25: bm25Hits.map((h) => ({ docId: h.doc.docId, score: h.score })),
        vector: vecHits,
      },
      rrfK,
    );
    const byId = new Map<string, SearchHit>();
    for (const h of bm25Hits) byId.set(h.doc.docId, h);
    for (const v of vecHits) {
      if (!byId.has(v.docId)) {
        const doc = docById.get(v.docId);
        if (doc) {
          byId.set(v.docId, {
            doc,
            score: Number(Math.max(0, v.score).toFixed(2)),
            matchedTerms: [],
          });
        }
      }
    }
    return fused.map((f) => byId.get(f.docId)).filter((h): h is SearchHit => Boolean(h));
  };

  const rrfK = opts.rrfK ?? RRF_K;
  const hashThreshold = opts.hashThreshold ?? VECTOR_MIN_SIMILARITY_HASH;
  const apiThreshold = opts.apiThreshold ?? VECTOR_MIN_SIMILARITY_API;

  // 预计算文档与查询的哈希向量（不把索引建库耗时算进单次查询延迟）
  const hashDocVecs = KB_DOCS.map((d) => ({
    docId: d.docId,
    vector: embed(formatDocForEmbedding(d)),
  }));

  // 1. BM25 单路
  const bm25Metrics = evaluateStrategy('BM25 单路', EVAL_QUERIES, (q) =>
    search(q.query, 8).map((h) => ({ docId: h.doc.docId, score: h.score })),
  );

  // 2. 哈希向量单路
  const hashMetrics = evaluateStrategy('哈希向量单路', EVAL_QUERIES, (q) => {
    const qVec = embed(q.query);
    return rankByVector(qVec, hashDocVecs, cosine, hashThreshold, 8);
  });

  // 3. BM25 + 哈希向量 (RRF)
  const bm25HashRrfMetrics = evaluateStrategy(
    `BM25 + 哈希向量 (RRF k=${rrfK})`,
    EVAL_QUERIES,
    (q) => {
      const bm25Hits = search(q.query, 8).map((h) => ({ docId: h.doc.docId, score: h.score }));
      const qVec = embed(q.query);
      const vecHits = rankByVector(qVec, hashDocVecs, cosine, hashThreshold, 8);
      if (vecHits.length === 0) return bm25Hits;
      return fuseRrf({ bm25: bm25Hits, vector: vecHits }, rrfK).map((f) => ({
        docId: f.docId,
        score: f.rrfScore,
      }));
    },
  );

  // 3b. BM25(同义扩展) + 哈希 RRF + Stage-2 重排
  const bm25HashRerankMetrics = evaluateStrategy(
    'BM25(同义扩展) + 哈希 RRF + Stage-2 重排',
    EVAL_QUERIES,
    (q) => {
      const bm25Hits = searchWithSynonyms(q.query, 10);
      const qVec = embed(q.query);
      const vecHits = rankByVector(qVec, hashDocVecs, cosine, hashThreshold, 10);
      const candidates = buildRrfCandidates(bm25Hits, vecHits);
      return rerankHits(q.query, candidates, 8).map((h) => ({
        docId: h.doc.docId,
        score: h.score,
      }));
    },
  );

  // 4 & 5. 真嵌入单路 + BM25 + 真嵌入 (RRF)
  let realEmbedSourceDesc = '未启用（未配置 EMBEDDING_API_KEY 且未传 --cache）';
  let realSkipReason: string | null = null;
  let realDocVecs: Array<{ docId: string; vector: number[] }> | null = null;
  let realQueryVecById: Map<string, number[]> | null = null;
  let remoteApiAvgEmbedMs = 0;

  if (opts.cachePath) {
    const absCache = resolve(process.cwd(), opts.cachePath);
    const parsed = JSON.parse(readFileSync(absCache, 'utf-8')) as EmbeddingCacheFile;
    if (!parsed.docs || !parsed.queries) {
      throw new Error(`缓存文件格式无效：${absCache}`);
    }
    realDocVecs = KB_DOCS.map((d) => {
      const vec = parsed.docs[d.docId];
      if (!vec || !Array.isArray(vec)) {
        throw new Error(`缓存文件缺少文档向量：${d.docId}`);
      }
      return { docId: d.docId, vector: vec };
    });
    realQueryVecById = new Map();
    for (const q of EVAL_QUERIES) {
      const vec = parsed.queries[q.id];
      if (!vec || !Array.isArray(vec)) {
        throw new Error(`缓存文件缺少查询向量：${q.id}`);
      }
      realQueryVecById.set(q.id, vec);
    }
    realEmbedSourceDesc = `预计算缓存 (${opts.cachePath}, model=${parsed.model}, dim=${parsed.dim})`;
  } else if (isRemoteEmbedConfigured()) {
    const cfg = describeEmbedConfig();
    const tDoc0 = performance.now();
    const docBatch = await embedBatchWithFallback(KB_DOCS.map((d) => formatDocForEmbedding(d)));
    const tQuery0 = performance.now();
    const queryBatch = await embedBatchWithFallback(EVAL_QUERIES.map((q) => q.query));
    const queryBatchMs = performance.now() - tQuery0;
    remoteApiAvgEmbedMs = queryBatchMs / EVAL_QUERIES.length;

    if (docBatch.source === 'api' && queryBatch.source === 'api') {
      realDocVecs = KB_DOCS.map((d, i) => ({
        docId: d.docId,
        vector: docBatch.vectors[i]!,
      }));
      realQueryVecById = new Map();
      EVAL_QUERIES.forEach((q, i) => {
        realQueryVecById!.set(q.id, queryBatch.vectors[i]!);
      });
      const modelLabel = cfg?.model ?? 'unknown';
      const docMs = (tQuery0 - tDoc0).toFixed(0);
      realEmbedSourceDesc = `云端 API (${cfg?.provider ?? 'custom'} / ${modelLabel} @ ${cfg?.baseURL ?? ''}, dim=${docBatch.dim}, 建库批量耗时 ${docMs}ms)`;

      if (opts.saveCachePath) {
        const outPath = resolve(process.cwd(), opts.saveCachePath);
        const cachePayload: EmbeddingCacheFile = {
          version: 1,
          generatedAt: new Date().toISOString(),
          model: modelLabel,
          dim: docBatch.dim,
          docs: Object.fromEntries(realDocVecs.map((d) => [d.docId, d.vector])),
          queries: Object.fromEntries(realQueryVecById.entries()),
        };
        writeFileSync(outPath, JSON.stringify(cachePayload, null, 2), 'utf-8');
        realEmbedSourceDesc += ` · 已保存缓存至 ${opts.saveCachePath}`;
      }
    } else {
      realSkipReason = '远端 Embedding API 调用失败，已自动降级回哈希';
      realEmbedSourceDesc = `降级（${cfg?.model ?? 'remote'} 请求失败或超时）`;
    }
  } else {
    realSkipReason = '未配置 EMBEDDING_API_KEY（且未提供 --cache）';
  }

  let realSingleMetrics: StrategyMetrics;
  let bm25RealRrfMetrics: StrategyMetrics;
  let bm25RealRerankMetrics: StrategyMetrics;

  if (realDocVecs && realQueryVecById) {
    const docVecsRef = realDocVecs;
    const queryVecsRef = realQueryVecById;

    realSingleMetrics = evaluateStrategy('真嵌入单路', EVAL_QUERIES, (q) => {
      const qVec = queryVecsRef.get(q.id)!;
      return rankByVector(qVec, docVecsRef, cosine, apiThreshold, 8);
    });
    if (remoteApiAvgEmbedMs > 0) {
      realSingleMetrics.avgLatencyMs += remoteApiAvgEmbedMs;
    }

    bm25RealRrfMetrics = evaluateStrategy(
      `BM25 + 真嵌入 (RRF k=${rrfK})`,
      EVAL_QUERIES,
      (q) => {
        const bm25Hits = search(q.query, 8).map((h) => ({ docId: h.doc.docId, score: h.score }));
        const qVec = queryVecsRef.get(q.id)!;
        const vecHits = rankByVector(qVec, docVecsRef, cosine, apiThreshold, 8);
        if (vecHits.length === 0) return bm25Hits;
        return fuseRrf({ bm25: bm25Hits, vector: vecHits }, rrfK).map((f) => ({
          docId: f.docId,
          score: f.rrfScore,
        }));
      },
    );
    if (remoteApiAvgEmbedMs > 0) {
      bm25RealRrfMetrics.avgLatencyMs += remoteApiAvgEmbedMs;
    }

    bm25RealRerankMetrics = evaluateStrategy(
      'BM25(同义扩展) + 真嵌入 RRF + Stage-2 重排',
      EVAL_QUERIES,
      (q) => {
        const bm25Hits = searchWithSynonyms(q.query, 10);
        const qVec = queryVecsRef.get(q.id)!;
        const vecHits = rankByVector(qVec, docVecsRef, cosine, apiThreshold, 10);
        const candidates = buildRrfCandidates(bm25Hits, vecHits);
        return rerankHits(q.query, candidates, 8).map((h) => ({
          docId: h.doc.docId,
          score: h.score,
        }));
      },
    );
    if (remoteApiAvgEmbedMs > 0) {
      bm25RealRerankMetrics.avgLatencyMs += remoteApiAvgEmbedMs;
    }
  } else {
    const reason = realSkipReason ?? '未启用真嵌入';
    realSingleMetrics = makeSkippedMetrics('真嵌入单路', reason);
    bm25RealRrfMetrics = makeSkippedMetrics(`BM25 + 真嵌入 (RRF k=${rrfK})`, reason);
    bm25RealRerankMetrics = makeSkippedMetrics('BM25(同义扩展) + 真嵌入 RRF + Stage-2 重排', reason);
  }

  const allStrategies: StrategyMetrics[] = [
    bm25Metrics,
    hashMetrics,
    bm25HashRrfMetrics,
    bm25HashRerankMetrics,
    realSingleMetrics,
    bm25RealRrfMetrics,
    bm25RealRerankMetrics,
  ];

  // ---------- 输出 Markdown 评测报告 ----------
  const coveredDocIds = new Set(EVAL_QUERIES.flatMap((q) => q.expectedDocIds));
  const coveragePct = ((coveredDocIds.size / (KB_DOCS.length || 1)) * 100).toFixed(1);
  const catCounts = bm25Metrics.byCategory;

  console.log('# 智诊通 · RAG 检索策略 A/B 评测报告\n');
  console.log(`- 知识库规模：${KB_DOCS.length} 条（覆盖 ${coveredDocIds.size}/${KB_DOCS.length} = ${coveragePct}%）`);
  console.log(
    `- 评测查询集：${EVAL_QUERIES.length} 条（${CATEGORY_LABELS.exact} ${catCounts.exact.count} / ${CATEGORY_LABELS.synonym} ${catCounts.synonym.count} / ${CATEGORY_LABELS.triage_prep} ${catCounts.triage_prep.count}）`,
  );
  console.log(
    `- 检索参数：RRF k=${rrfK}，哈希向量维度=${EMBED_DIM}，哈希相似度门槛=${hashThreshold}，真嵌入相似度门槛=${apiThreshold}`,
  );
  console.log(`- 真嵌入来源：${realEmbedSourceDesc}\n`);

  console.log('## 1. 总体指标对比\n');
  console.log('| 检索策略 | Recall@1 | Recall@3 | MRR@3 | 平均延迟 (ms) |');
  console.log('| --- | ---: | ---: | ---: | ---: |');
  for (const s of allStrategies) {
    if (s.skippedReason) {
      console.log(`| ${s.name} | 跳过 | 跳过 | 跳过 | — (${s.skippedReason}) |`);
    } else {
      console.log(
        `| ${s.name} | ${fmtPct(s.recallAt1)} | ${fmtPct(s.recallAt3)} | ${fmtNum(s.mrrAt3)} | ${fmtNum(s.avgLatencyMs, 2)} |`,
      );
    }
  }

  console.log('\n## 2. 分查询类型 Recall@3 对比\n');
  console.log(
    `| 检索策略 | ${CATEGORY_LABELS.exact} (${catCounts.exact.count}) | ${CATEGORY_LABELS.synonym} (${catCounts.synonym.count}) | ${CATEGORY_LABELS.triage_prep} (${catCounts.triage_prep.count}) |`,
  );
  console.log('| --- | ---: | ---: | ---: |');
  for (const s of allStrategies) {
    if (s.skippedReason) {
      console.log(`| ${s.name} | 跳过 | 跳过 | 跳过 |`);
    } else {
      console.log(
        `| ${s.name} | ${fmtPct(s.byCategory.exact.recallAt3)} | ${fmtPct(s.byCategory.synonym.recallAt3)} | ${fmtPct(s.byCategory.triage_prep.recallAt3)} |`,
      );
    }
  }

  console.log('\n## 3. 典型同义改写案例对比（Top-3 命中情况）\n');
  const hasReal = !realSingleMetrics.skippedReason;
  if (hasReal) {
    console.log(
      '| 查询 | 期望文档 | BM25 单路 | 哈希向量单路 | BM25+哈希 RRF | BM25+哈希+重排 | 真嵌入单路 | BM25+真嵌入 RRF | BM25+真嵌入+重排 |',
    );
    console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  } else {
    console.log('| 查询 | 期望文档 | BM25 单路 | 哈希向量单路 | BM25+哈希 RRF | BM25+哈希+重排 |');
    console.log('| --- | --- | --- | --- | --- | --- |');
  }

  for (const id of CASE_STUDY_IDS) {
    const q = EVAL_QUERIES.find((item) => item.id === id);
    if (!q) continue;
    const expLabel = q.expectedDocIds
      .map((d) => `${d}(${(docTitleById.get(d) ?? '').slice(0, 8)})`)
      .join('/');
    const queryLabel = `${q.query}${q.note ? ` *(${q.note})*` : ''}`;
    const cBm25 = formatTop3(bm25Metrics.results.get(q.id), q.expectedDocIds);
    const cHash = formatTop3(hashMetrics.results.get(q.id), q.expectedDocIds);
    const cBm25Hash = formatTop3(bm25HashRrfMetrics.results.get(q.id), q.expectedDocIds);
    const cBm25HashRerank = formatTop3(bm25HashRerankMetrics.results.get(q.id), q.expectedDocIds);

    if (hasReal) {
      const cReal = formatTop3(realSingleMetrics.results.get(q.id), q.expectedDocIds);
      const cBm25Real = formatTop3(bm25RealRrfMetrics.results.get(q.id), q.expectedDocIds);
      const cBm25RealRerank = formatTop3(bm25RealRerankMetrics.results.get(q.id), q.expectedDocIds);
      console.log(
        `| ${queryLabel} | ${expLabel} | ${cBm25} | ${cHash} | ${cBm25Hash} | ${cBm25HashRerank} | ${cReal} | ${cBm25Real} | ${cBm25RealRerank} |`,
      );
    } else {
      console.log(
        `| ${queryLabel} | ${expLabel} | ${cBm25} | ${cHash} | ${cBm25Hash} | ${cBm25HashRerank} |`,
      );
    }
  }

  if (!hasReal) {
    console.log('\n## 4. 如何启用真嵌入对比\n');
    console.log(
      '当前未检测到真嵌入向量（已跳过「真嵌入单路」与「BM25 + 真嵌入」）。可通过以下任一方式开启：',
    );
    console.log(
      '1. 在 `frontend/.env` 中配置 `EMBEDDING_API_KEY`（以及可选 `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL`），运行：`pnpm rag:ab`',
    );
    console.log(
      '2. 预计算并落盘向量缓存（供答辩现场断网复现）：`pnpm rag:ab -- --save-cache rag-embed-cache.json`',
    );
    console.log(
      '3. 使用已有缓存离线跑完整 5 路对照表：`pnpm rag:ab -- --cache rag-embed-cache.json`\n',
    );
  } else {
    console.log('');
  }

  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(`[rag:ab] 运行失败：${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  },
);
