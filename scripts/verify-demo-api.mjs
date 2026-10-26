// Optional integration check against a running local server. Creates labelled
// demo task/log records; never invokes physical machine actions or resets data.
import assert from 'node:assert/strict';
const base = process.env.NEXUS_TEST_URL || 'http://127.0.0.1:3100';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('Use a local preview URL');
async function post(payload, expected = 200) {
  const response = await fetch(`${base}/api/fleet`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'demo', ...payload }) });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data.error));
  return data;
}
const initial = await (await fetch(`${base}/api/fleet?mode=demo`)).json();
assert.equal(initial.mode, 'demo');
const candidates = initial.machines.filter((machine) => ['ready', 'paused'].includes(machine.status)).slice(0, 2);
assert.equal(candidates.length, 2);
const requestId = crypto.randomUUID();
const payload = { action: 'createJob', requestId, command: 'reset', machineIds: candidates.map((machine) => machine.id), reason: '软件验收：并发提交与批量复位' };
await Promise.all([post(payload), post(payload)]);
let state = await (await fetch(`${base}/api/fleet?mode=demo`)).json();
const matches = state.jobs.filter((job) => job.requestId === requestId);
assert.equal(matches.length, 1, 'Duplicate HTTP requests must create one job');
// Task execution is owned by the durable runner, independent of page polling.
await new Promise((resolve) => setTimeout(resolve, 3500));
state = await (await fetch(`${base}/api/fleet?mode=demo`)).json();
const job = state.jobs.find((job) => job.id === matches[0].id);
assert.ok(job.tasks.every((task) => task.status === 'succeeded'));
assert.ok(candidates.every((before) => state.machines.find((machine) => machine.id === before.id).status === 'ready'));
const events = state.events.filter((event) => event.action === '演示复位').length;
await post(payload);
state = await (await fetch(`${base}/api/fleet?mode=demo`)).json();
assert.equal(state.events.filter((event) => event.action === '演示复位').length, events, 'Finished tasks must not replay');
const program = state.programs[0];
await post({ action: 'saveProgram', id: program.id, expectedVersion: program.version + 100, content: '%\nO1001\nM30\n%' }, 400);
state = await (await fetch(`${base}/api/fleet?mode=demo`)).json();
assert.equal(state.programs.find((item) => item.id === program.id).content, program.content);
const otherGroup = initial.groups.find((group) => group !== candidates[0].group);
if (otherGroup) {
  state = await post({ action: 'groupMachines', machineIds: [candidates[0].id], group: otherGroup });
  assert.equal(state.machines.find((machine) => machine.id === candidates[0].id).group, otherGroup);
  await post({ action: 'groupMachines', machineIds: [candidates[0].id], group: candidates[0].group });
}
const unsupported = await post({ mode: 'live', action: 'createJob', requestId: crypto.randomUUID(), command: 'start', machineIds: ['TEST-NOT-A-PHYSICAL-TARGET'], reason: '验证真实控制拒绝' }, 400);
assert.match(unsupported.error, /尚未接入/);
await post({ mode: 'live', action: 'setDemoMode', machineIds: ['TEST-NOT-A-PHYSICAL-TARGET'], machineMode: 'EDIT' }, 400);
console.log('PASS: demo API persistence, concurrent idempotency, atomic execution, no replay, version conflict, grouping, and live/demo isolation.');
