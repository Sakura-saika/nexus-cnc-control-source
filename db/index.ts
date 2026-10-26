import { env } from "cloudflare:workers";
import { normalizeONumber, programSha256, validateFanucProgram } from "@/lib/gcode";
import type { GatewaySetting, ProbeRequest, ProbeResult } from "@/lib/gateway";

export type MachineRecord = {
  id: string;
  name: string;
  workshop: string;
  controller: string;
  network_host: string;
  focas_port: number;
  gateway_machine_id: string;
  capabilities_json: string;
  enabled: number;
  created_at: string;
  updated_at: string;
};

export type ProgramRecord = {
  id: string;
  o_number: string;
  name: string;
  category: string;
  machine_model: string;
  content: string;
  status: "draft" | "review" | "approved" | "deployed";
  version: number;
  deployed_machine: string | null;
  updated_at: string;
};

export type SettingRecord = {
  id: string;
  group_name: string;
  label: string;
  value: string;
  unit: string;
  min_value: number;
  max_value: number;
  machine_id: string;
  updated_at: string;
};

export type AuditRecord = {
  id: number;
  action: string;
  target: string;
  detail: string;
  severity: "info" | "success" | "warning" | "danger";
  actor: string;
  created_at: string;
};

export type ProgramDeploymentRecord = { machine_id: string; program_id: string; o_number: string; version: number; sha256: string; verified_at: string };

function getD1() {
  if (!env.DB) throw new Error("D1 数据库绑定 DB 不可用");
  return env.DB as D1Database;
}

export async function ensureDb() {
  const db = getD1();
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS app_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS machines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      workshop TEXT NOT NULL,
      controller TEXT NOT NULL,
      network_host TEXT NOT NULL,
      focas_port INTEGER NOT NULL DEFAULT 8193,
      gateway_machine_id TEXT NOT NULL,
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS programs (
      id TEXT PRIMARY KEY,
      o_number TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      machine_model TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      version INTEGER NOT NULL DEFAULT 1,
      deployed_machine TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS program_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      program_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      content TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS machine_settings (
      id TEXT PRIMARY KEY,
      group_name TEXT NOT NULL,
      label TEXT NOT NULL,
      value TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      min_value INTEGER NOT NULL,
      max_value INTEGER NOT NULL,
      machine_id TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      detail TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS program_deployments (
      machine_id TEXT NOT NULL,
      program_id TEXT NOT NULL,
      o_number TEXT NOT NULL,
      version INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      verified_at TEXT NOT NULL,
      PRIMARY KEY (machine_id, o_number)
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS machines_enabled_idx ON machines(enabled, id)"),
    db.prepare("CREATE INDEX IF NOT EXISTS program_revisions_program_idx ON program_revisions(program_id, version)"),
    db.prepare("CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC)"),
  ]);

  const cleanup = await db.prepare("SELECT id FROM app_migrations WHERE id = 'remove-validation-seed-v1'").first();
  if (!cleanup) {
    await db.batch([
      db.prepare("DELETE FROM program_revisions WHERE program_id IN ('valve-body-rough', 'spindle-bracket', 'shaft-turning', 'probe-cycle')"),
      db.prepare("DELETE FROM programs WHERE id IN ('valve-body-rough', 'spindle-bracket', 'shaft-turning', 'probe-cycle')"),
      db.prepare("DELETE FROM machine_settings WHERE id IN ('tool-life-warning', 'feed-override-limit', 'macro-500', 'work-offset-g54-z')"),
      db.prepare("DELETE FROM audit_events WHERE (action = '程序部署' AND target = 'CNC-02 · O2048') OR (action = '网关连接' AND target = 'CNC-03') OR (action = '机床报警' AND target = 'CNC-03 · SV0410')"),
      db.prepare("INSERT INTO app_migrations (id, applied_at) VALUES ('remove-validation-seed-v1', CURRENT_TIMESTAMP)"),
    ]);
  }
}

export async function getStoredControlData() {
  await ensureDb();
  const db = getD1();
  const [machineResult, programResult, settingResult, auditResult, deploymentResult] = await Promise.all([
    db.prepare("SELECT * FROM machines WHERE enabled = 1 ORDER BY workshop, id").all<MachineRecord>(),
    db.prepare("SELECT * FROM programs ORDER BY category, o_number").all<ProgramRecord>(),
    db.prepare("SELECT * FROM machine_settings ORDER BY group_name, machine_id, id").all<SettingRecord>(),
    db.prepare("SELECT * FROM audit_events ORDER BY id DESC LIMIT 200").all<AuditRecord>(),
    db.prepare("SELECT * FROM program_deployments ORDER BY verified_at DESC").all<ProgramDeploymentRecord>(),
  ]);
  return {
    machines: machineResult.results,
    programs: programResult.results,
    settings: settingResult.results,
    audit: auditResult.results,
    deployments: deploymentResult.results,
  };
}

export async function getMachine(id: string) {
  await ensureDb();
  return getD1().prepare("SELECT * FROM machines WHERE id = ? AND enabled = 1").bind(id).first<MachineRecord>();
}

export async function saveMachine(input: ProbeRequest & { workshop: string }, probe: ProbeResult, actor: string, createOnly = false) {
  await ensureDb();
  const db = getD1();
  const now = new Date().toISOString();
  const machineId = normalizeMachineId(input.id);
  const values = [machineId, input.name.trim(), input.workshop.trim(), probe.controller, input.networkHost.trim(), input.focasPort, probe.gatewayMachineId, JSON.stringify(probe.capabilities), now, now];
  if (createOnly) {
    // Two concurrent probes must not overwrite a machine that the first probe
    // has already registered, or create aliases that bypass per-machine claims.
    const inserted = await db.prepare(`INSERT INTO machines
      (id, name, workshop, controller, network_host, focas_port, gateway_machine_id, capabilities_json, enabled, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM machines WHERE enabled = 1 AND gateway_machine_id = ?)
      ON CONFLICT(id) DO NOTHING`).bind(...values, probe.gatewayMachineId).run();
    if (inserted.meta.changes !== 1) throw new Error("设备编号已被使用或此网关设备已经登记，请刷新后检查");
  } else {
    await db.prepare(`INSERT INTO machines
      (id, name, workshop, controller, network_host, focas_port, gateway_machine_id, capabilities_json, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, workshop = excluded.workshop,
      controller = excluded.controller, network_host = excluded.network_host, focas_port = excluded.focas_port,
      gateway_machine_id = excluded.gateway_machine_id, capabilities_json = excluded.capabilities_json,
      enabled = 1, updated_at = excluded.updated_at`)
      .bind(...values).run();
  }
  await db.prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('连接验证', ?, ?, 'success', ?, ?)")
    .bind(machineId, `${probe.controller} · ${probe.latencyMs}ms · 能力探测成功`, actor, now).run();
  await replaceMachineSettings(machineId, probe.writableSettings, now);
}

async function replaceMachineSettings(machineId: string, settings: GatewaySetting[], now: string) {
  const db = getD1();
  const statements = [db.prepare("DELETE FROM machine_settings WHERE machine_id = ?").bind(machineId)];
  for (const setting of settings) {
    if (!setting.id || !Number.isFinite(setting.minValue) || !Number.isFinite(setting.maxValue)) continue;
    statements.push(db.prepare(`INSERT INTO machine_settings
      (id, group_name, label, value, unit, min_value, max_value, machine_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(`${machineId}:${setting.id}`, setting.groupName || "网关白名单", setting.label || setting.id, String(setting.value), setting.unit || "", setting.minValue, setting.maxValue, machineId, now));
  }
  await db.batch(statements);
}

export async function removeMachine(id: string, actor: string) {
  const machine = await getMachine(id);
  if (!machine) throw new Error("设备不存在");
  const now = new Date().toISOString();
  await getD1().batch([
    getD1().prepare("UPDATE machines SET enabled = 0, updated_at = ? WHERE id = ?").bind(now, id),
    getD1().prepare("DELETE FROM machine_settings WHERE machine_id = ?").bind(id),
    getD1().prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('移除设备', ?, ?, 'warning', ?, ?)")
      .bind(id, `${machine.name} 已从设备库停用，历史审计保留`, actor, now),
  ]);
}

export async function createProgram(input: { oNumber: string; name: string; category: string; machineModel: string; content: string }, actor: string) {
  await ensureDb();
  const oNumber = normalizeONumber(input.oNumber);
  const content = input.content.replace(/\r\n?/g, "\n");
  const diagnostics = validateFanucProgram(content, oNumber);
  if (diagnostics.some((item) => item.severity === "error")) {
    throw new Error(diagnostics.find((item) => item.severity === "error")?.message ?? "程序检查失败");
  }
  const duplicate = await getD1().prepare("SELECT id FROM programs WHERE o_number = ?").bind(oNumber).first();
  if (duplicate) throw new Error(`${oNumber} 已存在`);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await getD1().batch([
    getD1().prepare(`INSERT INTO programs
      (id, o_number, name, category, machine_model, content, status, version, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?)`)
      .bind(id, oNumber, input.name.trim(), input.category.trim(), input.machineModel.trim(), content, now),
    getD1().prepare("INSERT INTO program_revisions (program_id, version, content, message, created_at) VALUES (?, 1, ?, '创建程序', ?)")
      .bind(id, content, now),
    getD1().prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('创建程序', ?, '创建版本 v1', 'info', ?, ?)")
      .bind(`${oNumber} · ${input.name.trim()}`, actor, now),
  ]);
}

export async function importProgramFromMachine(machine: MachineRecord, input: { oNumber: string; name?: string; content: string }, actor: string) {
  await ensureDb();
  const oNumber = normalizeONumber(input.oNumber);
  const diagnostics = validateFanucProgram(input.content, oNumber);
  if (diagnostics.some((item) => item.severity === "error")) {
    throw new Error(`机床返回的程序未通过完整性检查：${diagnostics.find((item) => item.severity === "error")?.message}`);
  }
  const existing = await getD1().prepare("SELECT * FROM programs WHERE o_number = ?").bind(oNumber).first<ProgramRecord>();
  const id = existing?.id ?? crypto.randomUUID();
  const version = existing ? existing.version + 1 : 1;
  const name = input.name?.trim() || existing?.name || `${machine.id} 导入程序`;
  const now = new Date().toISOString();
  await getD1().batch([
    getD1().prepare(`INSERT INTO programs
      (id, o_number, name, category, machine_model, content, status, version, deployed_machine, updated_at)
      VALUES (?, ?, ?, '机床导入', ?, ?, 'draft', ?, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, machine_model = excluded.machine_model,
      content = excluded.content, status = 'draft', version = excluded.version, deployed_machine = NULL, updated_at = excluded.updated_at`)
      .bind(id, oNumber, name, machine.controller, input.content, version, now),
    getD1().prepare("INSERT INTO program_revisions (program_id, version, content, message, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, version, input.content, `从 ${machine.id} 拉取`, now),
    getD1().prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('拉取程序', ?, ?, 'success', ?, ?)")
      .bind(`${machine.id} · ${oNumber}`, `已保存为版本 v${version}`, actor, now),
  ]);
}

export async function getProgram(id: string) {
  await ensureDb();
  return getD1().prepare("SELECT * FROM programs WHERE id = ?").bind(id).first<ProgramRecord>();
}

export async function saveProgram(input: { id: string; content: string; message: string; expectedVersion: number }, actor: string) {
  const program = await getProgram(input.id);
  if (!program) throw new Error("程序不存在");
  if (program.version !== input.expectedVersion) throw new Error("程序已被其他人更新，请刷新后再保存");
  normalizeONumber(program.o_number);
  if (new TextEncoder().encode(input.content).byteLength > 1024 * 1024) throw new Error("程序超过 1 MiB 平台限制");
  const version = program.version + 1;
  const now = new Date().toISOString();
  const message = input.message.trim().slice(0, 160) || "保存编辑";
  const db = getD1();
  const updateResult = await db.prepare("UPDATE programs SET content = ?, version = ?, status = 'draft', deployed_machine = NULL, updated_at = ? WHERE id = ? AND version = ?")
    .bind(input.content, version, now, input.id, input.expectedVersion).run();
  if (updateResult.meta.changes !== 1) throw new Error("程序已被其他人更新，请刷新后再保存");
  await db.batch([
    db.prepare("INSERT INTO program_revisions (program_id, version, content, message, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(input.id, version, input.content, message, now),
    db.prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('保存程序', ?, ?, 'info', ?, ?)")
      .bind(`${program.o_number} · ${program.name}`, `创建版本 v${version} · ${message}`, actor, now),
  ]);
}

export async function approveProgram(id: string, actor: string, expectedVersion?: number) {
  const program = await getProgram(id);
  if (!program) throw new Error("程序不存在");
  if (expectedVersion !== undefined && program.version !== expectedVersion) throw new Error("程序版本已变化，请重新批准");
  const diagnostics = validateFanucProgram(program.content, program.o_number);
  const error = diagnostics.find((item) => item.severity === "error");
  if (error) throw new Error(`程序存在阻断问题：${error.message}`);
  const hash = await programSha256(program.content);
  const now = new Date().toISOString();
  const approved = await getD1().prepare("UPDATE programs SET status = 'approved', updated_at = ? WHERE id = ? AND version = ?").bind(now, id, program.version).run();
  if (approved.meta.changes !== 1) throw new Error("程序版本已变化，请重新批准");
  await getD1().batch([
    getD1().prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('批准程序', ?, ?, 'success', ?, ?)")
      .bind(`${program.o_number} · ${program.name}`, `版本 v${program.version} · SHA-256 ${hash.slice(0, 12)}`, actor, now),
  ]);
}

export async function markProgramDeployed(program: ProgramRecord, machine: MachineRecord, hash: string, actor: string) {
  const now = new Date().toISOString();
  await getD1().batch([
    getD1().prepare(`INSERT INTO program_deployments (machine_id, program_id, o_number, version, sha256, verified_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(machine_id, o_number) DO UPDATE SET
      program_id = excluded.program_id, version = excluded.version, sha256 = excluded.sha256, verified_at = excluded.verified_at`)
      .bind(machine.id, program.id, program.o_number, program.version, hash, now),
    getD1().prepare("UPDATE programs SET status = 'approved', deployed_machine = ?, updated_at = ? WHERE id = ? AND version = ?")
      .bind(machine.id, now, program.id, program.version),
    getD1().prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('上传程序到 CNC', ?, ?, 'success', ?, ?)")
      .bind(`${machine.id} · ${program.o_number}`, `本地版本 v${program.version} 已上传并回读校验 · SHA-256 ${hash.slice(0, 12)}`, actor, now),
  ]);
}

export async function getSetting(id: string) {
  await ensureDb();
  return getD1().prepare("SELECT * FROM machine_settings WHERE id = ?").bind(id).first<SettingRecord>();
}

export async function updateSettingValue(setting: SettingRecord, value: number, reason: string, actor: string) {
  const now = new Date().toISOString();
  await getD1().batch([
    getD1().prepare("UPDATE machine_settings SET value = ?, updated_at = ? WHERE id = ?").bind(String(value), now, setting.id),
    getD1().prepare("INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES ('参数写入', ?, ?, 'warning', ?, ?)")
      .bind(`${setting.machine_id} · ${setting.label}`, `${setting.value}${setting.unit} → ${value}${setting.unit} · ${reason}`, actor, now),
  ]);
}

export async function addAudit(input: {
  action: string;
  target: string;
  detail: string;
  severity: AuditRecord["severity"];
  actor: string;
}) {
  await ensureDb();
  await getD1().prepare(
    "INSERT INTO audit_events (action, target, detail, severity, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(input.action, input.target, input.detail, input.severity, input.actor, new Date().toISOString()).run();
}

function normalizeMachineId(value: string) {
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(normalized)) {
    throw new Error("设备编号只允许 2～32 位大写字母、数字、下划线或连字符");
  }
  return normalized;
}
