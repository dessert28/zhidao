/* ------------------------------------------------------------------
 * pnpm verify:mcp-client —— MCP stdio 真客户端链路验证脚本
 *
 * 以 MCP_TRANSPORT=stdio 使用 `server/mcp/client.ts` 真实 spawn 子进程：
 *   initialize -> notifications/initialized -> tools/list -> tools/call
 * 并跑一遍 makeScheduler()，验证 Scheduler -> MCP Client -> MCP Server -> 院方。
 * 后端未启动时工具如实返回 unreachable，但链路握手成功即视为验证通过。
 * ------------------------------------------------------------------ */

import { getHospitalClient, resetHospitalClientForTests } from '../server/mcp/client.js';
import { makeScheduler } from '../server/agents/scheduler.js';
import type { AgentInput } from '@shared/types/contract';

const HOSPITAL_TOOL_COUNT = 4;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function main(): Promise<number> {
  process.env.MCP_TRANSPORT = 'stdio';
  await resetHospitalClientForTests();

  const client = getHospitalClient();
  assert(client.transport === 'stdio', `Expected stdio transport, got ${client.transport}`);

  try {
    console.log('\n智诊通 · MCP stdio 客户端链路验证\n');
    console.log('→ initialize / tools/list ...');

    const tools = await client.listTools();
    assert(tools.length === HOSPITAL_TOOL_COUNT, `Expected ${HOSPITAL_TOOL_COUNT} tools, got ${tools.length}`);
    console.log(`← tools/list: [${tools.map((t) => t.name).join(', ')}]`);

    console.log('\n→ tools/call list_hospitals（直接走 stdio 客户端，验证真实链路）...');
    const toolResult = await client.callTool('list_hospitals', {});
    console.log(`← list_hospitals ToolResult: ${JSON.stringify(toolResult)}`);
    if (toolResult.status === 'error') {
      console.log(
        `ℹ 工具返回业务错误（reason=${toolResult.reason}），链路本身正常；后端未启动时属于预期`,
      );
    }

    console.log('\n→ Scheduler -> MCP Client -> MCP Server -> 院方 ...');
    const input: AgentInput = {
      turnId: 'verify-mcp-client',
      sessionId: 'verify-mcp-client',
      userId: 'verify-mcp-client',
      payload: { text: '挂内分泌科' },
      facts: {
        allergies: [],
        chronicConditions: [],
        currentMedications: [],
        bookingState: null,
      },
      memory: { window: [], summary: null, semanticHits: [] },
    };
    const output = await makeScheduler()(input);
    const caveats = output.events
      .filter((e) => e.type === 'caveat')
      .map((e) => ('text' in e ? e.text : ''))
      .filter(Boolean);
    console.log(`← Scheduler status=${output.status}`);
    for (const text of caveats) {
      console.log(`  caveat: ${text.replace(/\n/g, ' / ')}`);
    }

    console.log('\n✔ MCP stdio client chain verified\n');
    return 0;
  } catch (err) {
    console.error(
      `\n✘ MCP client verification failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await resetHospitalClientForTests();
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
