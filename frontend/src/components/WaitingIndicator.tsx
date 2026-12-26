/* ------------------------------------------------------------------
 * 等待提示 —— 让"慢"变得可以理解，并让五智能体编排可见
 *
 * ============ 为什么需要它 ============
 *
 * 实测单次 LLM 往返 5–8.5 秒，而一轮对话要串行跑
 * Supervisor → Triage → Reviewer 三个 Agent，正常情况就要 15–25 秒，
 * 模型慢的时候 40 秒以上。
 *
 * 原来只有一个静止小圆点和一行灰字。升级为三阶段脉动流水线：
 *   1. 意图规划   2. 分诊 / 检索   3. 安全自审
 * 根据真实收到的 SSE 事件推进节点与流光轨道 —— 不编造虚假百分比。
 * ------------------------------------------------------------------ */

import { useEffect, useState } from 'react';
import type { StreamEvent } from '../hooks/useEventStream';
import { CheckIcon } from './ui/icons';

/** 根据已经收到的事件，推断当前走到哪一步 */
function stageOf(events: readonly StreamEvent[]): string {
  for (const e of events) {
    if (e.type === 'token' || e.type === 'department_card' || e.type === 'clarify') {
      return '正在整理结果…';
    }
    if (e.type === 'review_trace') return '正在自检…';
    if (e.type === 'booking_preview_card' || e.type === 'timeline_card') {
      return '正在查号源…';
    }
  }
  // 收到过 plan 说明调度已完，正在跑子 Agent
  if (events.some((e) => e.type === 'plan')) return '正在分析你的情况…';
  // 还没有任何事件：多半卡在调度这一步（模型慢的时候常见）
  return '正在理解你的问题…';
}

/**
 * 推导三阶段流水线当前高亮索引（0: 意图规划, 1: 分诊 / 检索, 2: 安全自审）
 */
function activeStepOf(events: readonly StreamEvent[]): 0 | 1 | 2 {
  if (
    events.some(
      (e) =>
        e.type === 'review_trace' ||
        e.type === 'token' ||
        e.type === 'department_card' ||
        e.type === 'clarify',
    )
  ) {
    return 2;
  }
  if (
    events.some(
      (e) =>
        e.type === 'plan' ||
        e.type === 'tool_call' ||
        e.type === 'tool_result' ||
        e.type === 'booking_preview_card' ||
        e.type === 'timeline_card',
    )
  ) {
    return 1;
  }
  return 0;
}

const PIPELINE_STEPS = ['意图规划', '分诊 / 检索', '安全自审'] as const;

/**
 * 等待超过这个秒数就补一句解释。
 *
 * <p>10 秒是个经验值：低于它的等待，用户通常不会怀疑；
 * 超过之后开始觉得"是不是没反应"。这时给一句"模型响应较慢"
 * 比让他自己猜要好 —— 猜的结果往往是去刷新。
 */
const EXPLAIN_AFTER_SEC = 10;

export function WaitingIndicator({ events }: { events: readonly StreamEvent[] }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const stage = stageOf(events);
  const activeStep = activeStepOf(events);

  return (
    <div
      role="status"
      aria-live="polite"
      className="animate-fade-up space-y-2.5 rounded-2xl border border-brand-200/70 bg-gradient-to-r from-brand-50/70 via-surface to-surface px-3.5 py-3 shadow-card"
    >
      {/* 顶行：双环雷达脉动 + 阶段文案 + 等宽计时 */}
      <div className="flex items-center gap-2 text-xs">
        <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-60 motion-reduce:hidden" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-brand-500" />
        </span>
        <span className="font-medium text-brand-800">{stage}</span>
        {elapsed > 0 ? (
          <span className="ml-auto shrink-0 tabular-nums text-gray-400">（{elapsed} 秒）</span>
        ) : null}
      </div>

      {/* 中部：三阶段多智能体流水线 */}
      <ol className="flex items-center gap-1.5" aria-label="AI 协同处理阶段">
        {PIPELINE_STEPS.map((label, idx) => {
          const done = idx < activeStep;
          const active = idx === activeStep;
          return (
            <li key={label} className="flex min-w-0 flex-1 items-center gap-1.5 last:flex-none">
              <div
                aria-current={active ? 'step' : undefined}
                data-state={done ? 'done' : active ? 'active' : 'pending'}
                className="flex shrink-0 items-center gap-1.5"
              >
                <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                  {active ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-0 animate-ping rounded-full bg-brand-400/45 motion-reduce:hidden"
                    />
                  ) : null}
                  <span
                    className={
                      'relative flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold transition-colors duration-300 ' +
                      (done
                        ? 'bg-brand-600 text-white'
                        : active
                          ? 'border-2 border-brand-500 bg-surface text-brand-700'
                          : 'border border-gray-300 bg-gray-50 text-gray-400')
                    }
                  >
                    {done ? <CheckIcon size={10} strokeWidth={2.5} /> : idx + 1}
                  </span>
                </span>
                <span
                  className={
                    'whitespace-nowrap text-2xs transition-colors duration-300 ' +
                    (done
                      ? 'font-medium text-brand-700'
                      : active
                        ? 'font-semibold text-gray-900'
                        : 'text-gray-400')
                  }
                >
                  {label}
                </span>
              </div>

              {idx < PIPELINE_STEPS.length - 1 ? (
                <span
                  aria-hidden="true"
                  className={
                    'h-0.5 min-w-[12px] flex-1 rounded-full transition-colors duration-300 ' +
                    (done
                      ? 'bg-brand-500'
                      : active
                        ? 'animate-pipeline-flow bg-[linear-gradient(90deg,rgb(var(--brand-200))_0%,rgb(var(--brand-500))_50%,rgb(var(--brand-200))_100%)] bg-[length:200%_100%]'
                        : 'bg-gray-200')
                  }
                />
              ) : null}
            </li>
          );
        })}
      </ol>

      {elapsed >= EXPLAIN_AFTER_SEC ? (
        <p className="text-xs leading-relaxed text-gray-500">
          这次比平时慢一些，模型还在处理。不用刷新，回答好了会直接出现。
        </p>
      ) : null}
    </div>
  );
}
