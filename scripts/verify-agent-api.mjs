// Explicit local integration check. Uses a clearly labelled deterministic model
// fixture, the actual Pi SDK, real MCP transport and the demo task runner only.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const base = process.env.NEXUS_TEST_URL || 'http://127.0.0.1:3110';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('Only local test URLs are allowed');
async function api(path, value, method = 'POST') {
  const response = await fetch(base + path, value === undefined ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const data = await response.json(); assert.ok(response.ok, `${response.status} ${JSON.stringify(data)}`); return data;
}
const previous = await api('/api/ai/settings');
assert.equal(previous.available, true, 'Start the platform using npm run dev:ai');
assert.equal(previous.configured, false, 'This check will not overwrite a user-configured model');
assert.equal(previous.hasApiKey, false, 'This check will not overwrite credentials');
const fleet = await api('/api/fleet?mode=demo');
const targets = fleet.machines.filter((machine) => machine.status === 'ready').slice(0, 2).map((machine) => machine.id);
assert.equal(targets.length, 2);
const requestId = randomUUID(); const invoked = []; let finalJob;
const model = createServer(async (request, response) => {
  let body = ''; for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  const callNames = new Map(input.messages.flatMap((message) => (message.tool_calls || []).map((call) => [call.id, call.function.name])));
  const tools = input.messages.filter((message) => message.role === 'tool').map((message) => ({ ...message, name: message.name || callNames.get(message.tool_call_id) }));
  let name; let args;
  if (!tools.length) { name = 'operations_preview'; args = { mode: 'demo', command: 'reset', machineIds: targets }; }
  else if (!tools.some((tool) => tool.name === 'operations_submit')) { name = 'operations_submit'; args = { mode: 'demo', command: 'reset', machineIds: targets, requestId, reason: '本地模型夹具：Pi 到 MCP 完整链路验收' }; }
  else {
    const submitted = tools.find((tool) => tool.name === 'operations_submit'); const receipt = JSON.parse(submitted.content);
    const last = tools.at(-1); const result = JSON.parse(last.content);
    if (last.name === 'jobs_get' && result.job.tasks.every((task) => task.status === 'succeeded')) finalJob = result.job;
    else { name = 'jobs_get'; args = { mode: 'demo', jobId: receipt.jobId }; await new Promise((resolve) => setTimeout(resolve, 350)); }
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const emit = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: 'fixture-response', object: 'chat.completion.chunk', created: 1, model: 'nexus-local-test-fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  if (name) { invoked.push(name); emit({ role: 'assistant', tool_calls: [{ index: 0, id: `fixture_call_${invoked.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }); emit({}, 'tool_calls'); }
  else { emit({ role: 'assistant', content: '【本地测试模型】两台演示设备已完成复位；实际 Pi、MCP、后台任务与身份审计链路验证通过。' }); emit({}, 'stop'); }
  response.end('data: [DONE]\n\n');
});
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
const fixtureUrl = `http://127.0.0.1:${model.address().port}/v1`;
let session;
try {
  await api('/api/ai/settings', { provider: 'openai-compatible', model: 'nexus-local-test-fixture', baseUrl: fixtureUrl, apiKey: '', policy: 'demo-control' }, 'PUT');
  session = await api('/api/ai/sessions', { mode: 'demo' });
  await api(`/api/ai/sessions/${session.id}/messages`, { text: `【自动化软件验收 / 本地测试模型】请预检并复位演示设备 ${targets.join('、')}，查询任务直到完成。`, context: { machineIds: targets, page: 'machines' } });
  let detail;
  for (let attempt = 0; attempt < 80; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500)); detail = await api(`/api/ai/sessions/${session.id}`);
    const pending = detail.messages.find((message) => message.approval?.status === 'pending')?.approval;
    if (pending) {
      assert.equal(pending.toolName, 'operations_submit');
      assert.deepEqual(pending.arguments, { mode: 'demo', command: 'reset', machineIds: targets, requestId, reason: '本地模型夹具：Pi 到 MCP 完整链路验收' });
      // Only this script's isolated, labelled demo request may be acknowledged.
      await api(`/api/ai/sessions/${session.id}/approvals/${pending.id}`, { decision: 'approve' });
    }
    if (!detail.running) break;
  }
  assert.equal(detail.running, false);
  assert.equal(detail.messages.some((message) => message.role === 'error'), false, JSON.stringify(detail.messages.filter((message) => message.role === 'error')));
  assert.ok(finalJob, 'The model must observe the completed task rather than assuming success');
  assert.equal(finalJob.actor, '内置 CNC Agent'); assert.equal(finalJob.source, 'agent'); assert.equal(finalJob.sessionId, session.id); assert.ok(finalJob.approvalId);
  assert.ok(detail.messages.some((message) => message.jobId === finalJob.id));
  assert.ok(invoked.includes('operations_preview') && invoked.includes('operations_submit') && invoked.includes('jobs_get'));
  const after = await api('/api/fleet?mode=demo');
  assert.equal(after.jobs.filter((job) => job.requestId === requestId).length, 1);
  console.log(JSON.stringify({ result: 'PASS', sessionId: session.id, jobId: finalJob.id, targets, tools: invoked, model: 'local fixture, no external AI or physical CNC used' }));
} finally {
  try {
    if (session) {
      await api(`/api/ai/sessions/${session.id}/stop`, {});
      for (let attempt = 0; attempt < 90; attempt++) {
        if (!(await api(`/api/ai/sessions/${session.id}`)).running) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    const current = await api('/api/ai/settings');
    // Do not overwrite a user edit made after the fixture turn completed.
    if (current.model === 'nexus-local-test-fixture' && current.baseUrl === fixtureUrl) await api('/api/ai/settings', { provider: previous.provider, model: previous.model, baseUrl: previous.baseUrl, apiKey: '', policy: previous.policy }, 'PUT');
  } finally { model.closeAllConnections(); model.close(); }
}
