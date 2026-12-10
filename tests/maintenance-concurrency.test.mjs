import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import ts from 'typescript';

// Exercise the real route and CAS implementation with an in-memory D1 adapter
// and an explicitly stalled gateway. No network or real workspace is used.
const directory = await mkdtemp(join(tmpdir(), 'nexus-maintenance-tests-'));
after(() => rm(directory, { recursive: true }));
const control = { row: null, enabled: true, writes: 0, removals: 0, write: async () => ({ verified: true, value: 101 }), remove: async () => undefined };
globalThis.__nexusMaintenanceTest = control;
const db = {
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { await Promise.resolve(); return control.row ? { ...control.row } : null; },
      async run() {
        await Promise.resolve();
        if (sql.startsWith('UPDATE fleet_workspaces')) {
          if (control.row.version !== args[2]) return { meta: { changes: 0 } };
          control.row = { version: control.row.version + 1, data: args[0] };
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
    };
  },
};
globalThis.__nexusMaintenanceD1 = db;

const files = [
  ['lib/fleet.ts', 'fleet'], ['lib/fleet-demo.ts', 'fleet-demo'], ['lib/gcode.ts', 'gcode'], ['lib/program-text.ts', 'program-text'],
  ['db/fleet.ts', 'fleet-db'], ['app/api/fleet/machine/route.ts', 'machine-route'],
  ['lib/platform-service.ts', 'platform-service'], ['lib/machine-service.ts', 'machine-service'],
  ['lib/operation-context.ts', 'operation-context'], ['lib/operation-request.ts', 'operation-request'],
];
for (const [input, output] of files) {
  const source = await readFile(new URL(`../${input}`, import.meta.url), 'utf8');
  let compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const replacements = { './program-text': './program-text.mjs', '@/db/fleet': './fleet-db.mjs', '@/db': './db-index.mjs', '@/lib/fleet': './fleet.mjs', '@/lib/fleet-demo': './fleet-demo.mjs', '@/lib/fleet-runner-client': './runner.mjs', '@/lib/gateway': './gateway.mjs', '@/lib/gcode': './gcode.mjs', './fleet': './fleet.mjs', '@/lib/platform-service': './platform-service.mjs', '@/lib/operation-context': './operation-context.mjs', './operation-context': './operation-context.mjs', './operation-request': './operation-request.mjs', './machine-service': './machine-service.mjs', '@/lib/fleet-server': './fleet-server.mjs' };
  for (const [from, to] of Object.entries(replacements)) compiled = compiled.replaceAll(`"${from}"`, `"${to}"`);
  compiled = compiled.replace('import { env } from "cloudflare:workers";', 'const env = { DB: globalThis.__nexusMaintenanceD1 };');
  await writeFile(join(directory, `${output}.mjs`), compiled);
}
await writeFile(join(directory, 'runner.mjs'), 'export async function wakeFleetRunner() {}');
await writeFile(join(directory, 'db-index.mjs'), `
const control = globalThis.__nexusMaintenanceTest;
export async function getMachine(id) { return control.enabled ? { id, name: 'Mock CNC', gateway_machine_id: 'mock', network_host: 'mock', focas_port: 8193, workshop: 'test', controller: 'FANUC' } : null; }
export async function getSetting(id) { return { id, machine_id: 'CNC-003', label: 'Mock macro', value: '100', min_value: 0, max_value: 9999, unit: '' }; }
export async function removeMachine() { control.removals++; await control.remove(); control.enabled = false; }
export async function updateSettingValue() {}
export async function saveMachine() {}
export async function addAudit() {}
export async function approveProgram() {}
export async function getProgram(id) { return JSON.parse(control.row.data).programs.find((item) => item.id === id); }
export async function createProgram() { throw new Error('Unexpected createProgram'); }
export async function saveProgram() { throw new Error('Unexpected saveProgram'); }
export async function getStoredControlData() { throw new Error('Unexpected stored data read'); }
`);
await writeFile(join(directory, 'fleet-server.mjs'), `
export async function readFleetData(mode) { return { ...JSON.parse(globalThis.__nexusMaintenanceTest.row.data), mode, gatewayConfigured: false, capturedAt: new Date().toISOString() }; }
export async function readLiveFleet() { return JSON.parse(globalThis.__nexusMaintenanceTest.row.data); }
`);
await writeFile(join(directory, 'gateway.mjs'), `
const control = globalThis.__nexusMaintenanceTest;
export async function readMachineSnapshot() { return { status: 'ready', mode: 'EDIT', alarm: null }; }
export async function writeMachineSetting() { control.writes++; return control.write(); }
export async function probeMachine() { return {}; }
export async function listMachinePrograms() { return { programs: [] }; }
export async function readMachineAlarms() { return { alarms: [] }; }
export async function readMachineCapabilityValidation() { return {}; }
export async function readMachineMacros() { return { macros: [] }; }
export async function readMachineProgram() { throw new Error('Unexpected program read'); }
`);
const { POST } = await import(pathToFileURL(join(directory, 'machine-route.mjs')));
const { mutateFleet, readFleetState } = await import(pathToFileURL(join(directory, 'fleet-db.mjs')));
const { createFleetJob, acknowledgeTask } = await import(pathToFileURL(join(directory, 'fleet.mjs')));
const { createDemoFleet } = await import(pathToFileURL(join(directory, 'fleet-demo.mjs')));
const { executePlatform, executeMachineOperation, readMachineEngineering } = await import(pathToFileURL(join(directory, 'platform-service.mjs')));

function reset() {
  control.row = { version: 1, data: JSON.stringify(createDemoFleet()) };
  control.enabled = true; control.writes = 0; control.removals = 0;
  control.write = async () => ({ verified: true, value: 101 });
  control.remove = async () => undefined;
}
function gate() { let release; const promise = new Promise((resolve) => { release = resolve; }); return { promise, release }; }
const call = (action, extra = {}) => POST(new Request('http://mock/api/fleet/machine', { method: 'POST', body: JSON.stringify({ mode: 'live', machineId: 'CNC-003', action, ...extra }) }));
const enqueue = () => mutateFleet('live', (state) => createFleetJob(state, { requestId: crypto.randomUUID(), command: 'deploy', machineIds: ['CNC-003'], programId: 'demo-p1', expectedProgramVersion: 3, reason: '并发测试下发' }, 'live'));
const setting = { id: 'CNC-003:macro-500', value: 101, reason: '并发测试白名单写入' };

test('a queued command prevents removal before any device mutation', async () => {
  reset(); await enqueue();
  const result = await call('removeMachine');
  assert.equal(result.status, 400);
  assert.equal(control.removals, 0);
  assert.equal(control.enabled, true);
});

test('a removal claim blocks a concurrent deployment and does not falsely report failed removal', async () => {
  reset(); const entered = gate(); const resume = gate();
  control.remove = async () => { entered.release(); await resume.promise; };
  const removal = call('removeMachine');
  await entered.promise;
  const deploy = await enqueue();
  assert.equal(deploy.tasks[0].status, 'blocked');
  assert.equal(control.enabled, true);
  resume.release();
  assert.equal((await removal).status, 200);
  assert.equal(control.enabled, false);
  const maintenance = (await readFleetState('live')).state.jobs.find((job) => job.command === 'maintenance');
  assert.equal(maintenance.tasks[0].status, 'succeeded');
});

test('stalled physical maintenance excludes a duplicate write and deployment; uncertainty requires reconciliation', async () => {
  reset(); const entered = gate(); const resume = gate();
  control.write = async () => { entered.release(); await resume.promise; throw new Error('Mock connection interrupted after write'); };
  const first = call('updateSetting', setting);
  await entered.promise;
  const [second, deploy] = await Promise.all([call('updateSetting', setting), enqueue()]);
  assert.equal(second.status, 400);
  assert.equal(deploy.tasks[0].status, 'blocked');
  assert.equal(control.writes, 1);
  resume.release();
  assert.equal((await first).status, 400);
  const maintenance = (await readFleetState('live')).state.jobs.find((job) => job.command === 'maintenance');
  assert.equal(maintenance.tasks[0].status, 'uncertain');
  assert.equal((await call('updateSetting', setting)).status, 400);
  assert.equal(control.writes, 1);
  await mutateFleet('live', (state) => acknowledgeTask(state, maintenance.id, 'CNC-003', '已现场核对实际数值'));
  control.write = async () => ({ verified: true, value: 101 });
  assert.equal((await call('updateSetting', setting)).status, 200);
  assert.equal(control.writes, 2);
});

test('competing CAS operations cannot both acquire machine write ownership', async () => {
  for (let iteration = 0; iteration < 5; iteration++) {
    reset();
    const [maintenance, deployment] = await Promise.all([call('syncMachine'), enqueue()]);
    const state = (await readFleetState('live')).state;
    const overlap = state.jobs.filter((job) => job.command === 'maintenance' && job.tasks[0].status === 'running');
    assert.equal(overlap.length, 0);
    if (deployment.tasks[0].status === 'queued') assert.equal(maintenance.status, 400);
    else assert.equal(deployment.tasks[0].status, 'blocked');
  }
});

test('shared services ignore payload identity, record the trusted principal, and replay one versioned mutation', async () => {
  reset();
  const context = { actor: 'Approved test agent', source: 'agent', clientId: 'test-agent', sessionId: 'session-one', requestId: crypto.randomUUID() };
  const payload = { mode: 'demo', action: 'saveProgram', id: 'demo-p1', expectedVersion: 3, content: '%\nO1001 (SERVICE TEST)\nM30\n%', requestId: context.requestId, actor: 'Forged administrator', source: 'ui', clientId: 'local-ui' };
  const first = await executePlatform(payload, context);
  const second = await executePlatform(payload, { ...context, sessionId: 'session-two' });
  assert.equal(first.programs.find((program) => program.id === 'demo-p1').version, 4);
  assert.equal(second.programs.find((program) => program.id === 'demo-p1').version, 4);
  const events = second.events.filter((event) => event.action === '保存程序');
  assert.equal(events.length, 1);
  assert.equal(events[0].actor, context.actor);
  assert.equal(events[0].source, 'agent');
  assert.equal(events[0].clientId, context.clientId);
  await assert.rejects(executePlatform({ ...payload, content: '%\nO1001 (DIFFERENT)\nM30\n%' }, context), /不同操作参数/);
  await assert.rejects(executePlatform({ ...payload, requestId: crypto.randomUUID() }, context), /上下文不一致/);
});

test('shared job service accepts concurrent identical requests and preserves caller identity', async () => {
  reset(); const requestId = crypto.randomUUID();
  const context = { actor: 'MCP fixture', source: 'mcp', clientId: 'fixture-client', requestId };
  const payload = { mode: 'demo', action: 'createJob', command: 'reset', machineIds: ['CNC-003'], reason: '服务并发幂等测试', requestId };
  await Promise.all([executePlatform(payload, context), executePlatform(payload, context)]);
  const state = (await readFleetState('demo')).state;
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].actor, context.actor);
  assert.equal(state.jobs[0].clientId, context.clientId);
  assert.equal(state.operationRequests.length, 1);
});

test('machine service receipts prevent replayed writes and non-UI reconciliation is refused', async () => {
  reset(); const context = { actor: 'MCP fixture', source: 'mcp', clientId: 'fixture-client', requestId: crypto.randomUUID() };
  const payload = { mode: 'live', action: 'updateSetting', machineId: 'CNC-003', ...setting, requestId: context.requestId };
  await executeMachineOperation(payload, context);
  await executeMachineOperation(payload, context);
  assert.equal(control.writes, 1);
  const state = (await readFleetState('live')).state;
  assert.equal(state.jobs[0].actor, context.actor);
  assert.equal(state.jobs[0].source, 'mcp');
  assert.equal(state.events.find((event) => event.action === '设备维护结果').actor, context.actor);
  await assert.rejects(executeMachineOperation({ ...payload, value: 102 }, context), /不同操作参数/);
  await assert.rejects(executePlatform({ mode: 'live', action: 'acknowledgeTask', jobId: state.jobs[0].id, machineId: 'CNC-003', note: 'Agent不能自行核对', requestId: crypto.randomUUID() }, { ...context, requestId: undefined }), /现场核对/);
  const detail = await readMachineEngineering({ mode: 'demo', machineId: 'CNC-003', macroFrom: 500, macroCount: 2 });
  assert.equal(detail.macros.length, 2);
});

test('local HTTP adapters do not trust identity fields in a request body', async () => {
  reset();
  const response = await call('updateSetting', { ...setting, actor: 'Fake remote identity', source: 'mcp', clientId: 'fake-client', sessionId: 'fake-session' });
  assert.equal(response.status, 200);
  const state = (await readFleetState('live')).state;
  assert.equal(state.jobs[0].actor, '本地操作员');
  assert.equal(state.jobs[0].source, 'ui');
  assert.equal(state.jobs[0].clientId, 'local-ui');
  assert.equal(state.jobs[0].sessionId, undefined);
});
