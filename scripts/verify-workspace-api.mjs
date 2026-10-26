// Production-preview acceptance. All mutations are explicitly labelled demo
// actions. A real machine command is tested only on its fail-closed rejection.
import assert from 'node:assert/strict';
const base = process.env.NEXUS_TEST_URL || 'http://127.0.0.1:3101';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('Use a local preview URL');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function request(path, payload, expected = 200) {
  const response = await fetch(`${base}${path}`, payload ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'demo', ...payload }) } : {});
  const body = await response.json();
  assert.equal(response.status, expected, JSON.stringify(body.error));
  return body;
}
const get = () => request('/api/fleet?mode=demo');
const post = (payload, expected) => request('/api/fleet', payload, expected);
const engineering = (payload, expected) => request('/api/fleet/machine', payload, expected);
let state = await get();
const candidates = state.machines.filter((machine) => ['ready', 'paused'].includes(machine.status) && !machine.alarm).slice(0, 2);
assert.equal(candidates.length, 2);
const requestId = crypto.randomUUID();
const payload = { action: 'createJob', requestId, command: 'reset', machineIds: candidates.map((item) => item.id), reason: '软件验收：关闭浏览器后的后台任务' };
await Promise.all([post(payload), post(payload)]);
// Intentionally make no requests while the persisted alarm advances both targets.
await sleep(3500);
state = await get();
const jobs = state.jobs.filter((job) => job.requestId === requestId);
assert.equal(jobs.length, 1);
assert.ok(jobs[0].tasks.every((task) => task.status === 'succeeded'), JSON.stringify(jobs[0]));
const eventCount = state.events.filter((event) => event.action === '演示复位').length;
await post(payload); await sleep(1200); state = await get();
assert.equal(state.events.filter((event) => event.action === '演示复位').length, eventCount, 'Duplicate submission cannot replay execution');

const program = state.programs.find((item) => item.status === 'approved');
assert.ok(program, 'An approved demo program is required');
const target = state.machines.find((item) => item.id === candidates[0].id);
const originalProgram = target.program;
const originalMode = candidates[0].mode;
await post({ action: 'setDemoMode', machineIds: [target.id], machineMode: 'EDIT' });
const deployRequest = crypto.randomUUID();
await post({ action: 'createJob', requestId: crypto.randomUUID(), command: 'deploy', machineIds: [target.id], programId: program.id, expectedProgramVersion: program.version + 1, reason: '软件验收：版本冲突拦截' }, 400);
await post({ action: 'createJob', requestId: deployRequest, command: 'deploy', machineIds: [target.id], programId: program.id, expectedProgramVersion: program.version, reason: '软件验收：设备版本与审批分离' });
await sleep(2200); state = await get();
assert.equal(state.machines.find((item) => item.id === target.id).program, originalProgram);
assert.equal(state.programs.find((item) => item.id === program.id).status, 'approved');
assert.equal(state.deployments.find((item) => item.machineId === target.id && item.programId === program.id).version, program.version);
const detail = await request(`/api/fleet/machine?mode=demo&machineId=${target.id}&macroFrom=500&macroCount=3`);
assert.equal(detail.macros.length, 3); assert.ok(detail.programs.some((item) => item.oNumber === program.oNumber));
const remote = await engineering({ action: 'readMachineProgram', machineId: target.id, oNumber: program.oNumber });
assert.equal(remote.program.content, program.content);
await engineering({ action: 'pullProgram', machineId: target.id, oNumber: program.oNumber, expectedVersion: program.version + 1 }, 400);
await engineering({ action: 'selectProgram', machineId: target.id, oNumber: program.oNumber });
state = await get(); assert.equal(state.machines.find((item) => item.id === target.id).status, 'ready');
const setting = detail.settings[0];
await engineering({ action: 'updateSetting', machineId: target.id, id: setting.id, value: Number(setting.value) === 9999 ? 9998 : Number(setting.value) + 1, reason: '软件验收：演示白名单写入' });
await engineering({ action: 'updateSetting', machineId: target.id, id: setting.id, value: Number(setting.value), reason: '软件验收：恢复演示设置' });
if (originalProgram) await engineering({ action: 'selectProgram', machineId: target.id, oNumber: originalProgram });
if (['EDIT', 'AUTO'].includes(originalMode)) await post({ action: 'setDemoMode', machineIds: [target.id], machineMode: originalMode });
const offline = state.machines.find((item) => item.status === 'offline');
if (offline) {
  const unavailable = await request(`/api/fleet/machine?mode=demo&machineId=${offline.id}`);
  assert.match(unavailable.errors.alarms, /离线/);
}
await engineering({ mode: 'live', action: 'selectProgram', machineId: 'NO-PHYSICAL-TARGET', oNumber: 'O1001' }, 400);
const rejected = await post({ mode: 'live', action: 'createJob', requestId: crypto.randomUUID(), command: 'start', machineIds: ['NO-PHYSICAL-TARGET'], reason: '软件验收：真实控制拒绝' }, 400);
assert.match(rejected.error, /尚未接入/);
console.log('PASS: durable background completion without browser requests or stepJob; duplicate submission; version gate; per-device deployment; independent active program; engineering reads; settings; demo/live isolation.');
