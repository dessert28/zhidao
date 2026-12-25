/* ------------------------------------------------------------------
 * SSE 编码器 —— 把 AgentEvent 变成 `event:` / `data:` 帧
 * 依据：docs/05-Agent契约表.md §6，docs/10 D7 §0.3
 *
 * 生成式 UI 的下发点也在这里：纯展示型事件携带 html，交互型携带 props。
 * ------------------------------------------------------------------ */

import type { AgentEvent } from '@shared/types/events';

/** 事件载荷里额外附加的 UI 渲染字段（由 server/render 填充） */
export interface UiPayload {
  /** 纯展示型组件：服务端 renderToString 的结果 */
  html?: string;
  /** 交互型组件必须带：客户端按 type 用本地同款组件渲染 */
  props?: Record<string, unknown>;
}

export type OutboundEvent = AgentEvent & UiPayload;

const encoder = new TextEncoder();

/**
 * 给事件补齐生成式 UI 的两个字段（D7）。
 *
 * **两条路径共用同一个事件**：html 给纯展示用，props 给交互用。
 * 不是二选一 —— 只给 html 的话客户端无法接管状态，
 * 只给 props 的话首帧无法直接内联（要多一次本地渲染）。
 *
 * 这里用动态 import 引 render/registry：registry 依赖 react-dom/server，
 * 静态引入会把它带进任何 import 了 sse.ts 的地方。
 */
async function enrich(e: OutboundEvent): Promise<OutboundEvent> {
  if (e.html !== undefined || e.props !== undefined) return e;
  try {
    const { renderEventToHtml, isRenderable } = await import('./render/registry.js');
    if (!isRenderable(e.type)) return e;
    const { type: _t, ...props } = e as unknown as Record<string, unknown> & { type: string };
    const html = renderEventToHtml(e.type, props);
    return html ? { ...e, html, props: props as Record<string, unknown> } : e;
  } catch {
    // 渲染失败不影响事件本身 —— 生成式 UI 是增强，不是前提
    return e;
  }
}

function frame(event: OutboundEvent): Uint8Array {
  const data = JSON.stringify(event);
  // SSE 允许 data 中出现多行，但 JSON 已转义换行，这里直接单行输出
  return encoder.encode(`event: ${event.type}\ndata: ${data}\n\n`);
}

export function sseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    // 关掉 Nginx 缓冲，否则流式被攒成一坨
    'X-Accel-Buffering': 'no',
  };
}

/**
 * 消费一个事件 producer，返回 ReadableStream，直接给 Hono 的 c.body。
 * 上游抛错不会冒到连接层：转成 done 事件后正常关闭。
 *
 * <p>{@code meta.getSession} 让 producer 在结束前把会话状态交给 done 事件。
 * 做成回调而不是让 producer 自己 emit done，是因为 done 只该由这里发一次 ——
 * 否则 producer 正常返回和抛异常两条路径都要各自发一遍，早晚漏一条。
 */
export function toSseStream(
  producer: (emit: (e: OutboundEvent) => void) => Promise<void>,
  meta: {
    turnId: string;
    /** 可选：返回本轮结束时的分诊会话状态，随 done 一起下发 */
    getSession?: () => { slots: Record<string, string | undefined>; round: number } | undefined;
    /** 可选：流结束（正常完成、异常结束或客户端取消）时调用且只调用一次 */
    onFinish?: () => void;
  },
): ReadableStream<Uint8Array> {
  const startedAt = Date.now();
  let closed = false;
  let finished = false;
  const finishOnce = () => {
    if (finished) return;
    finished = true;
    meta.onFinish?.();
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let errored = false;
      let queue: Promise<void> = Promise.resolve();

      /**
       * 事件入队前先跑一次 enrich（生成式 UI 渲染）。
       * 用串行 Promise 队列保持严格顺序 ——
       * 并发 enrich 会让卡片插到后续事件后面或乱序下发。
       */
      const emit = (e: OutboundEvent) => {
        if (closed) return;
        queue = queue
          .then(() => enrich(e))
          .then((out) => {
            if (closed) return;
            try {
              controller.enqueue(frame(out));
            } catch {
              closed = true;
            }
          })
          .catch(() => {
            /* enrich 内部已兜底，保证队列不断链 */
          });
      };

      try {
        await producer(emit);
      } catch (err) {
        errored = true;
        // 兜底：任何未捕获异常都变成一条 caveat，由 finally 统一发唯一一次 done
        const msg = err instanceof Error ? err.message : String(err);
        emit({
          type: 'caveat',
          text: '本轮回答未能完成，请稍后重试或转人工咨询。',
        });
        console.error('[sse] producer failed', msg.slice(0, 200));
      } finally {
        // 等 enrich 队列排空，否则 done 会插到卡片前面
        await queue;
        // 会话状态取一次现成的，两条路径（正常/异常）都带上，
        // 保证前端无论哪条路都能拿到"已采集了什么"
        const session = meta.getSession?.();
        emit({
          type: 'done',
          turnId: meta.turnId,
          elapsedMs: Date.now() - startedAt,
          degraded: errored,
          ...(session ? { session } : {}),
        });
        await queue;
        closed = true;
        try {
          controller.close();
        } catch {
          /* 流已关闭则忽略 */
        }
        finishOnce();
      }
    },
    cancel() {
      closed = true;
      finishOnce();
    },
  });
}

/** 保活心跳，长连接防中间层超时（每 15s 一条注释帧） */
export function heartbeat(controller: ReadableStreamDefaultController<Uint8Array>): () => void {
  const timer = setInterval(() => {
    try {
      controller.enqueue(encoder.encode(': ping\n\n'));
    } catch {
      clearInterval(timer);
    }
  }, 15_000);
  return () => clearInterval(timer);
}
