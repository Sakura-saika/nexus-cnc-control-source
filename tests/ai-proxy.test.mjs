import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import ts from 'typescript';

const directory = await mkdtemp(join(tmpdir(), 'nexus-ai-proxy-'));
const source = await readFile(new URL('../app/api/ai/[...path]/route.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace('import { env } from \'cloudflare:workers\';', 'const env = globalThis.__nexusProxyEnv;').replace('import { env } from "cloudflare:workers";', 'const env = globalThis.__nexusProxyEnv;');
await writeFile(join(directory, 'proxy.mjs'), compiled);
globalThis.__nexusProxyEnv = { AGENT_SERVICE_TOKEN: 'test-secret-service-token', AGENT_SERVICE_URL: 'http://127.0.0.1:4320' };
const { GET, POST } = await import(pathToFileURL(join(directory, 'proxy.mjs')));
const nativeFetch = globalThis.fetch;
after(async () => { globalThis.fetch = nativeFetch; delete globalThis.__nexusProxyEnv; await rm(directory, { recursive: true, force: true }); });

test('AI proxy rejects untrusted Host, cross-origin writes and non-JSON before contacting host', async () => {
  globalThis.fetch = async () => { throw new Error('must not fetch'); };
  assert.equal((await GET(new Request('http://rebound.example/api/ai/settings'))).status, 403);
  assert.equal((await POST(new Request('http://localhost/api/ai/settings', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }))).status, 403);
  assert.equal((await POST(new Request('http://localhost/api/ai/settings', { method: 'POST', body: '{}' }))).status, 415);
});

test('AI proxy adds server credentials, preserves Unicode, and never follows redirects', async () => {
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:4320/sessions'); assert.equal(init.headers.authorization, 'Bearer test-secret-service-token');
    assert.equal(init.redirect, 'manual'); assert.equal(JSON.parse(init.body).text, '中文');
    return Response.json({ ok: true }, { status: 201 });
  };
  const result = await POST(new Request('http://localhost/api/ai/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"中文"}' }));
  assert.equal(result.status, 201); assert.equal(result.headers.get('cache-control'), 'no-store');
  globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: 'https://untrusted.example' } });
  const redirected = await POST(new Request('http://localhost/api/ai/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(redirected.status, 503);
});

test('AI proxy enforces byte limits and reports unavailable service without leaking credentials', async () => {
  globalThis.fetch = async () => { throw new Error('test-secret-service-token'); };
  const oversized = await POST(new Request('http://localhost/api/ai/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '中'.repeat(23000) }) }));
  assert.equal(oversized.status, 413);
  const unavailable = await GET(new Request('http://localhost/api/ai/settings')); const text = await unavailable.text();
  assert.equal(JSON.parse(text).available, false); assert.equal(text.includes('test-secret-service-token'), false);
});


test('AI proxy forwards SSE without buffering and allows only scoped approval paths', async () => {
  const session = '11111111-1111-4111-8111-111111111111';
  const approval = '22222222-2222-4222-8222-222222222222';
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(init.headers.authorization, 'Bearer test-secret-service-token');
    if (String(url).endsWith('/events')) return new Response('event: snapshot\ndata: {"running":true}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    assert.equal(String(url), `http://127.0.0.1:4320/sessions/${session}/approvals/${approval}`);
    assert.deepEqual(JSON.parse(init.body), { decision: 'approve' });
    return Response.json({ ok: true });
  };
  const stream = await GET(new Request(`http://localhost/api/ai/sessions/${session}/events`));
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  assert.match(stream.headers.get('cache-control'), /no-transform/);
  assert.match(await stream.text(), /event: snapshot/);
  const confirm = await POST(new Request(`http://localhost/api/ai/sessions/${session}/approvals/${approval}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"decision":"approve"}' }));
  assert.equal(confirm.status, 200);
  const crossOrigin = await POST(new Request(`http://localhost/api/ai/sessions/${session}/approvals/${approval}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://untrusted.example' }, body: '{"decision":"approve"}' }));
  assert.equal(crossOrigin.status, 403);
  assert.equal(calls, 2);
});
