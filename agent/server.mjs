import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentStore, publicSettings, safeError, validateSettings } from './store.mjs';
import { checkModel, runPi } from './pi-runtime.mjs';
import { ConfirmationGate } from './confirmations.mjs';

const summary = ({ id, title, mode, updatedAt }) => ({ id, title, mode, updatedAt });
const modeOf = (value) => { if (!['demo', 'live'].includes(value)) throw new Error('必须指定 demo 或 live 环境'); return value; };
const redactValue = (value, secrets) => typeof value === 'string' ? safeError(value, secrets, Infinity) : Array.isArray(value) ? value.map(item => redactValue(item, secrets)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item, secrets)])) : value;
const equal = (a, b) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
async function body(request) {
  const chunks = []; let bytes = 0;
  for await (const chunk of request) { bytes += chunk.length; if (bytes > 65536) throw new Error('请求内容过大'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
function send(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); response.end(JSON.stringify(value));
}

export async function createAgentHost({ directory, token, mcpToken, mcpEndpoint, run = runPi, check = checkModel }) {
  if (!token || token.length < 32 || !mcpToken || mcpToken.length < 32) throw new Error('Agent 服务和 MCP 内部令牌需至少 32 个字符；请使用 npm run dev:ai 初始化');
  const store = new AgentStore(directory); await store.initialize();
  const active = new Map();
  const streams = new Set();
  const listeners = new Map();
  const notify = (record) => { for (const listener of listeners.get(record.id) ?? []) listener(record); };
  const view = (record, secrets = []) => redactValue({ session: summary(record), messages: record.messages, running: !!active.get(record.id) }, secrets);
  let configurationChanging = false; let settingsVersion = 0;
  // A restarted model run is never replayed automatically. Submitted platform jobs continue independently.
  for (const mode of ['demo', 'live']) for (const record of await store.sessions(mode)) {
    if (record.running) { for (const message of record.messages) if (message.approval?.status === 'pending') { message.approval.status = 'cancelled'; message.approval.decidedAt = new Date().toISOString(); } record.running = false; record.messages.push({ id: randomUUID(), role: 'error', text: 'Agent 服务已重启，本次对话已中断。已提交的平台任务请到任务中心核对，不会自动重放。', createdAt: new Date().toISOString() }); await store.saveSession(record); }
  }
  const server = createServer(async (request, response) => {
    if (!equal(request.headers.authorization || '', `Bearer ${token}`)) { send(response, 401, { error: 'Agent 服务认证失败' }); return; }
    if (request.headers.origin) { send(response, 403, { error: 'Agent 服务仅接受平台服务端代理请求' }); return; }
    let settings;
    try {
      const readVersion = settingsVersion;
      settings = await store.settings();
      const url = new URL(request.url, 'http://agent.local'); const path = url.pathname; const method = request.method;
      if (path === '/settings' && method === 'GET') { send(response, 200, publicSettings(settings, mcpEndpoint)); return; }
      if (path === '/settings' && method === 'PUT') {
        const input = await body(request);
        if (active.size || configurationChanging || readVersion !== settingsVersion) { send(response, 409, { error: '请先停止正在运行的助手会话，再更改模型或执行策略；如配置已变请刷新重试' }); return; }
        const next = validateSettings(input, settings); configurationChanging = true;
        try { await store.write('settings.json', next); settingsVersion++; } finally { configurationChanging = false; }
        send(response, 200, publicSettings(next, mcpEndpoint)); return;
      }
      if (path === '/check' && method === 'POST') {
        if (!publicSettings(settings).configured) throw new Error('请先保存模型名称与所需的 API Key');
        send(response, 200, await check(settings, directory)); return;
      }
      if (path === '/sessions' && method === 'GET') { send(response, 200, { sessions: (await store.sessions(modeOf(url.searchParams.get('mode')))).slice(0, 100).map(record => redactValue(summary(record), [settings.apiKey, token, mcpToken])) }); return; }
      if (path === '/sessions' && method === 'POST') {
        const input = await body(request); const mode = modeOf(input.mode);
        if ((await store.sessions(mode)).length >= 200) throw new Error('已达到每个环境 200 个会话上限，请归档本地会话文件后再创建');
        const record = { id: randomUUID(), title: '新会话', mode, updatedAt: new Date().toISOString(), messages: [], running: false };
        await store.saveSession(record); send(response, 201, summary(record)); return;
      }
      const approvalMatch = path.match(/^\/sessions\/([a-f0-9-]{36})\/approvals\/([a-f0-9-]{36})$/);
      if (approvalMatch && method === 'POST') {
        const input = await body(request);
        if (!input || Object.keys(input).length !== 1 || !['approve', 'reject'].includes(input.decision)) { send(response, 400, { error: '仅接受 approve 或 reject 确认决定' }); return; }
        const state = active.get(approvalMatch[1]);
        if (!state?.gate) { send(response, 409, { error: '会话已停止或确认请求不存在' }); return; }
        try { await state.gate.decide(approvalMatch[2], input.decision); }
        catch (error) { send(response, 409, { error: safeError(error, [token, mcpToken, settings.apiKey]) }); return; }
        send(response, 200, { ok: true }); return;
      }
      const match = path.match(/^\/sessions\/([a-f0-9-]{36})(?:\/(messages|stop|events))?$/);
      if (!match) { send(response, 404, { error: '接口不存在' }); return; }
      const id = match[1]; const operation = match[2]; const record = active.get(id)?.record ?? await store.session(id);
      if (method === 'GET' && !operation) { send(response, 200, view(record, active.get(id)?.secrets ?? [settings.apiKey, token, mcpToken])); return; }
      if (method === 'GET' && operation === 'events') {
        if (streams.size >= 24 || (listeners.get(id)?.size ?? 0) >= 6) { send(response, 429, { error: '会话连接过多，请关闭多余窗口' }); return; }
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' });
        response.flushHeaders?.(); streams.add(response);
        let latest = record; let previous = ''; let closed = false; let dirty = true; let lastText; let wasRunning;
        const update = (next) => { latest = next; dirty = true; };
        const subscribers = listeners.get(id) ?? new Set(); subscribers.add(update); listeners.set(id, subscribers);
        const emit = () => {
          if (closed) return;
          latest = active.get(id)?.record ?? latest;
          // Check backpressure even when the completed transcript is unchanged.
          if (response.writableLength > 1_500_000) { response.destroy(); return; }
          const text = latest.messages.at(-1)?.text; const isRunning = active.has(id);
          if (!dirty && text === lastText && isRunning === wasRunning) return;
          dirty = false; lastText = text; wasRunning = isRunning;
          const data = JSON.stringify(view(latest, active.get(id)?.secrets ?? [settings.apiKey, token, mcpToken]));
          if (data === previous) return;
          previous = data; response.write(`event: snapshot\ndata: ${data}\n\n`);
        };
        const timer = setInterval(emit, 100); timer.unref();
        const heartbeat = setInterval(() => { if (!closed) response.write(': keep-alive\n\n'); }, 15000); heartbeat.unref();
        const cleanup = () => { closed = true; clearInterval(timer); clearInterval(heartbeat); streams.delete(response); subscribers.delete(update); if (!subscribers.size) listeners.delete(id); };
        response.once('close', cleanup); emit(); return;
      }
      if (method === 'POST' && operation === 'stop') {
        active.get(id)?.controller.abort(); send(response, 200, { ok: true, message: '已请求停止助手；平台任务需在任务中心单独处理' }); return;
      }
      if (method !== 'POST' || operation !== 'messages') { send(response, 405, { error: '不支持的操作' }); return; }
      if (!publicSettings(settings).configured) throw new Error('请先在系统设置 → AI 助手中配置模型');
      if (active.has(id)) { send(response, 409, { error: '当前助手正在执行，请等待完成或先停止' }); return; }
      if (active.size >= 4) { send(response, 429, { error: '同时最多运行 4 个助手会话' }); return; }
      if (configurationChanging || readVersion !== settingsVersion) { send(response, 409, { error: 'AI 设置正在更新，请稍后重试' }); return; }
      if (record.messages.length >= 1000) throw new Error('本次会话较长，请新建会话继续');
      const input = await body(request); const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (active.has(id)) { send(response, 409, { error: '当前助手正在执行，请等待完成或先停止' }); return; }
      if (active.size >= 4) { send(response, 429, { error: '同时最多运行 4 个助手会话' }); return; }
      if (configurationChanging || readVersion !== settingsVersion) { send(response, 409, { error: 'AI 设置正在更新，请稍后重试' }); return; }
      if (!text || text.length > 12000) throw new Error('消息需为 1–12000 个字符');
      const context = { machineIds: Array.isArray(input.context?.machineIds) ? [...new Set(input.context.machineIds.filter((value) => typeof value === 'string' && value.length <= 64))].slice(0, 50) : [],
        viewedMachineId: typeof input.context?.viewedMachineId === 'string' ? input.context.viewedMachineId.slice(0, 64) : undefined,
        page: ['machines', 'programs', 'jobs', 'settings'].includes(input.context?.page) ? input.context.page : 'machines' };
      const onMessage = (role, message, extra = {}) => { const item = { id: randomUUID(), role, text: safeError(message, [settings.apiKey, token, mcpToken], 48000), createdAt: new Date().toISOString(), ...extra }; record.messages.push(item); notify(record); return item; };
      onMessage('user', text, { context }); if (record.title === '新会话') record.title = text.slice(0, 48);
      record.running = true; record.updatedAt = new Date().toISOString();
      const controller = new AbortController(); const state = { record, controller, done: null, gate: null, timeout: null, secrets: [settings.apiKey, token, mcpToken] }; active.set(id, state);
      try { await store.saveSession(record); } catch (error) { active.delete(id); throw error; }
      const startTimeout = () => { state.timeout = setTimeout(() => controller.abort(), 180000); state.timeout.unref(); };
      startTimeout();
      const persist = async () => {
        for (const message of record.messages) message.text = safeError(message.text, [settings.apiKey, token, mcpToken], 48000);
        await store.saveSession(record); notify(record);
      };
      state.gate = new ConfirmationGate({ record, secret: token, signal: controller.signal, onMessage, persist });
      const requestApproval = async (request) => {
        clearTimeout(state.timeout);
        try { return await state.gate.request(request); }
        finally { if (!controller.signal.aborted) startTimeout(); }
      };
      state.done = run({ record, settings, directory, mcpEndpoint, mcpToken, text, context, signal: controller.signal, onMessage, onChange: persist, onReady: () => {}, requestApproval })
        .catch((error) => onMessage('error', controller.signal.aborted ? '助手已停止或达到 3 分钟运行上限。已提交任务会继续执行，请到任务中心核对。' : safeError(error, [settings.apiKey, token, mcpToken])))
        .finally(async () => { clearTimeout(state.timeout); record.running = false; record.updatedAt = new Date().toISOString(); try { await persist(); } finally { active.delete(id); notify(record); } });
      // Keep persistence errors from becoming unhandled process rejections.
      void state.done.catch(() => { active.delete(id); notify(record); });
      send(response, 202, { ok: true });
    } catch (error) { send(response, 400, { error: safeError(error, [settings?.apiKey, token, mcpToken]) }); }
  });
  return { server, store, async close() { for (const response of streams) response.end(); for (const state of active.values()) state.controller.abort(); await Promise.allSettled([...active.values()].map((state) => state.done)); await new Promise((done) => server.close(done)); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  const port = Number(process.env.AGENT_PORT || 4318);
  const host = await createAgentHost({ directory: resolve(process.env.AGENT_DATA_DIR || '.nexus-agent'), token: process.env.AGENT_SERVICE_TOKEN, mcpToken: process.env.PLATFORM_MCP_AGENT_TOKEN, mcpEndpoint: process.env.PLATFORM_MCP_URL || 'http://127.0.0.1:3000/api/mcp' });
  host.server.listen(port, '127.0.0.1', () => console.log(`NEXUS Pi Agent 已启动：http://127.0.0.1:${port}（密钥仅保存在本地服务端）`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void host.close().then(() => process.exit(0)); });
}
