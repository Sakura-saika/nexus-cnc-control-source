import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, beforeEach } from 'node:test';
import ts from 'typescript';

// Real domain, service, HTTP adapters, executor and CAS persistence; only D1's
// transport and the physical gateway are fakes. No real CNC or workspace access.
const directory = await mkdtemp(join(tmpdir(), 'nexus-material-tests-'));
after(() => rm(directory, { recursive: true }));
const control = { rows: new Map(), catalog: null, inspections: 0, safeCalls: 0, legacyCalls: 0, readbacks: 0, wakeups: 0 };
const env = { INTEGRATION_CLIENTS: undefined, DB: {
  prepare(sql) {
    let args;
    return {
      bind(...values) { args = values; return this; },
      async first() { await Promise.resolve(); const row = control.rows.get(args[0]); return row ? { ...row } : null; },
      async run() {
        await Promise.resolve();
        if (sql.startsWith('INSERT')) { if (!control.rows.has(args[0])) control.rows.set(args[0], { version: 1, data: args[1] }); }
        if (sql.startsWith('UPDATE')) {
          const row = control.rows.get(args[1]);
          if (row.version !== args[2]) return { meta: { changes: 0 } };
          control.rows.set(args[1], { version: row.version + 1, data: args[0] });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
    };
  },
} };
globalThis.__materialTest = { control, env };
const files = ['fleet', 'fleet-demo', 'gcode', 'program-text', 'operation-context', 'material-dispatch', 'integration-auth', 'material-http', 'material-service', 'fleet-executor'].map(name => [`lib/${name}.ts`, name]);
files.push(['db/fleet.ts', 'fleet-db'], ['app/api/materials/route.ts', 'local-route'], ['app/api/integrations/v1/dispatches/route.ts', 'external-route']);
for (const [input, name] of files) {
  const source = await readFile(new URL(`../${input}`, import.meta.url), 'utf8');
  let output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  output = output.replaceAll('from "cloudflare:workers"', 'from "./env.mjs"').replaceAll('"@/db/fleet"', '"./fleet-db.mjs"').replaceAll('"@/db"', '"./db-index.mjs"');
  output = output.replace(/"(?:@\/lib\/|\.\/)([^"/.]+)"/g, '"./$1.mjs"');
  await writeFile(join(directory, `${name}.mjs`), output);
}
await writeFile(join(directory, 'env.mjs'), 'export const env = globalThis.__materialTest.env;');
await writeFile(join(directory, 'fleet-server.mjs'), 'export async function readLiveFleet() { return structuredClone(globalThis.__materialTest.control.catalog); }');
await writeFile(join(directory, 'fleet-runner-client.mjs'), 'export async function wakeFleetRunner() { const c = globalThis.__materialTest.control; c.wakeups++; if (c.wakeError) throw new Error("runner offline"); }');
await writeFile(join(directory, 'db-index.mjs'), `
const c = globalThis.__materialTest.control;
export async function getMachine(id) { const m = c.catalog.machines.find(m => m.id === id); return m && { ...m, gateway_machine_id: m.gatewayId, capabilities_json: JSON.stringify({ programWrite: m.programWrite, allowedProgramNumbers: m.allowedPrograms }) }; }
export async function getProgram(id) { const p = c.catalog.programs.find(p => p.id === id); return p && { ...p, o_number: p.oNumber }; }
export async function markProgramDeployed() {}
`);
await writeFile(join(directory, 'gateway.mjs'), `
const c = globalThis.__materialTest.control;
export async function readMachineSnapshot() { return { status: 'ready', mode: c.mode ?? 'EDIT', alarm: null }; }
export async function inspectMachineProgram() { c.inspections++; if (c.inspectError) throw new Error(c.inspectError); return c.inspection; }
export async function validateMachineProgramText() { if (c.textError) throw new Error(c.textError); return { ok: true, encodedBytes: 42, textProfile: { profileId: "a".repeat(64), codePage: 932, encodingName: "shift_jis", nonAsciiCommentsConfirmed: false, maxCommentBytes: 0, maxLineBytes: 0, validationVersion: 1 } }; }
export async function deployMachineProgramSafely() { c.safeCalls++; if (c.saveError) throw new Error(c.saveError); return c.saveResult; }
export async function deployMachineProgram() { c.legacyCalls++; throw new Error('Legacy write must not be called by material jobs'); }
export async function readMachineProgram() { c.readbacks++; return { content: c.readback ?? c.catalog.programs[0].content }; }
`);
const load = name => import(pathToFileURL(join(directory, `${name}.mjs`)));
const { createDemoFleet } = await load('fleet-demo');
const fleet = await load('fleet');
const domain = await load('material-dispatch');
const { programSha256 } = await load('gcode');
const { LOCAL_UI_CONTEXT: ui, operationFingerprint } = await load('operation-context');
const { readFleetState, mutateFleet } = await load('fleet-db');
const { materialMutation } = await load('material-service');
const local = await load('local-route');
const external = await load('external-route');
const { runLiveTask } = await load('fleet-executor');
let now, client, token;
beforeEach(async () => {
  now = new Date().toISOString();
  const state = createDemoFleet(now);
  state.programs[0].version = 1;
  state.machines = state.machines.filter(m => m.id === 'CNC-003');
  state.machinePrograms = []; state.jobs = []; state.material = { recipes: [], dispatches: [] };
  Object.assign(control, { catalog: structuredClone(state), inspections: 0, safeCalls: 0, legacyCalls: 0, readbacks: 0, wakeups: 0, mode: 'EDIT', inspectError: null, saveError: null, wakeError: false, readback: undefined, inspection: { safeDeploySupported: true, exists: false }, saveResult: { accepted: true, written: true } });
  control.rows.clear();
  for (const mode of ['demo', 'live']) control.rows.set(mode, { version: 1, data: JSON.stringify(state) });
  token = 'test-token-never-used-outside-unit-tests-123';
  client = { id: 'erp-test', name: 'ERP', enabled: true, mode: 'demo', tokenSha256: await hashText(token), machineAliases: { MC03: 'CNC-003' }, materialAliases: { EXT01: 'MAT-001' } };
  env.INTEGRATION_CLIENTS = undefined;
});
async function hashText(text) { return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex'); }
const stateOf = async (mode = 'demo') => (await readFleetState(mode)).state;
const requestInput = (overrides = {}) => ({ action: 'createDispatch', requestId: crypto.randomUUID(), machineId: 'CNC-003', materialCode: 'MAT-001', operationCode: 'OP10', ...overrides });
async function publish(mode = 'demo', overrides = {}) {
  return materialMutation(mode, { action: 'publishRecipe', name: '物料测试方案', machineId: 'CNC-003', materialCode: 'MAT-001', materialRevision: 'A', operationCode: 'OP10', programId: 'demo-p1', expectedVersion: 1, ...overrides }, ui);
}
async function createApproved(mode = 'live') {
  await publish(mode);
  const dispatch = await materialMutation(mode, requestInput(), ui);
  return materialMutation(mode, { action: 'approveDispatch', id: dispatch.id }, ui);
}
function apiRequest(input, credential = token) {
  return new Request('http://localhost/api/integrations/v1/dispatches', { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
}
function externalPayload(overrides = {}) { return { requestId: crypto.randomUUID(), machineNo: 'MC03', materialCode: 'EXT01', operationCode: 'OP10', ...overrides }; }

test('local flow works without integration config; concurrent confirmations create exactly one job; demo never selects or starts', async () => {
  await publish();
  const before = (await stateOf()).machines[0];
  const dispatch = await materialMutation('demo', requestInput(), ui);
  assert.equal(dispatch.status, 'awaiting_approval'); assert.equal((await stateOf()).jobs.length, 0);
  const results = await Promise.all([1, 2].map(() => materialMutation('demo', { action: 'approveDispatch', id: dispatch.id }, ui)));
  assert.equal(results[0].jobId, results[1].jobId);
  assert.equal((await stateOf()).jobs.length, 1);
  await mutateFleet('demo', s => fleet.executeDemoTask(s, results[0].jobId));
  const afterState = await stateOf(); const finished = afterState.material.dispatches[0];
  assert.equal(finished.status, 'succeeded'); assert.equal(finished.resultKind, 'written_and_verified');
  for (const key of ['program', 'status', 'mode', 'spindle', 'feed']) assert.equal(afterState.machines[0][key], before[key]);
  assert.equal(control.safeCalls, 0); assert.equal(control.legacyCalls, 0);
});
test('same request returns one immutable receipt; changed parameters conflict and concurrent new requests share device reservation', async () => {
  await publish(); const input = requestInput();
  const results = await Promise.all([1, 2].map(() => materialMutation('demo', input, ui)));
  assert.equal(results[0].id, results[1].id); assert.equal((await stateOf()).material.dispatches.length, 1);
  await assert.rejects(materialMutation('demo', { ...input, materialCode: 'DIFFERENT' }, ui), /requestId/);
  await assert.rejects(materialMutation('demo', requestInput(), ui), /设备有/);
});
test('ambiguous match is retained as rejected; exact revision and operation select one fixed version', async () => {
  await publish(); await publish('demo', { materialRevision: 'B' });
  const ambiguous = await materialMutation('demo', requestInput(), ui);
  assert.equal(ambiguous.status, 'rejected'); assert.match(ambiguous.message, /AMBIGUOUS/);
  const exact = await materialMutation('demo', requestInput({ materialRevision: 'B', operationCode: 'OP10' }), ui);
  assert.equal(exact.recipe.materialRevision, 'B'); assert.equal(exact.recipe.programVersion, 1);
  assert.equal(exact.recipe.sha256, await programSha256(control.catalog.programs[0].content));
});
test('editing a program invalidates confirmation and a previously queued material execution', async () => {
  const dispatch = await createApproved('demo');
  await mutateFleet('demo', s => { s.programs[0].version++; s.programs[0].content += '\n(EDIT)'; });
  await mutateFleet('demo', s => fleet.executeDemoTask(s, dispatch.jobId));
  assert.equal((await stateOf()).material.dispatches[0].status, 'blocked');
  assert.equal((await stateOf()).machinePrograms.length, 0);
  const stale = await materialMutation('demo', requestInput(), ui);
  assert.equal(stale.status, 'blocked');
});
test('pending material reserves device against direct jobs and maintenance; cancellation releases reservation', async () => {
  await publish(); const dispatch = await materialMutation('demo', requestInput(), ui);
  await assert.rejects(mutateFleet('demo', s => fleet.claimMaintenance(s, 'CNC-003', 'test', 'maintenance')), /物料派发/);
  const job = await mutateFleet('demo', s => fleet.createFleetJob(s, { requestId: crypto.randomUUID(), command: 'deploy', machineIds: ['CNC-003'], programId: 'demo-p1', reason: 'direct job test' }, 'demo'));
  assert.equal(job.tasks[0].status, 'blocked');
  await materialMutation('demo', { action: 'cancelDispatch', id: dispatch.id }, ui);
  const next = await materialMutation('demo', requestInput(), ui); assert.equal(next.status, 'awaiting_approval');
});
test('expiry, sequence watermark and disabled recipes block queued work without discarding idempotency receipts', async () => {
  await publish(); const input = requestInput({ dispatchSequence: 9 });
  const dispatch = await materialMutation('demo', input, ui);
  await mutateFleet('demo', s => { s.material.dispatches[0].expiresAt = new Date(Date.now() - 1).toISOString(); });
  assert.equal((await stateOf()).material.dispatches[0].status, 'expired');
  assert.equal((await materialMutation('demo', input, ui)).id, dispatch.id);
  await assert.rejects(materialMutation('demo', requestInput({ dispatchSequence: 8 }), ui), /序号/);
  const next = await materialMutation('demo', requestInput({ dispatchSequence: 10 }), ui);
  const approved = await materialMutation('demo', { action: 'approveDispatch', id: next.id }, ui);
  await materialMutation('demo', { action: 'disableRecipe', id: next.recipe.id }, ui);
  await mutateFleet('demo', s => fleet.executeDemoTask(s, approved.jobId));
  assert.equal((await stateOf()).material.dispatches[0].status, 'blocked');
});
test('demo blocks different existing content and recognizes identical content without rewriting it', async () => {
  const dispatch = await createApproved('demo');
  const p = control.catalog.programs[0];
  await mutateFleet('demo', s => s.machinePrograms.push({ machineId: 'CNC-003', oNumber: p.oNumber, content: 'DIFFERENT', modifiedAt: now }));
  await mutateFleet('demo', s => fleet.executeDemoTask(s, dispatch.jobId));
  assert.match((await stateOf()).material.dispatches[0].message, /PROGRAM_CONFLICT/);
  const next = await materialMutation('demo', requestInput(), ui);
  const approved = await materialMutation('demo', { action: 'approveDispatch', id: next.id }, ui);
  await mutateFleet('demo', s => { s.machinePrograms[0].content = p.content; s.machinePrograms[0].modifiedAt = 'unchanged'; });
  await mutateFleet('demo', s => fleet.executeDemoTask(s, approved.jobId));
  assert.equal((await stateOf()).material.dispatches[0].resultKind, 'already_present_verified');
  assert.equal((await stateOf()).machinePrograms[0].modifiedAt, 'unchanged');
});
test('external route authenticates, rejects spoofing and arbitrary target IDs, and returns only client-owned receipts', async () => {
  env.INTEGRATION_CLIENTS = JSON.stringify([client]); await publish();
  assert.equal((await external.POST(apiRequest(externalPayload(), 'bad'))).status, 401);
  for (const extra of [{ source: 'ui' }, { mode: 'live' }, { approvalId: 'fake' }, { machineId: 'CNC-003' }, { command: 'start' }, { programId: 'demo-p1' }])
    assert.equal((await external.POST(apiRequest(externalPayload(extra)))).status, 400);
  assert.equal((await external.POST(apiRequest(externalPayload({ machineNo: 'CNC-003' })))).status, 403);
  const input = externalPayload(); const response = await external.POST(apiRequest(input));
  assert.equal(response.status, 202); const result = await response.json();
  assert.equal(result.dispatch.status, 'awaiting_approval'); assert.equal(result.dispatch.source, 'integration'); assert.equal((await stateOf()).jobs.length, 0);
  const retry = await external.POST(apiRequest(input)); assert.equal((await retry.json()).dispatch.id, result.dispatch.id);
  const otherToken = token + '-other';
  env.INTEGRATION_CLIENTS = JSON.stringify([client, { ...client, id: 'other', tokenSha256: await hashText(otherToken) }]);
  const foreign = await external.GET(new Request(`http://localhost/api/integrations/v1/dispatches?requestId=${input.requestId}`, { headers: { authorization: `Bearer ${otherToken}` } }));
  assert.equal(foreign.status, 404);
});
test('new local and external requests require an explicit operation even when only one recipe exists', async () => {
  env.INTEGRATION_CLIENTS = JSON.stringify([client]); await publish();
  for (const operationCode of [undefined, '', ' ']) {
    const externalResponse = await external.POST(apiRequest(externalPayload({ operationCode })));
    assert.equal(externalResponse.status, 400);
    assert.equal((await externalResponse.json()).code, 'INVALID_INPUT');
    const localResponse = await local.POST(new Request('http://localhost/api/materials', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'demo', ...requestInput({ operationCode }) }) }));
    assert.equal(localResponse.status, 400);
  }
  assert.equal((await stateOf()).material.dispatches.length, 0);
  assert.equal((await stateOf()).jobs.length, 0);
});
test('external permissions are checked again at local approval; external callers cannot approve', async () => {
  env.INTEGRATION_CLIENTS = JSON.stringify([client]); await publish();
  const received = await (await external.POST(apiRequest(externalPayload()))).json();
  assert.equal((await external.POST(apiRequest({ action: 'approveDispatch', id: received.dispatch.id }))).status, 400);
  env.INTEGRATION_CLIENTS = JSON.stringify([{ ...client, enabled: false }]);
  await assert.rejects(materialMutation('demo', { action: 'approveDispatch', id: received.dispatch.id }, ui), /权限已撤销/);
  assert.equal((await stateOf()).jobs.length, 0);
});
test('cross-site local requests and non-UI publication are rejected', async () => {
  const response = await local.POST(new Request('http://localhost/api/materials', { method: 'POST', headers: { origin: 'http://attacker.invalid' }, body: JSON.stringify({ mode: 'demo', ...requestInput() }) }));
  assert.equal(response.status, 403);
  const state = await stateOf();
  assert.throws(() => domain.publishMaterialRecipe(state, {}, '', { actor: 'agent', source: 'agent', clientId: 'agent' }, now), /本地操作员/);
});
test('cancelling before claim cancels job; cancellation after claim cannot pretend to stop a CNC', async () => {
  const dispatch = await createApproved('demo');
  await materialMutation('demo', { action: 'cancelDispatch', id: dispatch.id }, ui);
  assert.equal((await stateOf()).jobs[0].tasks[0].status, 'cancelled');
  const next = await materialMutation('demo', requestInput(), ui);
  const approved = await materialMutation('demo', { action: 'approveDispatch', id: next.id }, ui);
  await mutateFleet('demo', s => fleet.claimTask(s, approved.jobId));
  await assert.rejects(materialMutation('demo', { action: 'cancelDispatch', id: next.id }, ui), /不能取消/);
});
test('failed runner scheduling leaves no partially linked job, then retry can commit', async () => {
  await publish(); const dispatch = await materialMutation('demo', requestInput(), ui);
  control.wakeError = true;
  await assert.rejects(materialMutation('demo', { action: 'approveDispatch', id: dispatch.id }, ui), /runner/);
  assert.equal((await stateOf()).jobs.length, 0); assert.equal((await stateOf()).material.dispatches[0].status, 'awaiting_approval');
  control.wakeError = false;
  assert.ok((await materialMutation('demo', { action: 'approveDispatch', id: dispatch.id }, ui)).jobId);
});
test('live material writes only via safe endpoint and requires matching readback', async () => {
  const dispatch = await createApproved(); await runLiveTask(dispatch.jobId);
  const s = await stateOf('live'); assert.equal(s.material.dispatches[0].status, 'succeeded');
  assert.equal(control.safeCalls, 1); assert.equal(control.legacyCalls, 0); assert.equal(control.readbacks, 1);
});
test('text incompatibility is a pre-write failure, never uncertain, with no physical call', async () => {
  const dispatch = await createApproved(); control.textError = '第 2 行、第 8 列：此机床尚未确认支持非 ASCII 注释';
  try {
    await runLiveTask(dispatch.jobId);
    assert.equal((await stateOf('live')).material.dispatches[0].status, 'failed');
    assert.equal(control.safeCalls, 0); assert.equal(control.legacyCalls, 0);
    assert.match((await stateOf('live')).jobs[0].tasks[0].message, /第 2 行/);
  } finally { delete control.textError; }
});
test('live same-number conflict and unsupported inspection stop before any write', async () => {
  const dispatch = await createApproved(); control.inspection = { safeDeploySupported: true, exists: true, sha256: 'different' };
  await runLiveTask(dispatch.jobId); assert.equal((await stateOf('live')).material.dispatches[0].status, 'failed'); assert.equal(control.safeCalls, 0);
  const next = await materialMutation('live', requestInput(), ui);
  const approved = await materialMutation('live', { action: 'approveDispatch', id: next.id }, ui);
  control.inspectError = '404: old gateway'; await runLiveTask(approved.jobId);
  assert.equal(control.safeCalls, 0); assert.equal(control.legacyCalls, 0);
});
test('live identical program is verified without overwrite; explicit no-write rejection is failed, not uncertain', async () => {
  const dispatch = await createApproved(); control.inspection = { safeDeploySupported: true, exists: true, sha256: dispatch.recipe.sha256 };
  control.saveResult = { accepted: true, written: false }; await runLiveTask(dispatch.jobId);
  assert.equal((await stateOf('live')).material.dispatches[0].resultKind, 'already_present_verified');
  const next = await materialMutation('live', requestInput(), ui);
  const approved = await materialMutation('live', { action: 'approveDispatch', id: next.id }, ui);
  control.saveResult = { accepted: false, written: false, error: 'PROGRAM_CONFLICT: appeared during preflight' }; await runLiveTask(approved.jobId);
  assert.equal((await stateOf('live')).material.dispatches[0].status, 'failed');
});
test('lost write response remains uncertain and cannot be physically replayed or bypassed', async () => {
  const dispatch = await createApproved(); control.saveError = 'network response lost';
  await runLiveTask(dispatch.jobId); await runLiveTask(dispatch.jobId);
  assert.equal((await stateOf('live')).material.dispatches[0].status, 'uncertain'); assert.equal(control.safeCalls, 1);
  await assert.rejects(materialMutation('live', requestInput(), ui), /设备有/);
  await assert.rejects(mutateFleet('live', s => fleet.claimMaintenance(s, 'CNC-003', 'test', 'test')), /物料派发/);
});
test('readback mismatch after accepted write is uncertain; changed program before execution fails without gateway calls', async () => {
  const dispatch = await createApproved(); control.readback = 'DIFFERENT';
  await runLiveTask(dispatch.jobId); assert.equal((await stateOf('live')).material.dispatches[0].status, 'uncertain');
  await mutateFleet('live', s => fleet.acknowledgeTask(s, dispatch.jobId, 'CNC-003', '人工模拟核对关闭'));
  const next = await materialMutation('live', requestInput(), ui);
  const approved = await materialMutation('live', { action: 'approveDispatch', id: next.id }, ui);
  control.catalog.programs[0].version++;
  await runLiveTask(approved.jobId); assert.equal((await stateOf('live')).material.dispatches[0].status, 'failed'); assert.equal(control.safeCalls, 1);
});
test('body limits, malformed JSON, exact code whitespace and invalid sequences fail closed', async () => {
  env.INTEGRATION_CLIENTS = JSON.stringify([client]);
  assert.equal((await external.POST(apiRequest(externalPayload({ materialCode: ' EXT01' })))).status, 400);
  const large = apiRequest({ requestId: 'a'.repeat(20_000) }); assert.equal((await external.POST(large)).status, 413);
  await publish();
  await assert.rejects(materialMutation('demo', requestInput({ dispatchSequence: 0 }), ui), /正整数/);
  await assert.rejects(materialMutation('demo', requestInput({ expiresAt: 'invalid' }), ui), /有效期/);
  const a = requestInput(); const b = { ...a, requestId: crypto.randomUUID() };
  assert.equal(await operationFingerprint(a), await operationFingerprint(b));
});

test('external retry remains bound to the original physical machine after alias changes', async () => {
  env.INTEGRATION_CLIENTS = JSON.stringify([client]); await publish();
  const input = externalPayload(); const original = await (await external.POST(apiRequest(input))).json();
  env.INTEGRATION_CLIENTS = JSON.stringify([{ ...client, machineAliases: { MC03: 'CNC-006', OLD03: 'CNC-003' } }]);
  const retry = await (await external.POST(apiRequest(input))).json();
  assert.equal(retry.dispatch.id, original.dispatch.id); assert.equal(retry.dispatch.machineId, 'CNC-003');
  env.INTEGRATION_CLIENTS = JSON.stringify([{ ...client, machineAliases: { MC03: 'CNC-006' } }]);
  assert.equal((await external.POST(apiRequest(input))).status, 403);
  assert.equal((await stateOf()).jobs.length, 0);
});
test('integration revocation after confirmation blocks execution before touching gateway', async () => {
  client.mode = 'live'; env.INTEGRATION_CLIENTS = JSON.stringify([client]); await publish('live');
  const response = await (await external.POST(apiRequest(externalPayload()))).json();
  const dispatch = await materialMutation('live', { action: 'approveDispatch', id: response.dispatch.id }, ui);
  env.INTEGRATION_CLIENTS = JSON.stringify([{ ...client, enabled: false }]);
  await runLiveTask(dispatch.jobId);
  assert.equal((await stateOf('live')).material.dispatches[0].status, 'failed');
  assert.equal(control.inspections, 0); assert.equal(control.safeCalls, 0);
});
test('expired queued request and wrong machine mode never reach physical writes', async () => {
  const dispatch = await createApproved();
  await mutateFleet('live', s => { s.material.dispatches[0].expiresAt = new Date(Date.now() - 100).toISOString(); });
  await runLiveTask(dispatch.jobId);
  assert.equal((await stateOf('live')).material.dispatches[0].status, 'expired'); assert.equal(control.safeCalls, 0);
  const next = await materialMutation('live', requestInput(), ui);
  const approved = await materialMutation('live', { action: 'approveDispatch', id: next.id }, ui);
  control.mode = 'AUTO'; await runLiveTask(approved.jobId);
  assert.equal((await stateOf('live')).material.dispatches[0].status, 'failed'); assert.equal(control.inspections, 0);
});
test('concurrent cancellation and confirmation cannot leave an executable orphan job', async () => {
  await publish(); const dispatch = await materialMutation('demo', requestInput(), ui);
  await Promise.allSettled([
    materialMutation('demo', { action: 'approveDispatch', id: dispatch.id }, ui),
    materialMutation('demo', { action: 'cancelDispatch', id: dispatch.id }, ui),
  ]);
  const state = await stateOf();
  assert.equal(state.material.dispatches[0].status, 'cancelled');
  assert.ok(state.jobs.length <= 1); assert.ok(state.jobs.every(job => job.tasks.every(task => task.status === 'cancelled')));
});
test('UTF-8 body limit counts bytes and invalid integration configuration fails closed', async () => {
  env.INTEGRATION_CLIENTS = JSON.stringify([client]);
  assert.equal((await external.POST(apiRequest({ text: '物'.repeat(6000) }))).status, 413);
  env.INTEGRATION_CLIENTS = JSON.stringify([client, client]);
  assert.equal((await external.POST(apiRequest(externalPayload()))).status, 503);
  env.INTEGRATION_CLIENTS = '{malformed';
  // Local functionality is deliberately independent of integration credentials.
  await publish(); assert.equal((await materialMutation('demo', requestInput(), ui)).status, 'awaiting_approval');
});
