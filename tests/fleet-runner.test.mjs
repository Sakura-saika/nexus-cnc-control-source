import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../worker/fleet-runner.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
  .replace('import { DurableObject } from "cloudflare:workers";', 'class DurableObject { constructor(ctx) { this.ctx = ctx; } }')
  .replace('import { advanceFleetQueue } from "../lib/fleet-executor";', 'const advanceFleetQueue = (...args) => globalThis.__nexusRunnerTest(...args);');
const { FleetRunner } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

function createRunner() {
  const storage = { values: new Map(), alarm: null, order: [], async put(key, value) { this.values.set(key, value); }, async get(key) { return this.values.get(key); }, async getAlarm() { return this.alarm; }, async setAlarm(value) { this.alarm = value; this.order.push('persist-alarm'); } };
  return { storage, runner: new FleetRunner({ storage }) };
}

test('a wake persists workspace and alarm without executing client-driven work', async () => {
  const { storage, runner } = createRunner();
  globalThis.__nexusRunnerTest = () => assert.fail('wake must only schedule');
  assert.equal((await runner.fetch(new Request('https://runner/demo', { method: 'POST' }))).status, 200);
  assert.equal(storage.values.get('mode'), 'demo');
  assert.ok(storage.alarm > Date.now());
  const first = storage.alarm;
  await runner.fetch(new Request('https://runner/demo', { method: 'POST' }));
  assert.equal(storage.alarm, first, 'Repeated wake must not postpone an imminent alarm');
});

test('alarm persists recovery before execution and schedules continued work', async () => {
  const { storage, runner } = createRunner();
  storage.values.set('mode', 'demo');
  globalThis.__nexusRunnerTest = async (mode) => { assert.equal(mode, 'demo'); assert.deepEqual(storage.order, ['persist-alarm']); assert.ok(storage.alarm > Date.now() + 50_000); storage.order.push('execute'); return true; };
  await runner.alarm();
  assert.deepEqual(storage.order, ['persist-alarm', 'execute', 'persist-alarm']);
  assert.ok(storage.alarm < Date.now() + 2000);
});

test('failed or idle execution retains durable recovery without browser requests', async () => {
  const { storage, runner } = createRunner();
  storage.values.set('mode', 'live');
  globalThis.__nexusRunnerTest = async () => { throw new Error('interruption'); };
  const saved = console.error; console.error = () => undefined;
  try { await runner.alarm(); } finally { console.error = saved; }
  assert.ok(storage.alarm > Date.now() + 50_000);
  globalThis.__nexusRunnerTest = async () => false;
  await runner.alarm();
  assert.ok(storage.alarm > Date.now() + 50_000);
});
