/* ------------------------------------------------------------------
 * MCP 客户端测试
 *
 * 覆盖：
 *   1. inproc transport：mock fetch 验证工具结果、未知工具结构化错误、默认入口
 *   2. stdio transport：真实 spawn stdio-server 子进程走 initialize/tools/list/tools/call
 *   3. 降级：stdio 启动失败时 callHospitalTool 记一次 warn 后回落 inproc
 * ------------------------------------------------------------------ */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  McpTransportError,
  callHospitalTool,
  createHospitalClient,
  getHospitalClient,
  resetHospitalClientForTests,
} from './client.js';

function jsonResponse(data: unknown) {
  return new Response(JSON.stringify({ code: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(async () => {
  await resetHospitalClientForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('inproc transport', () => {
  it('list_hospitals 返回 ToolResult', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(['MOCK-A', 'MOCK-B'])),
    );
    const client = createHospitalClient('inproc');
    expect(client.transport).toBe('inproc');

    const result = await client.callTool('list_hospitals', {});
    expect(result).toEqual({ status: 'ok', data: ['MOCK-A', 'MOCK-B'] });
    expect((await client.listTools()).map((t) => t.name)).toEqual([
      'list_slots',
      'hold_slot',
      'list_hospitals',
      'list_hospital_catalog',
    ]);
    await client.close();
  });

  it('未知工具返回结构化 error 而不是抛异常', async () => {
    const client = createHospitalClient('inproc');
    const result = await client.callTool('no_such_tool', {});
    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.reason).toBe('not_found');
      expect(result.detail).toContain('no_such_tool');
    }
  });

  it('callHospitalTool 默认走 inproc', async () => {
    vi.stubEnv('MCP_TRANSPORT', '');
    const fetchMock = vi.fn(async () => jsonResponse(['MOCK-A']));
    vi.stubGlobal('fetch', fetchMock);

    expect(getHospitalClient().transport).toBe('inproc');
    const result = await callHospitalTool<string[]>('list_hospitals');
    expect(result).toEqual({ status: 'ok', data: ['MOCK-A'] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('stdio transport', () => {
  it(
    '真实子进程完成 initialize / tools/list / tools/call',
    async () => {
      vi.stubEnv('BACKEND_BASE_URL', 'http://127.0.0.1:1');
      const client = createHospitalClient('stdio');
      expect(client.transport).toBe('stdio');

      try {
        const tools = await client.listTools();
        expect(tools.map((t) => t.name)).toEqual([
          'list_slots',
          'hold_slot',
          'list_hospitals',
          'list_hospital_catalog',
        ]);

        // 子进程内工具真实请求不可达后端，返回合法业务 ToolResult
        const result = await client.callTool('list_hospitals', {});
        expect(result.status).toBe('error');
        if (result.status === 'error') {
          expect(result.reason).toBe('unreachable');
          expect(result.detail.length).toBeGreaterThan(0);
        }
      } finally {
        await client.close();
      }
    },
    20_000,
  );

  it('子进程不存在时 reject 为 McpTransportError', async () => {
    const client = createHospitalClient('stdio', {
      command: 'zhidao-mcp-missing-binary-for-test',
    });
    await expect(client.callTool('list_hospitals', {})).rejects.toBeInstanceOf(
      McpTransportError,
    );
    await client.close();
  });
});

describe('降级到 inproc', () => {
  it('stdio 启动失败时记录一次 warn 并回落 inproc 成功', async () => {
    vi.stubEnv('MCP_TRANSPORT', 'stdio');
    vi.stubEnv('MCP_STDIO_COMMAND', 'zhidao-mcp-missing-binary-for-test');
    const fetchMock = vi.fn(async () => jsonResponse(['MOCK-A']));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(getHospitalClient().transport).toBe('stdio');
    const first = await callHospitalTool<string[]>('list_hospitals');
    expect(first).toEqual({ status: 'ok', data: ['MOCK-A'] });
    expect(warn).toHaveBeenCalledTimes(1);

    // 已降级：后续调用直接走 inproc，不再重复 spawn 失败或 warn
    const second = await callHospitalTool<string[]>('list_hospitals');
    expect(second).toEqual({ status: 'ok', data: ['MOCK-A'] });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it(
    '工具自身返回 error 是业务结果，不触发降级重复调用',
    async () => {
      vi.stubEnv('MCP_TRANSPORT', 'stdio');
      vi.stubEnv('BACKEND_BASE_URL', 'http://127.0.0.1:1');
      const fetchMock = vi.fn(async () => {
        throw new Error('inproc fetch should not be called');
      });
      vi.stubGlobal('fetch', fetchMock);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      // 通过全局入口走真实 stdio；后端不可达属于业务 error，不应出现降级 warn
      const result = await callHospitalTool<never>('list_hospitals', {});
      expect(result.status).toBe('error');
      if (result.status === 'error') {
        expect(result.reason).toBe('unreachable');
      }
      expect(warn).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
    20_000,
  );
});
