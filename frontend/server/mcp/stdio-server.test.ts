/* ------------------------------------------------------------------
 * MCP stdio 服务端单元测试
 * ------------------------------------------------------------------ */

import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOSPITAL_TOOLS } from '../agents/tools/mcp-hospital.js';
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  handleMcpRequest,
  startStdioServer,
  type JsonRpcResponse,
} from './stdio-server.js';

function mockFetch(impl: () => Promise<Response> | Response) {
  vi.stubGlobal('fetch', vi.fn(impl));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('handleMcpRequest', () => {
  it('initialize 返回协议版本 2024-11-05 与服务端元信息', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '0.1.0' },
      },
    });

    expect(res).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
      },
    });
  });

  it('notifications/initialized 返回 null（不响应通知）', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(res).toBeNull();
  });

  it('缺少 id 的通知请求返回 null', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      method: 'ping',
    });
    expect(res).toBeNull();
  });

  it('ping 返回空对象结果', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 'ping-1',
      method: 'ping',
    });

    expect(res).toEqual({
      jsonrpc: '2.0',
      id: 'ping-1',
      result: {},
    });
  });

  it('tools/list 返回全部 4 个院方工具及 inputSchema', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });

    expect(res?.error).toBeUndefined();
    const result = res?.result as {
      tools: Array<{
        name: string;
        description: string;
        inputSchema: { type: string; properties: Record<string, unknown>; required: string[] };
      }>;
    };
    expect(result.tools).toHaveLength(4);
    expect(result.tools.map((t) => t.name)).toEqual([
      'list_slots',
      'hold_slot',
      'list_hospitals',
      'list_hospital_catalog',
    ]);

    for (const [idx, tool] of result.tools.entries()) {
      const source = HOSPITAL_TOOLS[idx]!;
      expect(tool.description).toBe(source.description);
      expect(tool.inputSchema).toEqual(source.inputSchema);
      expect(tool).not.toHaveProperty('handler');
    }
  });

  it('tools/call：工具返回 ok 时 isError 为 false', async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ code: 0, data: ['MOCK-A', 'MOCK-B'] }), { status: 200 }),
    );

    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_hospitals', arguments: {} },
    });

    expect(res?.error).toBeUndefined();
    const result = res?.result as {
      content: Array<{ type: string; text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(false);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]?.type).toBe('text');
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      status: 'ok',
      data: ['MOCK-A', 'MOCK-B'],
    });
  });

  it('tools/call：工具返回 empty 时 isError 仍为 false', async () => {
    mockFetch(async () => new Response(JSON.stringify({ code: 0, data: [] }), { status: 200 }));

    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'list_slots',
        arguments: { hospitalCode: 'MOCK-A', department: '内分泌科', date: '2026-11-16' },
      },
    });

    const result = res?.result as {
      content: Array<{ type: string; text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      status: 'empty',
    });
  });

  it('tools/call：工具返回 error 时 isError 为 true', async () => {
    mockFetch(async () => {
      throw new Error('ECONNREFUSED');
    });

    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'list_hospitals', arguments: {} },
    });

    const result = res?.result as {
      content: Array<{ type: string; text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      status: 'error',
      reason: 'unreachable',
    });
  });

  it('tools/call：未知工具名返回 -32602 Invalid params', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'unknown_tool', arguments: {} },
    });

    expect(res).toMatchObject({
      jsonrpc: '2.0',
      id: 6,
      error: { code: -32602 },
    });
  });

  it('tools/call：缺少 params.name 返回 -32602 Invalid params', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {},
    });

    expect(res).toMatchObject({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32602 },
    });
  });

  it('未知方法返回 -32601 Method not found', async () => {
    const res = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 8,
      method: 'resources/list',
    });

    expect(res).toMatchObject({
      jsonrpc: '2.0',
      id: 8,
      error: { code: -32601 },
    });
  });
});

describe('startStdioServer', () => {
  it('通过 stdio 收发换行分隔的 JSON-RPC，并在非法 JSON 时返回 -32700', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: JsonRpcResponse[] = [];

    output.setEncoding('utf-8');
    let buffer = '';
    output.on('data', (chunk: string) => {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) lines.push(JSON.parse(line) as JsonRpcResponse);
        idx = buffer.indexOf('\n');
      }
    });

    const server = startStdioServer(input, output);
    expect(server.toolCount).toBe(4);

    input.write('{bad json\n');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    input.write('{"jsonrpc":"2.0","id":10,"method":"ping"}\n');
    input.end();

    await new Promise((r) => setTimeout(r, 30));
    server.close();

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700 },
    });
    expect(lines[1]).toEqual({
      jsonrpc: '2.0',
      id: 10,
      result: {},
    });
  });
});
