/* ------------------------------------------------------------------
 * SSE 流编码器测试 —— 帧顺序与唯一 done 事件语义
 * ------------------------------------------------------------------ */

import { describe, expect, it, vi } from 'vitest';
import { toSseStream, type OutboundEvent } from './sse';

interface ParsedFrame {
  event: string;
  data: OutboundEvent;
}

async function collectSseFrames(stream: ReadableStream<Uint8Array>): Promise<ParsedFrame[]> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  raw += decoder.decode();

  const frames: ParsedFrame[] = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const lines = trimmed.split('\n');
    const eventLine = lines.find((l) => l.startsWith('event: '));
    const dataLine = lines.find((l) => l.startsWith('data: '));
    if (!eventLine || !dataLine) continue;
    frames.push({
      event: eventLine.slice('event: '.length),
      data: JSON.parse(dataLine.slice('data: '.length)) as OutboundEvent,
    });
  }
  return frames;
}

describe('toSseStream', () => {
  it('严格保持事件帧按 emit 顺序下发（含需要异步 enrich 的卡片事件）', async () => {
    const stream = toSseStream(
      async (emit) => {
        emit({
          type: 'plan',
          decision: 'triage',
          reason: '症状描述',
          agents: ['triage'],
        });
        // 未预填 html/props 的可渲染卡片会触发动态 import('./render/registry.js')
        emit({
          type: 'department_card',
          departments: [{ name: '神经内科', confidence: 0.9, reason: '头痛三天' }],
        });
        // 已带 html 字段会直接跳过 enrich；若未串行排队则会抢在卡片前面入队
        emit({ type: 'token', text: 'first', html: '' });
        emit({
          type: 'tool_result',
          name: 'rag',
          ok: true,
          result: {
            sources: [
              {
                docId: 'kb-1',
                title: '就诊准备',
                snippet: '带上既往化验单。',
                score: 0.9,
                source: '演示知识库',
              },
            ],
          },
        });
        emit({ type: 'token', text: 'second', html: '' });
      },
      { turnId: 'turn-order' },
    );

    const frames = await collectSseFrames(stream);
    expect(frames.map((f) => f.event)).toEqual([
      'plan',
      'department_card',
      'token',
      'tool_result',
      'token',
      'done',
    ]);

    const tokens = frames
      .filter((f) => f.data.type === 'token')
      .map((f) => (f.data as Extract<OutboundEvent, { type: 'token' }>).text);
    expect(tokens).toEqual(['first', 'second']);

    const deptCard = frames.find((f) => f.data.type === 'department_card');
    expect(deptCard?.data.html).toBeTruthy();
  });

  it('正常完成时只下发 1 次 done，且 degraded 为 false 并携带 session', async () => {
    const stream = toSseStream(
      async (emit) => {
        emit({ type: 'token', text: '建议挂神经内科。' });
      },
      {
        turnId: 'turn-ok',
        getSession: () => ({ slots: { 部位: '头', 科室: '神经内科' }, round: 0 }),
      },
    );

    const frames = await collectSseFrames(stream);
    const dones = frames.filter((f) => f.data.type === 'done');
    expect(dones).toHaveLength(1);

    const done = dones[0]!.data as Extract<OutboundEvent, { type: 'done' }> & {
      session?: { slots: Record<string, string | undefined>; round: number };
    };
    expect(done.turnId).toBe('turn-ok');
    expect(done.degraded).toBe(false);
    expect(done.session).toEqual({ slots: { 部位: '头', 科室: '神经内科' }, round: 0 });
  });

  it('producer 抛错时下发兜底 caveat 且只下发 1 次 done（degraded 为 true）', async () => {
    const stream = toSseStream(
      async (emit) => {
        emit({ type: 'token', text: '部分输出' });
        throw new Error('upstream boom');
      },
      {
        turnId: 'turn-err',
        getSession: () => ({ slots: { 部位: '腹' }, round: 1 }),
      },
    );

    const frames = await collectSseFrames(stream);
    expect(frames.map((f) => f.event)).toEqual(['token', 'caveat', 'done']);

    const caveat = frames[1]!.data as Extract<OutboundEvent, { type: 'caveat' }>;
    expect(caveat.text).toContain('本轮回答未能完成');

    const dones = frames.filter((f) => f.data.type === 'done');
    expect(dones).toHaveLength(1);
    const done = dones[0]!.data as Extract<OutboundEvent, { type: 'done' }> & {
      session?: { slots: Record<string, string | undefined>; round: number };
    };
    expect(done.turnId).toBe('turn-err');
    expect(done.degraded).toBe(true);
    expect(done.session).toEqual({ slots: { 部位: '腹' }, round: 1 });
  });

  it('onFinish 在正常完成时恰好调用一次', async () => {
    const onFinish = vi.fn();
    const stream = toSseStream(
      async (emit) => {
        emit({ type: 'token', text: 'ok' });
      },
      { turnId: 'turn-finish-ok', onFinish },
    );

    await collectSseFrames(stream);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('onFinish 在 producer 抛错时恰好调用一次', async () => {
    const onFinish = vi.fn();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const stream = toSseStream(
        async () => {
          throw new Error('boom');
        },
        { turnId: 'turn-finish-err', onFinish },
      );

      await collectSseFrames(stream);
      expect(onFinish).toHaveBeenCalledTimes(1);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('onFinish 在 stream cancel() 时立即调用且后续 producer 结束不重复调用', async () => {
    const onFinish = vi.fn();
    let releaseProducer!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseProducer = resolve;
    });

    const stream = toSseStream(
      async (emit) => {
        emit({ type: 'token', text: 'start' });
        await gate;
        emit({ type: 'token', text: 'late' });
      },
      { turnId: 'turn-finish-cancel', onFinish },
    );

    const reader = stream.getReader();
    await reader.read();
    expect(onFinish).toHaveBeenCalledTimes(0);

    await reader.cancel('client disconnect');
    expect(onFinish).toHaveBeenCalledTimes(1);

    releaseProducer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });
});
