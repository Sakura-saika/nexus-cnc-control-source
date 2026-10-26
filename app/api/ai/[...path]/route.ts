import { env } from 'cloudflare:workers';

export const dynamic = 'force-dynamic';
const headers = { 'cache-control': 'no-store' };
async function boundedBody(request: Request) {
  if (!request.body) return '';
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.byteLength;
    if (size > 65536) { await reader.cancel(); throw new Error('request-too-large'); }
    chunks.push(value);
  }
  const body = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(body);
}
async function proxy(request: Request) {
  const url = new URL(request.url);
  const path = url.pathname.slice('/api/ai'.length);
  if (!/^\/(settings|check|sessions(?:\/[a-f0-9-]{36}(?:\/(messages|stop|events|approvals\/[a-f0-9-]{36}))?)?)$/.test(path)) return Response.json({ error: 'AI 接口不存在' }, { status: 404, headers });
  const origin = request.headers.get('origin');
  const config = env as unknown as Record<string, string | undefined>;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin !== config.AI_ALLOWED_ORIGIN) return Response.json({ error: 'AI 接口仅对本机或明确配置的受信站点开放' }, { status: 403, headers });
  if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') return Response.json({ error: '不允许跨站访问 AI 设置与会话' }, { status: 403, headers });
  if (!['GET', 'POST', 'PUT'].includes(request.method)) return new Response(null, { status: 405, headers });
  if (request.method !== 'GET' && !request.headers.get('content-type')?.includes('application/json')) return Response.json({ error: '需要 application/json 请求' }, { status: 415, headers });
  const unavailable = 'AI 服务未启动。请在项目终端运行 npm run dev:ai，随后在系统设置中配置模型。';
  try {
    if (!config.AGENT_SERVICE_TOKEN) throw new Error(unavailable);
    const service = new URL(config.AGENT_SERVICE_URL || 'http://127.0.0.1:4318');
    if (!['http:', 'https:'].includes(service.protocol)) throw new Error('AI 服务地址配置无效');
    const payload = request.method === 'GET' ? undefined : await boundedBody(request);
    const streaming = request.method === 'GET' && path.endsWith('/events');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), path === '/check' ? 25000 : 8000);
    let upstream: Response;
    try {
      upstream = await fetch(new URL(path + url.search, service), { method: request.method, headers: { 'content-type': 'application/json', authorization: `Bearer ${config.AGENT_SERVICE_TOKEN}` }, body: payload, signal: AbortSignal.any([controller.signal, request.signal]), redirect: 'manual' });
    } finally { clearTimeout(timeout); }
    if (streaming && upstream.ok) return new Response(upstream.body, { status: upstream.status, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } });
    if (upstream.status >= 300 && upstream.status < 400) throw new Error('AI 服务不允许重定向');
    return new Response(upstream.body, { status: upstream.status, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' } });
  } catch (error) {
    if (error instanceof Error && error.message === 'request-too-large') return Response.json({ error: '请求内容过大' }, { status: 413, headers });
    if (request.method === 'GET' && path === '/settings') return Response.json({ available: false, configured: false, provider: 'openai-compatible', model: '', baseUrl: 'https://api.openai.com/v1', hasApiKey: false, policy: 'read-only', mcpEndpoint: `${url.origin}/api/mcp`, error: unavailable }, { headers });
    return Response.json({ error: unavailable }, { status: 503, headers });
  }
}
export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
