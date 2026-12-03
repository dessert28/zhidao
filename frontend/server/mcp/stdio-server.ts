/* ------------------------------------------------------------------
 * MCP 2024-11-05 JSON-RPC 2.0 over stdio 服务端
 *
 * 零外部 SDK 依赖，直接把 `../agents/tools/mcp-hospital.js` 里的
 * 院方工具暴露为标准 MCP stdio server，供外部 MCP 客户端或本地握手脚本调用。
 * ------------------------------------------------------------------ */

import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  HOSPITAL_TOOLS,
  getTool,
  toolManifest,
  type ToolResult,
} from '../agents/tools/mcp-hospital.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = {
  name: 'zhidao-hospital-mcp',
  version: '0.1.0',
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
}

function okResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function errorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 纯函数请求分发：把单条 JSON-RPC 请求映射为 MCP 响应。
 * 通知（`id === undefined` 或 `notifications/initialized`）返回 `null`。
 */
export async function handleMcpRequest(
  msg: JsonRpcRequest,
): Promise<JsonRpcResponse | null> {
  if (msg.method === 'notifications/initialized' || msg.id === undefined) {
    return null;
  }

  const id = msg.id;

  switch (msg.method) {
    case 'initialize':
      return okResponse(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
      });

    case 'ping':
      return okResponse(id, {});

    case 'tools/list':
      return okResponse(id, { tools: toolManifest() });

    case 'tools/call': {
      const params = msg.params;
      const name = typeof params?.name === 'string' ? params.name : '';
      if (!name) {
        return errorResponse(id, -32602, 'Invalid params: missing tool name');
      }

      const tool = getTool(name);
      if (!tool) {
        return errorResponse(id, -32602, `Invalid params: unknown tool "${name}"`);
      }

      const rawArgs = params?.arguments;
      if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
        return errorResponse(id, -32602, 'Invalid params: arguments must be an object');
      }

      const handler = tool.handler as (
        args: Record<string, unknown>,
      ) => Promise<ToolResult<unknown>>;
      const result = await handler(rawArgs ?? {});

      return okResponse(id, {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        isError: result.status === 'error',
      });
    }

    default:
      return errorResponse(id, -32601, `Method not found: ${msg.method}`);
  }
}

function extractRequestId(value: unknown): JsonRpcId {
  if (!isPlainObject(value) || !('id' in value)) return null;
  const id = value.id;
  if (typeof id === 'string' || typeof id === 'number' || id === null) {
    return id;
  }
  return null;
}

/**
 * 启动 stdio JSON-RPC 2.0 服务端，按行读取 stdin 并向 stdout 写入单行 JSON 响应。
 */
export function startStdioServer(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): { close: () => void; toolCount: number } {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const writeLine = (payload: JsonRpcResponse) => {
    output.write(`${JSON.stringify(payload)}\n`);
  };

  // 串行处理请求队列，确保同一连接上的 stdout 响应顺序与请求顺序一致
  let queue = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    queue = queue.then(async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeLine(errorResponse(null, -32700, 'Parse error'));
        return;
      }

      if (!isPlainObject(parsed) || typeof parsed.method !== 'string') {
        writeLine(errorResponse(extractRequestId(parsed), -32600, 'Invalid Request'));
        return;
      }

      const response = await handleMcpRequest(parsed as unknown as JsonRpcRequest);
      if (response !== null) {
        writeLine(response);
      }
    });
  });

  return {
    close: () => rl.close(),
    toolCount: HOSPITAL_TOOLS.length,
  };
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const resolvedEntry = resolve(entry);
  const resolvedSelf = resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32'
    ? resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase()
    : resolvedEntry === resolvedSelf;
}

if (isEntrypoint()) {
  startStdioServer();
}
