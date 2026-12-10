import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';
import { createAgentHost } from '../agent/server.mjs';
import { defaults } from '../agent/store.mjs';

const token = 'integration-agent-approval-secret-at-least-32-characters';
const mcpToken = 'integration-distinct-internal-mcp-token-at-least-32-characters';
const environment = { AGENT_SERVICE_TOKEN: token, PLATFORM_MCP_AGENT_TOKEN: mcpToken, PLATFORM_MCP_TOKEN: 'integration-distinct-external-mcp-token-at-least-32-characters' };

function call(host, method, url, value) {
  return new Promise((resolve, reject) => {
    const request = Readable.from([Buffer.from(JSON.stringify(value ?? {}))]);
    Object.assign(request, { method, url, headers: { authorization: `Bearer ${token}` } });
    const response = { status: 0, writeHead(status) { this.status = status; }, end(data) { try { resolve({ status: this.status, data: JSON.parse(data) }); } catch (error) { reject(error); } } };
    host.server.emit('request', request, response);
  });
}

async function until(check, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${label}`);
}

async function loadPlatform(directory) {
  for (const name of ['operation-context', 'fleet', 'fleet-demo', 'gcode', 'program-text', 'mcp-tools', 'mcp-server']) {
    const source = await readFile(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
    const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
      .replace(/from "(\.\/[^".]+)"/g, 'from "$1.mjs"')
      .replace(/from "\.\.\/agent\/approval-proof\.mjs"/g, `from ${JSON.stringify(new URL('../agent/approval-proof.mjs', import.meta.url).href)}`)
      .replace(/from "(zod|@modelcontextprotocol\/sdk\/[^\"]+)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
    await writeFile(join(directory, `${name}.mjs`), output);
  }
  return {
    ...await import(pathToFileURL(join(directory, 'mcp-server.mjs'))),
    ...await import(pathToFileURL(join(directory, 'fleet-demo.mjs'))),
    ...await import(pathToFileURL(join(directory, 'fleet.mjs'))),
  };
}

test('actual Pi, Agent host and MCP require UI approval before a live deployment and retain audited exact targets', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'nexus-approved-pi-integration-'));
  const nativeFetch = globalThis.fetch;
  let host;
  t.after(async () => {
    await host?.close();
    globalThis.fetch = nativeFetch;
    await rm(directory, { recursive: true, force: true });
  });
  const { handlePlatformMcp, createDemoFleet, createFleetJob } = await loadPlatform(directory);
  // These are deterministic fixtures only. The real tool registry, shared rules,
  // transport, proof verification, Pi runtime and UI-decision endpoint all run.
  const state = { ...createDemoFleet(), mode: 'live', gatewayConfigured: true, capturedAt: new Date().toISOString() };
  const writes = []; const protocolCalls = []; const modelPayloads = [];
  const services = {
    async readPlatform(mode) { return { ...state, mode }; },
    async executePlatform(input, context) {
      writes.push({ input: structuredClone(input), context: structuredClone(context) });
      assert.equal(input.action, 'createJob');
      createFleetJob(state, input, input.mode, new Date().toISOString(), context);
      return state;
    },
    async readMachineEngineering() { throw new Error('Unexpected engineering fixture call'); },
    async executeMachineOperation() { throw new Error('Unexpected machine fixture call'); },
  };
  const deployment = { mode: 'live', command: 'deploy', machineIds: ['CNC-003', 'CNC-006'], programId: 'demo-p1', expectedProgramVersion: 3, reason: '人工核对后下发指定程序版本' };
  globalThis.fetch = async (url, init) => {
    const request = new Request(url, init);
    if (request.url === 'http://platform.test/api/mcp') {
      assert.equal(request.headers.get('authorization'), `Bearer ${mcpToken}`);
      const body = await request.clone().json();
      if (body.method === 'tools/call') protocolCalls.push({ name: body.params.name, arguments: body.params.arguments, sessionId: request.headers.get('x-nexus-session-id'), approval: request.headers.get('x-nexus-approval') });
      return handlePlatformMcp(request, environment, services);
    }
    assert.equal(request.url, 'http://127.0.0.1:11435/v1/chat/completions', 'the fixture must not access external model endpoints');
    const payload = await request.json();
    modelPayloads.push(payload);
    const scenario = JSON.stringify(payload.messages.find((message) => message.role === 'user')?.content).includes('拒绝场景') ? 'reject' : 'approve';
    const results = payload.messages.filter((message) => message.role === 'tool');
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: `model-${scenario}`, object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    let delta; let finishReason;
    if (!results.length) {
      delta = { role: 'assistant', tool_calls: [{ index: 0, id: `call_${scenario}_deployment`, type: 'function', function: { name: 'operations_submit', arguments: JSON.stringify({ ...deployment, requestId: `approved-integration-${scenario}` }) } }] };
      finishReason = 'tool_calls';
    } else if (scenario === 'approve' && results.length === 1) {
      const receipt = JSON.parse(results[0].content);
      assert.ok(receipt.jobId, 'the actual MCP tool must return a job receipt after confirmation');
      delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'call_approved_receipt', type: 'function', function: { name: 'jobs_get', arguments: JSON.stringify({ mode: 'live', jobId: receipt.jobId }) } }] };
      finishReason = 'tool_calls';
    } else {
      delta = { role: 'assistant', content: scenario === 'reject' ? '**已取消**\n\n操作员拒绝，本次没有执行。' : '**任务已受理**\n\n| 设备 | 状态 |\n| --- | --- |\n| CNC-003 | 待执行 |\n| CNC-006 | 待执行 |\n\n尚未完成实际下发。' };
      finishReason = 'stop';
    }
    return new Response(chunk(delta) + chunk({}, finishReason) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  host = await createAgentHost({ directory: join(directory, 'agent'), token, mcpToken, mcpEndpoint: 'http://platform.test/api/mcp' });
  const saved = await call(host, 'PUT', '/settings', { ...defaults, model: 'fixture-model', baseUrl: 'http://127.0.0.1:11435/v1', apiKey: 'fixture-key', policy: 'confirm-control' });
  assert.equal(saved.status, 200);

  for (const decision of ['reject', 'approve']) {
    const session = (await call(host, 'POST', '/sessions', { mode: 'live' })).data;
    assert.equal((await call(host, 'POST', `/sessions/${session.id}/messages`, { text: `${decision === 'reject' ? '拒绝场景' : '确认场景'}：将 O1001 v3 下发到 CNC-003 和 CNC-006`, context: { machineIds: deployment.machineIds, page: 'machines' } })).status, 202);
    const approval = await until(async () => {
      const data = (await call(host, 'GET', `/sessions/${session.id}`)).data;
      if (!data.running && !data.messages.some((message) => message.approval)) throw new Error(`Pi ended before approval: ${JSON.stringify(data.messages)}`);
      return data.messages.find((message) => message.approval?.status === 'pending')?.approval;
    }, `${decision} confirmation`);
    assert.equal(writes.length, 0, 'neither model text nor preview may trigger a write before UI decision');
    assert.deepEqual(approval.arguments, { ...deployment, requestId: `approved-integration-${decision}` });
    assert.deepEqual(approval.preview.targets.map((target) => target.machineId), deployment.machineIds);
    assert.ok(approval.preview.targets.every((target) => target.allowed));
    assert.equal(approval.preview.program.version, 3);
    assert.equal(protocolCalls.filter((item) => item.sessionId === session.id).at(-1).name, 'operations_preview');
    assert.equal(protocolCalls.some((item) => item.name === 'operations_submit'), false);

    assert.equal((await call(host, 'POST', `/sessions/${session.id}/approvals/${approval.id}`, { decision })).status, 200);
    const final = await until(async () => { const data = (await call(host, 'GET', `/sessions/${session.id}`)).data; return !data.running && data; }, `${decision} completion`);
    assert.equal(final.messages.find((message) => message.approval)?.approval.status, decision === 'reject' ? 'rejected' : 'approved');
    assert.ok(final.messages.some((message) => message.role === 'assistant' && message.text.startsWith('**')));
    assert.equal(writes.length, decision === 'reject' ? 0 : 1);
    assert.equal(JSON.stringify(final).includes(token), false);
    if (decision === 'approve') {
      assert.equal(writes[0].context.approvalId, approval.id);
      assert.equal(writes[0].context.sessionId, session.id);
      assert.equal(writes[0].context.source, 'agent');
      assert.deepEqual(writes[0].input.machineIds, deployment.machineIds);
      assert.equal(writes[0].input.expectedProgramVersion, 3);
      assert.equal(state.jobs.length, 1);
      assert.equal(state.jobs[0].approvalId, approval.id);
      assert.ok(state.jobs[0].tasks.every((task) => task.status === 'queued'));
      assert.equal(state.events[0].approvalId, approval.id);
      const submitted = protocolCalls.filter((item) => item.name === 'operations_submit');
      assert.equal(submitted.length, 1);
      assert.ok(submitted[0].approval, 'the actual runtime must attach the host-generated proof');
      assert.equal(JSON.stringify(final).includes(submitted[0].approval), false, 'approval credentials must not enter UI history');
      assert.equal(protocolCalls.find((item) => item.name === 'jobs_get').approval, null, 'credentials must be scoped to a single tool invocation');
      assert.ok(final.messages.some((message) => message.role === 'assistant' && message.text.includes('| CNC-003 | 待执行 |')));
    }
  }
  assert.equal(modelPayloads.length, 5);
});
