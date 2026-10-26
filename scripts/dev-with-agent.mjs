import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

const port = Number(process.env.NEXUS_PORT || 3000);
const agentPort = Number(process.env.AGENT_PORT || 4318);
if (![port, agentPort].every((value) => Number.isInteger(value) && value > 1024 && value < 65536) || port === agentPort) throw new Error('NEXUS_PORT / AGENT_PORT 需要使用两个不同的有效端口');
let vars = '';
try { vars = await readFile('.dev.vars', 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const values = Object.fromEntries(vars.split(/\r?\n/).filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line)).map((line) => { const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1).replace(/^(['"])(.*)\1$/, '$2')]; }));
for (const key of ['AGENT_SERVICE_TOKEN', 'PLATFORM_MCP_AGENT_TOKEN', 'PLATFORM_MCP_TOKEN']) {
  if (!values[key] || values[key].length < 32 || values[key].startsWith('replace-')) values[key] = randomBytes(32).toString('hex');
}
values.AGENT_SERVICE_URL = `http://127.0.0.1:${agentPort}`;
for (const key of ['AGENT_SERVICE_TOKEN', 'PLATFORM_MCP_AGENT_TOKEN', 'PLATFORM_MCP_TOKEN', 'AGENT_SERVICE_URL']) {
  const line = `${key}=${values[key]}`;
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  vars = pattern.test(vars) ? vars.replace(pattern, line) : `${vars.trimEnd()}\n${line}\n`;
}
const varsTemporary = `.dev.vars.${randomBytes(8).toString('hex')}.tmp`;
await writeFile(varsTemporary, vars, { mode: 0o600 });
await rename(varsTemporary, '.dev.vars');
await mkdir('.nexus-agent', { recursive: true, mode: 0o700 });
const children = [];
let stopping = false;
function stop(code = 0) { if (stopping) return; stopping = true; for (const child of children) child.kill('SIGTERM'); process.exitCode = code; }
const agent = spawn(process.execPath, ['agent/server.mjs'], { stdio: 'inherit', env: { ...process.env, ...values, AGENT_PORT: String(agentPort), PLATFORM_MCP_URL: `http://127.0.0.1:${port}/api/mcp` } });
children.push(agent);
const web = spawn(process.execPath, ['node_modules/vinext/dist/cli.js', 'dev', '--port', String(port), '--hostname', '127.0.0.1'], { stdio: 'inherit', env: { ...process.env, WRANGLER_LOG_PATH: '.wrangler/wrangler.log' } });
children.push(web);
for (const child of children) { child.on('error', (error) => { console.error(error.message); stop(1); }); child.on('exit', (code) => { if (!stopping) stop(code || 0); }); }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop());
console.log(`AI 与控制台联合启动：http://127.0.0.1:${port} · 令牌已写入忽略提交的 .dev.vars`);
