import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test, { after, beforeEach } from 'node:test';
import ts from 'typescript';

// Real SQL schema, domain and services. In-memory SQLite implements the D1
// transport; gateway exports are fakes and cannot access the machine network.
const directory = await mkdtemp(join(tmpdir(), 'nexus-program-identity-'));
let sqlite;
const control = { writes: 0, remote: '%\nO1001 (MACHINE COPY)\nM30\n%', failTargets: false };
const statement = (sql, args = []) => ({
  bind(...values) { return statement(sql, values); },
  async first() { const row = sqlite.prepare(sql).get(...args); return row ? { ...row } : null; },
  async all() { return { results: sqlite.prepare(sql).all(...args).map(row => ({ ...row })) }; },
  execute() {
    if (control.failTargets && sql.startsWith('INSERT INTO program_targets')) throw new Error('simulated scope storage failure');
    const result = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(result.changes) } };
  },
  async run() { return this.execute(); },
});
globalThis.__programIdentity = { control, env: { DB: {
  prepare: statement,
  async batch(statements) {
    sqlite.exec('BEGIN');
    try { const results = statements.map(item => item.execute()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  },
} } };
const names = ['fleet', 'fleet-demo', 'gcode', 'program-text', 'operation-context', 'operation-request', 'fleet-server', 'platform-service', 'machine-service', 'material-dispatch', 'material-service', 'material-overview', 'program-text-service', 'material-http', 'integration-auth', 'fleet-executor', 'mcp-tools'];
const files = [...names.map(name => [`lib/${name}.ts`, name]), ['db/index.ts', 'db-index'], ['db/fleet.ts', 'fleet-db']];
for (const [path, name] of files) {
  let compiled = ts.transpileModule(await readFile(new URL(`../${path}`, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  compiled = compiled.replaceAll('"cloudflare:workers"', '"./env.mjs"').replaceAll('"@/db/fleet"', '"./fleet-db.mjs"').replaceAll('"@/db"', '"./db-index.mjs"');
  compiled = compiled.replace(/"(?:@\/lib\/|\.\/)([^"/.]+)"/g, '"./$1.mjs"').replace('"zod"', JSON.stringify(import.meta.resolve('zod')));
  await writeFile(join(directory, `${name}.mjs`), compiled);
}
await writeFile(join(directory, 'env.mjs'), 'export const env = globalThis.__programIdentity.env;');
await writeFile(join(directory, 'fleet-runner-client.mjs'), 'export async function wakeFleetRunner() {}');
await writeFile(join(directory, 'gateway.mjs'), `
const c = globalThis.__programIdentity.control;
export function gatewayState() { return { configured: true }; }
export async function readMachineSnapshot() { return { status: 'ready', mode: 'EDIT', program: null, positions: {}, alarm: null, capturedAt: new Date().toISOString() }; }
export async function readMachineProgram() { return { oNumber: 'O1001', content: c.remote }; }
export async function validateMachineProgramText() { if (c.textError) throw new Error(c.textError); return { ok: true, encodedBytes: 42, textProfile: { profileId: "a".repeat(64), codePage: 936, encodingName: "gb2312", nonAsciiCommentsConfirmed: true, maxCommentBytes: 0, maxLineBytes: 0, validationVersion: 1 } }; }
export async function deployMachineProgram() { c.writes++; throw new Error('Unexpected physical write'); }
export const deployMachineProgramSafely = deployMachineProgram;
export async function inspectMachineProgram() { throw new Error('Unexpected gateway inspection'); }
export async function probeMachine() { throw new Error('Unexpected probe'); }
export async function listMachinePrograms() { return { programs: [] }; }
export async function readMachineAlarms() { return { alarms: [] }; }
export async function readMachineCapabilityValidation() { return {}; }
export async function readMachineMacros() { return { macros: [] }; }
export async function writeMachineSetting() { throw new Error('Unexpected setting write'); }
`);
const load = name => import(pathToFileURL(join(directory, `${name}.mjs`)));
const db = await load('db-index');
const { checkProgramText } = await load('program-text-service');
const { readFleetState, mutateFleet } = await load('fleet-db');
const { executePlatform, executeMachineOperation } = await load('platform-service');
const { readLiveFleet } = await load('fleet-server');
const { createFleetJob } = await load('fleet');
const { runLiveTask } = await load('fleet-executor');
const { materialMutation } = await load('material-service');
const { groupMaterialRecipes } = await load('material-overview');
const { platformTools } = await load('mcp-tools');
const { LOCAL_UI_CONTEXT: ui } = await load('operation-context');
beforeEach(async () => {
  sqlite?.close(); sqlite = new DatabaseSync(':memory:'); control.writes = 0; control.failTargets = false;
  control.remote = '%\nO1001 (MACHINE COPY)\nM30\n%';
  await db.ensureDb();
  for (const id of ['CNC-003', 'CNC-006']) sqlite.prepare("INSERT INTO machines (id,name,workshop,controller,network_host,gateway_machine_id,capabilities_json) VALUES (?,?,?,?,?,?,?)")
    .run(id, id, 'test', 'FANUC', 'mock-only-' + id, id, JSON.stringify({ programWrite: true, allowedProgramNumbers: [1001, 2001] }));
});
after(async () => { sqlite?.close(); await rm(directory, { recursive: true }); });
const content = (oNumber = 'O1001', label = 'TEST') => `%\n${oNumber} (${label})\nM30\n%`;
const input = (extra = {}) => ({ oNumber: 'O1001', name: '独立程序', category: 'test', machineModel: 'FANUC', content: content(), ...extra });
const create = (mode = 'live', extra = {}) => executePlatform({ mode, action: 'createProgram', requestId: crypto.randomUUID(), ...input(extra) }, ui);
const pull = (mode = 'live', extra = {}) => executeMachineOperation({ mode, machineId: 'CNC-003', action: 'pullProgram', oNumber: 'O1001', requestId: crypto.randomUUID(), ...extra }, ui);

test('additive schema preserves legacy contents, program identity, version and approval', async () => {
  sqlite.prepare("INSERT INTO programs(id,o_number,name,category,machine_model,content,status,version) VALUES ('legacy','O1001','旧程序','test','FANUC',?,'approved',8)").run(content());
  sqlite.exec('DROP TABLE program_targets');
  await db.ensureDb(); await db.ensureDb();
  const p = await db.getProgram('legacy'); assert.equal(p.version, 8); assert.equal(p.status, 'approved'); assert.equal(p.machine_id, null); assert.equal(p.content, content());
});
test('same O number can represent independent device programs with isolated versions and approvals', async () => {
  const a = await db.createProgram(input({ machineId: 'CNC-003', content: content('O1001', 'A') }), 'test');
  const b = await db.createProgram(input({ machineId: 'CNC-006', content: content('O1001', 'B') }), 'test');
  assert.notEqual(a, b); await db.approveProgram(a, 'test', 1);
  await db.saveProgram({ id: b, content: content('O1001', 'B2'), expectedVersion: 1, message: 'edit B' }, 'test');
  const first = await db.getProgram(a); const second = await db.getProgram(b);
  assert.equal(first.machine_id, 'CNC-003'); assert.equal(first.status, 'approved'); assert.equal(first.version, 1);
  assert.equal(second.machine_id, 'CNC-006'); assert.equal(second.version, 2); assert.equal(second.status, 'draft');
  const mapped = await readLiveFleet(false); assert.equal(mapped.programs.find(p => p.id === a).machineId, 'CNC-003');
});
test('program and device scope commit atomically, and missing devices cannot create orphan programs', async () => {
  await assert.rejects(db.createProgram(input({ machineId: 'UNKNOWN' }), 'test'), /设备不存在/);
  control.failTargets = true;
  await assert.rejects(db.createProgram(input({ machineId: 'CNC-003' }), 'test'), /scope storage/);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM programs').get().n, 0);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM program_revisions').get().n, 0);
});
test('create receipt returns the exact ID on replay even after another same-number program is created', async () => {
  for (const mode of ['live', 'demo']) {
    const request = { mode, action: 'createProgram', requestId: crypto.randomUUID(), ...input({ machineId: 'CNC-003' }) };
    const a = await executePlatform(request, ui); const b = await create(mode, { machineId: 'CNC-006' });
    const replay = await executePlatform(request, ui);
    assert.notEqual(a.createdProgramId, b.createdProgramId); assert.equal(replay.createdProgramId, a.createdProgramId);
    assert.equal(replay.programs.find(p => p.id === replay.createdProgramId).machineId, 'CNC-003');
  }
});
test('pull defaults to new machine-specific identity, preserving all same-number library programs', async () => {
  for (const mode of ['live', 'demo']) {
    const previous = await create(mode, { machineId: 'CNC-006' });
    const a = await pull(mode); const b = await pull(mode);
    assert.notEqual(a.programId, b.programId); assert.notEqual(a.programId, previous.createdProgramId);
    const all = mode === 'live' ? (await db.getStoredControlData()).programs : (await readFleetState('demo')).state.programs;
    assert.equal(all.find(p => p.id === previous.createdProgramId).version, 1);
    assert.equal(all.find(p => p.id === a.programId)[mode === 'live' ? 'machine_id' : 'machineId'], 'CNC-003');
  }
});
test('pull update requires exact ID, matching device and O number, and current version', async () => {
  for (const mode of ['live', 'demo']) {
    const own = await pull(mode); const foreign = await create(mode, { machineId: 'CNC-006' });
    await assert.rejects(pull(mode, { expectedVersion: 1 }), /targetProgramId/);
    await assert.rejects(pull(mode, { targetProgramId: foreign.createdProgramId, expectedVersion: 1 }), /属于当前机床/);
    await assert.rejects(pull(mode, { targetProgramId: own.programId, expectedVersion: 99 }), /版本/);
    assert.equal((await pull(mode, { targetProgramId: own.programId, expectedVersion: 1 })).programId, own.programId);
    const p = mode === 'live' ? await db.getProgram(own.programId) : (await readFleetState('demo')).state.programs.find(p => p.id === own.programId);
    assert.equal(p.version, 2); assert.equal(p.status, 'draft');
  }
});
test('MCP program creation returns its ID, not the first entry sharing an O number', async () => {
  const tool = platformTools.find(t => t.name === 'programs_create');
  const request = { mode: 'demo', requestId: crypto.randomUUID(), oNumber: 'O1001', name: '新独立程序', content: content(), machineId: 'CNC-003' };
  const services = { executePlatform };
  const access = { context: { actor: 'test MCP', source: 'mcp', clientId: 'test-mcp' }, liveWrite: false };
  const a = await tool.invoke(request, services, access);
  await create('demo', { machineId: 'CNC-006' });
  const replay = await tool.invoke(request, services, access);
  assert.equal(a.program.id, replay.program.id); assert.equal(a.program.machineId, 'CNC-003'); assert.notEqual(a.program.id, 'demo-p1');
});
test('device scope blocks direct jobs, material publication and legacy queued jobs before physical I/O', async () => {
  const result = await create('live', { machineId: 'CNC-003' }); const id = result.createdProgramId;
  await db.approveProgram(id, 'test', 1);
  const live = await readLiveFleet(false);
  live.machines.forEach(m => { m.status = 'ready'; m.mode = 'EDIT'; });
  const job = await mutateFleet('live', s => { s.machines = live.machines; s.programs = live.programs; return createFleetJob(s, { requestId: crypto.randomUUID(), command: 'deploy', programId: id, machineIds: ['CNC-006'], reason: 'scope mismatch' }, 'live'); });
  assert.equal(job.tasks[0].status, 'blocked');
  await assert.rejects(materialMutation('live', { action: 'publishRecipe', name: '不匹配', machineId: 'CNC-006', materialCode: 'A', materialRevision: '1', operationCode: 'OP10', programId: id, expectedVersion: 1 }, ui), /不能绑定/);
  // Simulate an old job created before current device scope metadata existed.
  await mutateFleet('live', s => { s.jobs[0].tasks[0].status = 'queued'; delete s.jobs[0].program.machineId; });
  await runLiveTask(job.id);
  assert.equal((await readFleetState('live')).state.jobs[0].tasks[0].status, 'failed'); assert.equal(control.writes, 0);
});
test('one machine and material can map multiple operations to distinct program IDs; missing operation is rejected', async () => {
  const recipes = [];
  for (const [machineId, operationCode, oNumber] of [['CNC-003','OP10','O1001'],['CNC-003','OP20','O2001'],['CNC-006','OP30','O1001']]) {
    const result = await create('demo', { machineId, oNumber, content: content(oNumber, operationCode) });
    await executePlatform({ mode: 'demo', action: 'approveProgram', id: result.createdProgramId, expectedVersion: 1 }, ui);
    recipes.push(await materialMutation('demo', { action: 'publishRecipe', name: operationCode, machineId, materialCode: 'PART-A', materialRevision: 'A', operationCode, programId: result.createdProgramId, expectedVersion: 1 }, ui));
  }
  const base = { action: 'createDispatch', machineId: 'CNC-003', materialCode: 'PART-A' };
  for (const operationCode of [undefined, '', ' ', 'OP99']) {
    if (operationCode === 'OP99') { const unknown = await materialMutation('demo', { ...base, operationCode, requestId: crypto.randomUUID() }, ui); assert.equal(unknown.status, 'rejected'); }
    else await assert.rejects(materialMutation('demo', { ...base, ...(operationCode === undefined ? {} : { operationCode }), requestId: crypto.randomUUID() }, ui), /工序/);
  }
  for (const operationCode of ['OP10','OP20']) {
    const dispatch = await materialMutation('demo', { ...base, operationCode, requestId: crypto.randomUUID() }, ui);
    assert.equal(dispatch.recipe.programId, recipes.find(r => r.operationCode === operationCode).programId);
    await materialMutation('demo', { action: 'cancelDispatch', id: dispatch.id }, ui);
  }
  const overview = groupMaterialRecipes((await readFleetState('demo')).state.material.recipes);
  assert.equal(overview.length, 1); assert.deepEqual(overview[0].operations.map(o => o.operationCode), ['OP10','OP20','OP30']);
  assert.deepEqual(overview[0].operations.flatMap(o => o.recipes.map(r => r.machineId)), ['CNC-003','CNC-003','CNC-006']);
  assert.equal(control.writes, 0);
});
test('text preflight checks exact program version and machine scope without writing or scheduling jobs', async () => {
  for (const mode of ['demo', 'live']) {
    const created = await executePlatform({ mode, action: 'createProgram', requestId: crypto.randomUUID(), ...input({ machineId: 'CNC-003', content: content('O1001', '中文') }) }, ui);
    const payload = { mode, programId: created.createdProgramId, machineId: 'CNC-003', expectedVersion: 1 };
    const result = await checkProgramText(payload);
    assert.equal(result.ok, true); assert.equal(result.programId, payload.programId);
    assert.equal(result.validation.textProfile.codePage, mode === 'demo' ? 65001 : 936);
    await assert.rejects(checkProgramText({ ...payload, expectedVersion: 2 }), /版本已变化/);
    await assert.rejects(checkProgramText({ ...payload, machineId: 'CNC-006' }), /适用机床/);
    await assert.rejects(checkProgramText({ ...payload, content: 'injected' }), /不接受正文/);
    assert.equal((await readFleetState(mode)).state.jobs.length, 0);
  }
  assert.equal(control.writes, 0);
});
test('overview keeps revisions separate and excludes disabled recipes', () => {
  const recipe = { materialCode: 'A', materialRevision: 'R1', operationCode: 'OP20', enabled: true, machineId: 'CNC-003' };
  const groups = groupMaterialRecipes([recipe, { ...recipe, operationCode: 'OP10' }, { ...recipe, materialRevision: 'R2' }, { ...recipe, materialCode: 'B', enabled: false }]);
  assert.equal(groups.length, 2); assert.deepEqual(groups[0].operations.map(o => o.operationCode), ['OP10','OP20']); assert.equal(groups[1].materialRevision, 'R2');
});
