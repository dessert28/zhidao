/* ------------------------------------------------------------------
 * MCP 客户端 —— 可切换 transport（inproc / stdio）的院方工具调用层
 *
 * inproc：直接调用 `../agents/tools/mcp-hospital.ts` 的 handler（零开销，测试/默认）。
 * stdio：spawn 真实 `server/mcp/stdio-server.ts` 子进程，按 MCP 2024-11-05
 *        换行分隔 JSON-RPC 2.0 完成 initialize -> notifications/initialized
 *        -> tools/list / tools/call。
 *
 * 上层（Scheduler）只通过 `callHospitalTool()` 调工具，不感知 transport。
 * stdio 启动/握手/协议层失败会被归类为 `McpTransportError`，统一调用入口
 * 记录一次 warn 后降级到 inproc 重新调用；工具自身返回的 `{status:'error'}`
 * 是业务结果，不会触发降级重试。
 * ------------------------------------------------------------------ */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  getTool,
  toolManifest,
  type JsonSchema,
  type ToolErrorReason,
  type ToolResult,
} from '../agents/tools/mcp-hospital.js';
import {
  MCP_PROTOCOL_VERSION,
  type JsonRpcResponse,
} from './stdio-server.js';

/* ============================ 公共类型 ============================ */

export type HospitalTransport = 'inproc' | 'stdio';

/** MCP tools/list 返回的工具描述（不含 handler） */
export interface HospitalToolDescriptor {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export type HospitalToolManifest = HospitalToolDescriptor[];

export interface HospitalToolClient {
  readonly transport: HospitalTransport;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult<unknown>>;
  listTools(): Promise<HospitalToolManifest>;
  close(): Promise<void>;
}

export interface StdioClientOptions {
  /** 可执行文件；默认 process.execPath，可用 MCP_STDIO_COMMAND 覆盖（测试启动失败用） */
  command?: string;
  /** 子进程参数；默认通过 tsx 运行现有 stdio-server.ts */
  args?: string[];
  /** 子进程工作目录；默认 frontend 根目录 */
  cwd?: string;
  /** 单次 JSON-RPC 请求超时（毫秒） */
  timeoutMs?: number;
}

/** 传输层（启动 / 握手 / 进程退出 / 坏 JSON / 超时）错误 */
export class McpTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpTransportError';
  }
}

/* ============================ 工具结果校验 ============================ */

const TOOL_ERROR_REASONS: readonly ToolErrorReason[] = [
  'unreachable',
  'not_found',
  'rejected',
  'unauthorized',
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isToolResult(value: unknown): value is ToolResult<unknown> {
  if (!isPlainObject(value)) return false;
  if (value.status === 'ok') return 'data' in value;
  if (value.status === 'empty') return typeof value.reason === 'string';
  if (value.status === 'error') {
    return (
      typeof value.reason === 'string' &&
      TOOL_ERROR_REASONS.includes(value.reason as ToolErrorReason) &&
      typeof value.detail === 'string'
    );
  }
  return false;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* ============================ inproc transport ============================ */

class InprocHospitalClient implements HospitalToolClient {
  readonly transport = 'inproc' as const;

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult<unknown>> {
    const tool = getTool(name);
    if (!tool) {
      return {
        status: 'error',
        reason: 'not_found',
        detail: `未知工具: ${name}`,
      };
    }

    const handler = tool.handler as (
      input: Record<string, unknown>,
    ) => Promise<ToolResult<unknown>>;
    try {
      return await handler(args);
    } catch (err) {
      return {
        status: 'error',
        reason: 'unreachable',
        detail: messageOf(err),
      };
    }
  }

  async listTools(): Promise<HospitalToolManifest> {
    return toolManifest();
  }

  async close(): Promise<void> {
    // 进程内调用没有需要释放的资源
  }
}

/* ============================ stdio transport ============================ */

const DEFAULT_TIMEOUT_MS = 10_000;
const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_ARGS = ['--import', 'tsx', 'server/mcp/stdio-server.ts'];
const MAX_STDERR_CHARS = 8_000;

interface PendingRequest {
  method: string;
  resolve: (res: JsonRpcResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class StdioHospitalClient implements HospitalToolClient {
  readonly transport = 'stdio' as const;

  private readonly command: string;
  private readonly args: string[];
  private readonly cwd: string;
  private readonly timeoutMs: number;

  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: Interface | null = null;
  private stderrText = '';
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private startPromise: Promise<void> | null = null;
  private closed = false;

  constructor(options: StdioClientOptions = {}) {
    this.command = options.command ?? process.env.MCP_STDIO_COMMAND ?? process.execPath;
    this.args = options.args ?? DEFAULT_ARGS;
    this.cwd = options.cwd ?? FRONTEND_ROOT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult<unknown>> {
    await this.ensureStarted();
    const res = await this.request('tools/call', { name, arguments: args });
    const result = res.result;
    if (!isPlainObject(result) || !Array.isArray(result.content) || result.content.length === 0) {
      throw new McpTransportError('tools/call 响应缺少 content');
    }
    const first = result.content[0];
    if (!isPlainObject(first) || first.type !== 'text' || typeof first.text !== 'string') {
      throw new McpTransportError('tools/call 响应 content[0] 不是 text');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(first.text);
    } catch (err) {
      throw new McpTransportError(
        `tools/call content[0].text 不是合法 JSON: ${messageOf(err)}`,
      );
    }
    if (!isToolResult(parsed)) {
      throw new McpTransportError('tools/call content[0].text 不是合法 ToolResult');
    }
    return parsed;
  }

  async listTools(): Promise<HospitalToolManifest> {
    await this.ensureStarted();
    const res = await this.request('tools/list');
    const result = res.result;
    if (!isPlainObject(result) || !Array.isArray(result.tools)) {
      throw new McpTransportError('tools/list 响应缺少 tools 数组');
    }
    for (const tool of result.tools) {
      if (
        !isPlainObject(tool) ||
        typeof tool.name !== 'string' ||
        typeof tool.description !== 'string' ||
        !isPlainObject(tool.inputSchema)
      ) {
        throw new McpTransportError('tools/list 返回了非法工具描述');
      }
    }
    return result.tools as HospitalToolManifest;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.failAllPending(new McpTransportError('MCP 客户端已关闭'));
    this.startPromise = null;

    const child = this.child;
    this.child = null;
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    if (!child || child.exitCode !== null) return;

    await new Promise<void>((resolveClose) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 进程可能已经退出
        }
        resolveClose();
      }, 1500);
      timer.unref?.();

      child.once('exit', () => {
        clearTimeout(timer);
        resolveClose();
      });

      try {
        child.stdin.end();
        child.kill();
      } catch {
        clearTimeout(timer);
        resolveClose();
      }
    });
  }

  /* ---------------- 启动与握手 ---------------- */

  private ensureStarted(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new McpTransportError('MCP 客户端已关闭'));
    }
    if (this.startPromise) return this.startPromise;

    const started = this.doStart().catch((err: unknown) => {
      if (this.startPromise === started) {
        this.startPromise = null;
      }
      this.disposeChild();
      throw this.asTransportError(err);
    });
    this.startPromise = started;
    return started;
  }

  private async doStart(): Promise<void> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.command, this.args, {
        cwd: this.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      throw new McpTransportError(`MCP 子进程启动失败: ${messageOf(err)}`);
    }

    this.child = child;
    this.stderrText = '';
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrText = (this.stderrText + chunk).slice(-MAX_STDERR_CHARS);
    });

    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl = rl;
    rl.on('line', (line) => this.handleLine(line));

    child.stdin.on('error', (err) => {
      if (this.child !== child) return;
      this.handleProtocolError(new McpTransportError(`MCP 子进程 stdin 错误: ${messageOf(err)}`));
    });

    child.once('error', (err) => {
      if (this.child !== child) return;
      this.handleProtocolError(new McpTransportError(`MCP 子进程启动失败: ${messageOf(err)}`));
    });

    child.once('exit', (code, signal) => {
      if (this.child !== child) return;
      this.handleProtocolError(
        new McpTransportError(`MCP 子进程退出 (code=${code}, signal=${signal})`),
      );
    });

    const initRes = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'zhidao-hospital-client', version: '0.1.0' },
    });
    const initResult = initRes.result;
    if (!isPlainObject(initResult) || initResult.protocolVersion !== MCP_PROTOCOL_VERSION) {
      throw new McpTransportError(
        `initialize 协议版本不匹配: 期望 ${MCP_PROTOCOL_VERSION}，收到 ${String(
          isPlainObject(initResult) ? initResult.protocolVersion : undefined,
        )}`,
      );
    }

    this.notify('notifications/initialized');
  }

  private notify(method: string): void {
    const child = this.child;
    if (!child || child.stdin.destroyed) {
      throw new McpTransportError(`MCP 子进程不可写，无法发送通知: ${method}`);
    }
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  }

  private request(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
    const child = this.child;
    if (!child || child.stdin.destroyed) {
      return Promise.reject(new McpTransportError(`MCP 子进程不可写: ${method}`));
    }

    const id = this.nextId++;
    const payload =
      params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params };
    const line = `${JSON.stringify(payload)}\n`;

    return new Promise<JsonRpcResponse>((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(
          new McpTransportError(`MCP 请求超时 (${this.timeoutMs}ms): ${method} (#${id})`),
        );
      }, this.timeoutMs);

      this.pending.set(id, {
        method,
        timer,
        resolve: resolveReq,
        reject: rejectReq,
      });

      try {
        child.stdin.write(line);
      } catch (err) {
        this.settlePending(id, new McpTransportError(`发送 MCP 请求失败: ${messageOf(err)}`));
      }
    });
  }

  /* ---------------- 响应处理 ---------------- */

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      this.handleProtocolError(
        new McpTransportError(
          `MCP 服务端输出非法 JSON: ${trimmed.slice(0, 200)} (${messageOf(err)})`,
        ),
      );
      return;
    }

    if (!isPlainObject(msg)) {
      this.handleProtocolError(new McpTransportError('MCP 服务端响应不是对象'));
      return;
    }

    const id = msg.id;
    if (typeof id !== 'number') return;
    const waiter = this.pending.get(id);
    if (!waiter) return;

    if (isPlainObject(msg.error)) {
      const code = typeof msg.error.code === 'number' ? msg.error.code : 'unknown';
      const message =
        typeof msg.error.message === 'string' ? msg.error.message : 'unknown error';
      this.settlePending(
        id,
        new McpTransportError(`MCP ${waiter.method} 返回错误 (${code}): ${message}`),
      );
      return;
    }

    this.pending.delete(id);
    clearTimeout(waiter.timer);
    waiter.resolve(msg as unknown as JsonRpcResponse);
  }

  /** 协议/进程级错误：拒绝所有等待中的请求并清理子进程，下次调用会重新启动 */
  private handleProtocolError(err: McpTransportError): void {
    this.failAllPending(err);
    this.disposeChild();
  }

  private disposeChild(): void {
    this.startPromise = null;
    const child = this.child;
    this.child = null;
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    if (!child || child.exitCode !== null) return;
    try {
      child.stdin.destroy();
      child.kill();
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 进程可能已经退出
        }
      }, 1500);
      timer.unref?.();
    } catch {
      // 进程可能已经退出
    }
  }

  private settlePending(id: number, err: Error): void {
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    clearTimeout(waiter.timer);
    waiter.reject(err);
  }

  private failAllPending(err: Error): void {
    for (const [id, waiter] of this.pending.entries()) {
      this.pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  private asTransportError(err: unknown): McpTransportError {
    if (err instanceof McpTransportError) return err;
    const stderr = this.stderrText.trim();
    const suffix = stderr ? `; stderr: ${stderr}` : '';
    return new McpTransportError(`MCP stdio 传输失败: ${messageOf(err)}${suffix}`);
  }
}

/* ============================ 通道工厂与统一入口 ============================ */

export function resolveHospitalTransport(): HospitalTransport {
  return process.env.MCP_TRANSPORT === 'stdio' ? 'stdio' : 'inproc';
}

export function createHospitalClient(
  transport: HospitalTransport,
  options: StdioClientOptions = {},
): HospitalToolClient {
  return transport === 'stdio'
    ? new StdioHospitalClient(options)
    : new InprocHospitalClient();
}

let singleton: HospitalToolClient | null = null;
// stdio 降级后记住，避免每次调用都重复 spawn 失败、重复 warn
let degradedToInproc = false;

export function getHospitalClient(): HospitalToolClient {
  const transport = resolveHospitalTransport();
  if (singleton && singleton.transport !== transport) {
    const old = singleton;
    singleton = null;
    void old.close().catch(() => undefined);
  }
  if (!singleton) {
    singleton = createHospitalClient(transport);
  }
  return singleton;
}

/** 测试用：关闭并丢弃当前单例，同时清除降级标记 */
export async function resetHospitalClientForTests(): Promise<void> {
  const old = singleton;
  singleton = null;
  degradedToInproc = false;
  if (old) {
    await old.close().catch(() => undefined);
  }
}

/**
 * 上层统一调用入口。
 *
 * <p>stdio 传输层失败（启动失败 / 握手失败 / 坏 JSON / 超时 / 子进程退出）时
 * 记录一次 warn 并降级到 inproc 重新调用；工具自身返回的 error 是业务结果，
 * 原样返回，不重试。
 */
export async function callHospitalTool<T = unknown>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult<T>> {
  const client = getHospitalClient();
  if (client.transport === 'inproc') {
    return (await client.callTool(name, args)) as ToolResult<T>;
  }
  if (degradedToInproc) {
    const fallback = createHospitalClient('inproc');
    return (await fallback.callTool(name, args)) as ToolResult<T>;
  }

  try {
    return (await client.callTool(name, args)) as ToolResult<T>;
  } catch (err) {
    if (!(err instanceof McpTransportError)) throw err;
    degradedToInproc = true;
    console.warn(`[mcp-client] stdio 传输失败，降级到 inproc: ${err.message}`);
    await client.close().catch(() => undefined);
    const fallback = createHospitalClient('inproc');
    return (await fallback.callTool(name, args)) as ToolResult<T>;
  }
}
