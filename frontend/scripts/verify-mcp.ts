/* ------------------------------------------------------------------
 * pnpm verify:mcp —— 真实子进程 MCP stdio 握手验证脚本
 *
 * 启动 `server/mcp/stdio-server.ts` 子进程，走标准 MCP 2024-11-05
 * 换行分隔 JSON-RPC 2.0 握手：
 *   initialize -> notifications/initialized -> tools/list -> tools/call (list_hospitals)
 * 并打印清晰交互记录，最后干净关闭子进程。
 * ------------------------------------------------------------------ */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

interface JsonRpcResponse {
  jsonrpc: string;
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.killed) return;

  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolveStop();
    }, 1500);

    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });

    child.stdin.end();
    child.kill();
  });
}

async function main(): Promise<number> {
  const frontendDir = resolve(import.meta.dirname, '..');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'server/mcp/stdio-server.ts'],
    {
      cwd: frontendDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );

  const stderrChunks: string[] = [];
  child.stderr.setEncoding('utf-8');
  child.stderr.on('data', (chunk: string) => stderrChunks.push(chunk));

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map<
    number,
    { resolve: (res: JsonRpcResponse) => void; reject: (err: Error) => void }
  >();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(trimmed) as JsonRpcResponse;
    } catch (err) {
      for (const p of pending.values()) {
        p.reject(new Error(`Invalid JSON from server stdout: ${trimmed} (${String(err)})`));
      }
      pending.clear();
      return;
    }

    if (typeof msg.id === 'number') {
      const waiter = pending.get(msg.id);
      if (waiter) {
        pending.delete(msg.id);
        waiter.resolve(msg);
      }
    }
  });

  child.once('exit', (code, signal) => {
    for (const [id, waiter] of pending.entries()) {
      waiter.reject(
        new Error(
          `MCP server exited unexpectedly (code=${code}, signal=${signal}) while waiting for id=${id}`,
        ),
      );
    }
    pending.clear();
  });

  const sendNotification = (method: string, params?: Record<string, unknown>) => {
    const payload = params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
    const line = JSON.stringify(payload);
    console.log(`→ [notify] ${line}`);
    child.stdin.write(`${line}\n`);
  };

  const sendRequest = (
    id: number,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<JsonRpcResponse> => {
    const payload =
      params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params };
    const line = JSON.stringify(payload);
    console.log(`→ [req #${id}] ${line}`);

    return new Promise<JsonRpcResponse>((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectReq(new Error(`Timeout waiting for response to ${method} (#${id})`));
      }, 10_000);

      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          console.log(`← [res #${id}] ${JSON.stringify(res)}`);
          resolveReq(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          rejectReq(err);
        },
      });

      child.stdin.write(`${line}\n`);
    });
  };

  try {
    console.log('\n智诊通 · MCP stdio 握手验证\n');

    // 1. initialize
    const initRes = await sendRequest(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'verify-mcp', version: '0.1.0' },
    });
    assert(!initRes.error, `initialize returned error: ${JSON.stringify(initRes.error)}`);
    const initResult = initRes.result as {
      protocolVersion?: string;
      capabilities?: { tools?: unknown };
      serverInfo?: { name?: string; version?: string };
    };
    assert(
      initResult?.protocolVersion === '2024-11-05',
      `Expected protocolVersion 2024-11-05, got ${String(initResult?.protocolVersion)}`,
    );
    assert(Boolean(initResult?.capabilities?.tools), 'Expected capabilities.tools');

    // 2. notifications/initialized
    sendNotification('notifications/initialized');

    // 3. tools/list
    const listRes = await sendRequest(2, 'tools/list');
    assert(!listRes.error, `tools/list returned error: ${JSON.stringify(listRes.error)}`);
    const listResult = listRes.result as { tools?: Array<{ name: string }> };
    assert(Array.isArray(listResult?.tools), 'tools/list result.tools must be an array');
    assert(
      listResult.tools.length === 4,
      `Expected 4 hospital tools, got ${listResult.tools.length}`,
    );

    // 4. tools/call list_hospitals
    const callRes = await sendRequest(3, 'tools/call', {
      name: 'list_hospitals',
      arguments: {},
    });
    assert(!callRes.error, `tools/call returned JSON-RPC error: ${JSON.stringify(callRes.error)}`);
    const callResult = callRes.result as {
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
    };
    assert(
      Array.isArray(callResult?.content) && callResult.content.length > 0,
      'tools/call must return non-empty content',
    );
    const firstContent = callResult.content[0];
    assert(firstContent?.type === 'text' && typeof firstContent.text === 'string', 'content[0] must be text');
    const parsedToolPayload = JSON.parse(firstContent.text) as { status?: string; reason?: string };
    assert(
      typeof parsedToolPayload.status === 'string',
      `content[0].text must be valid ToolResult JSON, got ${firstContent.text}`,
    );
    if (callResult.isError) {
      assert(
        parsedToolPayload.status === 'error',
        'isError: true must correspond to status: error',
      );
      console.log(
        `ℹ backend offline/error handled gracefully as valid MCP tool response (reason=${String(parsedToolPayload.reason)})`,
      );
    }

    console.log(
      `\n✔ MCP handshake verified: protocol=2024-11-05, tools=[${listResult.tools
        .map((t) => t.name)
        .join(', ')}]\n`,
    );
    return 0;
  } catch (err) {
    console.error(`\n✘ MCP verification failed: ${err instanceof Error ? err.message : String(err)}`);
    if (stderrChunks.length > 0) {
      console.error(`Server stderr:\n${stderrChunks.join('')}`);
    }
    return 1;
  } finally {
    rl.close();
    await stopChild(child);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(err);
    process.exitCode = 1;
  },
);
