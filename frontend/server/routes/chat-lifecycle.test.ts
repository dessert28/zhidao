/* ------------------------------------------------------------------
 * /api/chat 生命周期与历史透传测试
 *
 * 1. 验证并发槽位在 SSE 流飞行期间持续占用，并在流完成 / cancel / 400 / 413 时恰好释放一次
 * 2. 验证 appendTurnHistory 透传调用方 Authorization: Bearer（及 X-Member-Id），
 *    仅在无 Authorization 头时回退到 demo 登录
 * ------------------------------------------------------------------ */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const supervisorState = vi.hoisted(() => ({
  waitBeforeDone: null as Promise<void> | null,
}));

vi.mock('../agents/supervisor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agents/supervisor.js')>();
  return {
    ...actual,
    makeSupervisor: () => async () => {
      if (supervisorState.waitBeforeDone) {
        await supervisorState.waitBeforeDone;
      }
      return {
        agent: 'supervisor',
        status: 'ok',
        payload: { decision: 'done', reason: '测试打招呼', agents: [] },
        events: [{ type: 'plan', decision: 'done', reason: '测试打招呼', agents: [] }],
        evidence: [],
        degraded: false,
      };
    },
  };
});

import { appendTurnHistory, chatRoutes, limiter } from './chat';

const originalFetch = globalThis.fetch;
const originalBackendBase = process.env.BACKEND_BASE_URL;

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function drainBody(res: Response): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  while (true) {
    const { done } = await reader.read();
    if (done) break;
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

describe('/api/chat 并发槽位生命周期', () => {
  beforeEach(() => {
    supervisorState.waitBeforeDone = null;
    process.env.BACKEND_BASE_URL = 'none';
    while (limiter.stats().inflight > 0) {
      limiter.leave();
    }
  });

  afterEach(() => {
    supervisorState.waitBeforeDone = null;
    globalThis.fetch = originalFetch;
    if (originalBackendBase === undefined) {
      delete process.env.BACKEND_BASE_URL;
    } else {
      process.env.BACKEND_BASE_URL = originalBackendBase;
    }
    vi.restoreAllMocks();
  });

  it('SSE 流飞行期间保持占用 limiter 槽位，流结束后恰好释放一次', async () => {
    const gate = createDeferred();
    supervisorState.waitBeforeDone = gate.promise;
    const leaveSpy = vi.spyOn(limiter, 'leave');

    const res = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.11',
      },
      body: JSON.stringify({ text: '你好' }),
    });

    expect(res.status).toBe(200);
    // 响应头已返回但流仍在等待 producer 完成，槽位必须仍然被占用
    expect(limiter.stats().inflight).toBe(1);
    expect(leaveSpy).toHaveBeenCalledTimes(0);

    gate.resolve();
    await drainBody(res);

    expect(limiter.stats().inflight).toBe(0);
    expect(leaveSpy).toHaveBeenCalledTimes(1);
  });

  it('客户端 cancel() 流时立即释放槽位，且 producer 后续完成不重复释放', async () => {
    const gate = createDeferred();
    supervisorState.waitBeforeDone = gate.promise;
    const leaveSpy = vi.spyOn(limiter, 'leave');

    const res = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.12',
      },
      body: JSON.stringify({ text: '你好' }),
    });

    expect(res.status).toBe(200);
    expect(limiter.stats().inflight).toBe(1);

    await res.body!.cancel('aborted by client');
    expect(limiter.stats().inflight).toBe(0);
    expect(leaveSpy).toHaveBeenCalledTimes(1);

    gate.resolve();
    await flushMicrotasks();
    expect(limiter.stats().inflight).toBe(0);
    expect(leaveSpy).toHaveBeenCalledTimes(1);
  });

  it('400 非法 JSON、400 空白文本、413 超长文本都会立即释放槽位', async () => {
    const leaveSpy = vi.spyOn(limiter, 'leave');

    const rInvalidJson = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.13',
      },
      body: '{bad json',
    });
    expect(rInvalidJson.status).toBe(400);
    expect(limiter.stats().inflight).toBe(0);

    const rBlank = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.14',
      },
      body: JSON.stringify({ text: '   \n\t  ' }),
    });
    expect(rBlank.status).toBe(400);
    expect(limiter.stats().inflight).toBe(0);

    const rTooLong = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.15',
      },
      body: JSON.stringify({ text: '头'.repeat(2001) }),
    });
    expect(rTooLong.status).toBe(413);
    expect(limiter.stats().inflight).toBe(0);

    expect(leaveSpy).toHaveBeenCalledTimes(3);
  });
});

describe('appendTurnHistory 身份头透传', () => {
  beforeEach(() => {
    supervisorState.waitBeforeDone = null;
    process.env.BACKEND_BASE_URL = 'http://mock-backend.test';
    while (limiter.stats().inflight > 0) {
      limiter.leave();
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalBackendBase === undefined) {
      delete process.env.BACKEND_BASE_URL;
    } else {
      process.env.BACKEND_BASE_URL = originalBackendBase;
    }
    vi.restoreAllMocks();
  });

  it('携带 Authorization: Bearer 与 X-Member-Id 时原样透传，不登录 demo', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await appendTurnHistory({
      sessionId: 'sess-1',
      turnId: 'turn-1',
      userText: '头疼',
      assistantText: '建议先到神经内科评估。',
      authHeader: 'Bearer user-jwt-abc',
      memberId: '7',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe('http://mock-backend.test/api/chat-history');
      expect(url).not.toContain('/api/auth/login');
      const headers = (init as RequestInit).headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer user-jwt-abc');
      expect(headers['X-Member-Id']).toBe('7');
    }
  });

  it('Authorization scheme 大小写不敏感且无 X-Member-Id 时不附带该头', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await appendTurnHistory({
      sessionId: 'sess-2',
      turnId: 'turn-2',
      userText: '咳嗽',
      assistantText: '',
      authHeader: 'bearer lower-jwt-xyz',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://mock-backend.test/api/chat-history');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('bearer lower-jwt-xyz');
    expect(headers['X-Member-Id']).toBeUndefined();
  });

  it('未携带 Authorization 时回退到 demo 登录获取 token', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/api/auth/login')) {
        return new Response(JSON.stringify({ data: { token: 'demo-jwt-999' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await appendTurnHistory({
      sessionId: 'sess-3',
      turnId: 'turn-3',
      userText: '你好',
      assistantText: '你好',
    });

    expect(fetchMock.mock.calls[0]![0]).toBe('http://mock-backend.test/api/auth/login');
    expect(fetchMock.mock.calls[1]![0]).toBe('http://mock-backend.test/api/chat-history');
    const headers = (fetchMock.mock.calls[1]![1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer demo-jwt-999');
  });

  it('/api/chat 捕获请求头中的 Authorization 与 X-Member-Id 并透传到 /api/chat-history', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.0.0.16',
        Authorization: 'Bearer route-jwt-42',
        'X-Member-Id': '12',
      },
      body: JSON.stringify({ text: '你好' }),
    });

    expect(res.status).toBe(200);
    await drainBody(res);
    await flushMicrotasks();

    const historyCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/chat-history'),
    );
    expect(historyCalls.length).toBeGreaterThanOrEqual(1);
    const loginCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith('/api/auth/login'),
    );
    expect(loginCalls).toHaveLength(0);

    for (const [, init] of historyCalls) {
      const headers = (init as RequestInit).headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer route-jwt-42');
      expect(headers['X-Member-Id']).toBe('12');
    }
  });
});
