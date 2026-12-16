/* ------------------------------------------------------------------
 * 医患随访反馈摘要路由
 *
 * 输入是患者自填的结构化反馈（已由后端按用户/医生权限过滤），
 * 这里只做整理，不落库、不返回任何身份信息。
 * ------------------------------------------------------------------ */

import { Hono } from 'hono';
import { ChatLimiter, clientIp } from '../limit.js';
import {
  summarizeFollowUpFeedbacks,
  type FollowUpFeedbackInput,
} from '../agents/followup-summary.js';

export const careRoutes = new Hono();

const limiter = new ChatLimiter({
  perIpPerMinute: 10,
  dailyQuota: 300,
  maxConcurrent: 2,
});

careRoutes.post('/followup-summary', async (c) => {
  const ip = clientIp(c.req.raw.headers, 'unknown');
  const verdict = limiter.enter(ip);
  if (!verdict.ok) {
    return c.json(
      { ok: false, reason: 'rate_limited', message: verdict.message },
      429,
      { 'Retry-After': String(verdict.retryAfterSec) },
    );
  }
  try {
    let body: { feedbacks?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, message: '请求格式不对' }, 400);
    }
    const list = Array.isArray(body.feedbacks)
      ? body.feedbacks
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          .slice(0, 20)
          .map(
            (x): FollowUpFeedbackInput => ({
              symptomChange: typeof x.symptomChange === 'string' ? x.symptomChange : undefined,
              symptomNote: typeof x.symptomNote === 'string' ? x.symptomNote : null,
              medicationAdherence:
                typeof x.medicationAdherence === 'string' ? x.medicationAdherence : null,
              medicationNote: typeof x.medicationNote === 'string' ? x.medicationNote : null,
              rechecked: Boolean(x.rechecked),
              recheckedDate: typeof x.recheckedDate === 'string' ? x.recheckedDate : null,
              metricSnapshot: typeof x.metricSnapshot === 'string' ? x.metricSnapshot : null,
              note: typeof x.note === 'string' ? x.note : null,
              createdAt: typeof x.createdAt === 'string' ? x.createdAt : null,
            }),
          )
      : [];
    const result = await summarizeFollowUpFeedbacks(list);
    return c.json({ ok: true, ...result });
  } finally {
    limiter.leave();
  }
});
