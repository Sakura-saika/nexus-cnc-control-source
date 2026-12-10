import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import ts from 'typescript';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { signApproval, verifyApproval } from '../agent/approval-proof.mjs';

const directory = await mkdtemp(join(tmpdir(), 'nexus-mcp-tests-'));
for (const name of ['operation-context', 'fleet', 'fleet-demo', 'gcode', 'program-text', 'mcp-tools', 'mcp-server']) {
  const source = await readFile(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
    .replace(/from "(\.\/[^".]+)"/g, 'from "$1.mjs"')
    .replace(/from "\.\.\/agent\/approval-proof\.mjs"/g, `from ${JSON.stringify(new URL('../agent/approval-proof.mjs', import.meta.url).href)}`)
    .replace(/from "(zod|@modelcontextprotocol\/sdk\/[^\"]+)"/g, (_, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
  await writeFile(join(directory, `${name}.mjs`), output);
}
after(() => rm(directory, { recursive: true }));
const { platformTools } = await import(pathToFileURL(join(directory, 'mcp-tools.mjs')));
const { authenticateMcp, handlePlatformMcp, publicMcpMetadata } = await import(pathToFileURL(join(directory, 'mcp-server.mjs')));
const { createDemoFleet } = await import(pathToFileURL(join(directory, 'fleet-demo.mjs')));
const { createFleetJob } = await import(pathToFileURL(join(directory, 'fleet.mjs')));
const environment = { PLATFORM_MCP_TOKEN: 'test-external-token-with-distinct-identity', PLATFORM_MCP_AGENT_TOKEN: 'test-internal-token-with-distinct-identity', AGENT_SERVICE_TOKEN: 'test-human-approval-signing-secret-distinct-from-bearer' };
const access = { context: { actor: '外部 MCP 客户端', source: 'mcp', clientId: 'external-mcp' }, liveWrite: false };
function servicesFixture() {
  const state = { ...createDemoFleet(), mode: 'demo', gatewayConfigured: false, capturedAt: new Date().toISOString() };
  const calls = [];
  return { state, calls, services: {
    async readPlatform(mode) { calls.push({ read: mode }); return { ...state, mode }; },
    async executePlatform(input, context) {
      calls.push({ input, context });
      if (input.action === 'createJob') {
        createFleetJob(state, input, input.mode, new Date().toISOString(), context);
      }
      return state;
    },
    async readMachineEngineering(input) { calls.push({ engineering: input }); return { ...input, errors: {}, capabilities: {} }; },
    async executeMachineOperation(input, context) { calls.push({ input, context }); return { ok: true }; },
  } };
}
const invoke = (name, input, services, identity = access) => platformTools.find((tool) => tool.name === name).invoke(input, services, identity);
function request(method, body, token = environment.PLATFORM_MCP_TOKEN, headers = {}) {
  return new Request('http://localhost:3000/api/mcp', { method, headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

test('MCP authenticates fixed server identities and rejects cross-origin or missing credentials', async () => {
  assert.equal(authenticateMcp(request('POST', {}, ''), environment).status, 401);
  assert.equal(authenticateMcp(request('POST', {}, 'wrong'), environment).status, 401);
  assert.equal(authenticateMcp(request('POST', {}), {}).status, 503);
  assert.equal(authenticateMcp(request('POST', {}, environment.PLATFORM_MCP_TOKEN, { origin: 'https://attacker.example' }), environment).status, 403);
  const internal = authenticateMcp(request('POST', {}, environment.PLATFORM_MCP_AGENT_TOKEN, { 'x-nexus-session-id': 'session_123' }), environment);
  assert.equal(internal.context.source, 'agent');
  assert.equal(internal.context.clientId, 'nexus-agent');
  assert.equal(internal.context.sessionId, 'session_123');
  assert.equal(internal.liveWrite, false);
  assert.equal(authenticateMcp(request('POST', {}, environment.PLATFORM_MCP_TOKEN, { 'x-nexus-session-id': 'invalid/session' }), environment).status, 400);
  assert.equal(authenticateMcp(request('POST', {}), { PLATFORM_MCP_TOKEN: 'same', PLATFORM_MCP_AGENT_TOKEN: 'same' }).status, 503);
});

test('tool schemas reject caller identity, implicit environment, absent idempotency, and oversized lists', async () => {
  const { services, calls } = servicesFixture();
  await assert.rejects(invoke('groups_create', { mode: 'demo', requestId: 'unique-request', group: 'A', actor: '操作员' }, services), /Unrecognized key/);
  await assert.rejects(invoke('groups_create', { mode: 'demo', group: 'A' }, services), /requestId/);
  await assert.rejects(invoke('machines_list', {}, services), /mode/);
  await assert.rejects(invoke('machines_list', { mode: 'demo', limit: 101 }, services), /100/);
  assert.equal(calls.length, 0);
});

test('live writes are blocked before reaching any service while reads remain available', async () => {
  const { services, calls } = servicesFixture();
  await assert.rejects(invoke('programs_approve', { mode: 'live', requestId: 'unique-request', id: 'p1', expectedVersion: 1 }, services), /仅可读取真实设备/);
  assert.equal(calls.length, 0);
  await invoke('machines_list', { mode: 'live' }, services);
  assert.deepEqual(calls, [{ read: 'live' }]);
});

test('lists omit program bodies and return bounded paging', async () => {
  const { services } = servicesFixture();
  const programs = await invoke('programs_list', { mode: 'demo', limit: 1 }, services);
  assert.equal(programs.items.length, 1); assert.equal(programs.nextOffset, 1);
  assert.equal(Object.hasOwn(programs.items[0], 'content'), false);
  const machines = await invoke('machines_list', { mode: 'demo', status: 'offline', limit: 10 }, services);
  assert.ok(machines.items.every((machine) => machine.status === 'offline'));
});

test('submission returns an asynchronous job receipt and preserves identity and idempotency key', async () => {
  const { services, state, calls } = servicesFixture();
  const input = { mode: 'demo', requestId: 'mcp-job-request', command: 'deploy', machineIds: ['CNC-003'], programId: 'demo-p1', expectedProgramVersion: 3, reason: '验证统一任务下发' };
  const first = await invoke('operations_submit', input, services);
  const second = await invoke('operations_submit', input, services);
  assert.equal(first.jobId, second.jobId); assert.equal(state.jobs.length, 1);
  assert.equal(first.tasks[0].status, 'queued'); assert.match(first.message, /受理视为执行完成/);
  assert.equal(calls[0].context.clientId, 'external-mcp');
  assert.equal(calls[0].context.requestId, input.requestId);
  assert.equal(Object.hasOwn(first, 'content'), false);
  await assert.rejects(invoke('operations_submit', { ...input, expectedProgramVersion: undefined }, services), /expectedProgramVersion/);
});

test('Agent reconciliation is informational and cannot clear uncertain tasks', async () => {
  const { services, state, calls } = servicesFixture();
  state.jobs = [{ id: 'uncertain-job', requestId: 'old-request', command: 'deploy', createdAt: new Date().toISOString(), reason: '待核对结果', tasks: [{ machineId: 'CNC-003', machineName: 'test', status: 'uncertain', message: '回读超时' }] }];
  const result = await invoke('jobs_reconciliation', { mode: 'demo', jobId: 'uncertain-job' }, services);
  assert.equal(result.requiresLocalHuman, true); assert.equal(result.tasks.length, 1);
  assert.equal(state.jobs[0].tasks[0].status, 'uncertain');
  assert.ok(calls.every((call) => call.read));
  assert.equal(platformTools.some((tool) => /acknowledge/.test(tool.name)), false);
});

test('public tool metadata contains schemas and policy but no credential values', () => {
  const metadata = publicMcpMetadata(environment);
  const serialized = JSON.stringify(metadata);
  assert.ok(metadata.tools.length >= 25);
  assert.equal(metadata.policy.liveWrite, true);
  assert.equal(metadata.policy.liveWriteRequiresConfirmation, true);
  assert.equal(metadata.policy.externalLiveWrite, false);
  assert.equal(metadata.approvalConfigured, true);
  for (const token of Object.values(environment)) assert.equal(serialized.includes(token), false);
  const write = metadata.tools.find((tool) => tool.name === 'operations_submit');
  assert.ok(write.inputSchema.required.includes('requestId'));
  assert.equal(write.inputSchema.additionalProperties, false);
});

test('official MCP client initializes, discovers and invokes platform tools over stateless HTTP', async () => {
  const { services, calls } = servicesFixture();
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3000/api/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${environment.PLATFORM_MCP_TOKEN}` } },
    fetch: (url, init) => handlePlatformMcp(new Request(url, init), environment, services),
  });
  const client = new Client({ name: 'protocol-regression-client', version: '1.0.0' });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.ok(listed.tools.some((tool) => tool.name === 'operations_submit'));
    const read = await client.callTool({ name: 'machines_list', arguments: { mode: 'demo', limit: 2 } });
    assert.equal(read.structuredContent.items.length, 2);
    const blocked = await client.callTool({ name: 'groups_create', arguments: { mode: 'live', requestId: 'denied-request', group: 'A' } });
    assert.equal(blocked.isError, true);
    assert.equal(calls.some((call) => call.input), false);
  } finally { await client.close(); }
});

test('HTTP body limits and unsupported session methods are enforced before tools run', async () => {
  const { services, calls } = servicesFixture();
  const tooLarge = await handlePlatformMcp(request('POST', { padding: 'x'.repeat(1_200_001) }), environment, services);
  assert.equal(tooLarge.status, 413);
  const get = await handlePlatformMcp(request('GET'), environment, services);
  assert.equal(get.status, 405);
  assert.equal(calls.length, 0);
});

const proofInput = { mode: 'live', requestId: 'approved-request-123', group: ' 车间 A ' };
const approvalContext = { secret: environment.AGENT_SERVICE_TOKEN, sessionId: 'approval-session', toolName: 'groups_create', arguments: proofInput, approvalId: 'approval-123' };

test('approval proofs bind all arguments, identity and expiry without embedding program bodies', async () => {
  const proof = await signApproval({ ...approvalContext, expiresAt: Date.now() + 60_000 });
  const verified = await verifyApproval({ ...approvalContext, proof });
  assert.equal(verified.approvalId, 'approval-123');
  assert.equal(proof.includes('车间'), false);
  for (const changed of [
    { sessionId: 'another-session' }, { toolName: 'groups_assign' },
    { arguments: { ...proofInput, mode: 'demo' } },
    { arguments: { ...proofInput, requestId: 'another-request' } },
    { arguments: { ...proofInput, group: '车间 B' } },
    { secret: environment.PLATFORM_MCP_AGENT_TOKEN },
    { proof: `${proof.slice(0, -8)}AAAAAAAA` },
    { now: Date.now() + 120_000 },
  ]) await assert.rejects(verifyApproval({ ...approvalContext, proof, ...changed }), /确认/);
  await assert.rejects(signApproval({ ...approvalContext, expiresAt: Date.now() + 180_000 }), /两分钟/);
  await assert.rejects(signApproval({ ...approvalContext, secret: 'short', expiresAt: Date.now() + 60_000 }), /独立密钥/);
  const largeArguments = { mode: 'live', requestId: 'program-request', content: 'G01 X1\n'.repeat(120_000) };
  const compact = await signApproval({ ...approvalContext, arguments: largeArguments, expiresAt: Date.now() + 60_000 });
  assert.ok(compact.length < 1024);
  await verifyApproval({ ...approvalContext, arguments: largeArguments, proof: compact });
  const deployment = { mode: 'live', command: 'deploy', machineIds: ['CNC-001', 'CNC-002'], programId: 'approved-program', expectedProgramVersion: 4, requestId: 'deployment-request', reason: '确认下发指定版本' };
  const deploymentProof = await signApproval({ ...approvalContext, toolName: 'operations_submit', arguments: deployment, expiresAt: Date.now() + 60_000 });
  for (const change of [{ command: 'start' }, { machineIds: ['CNC-003'] }, { programId: 'other-program' }, { expectedProgramVersion: 5 }]) {
    await assert.rejects(verifyApproval({ ...approvalContext, toolName: 'operations_submit', arguments: { ...deployment, ...change }, proof: deploymentProof }), /重新确认/);
  }
  await verifyApproval({ ...approvalContext, toolName: 'operations_submit', arguments: Object.fromEntries(Object.entries(deployment).reverse()), proof: deploymentProof });
});

test('an Agent cannot bypass operation confirmation with an injected blanket liveWrite flag', async () => {
  const { services, calls } = servicesFixture();
  const agentAccess = { context: { actor: '内置 CNC Agent', source: 'agent', clientId: 'nexus-agent', sessionId: 'approval-session' }, liveWrite: true };
  await assert.rejects(invoke('groups_create', proofInput, services, agentAccess), /二次确认/);
  await assert.rejects(invoke('operations_submit', { mode: 'demo', requestId: 'must-confirm-demo', command: 'reset', machineIds: ['CNC-003'], reason: '演示复位验证' }, services, agentAccess), /二次确认/);
  assert.equal(calls.length, 0);
});

test('official internal MCP client requires signed human approval and records the approved identity', async () => {
  const { services, calls, state } = servicesFixture();
  let proof; let sessionId = approvalContext.sessionId;
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3000/api/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${environment.PLATFORM_MCP_AGENT_TOKEN}` } },
    fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('x-nexus-session-id', sessionId);
      if (proof) headers.set('x-nexus-approval', proof);
      return handlePlatformMcp(new Request(url, { ...init, headers }), environment, services);
    },
  });
  const client = new Client({ name: 'approval-regression-client', version: '1.0.0' });
  try {
    await client.connect(transport);
    const missing = await client.callTool({ name: 'groups_create', arguments: proofInput });
    assert.equal(missing.isError, true);
    proof = await signApproval({ ...approvalContext, expiresAt: Date.now() + 60_000 });
    const changed = await client.callTool({ name: 'groups_create', arguments: { ...proofInput, group: 'changed target' } });
    assert.equal(changed.isError, true);
    sessionId = 'another-session';
    const wrongSession = await client.callTool({ name: 'groups_create', arguments: proofInput });
    assert.equal(wrongSession.isError, true);
    assert.equal(calls.some((call) => call.input), false);
    sessionId = approvalContext.sessionId;
    const accepted = await client.callTool({ name: 'groups_create', arguments: proofInput });
    assert.notEqual(accepted.isError, true);
    assert.equal(calls[0].input.group, '车间 A');
    assert.equal(calls[0].context.approvalId, 'approval-123');
    assert.equal(calls[0].context.source, 'agent');
    assert.equal(calls[0].context.requestId, proofInput.requestId);

    const operation = { mode: 'demo', requestId: 'approved-demo-reset', command: 'reset', machineIds: ['CNC-003'], reason: '操作员确认演示复位' };
    proof = undefined;
    const noConfirmation = await client.callTool({ name: 'operations_submit', arguments: operation });
    assert.equal(noConfirmation.isError, true);
    assert.equal(state.jobs.length, 0);
    proof = await signApproval({ ...approvalContext, toolName: 'operations_submit', arguments: operation, expiresAt: Date.now() + 60_000 });
    const submitted = await client.callTool({ name: 'operations_submit', arguments: operation });
    const retried = await client.callTool({ name: 'operations_submit', arguments: operation });
    assert.notEqual(submitted.isError, true);
    assert.equal(submitted.structuredContent.jobId, retried.structuredContent.jobId);
    assert.equal(state.jobs.length, 1);
    assert.equal(state.jobs[0].approvalId, 'approval-123');
  } finally { await client.close(); }
});

test('MCP approval cannot use a bearer token as its signing secret or authorize external live writes', async () => {
  const { services, calls } = servicesFixture();
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: approvalContext.toolName, arguments: proofInput } };
  const proof = await signApproval({ ...approvalContext, expiresAt: Date.now() + 60_000 });
  for (const env of [
    { ...environment, AGENT_SERVICE_TOKEN: undefined },
    { ...environment, AGENT_SERVICE_TOKEN: environment.PLATFORM_MCP_AGENT_TOKEN },
    { ...environment, AGENT_SERVICE_TOKEN: environment.PLATFORM_MCP_TOKEN },
  ]) {
    const result = await handlePlatformMcp(request('POST', body, environment.PLATFORM_MCP_AGENT_TOKEN, { 'x-nexus-session-id': approvalContext.sessionId, 'x-nexus-approval': proof }), env, services);
    assert.equal((await result.json()).result.isError, true);
  }
  const external = await handlePlatformMcp(request('POST', body, environment.PLATFORM_MCP_TOKEN, { 'x-nexus-session-id': approvalContext.sessionId, 'x-nexus-approval': proof }), environment, services);
  assert.equal((await external.json()).result.isError, true);
  assert.equal(calls.length, 0);
});
