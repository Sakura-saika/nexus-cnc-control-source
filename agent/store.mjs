import { mkdir, readFile, rename, writeFile, chmod, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const defaults = { provider: 'openai-compatible', model: '', baseUrl: 'https://api.openai.com/v1', apiKey: '', policy: 'read-only' };
export function validateSettings(input, previous = defaults) {
  const provider = input.provider ?? previous.provider;
  if (!['openai-compatible', 'openai', 'anthropic'].includes(provider)) throw new Error('请选择支持的模型供应商');
  const model = String(input.model ?? previous.model).trim();
  if (model.length > 200) throw new Error('模型名称过长');
  const baseUrl = String(input.baseUrl ?? previous.baseUrl).trim().replace(/\/$/, '');
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || baseUrl.length > 1024) throw new Error('模型地址必须是无认证信息、查询或片段的 HTTP(S) 地址');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('远程模型地址需使用 HTTPS；本机模型可用 HTTP');
  const policy = input.policy ?? previous.policy;
  if (!['read-only', 'demo-control', 'confirm-control'].includes(policy)) throw new Error('无效的执行策略');
  const sameEndpoint = provider === previous.provider && baseUrl === previous.baseUrl;
  const apiKey = input.apiKey === undefined || input.apiKey === '' ? (sameEndpoint ? previous.apiKey : '') : String(input.apiKey);
  if (apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new Error('API Key 格式无效');
  return { provider, model, baseUrl, apiKey, policy };
}
export function publicSettings(settings, mcpEndpoint) {
  return { provider: settings.provider, model: settings.model, baseUrl: settings.baseUrl, policy: settings.policy,
    hasApiKey: !!settings.apiKey, configured: !!settings.model && (settings.provider === 'openai-compatible' || !!settings.apiKey), available: true, mcpEndpoint };
}
export function safeError(error, secrets = [], limit = 2000) {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets.filter(Boolean)) text = text.split(secret).join('[已隐藏]');
  return text.slice(0, limit);
}
export class AgentStore {
  constructor(directory) { this.directory = directory; this.writes = new Map(); }
  async initialize() { await mkdir(join(this.directory, 'sessions'), { recursive: true, mode: 0o700 }); await chmod(this.directory, 0o700); }
  async read(name, fallback) {
    try { return JSON.parse(await readFile(join(this.directory, name), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error('AI 本地数据无法读取，请检查配置文件'); }
  }
  async write(name, data) {
    // Serialize each file; an older stream update must not overwrite a final result.
    const serialized = JSON.stringify(data, null, 2);
    const pending = (this.writes.get(name) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const path = join(this.directory, name); const temporary = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporary, serialized, { mode: 0o600 }); await rename(temporary, path);
    });
    this.writes.set(name, pending);
    try { await pending; } finally { if (this.writes.get(name) === pending) this.writes.delete(name); }
  }
  async settings() { return { ...defaults, ...await this.read('settings.json', {}) }; }
  async session(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效的会话编号');
    const data = await this.read(`sessions/${id}.json`, null);
    if (!data) throw new Error('会话不存在');
    return data;
  }
  saveSession(data) { return this.write(`sessions/${data.id}.json`, data); }
  async sessions(mode) {
    const names = (await readdir(join(this.directory, 'sessions'))).filter((name) => /^[a-f0-9-]{36}\.json$/.test(name));
    const records = await Promise.all(names.map((name) => this.read(`sessions/${name}`, null)));
    return records.filter((item) => item && item.mode === mode).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
