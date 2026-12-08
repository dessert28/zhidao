/* ------------------------------------------------------------------
 * 只读内置循证知识库检索端点：GET /api/kb
 *
 * 给管理端「导诊知识库」页面提供只读浏览与检索能力：
 *   · 底层数据源即 /api/chat RAG 实际使用的内置 45 条循证条目（KB_DOCS）
 *   · 支持可选查询词 q（走 BM25 排序，并补充 docId/英文子串兜底）与科室过滤 department
 *   · 不修改、不编造任何医院上传数据（医院动态上传仍由后端 501 契约承接）
 * ------------------------------------------------------------------ */

import { Hono } from 'hono';
import { KB_DOCS, type KbDoc } from '../rag/kb.js';
import { search } from '../rag/search.js';

export const kbRoutes = new Hono();

const ALL_DEPARTMENTS: string[] = Array.from(
  new Set(KB_DOCS.flatMap((doc) => doc.departments)),
).sort((a, b) => a.localeCompare(b, 'zh-CN'));

function matchesSubstring(doc: KbDoc, needleLower: string): boolean {
  return (
    doc.docId.toLowerCase().includes(needleLower) ||
    doc.title.toLowerCase().includes(needleLower) ||
    doc.content.toLowerCase().includes(needleLower) ||
    doc.tags.some((tag) => tag.toLowerCase().includes(needleLower))
  );
}

kbRoutes.get('/', (c) => {
  const q = (c.req.query('q') ?? '').trim();
  const department = (c.req.query('department') ?? '').trim();

  let docs: KbDoc[];

  if (q) {
    const lowerQ = q.toLowerCase();
    const bm25Docs = search(q, KB_DOCS.length).map((hit) => hit.doc);
    const seen = new Set(bm25Docs.map((d) => d.docId));
    const fallbackDocs = KB_DOCS.filter(
      (d) => !seen.has(d.docId) && matchesSubstring(d, lowerQ),
    );
    // 若用户直接搜完整 docId（如 kb-002），将其放在最前
    const exactIdMatches = fallbackDocs.filter((d) => d.docId.toLowerCase() === lowerQ);
    const otherFallback = fallbackDocs.filter((d) => d.docId.toLowerCase() !== lowerQ);
    docs = [...exactIdMatches, ...bm25Docs, ...otherFallback];
  } else {
    docs = KB_DOCS;
  }

  if (department) {
    docs = docs.filter((doc) => doc.departments.includes(department));
  }

  return c.json({
    total: KB_DOCS.length,
    count: docs.length,
    departments: ALL_DEPARTMENTS,
    docs,
  });
});
