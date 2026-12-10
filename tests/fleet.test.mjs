import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import ts from 'typescript';

const directory = await mkdtemp(join(tmpdir(), 'nexus-domain-tests-'));
for (const name of ['fleet', 'fleet-demo', 'gcode', 'program-text', 'operation-context']) {
  const source = await readFile(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace('"./program-text"', '"./program-text.mjs"').replace('"./fleet"', '"./fleet.mjs"').replace('"./operation-context"', '"./operation-context.mjs"');
  await writeFile(join(directory, `${name}.mjs`), output);
}
after(() => rm(directory, { recursive: true }));
const { createDemoFleet } = await import(pathToFileURL(join(directory, 'fleet-demo.mjs')));
const { createFleetJob, executeDemoTask, cancelFleetJob, claimTask, commandBlocker, jobStatus, acknowledgeTask, selectDemoProgram, upgradeFleetState, claimMaintenance, finishMaintenance } = await import(pathToFileURL(join(directory, 'fleet.mjs')));
const { validateFanucProgram } = await import(pathToFileURL(join(directory, 'gcode.mjs')));
const now = '2026-10-12T12:00:00.000Z';
const input = (overrides = {}) => ({ requestId: crypto.randomUUID(), command: 'deploy', machineIds: ['CNC-003', 'CNC-006', 'CNC-004', 'CNC-011'], programId: 'demo-p1', reason: '软件回归测试', ...overrides });

test('demo is deterministic, isolated by construction, and explicitly labelled', () => {
  assert.deepEqual(createDemoFleet(now), createDemoFleet(now));
  const state = createDemoFleet(now);
  assert.equal(state.machines.length, 12);
  assert.equal(state.groups.length, 3);
  assert.match(state.programs[0].content, /DEMO ONLY/);
  assert.match(state.events[0].detail, /不连接实体机床/);
});
test('batch upload includes valid and blocked targets, and never starts or selects a program', () => {
  const state = createDemoFleet(now);
  const original = structuredClone(state.machines);
  const job = createFleetJob(state, input(), 'demo', now);
  assert.deepEqual(job.tasks.map((t) => t.status), ['queued', 'queued', 'blocked', 'blocked']);
  executeDemoTask(state, job.id, now); executeDemoTask(state, job.id, now);
  assert.equal(jobStatus(job), '部分完成');
  assert.deepEqual(job.tasks.map((t) => t.status), ['succeeded', 'succeeded', 'blocked', 'blocked']);
  state.machines.forEach((machine, index) => { assert.equal(machine.program, original[index].program); assert.equal(machine.status, original[index].status); });
});
test('idempotency prevents duplicate batch submission and target IDs are deduplicated', () => {
  const state = createDemoFleet(now); const payload = input({ machineIds: ['CNC-003', 'CNC-003'] });
  const a = createFleetJob(state, payload, 'demo', now); const b = createFleetJob(state, payload, 'demo', now);
  assert.equal(a.id, b.id); assert.equal(state.jobs.length, 1); assert.equal(a.tasks.length, 1);
});
test('queued deployment holds a frozen copy of the approved version', () => {
  const state = createDemoFleet(now); const job = createFleetJob(state, input(), 'demo', now);
  state.programs[0].content = '%\nO1001\nM02\n%'; state.programs[0].version++;
  assert.equal(job.program.version, 3); assert.match(job.program.content, /DEMO ONLY/);
});
test('execution rechecks conditions instead of trusting creation-time validation', () => {
  const state = createDemoFleet(now); const job = createFleetJob(state, input({ machineIds: ['CNC-003'] }), 'demo', now);
  state.machines[2].status = 'running'; executeDemoTask(state, job.id, now);
  assert.equal(job.tasks[0].status, 'blocked'); assert.equal(state.machines[2].status, 'running');
});
test('start/pause/reset obey state and mode constraints', () => {
  const state = createDemoFleet(now); const machine = state.machines[0];
  assert.match(commandBlocker(machine, 'start'), /待机/);
  let job = createFleetJob(state, input({ command: 'pause', machineIds: [machine.id] }), 'demo', now);
  executeDemoTask(state, job.id, now); assert.equal(machine.status, 'paused');
  job = createFleetJob(state, input({ command: 'start', machineIds: [machine.id] }), 'demo', now);
  executeDemoTask(state, job.id, now); assert.equal(machine.status, 'running');
  assert.match(commandBlocker(machine, 'reset'), /暂停/);
  assert.match(commandBlocker(state.machines[2], 'start'), /AUTO/);
  assert.match(commandBlocker(state.machines[10], 'reset'), /离线/);
});
test('real controls remain blocked even if a machine claims control capability', () => {
  const state = createDemoFleet(now); state.machines[0].control = true;
  for (const command of ['start', 'pause', 'reset']) assert.match(commandBlocker(state.machines[0], command, undefined, 'live'), /未开放/);
});
test('cancel affects queued items only and completed targets cannot be replayed', () => {
  const state = createDemoFleet(now); const job = createFleetJob(state, input({ machineIds: ['CNC-003', 'CNC-006'] }), 'demo', now);
  executeDemoTask(state, job.id, now); cancelFleetJob(state, job.id); executeDemoTask(state, job.id, now);
  assert.deepEqual(job.tasks.map((t) => t.status), ['succeeded', 'cancelled']);
});
test('two jobs cannot claim the same machine concurrently; timeout does not replay a write', () => {
  const state = createDemoFleet(now); const a = createFleetJob(state, input({ machineIds: ['CNC-003'] }), 'live', now); const b = createFleetJob(state, input({ machineIds: ['CNC-003'] }), 'live', now);
  assert.ok(claimTask(state, a.id, now)); assert.equal(claimTask(state, b.id, now), null);
  assert.equal(claimTask(state, b.id, '2026-10-12T12:03:00.000Z'), null);
  assert.equal(a.tasks[0].status, 'uncertain'); assert.equal(b.tasks[0].status, 'blocked');
  acknowledgeTask(state, a.id, 'CNC-003', '已在现场核对程序内容'); assert.equal(a.tasks[0].status, 'failed');
});
test('draft uploads, empty target selections and unknown actions are rejected', () => {
  const state = createDemoFleet(now);
  assert.throws(() => createFleetJob(state, input({ programId: 'demo-p3' }), 'demo'), /批准/);
  assert.throws(() => createFleetJob(state, input({ machineIds: [] }), 'demo'), /请选择/);
  assert.throws(() => createFleetJob(state, input({ machineIds: ['MISSING'] }), 'demo'), /不存在/);
  assert.throws(() => createFleetJob(state, input({ command: '__proto__' }), 'demo'), /不支持/);
  assert.throws(() => createFleetJob(state, input({ reason: '短' }), 'demo'), /4–200/);
});
test('program validation blocks mismatched O numbers and missing termination', () => {
  assert.ok(validateFanucProgram('%\nO1002\nM30\n%', 'O1001').some((d) => d.severity === 'error'));
  assert.ok(validateFanucProgram('%\nO1001\nG90\n%', 'O1001').some((d) => d.severity === 'error'));
  assert.ok(!validateFanucProgram(createDemoFleet(now).programs[0].content, 'O1001').some((d) => d.severity === 'error'));
});

test('device installations retain their own versions while library approval and active program stay separate', () => {
  const state = createDemoFleet(now);
  const first = createFleetJob(state, input({ machineIds: ['CNC-006'] }), 'demo', now);
  executeDemoTask(state, first.id, now);
  assert.equal(state.programs[0].status, 'approved');
  assert.equal(state.machines[5].program, 'O2001');
  state.programs[0].version = 4;
  state.programs[0].content = '%\nO1001 (NEW VERSION)\nM30\n%';
  const second = createFleetJob(state, input({ machineIds: ['CNC-003'], expectedProgramVersion: 4 }), 'demo', now);
  executeDemoTask(state, second.id, now);
  assert.equal(state.deployments.find((item) => item.machineId === 'CNC-006').version, 3);
  assert.equal(state.deployments.find((item) => item.machineId === 'CNC-003').version, 4);
  assert.match(state.machinePrograms.find((item) => item.machineId === 'CNC-006' && item.oNumber === 'O1001').content, /DEMO ONLY/);
  assert.throws(() => createFleetJob(state, input({ expectedProgramVersion: 3 }), 'demo', now), /版本已变化/);
});

test('selection requires a stopped device and an installed program, then does not start it', () => {
  const state = createDemoFleet(now);
  assert.throws(() => selectDemoProgram(state, 'CNC-003', 'O2001'), /尚未装载/);
  assert.throws(() => selectDemoProgram(state, 'CNC-001', 'O1001'), /待机或暂停/);
  const job = createFleetJob(state, input({ machineIds: ['CNC-006'] }), 'demo', now);
  executeDemoTask(state, job.id, now);
  selectDemoProgram(state, 'CNC-006', 'O1001');
  assert.equal(state.machines[5].program, 'O1001');
  assert.equal(state.machines[5].status, 'ready');
});

test('old workspace upgrades preserve successful per-device deployment versions without inventing new ones', () => {
  const state = createDemoFleet(now);
  const job = createFleetJob(state, input({ machineIds: ['CNC-006'] }), 'demo', now);
  executeDemoTask(state, job.id, now);
  state.programs[0].version = 4;
  state.programs[0].status = 'draft';
  delete state.deployments; delete state.machinePrograms; delete state.demoSettings;
  const upgraded = upgradeFleetState(state, createDemoFleet(now));
  assert.equal(upgraded.deployments.length, 1);
  assert.equal(upgraded.deployments[0].version, 3);
  assert.equal(upgraded.programs[0].status, 'draft');
  assert.equal(upgraded.machinePrograms.find((item) => item.machineId === 'CNC-006' && item.oNumber === 'O1001').version, 3);
  assert.deepEqual(upgradeFleetState(structuredClone(upgraded), createDemoFleet(now)), upgraded);
});

test('maintenance and deployment share exclusion regardless of which CAS operation wins', () => {
  const state = createDemoFleet(now);
  const maintenance = claimMaintenance(state, 'CNC-003', '设备 3', '停用设备登记', now);
  const blocked = createFleetJob(state, input({ machineIds: ['CNC-003'] }), 'live', now);
  assert.equal(blocked.tasks[0].status, 'blocked');
  assert.match(blocked.tasks[0].message, /维护/);
  assert.throws(() => claimMaintenance(state, 'CNC-003', '设备 3', '写入设置', now), /执行中/);
  finishMaintenance(state, maintenance.id, 'succeeded', '完成', now);
  const queued = createFleetJob(state, input({ machineIds: ['CNC-003'] }), 'live', now);
  assert.throws(() => claimMaintenance(state, 'CNC-003', '设备 3', '停用设备登记', now), /待执行/);
  assert.ok(claimTask(state, queued.id, now));
  assert.throws(() => claimMaintenance(state, 'CNC-003', '设备 3', '停用设备登记', now), /执行中/);
  assert.throws(() => createFleetJob(state, input({ command: 'maintenance' }), 'demo', now), /不支持/);
});

test('uncertain or expired maintenance blocks all later writes until existing reconciliation closes it', () => {
  const state = createDemoFleet(now);
  const task = claimMaintenance(state, 'CNC-003', '设备 3', '写入白名单设置', now);
  finishMaintenance(state, task.id, 'uncertain', '写入后连接中断', now);
  assert.throws(() => claimMaintenance(state, 'CNC-003', '设备 3', '再次写入', now), /待核对/);
  assert.equal(createFleetJob(state, input({ machineIds: ['CNC-003'] }), 'live', now).tasks[0].status, 'blocked');
  acknowledgeTask(state, task.id, 'CNC-003', '现场核对值与预期相同');
  const next = claimMaintenance(state, 'CNC-003', '设备 3', '同步白名单', now);
  const later = '2026-10-12T12:03:00.000Z';
  assert.throws(() => claimMaintenance(state, 'CNC-003', '设备 3', '停用设备登记', later), /待核对/);
  assert.equal(next.tasks[0].status, 'uncertain');
});

test('job request identity is principal scoped and a reused request cannot change its arguments', () => {
  const state = createDemoFleet(now);
  const payload = input({ machineIds: ['CNC-003'] });
  const context = { actor: 'Fixture agent', source: 'agent', clientId: 'agent-a', sessionId: 'session-a' };
  const a = createFleetJob(state, payload, 'demo', now, context);
  const retry = createFleetJob(state, payload, 'demo', now, { ...context, sessionId: 'session-b' });
  assert.equal(retry.id, a.id);
  assert.equal(a.actor, 'Fixture agent');
  assert.throws(() => createFleetJob(state, { ...payload, machineIds: ['CNC-006'] }, 'demo', now, context), /不同操作参数/);
  const b = createFleetJob(state, payload, 'demo', now, { ...context, clientId: 'agent-b' });
  assert.notEqual(b.id, a.id);
  executeDemoTask(state, a.id, now);
  const completed = state.events.find((event) => event.action === '演示程序下发');
  assert.equal(completed.actor, context.actor);
  assert.equal(completed.clientId, context.clientId);
  assert.equal(completed.requestId, payload.requestId);
});

test('legacy unscoped job IDs remain local-UI compatible without swallowing another principal request', () => {
  const state = createDemoFleet(now); const payload = input({ machineIds: ['CNC-003'] });
  const legacy = createFleetJob(state, payload, 'demo', now);
  delete legacy.actor; delete legacy.source; delete legacy.clientId; delete legacy.requestFingerprint;
  assert.equal(createFleetJob(state, payload, 'demo', now).id, legacy.id);
  assert.throws(() => createFleetJob(state, { ...payload, command: 'reset' }, 'demo', now), /不同操作参数/);
  assert.notEqual(createFleetJob(state, payload, 'demo', now, { actor: 'MCP fixture', source: 'mcp', clientId: 'external-a' }).id, legacy.id);
});
