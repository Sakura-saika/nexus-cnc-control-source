import { env } from "cloudflare:workers";

import { resolveControllerName } from "./controller-name";

export type GatewayCapabilities = {
  programTextProfile?: ProgramTextProfile;
  snapshots: boolean;
  alarms: boolean;
  programDirectory: boolean;
  programRead: boolean;
  programWrite: boolean;
  macroRead: boolean;
  macroWrite: boolean;
  settingWrite: boolean;
  offsetRead: boolean;
  parameterRead: boolean;
  diagnosticRead: boolean;
  historyRead: boolean;
  pmcRead: boolean;
  dataServer: boolean;
  machineControl: boolean;
  allowedProgramNumbers: number[];
};

export type ProgramTextProfile = { codePage: number; encodingName: string; nonAsciiCommentsConfirmed: boolean; maxCommentBytes: number; maxLineBytes: number; profileId: string; validationVersion: 1 };
export type ProgramTextValidation = { ok: true; encodedBytes: number; textProfile: ProgramTextProfile };
export function parseProgramTextProfile(value: unknown): ProgramTextProfile | undefined {
  if (!value || typeof value !== "object") return undefined;
  const p = value as Record<string, unknown>;
  if (![20127, 932, 936, 950, 65001].includes(p.codePage as number) || typeof p.encodingName !== "string" || typeof p.nonAsciiCommentsConfirmed !== "boolean" || p.validationVersion !== 1 || typeof p.profileId !== "string" || !/^[a-f0-9]{64}$/.test(p.profileId) || ![p.maxCommentBytes, p.maxLineBytes].every(n => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1048576)) return undefined;
  return p as ProgramTextProfile;
}

export type GatewayCapabilityCheck = {
  module: string;
  function: string;
  returnCode: number;
  returnLabel: string;
  status: "verified" | "unsupported" | "missing-option" | "call-error" | "probe-error";
  detail?: string;
  error?: string;
};

export type GatewayCapabilityValidation = {
  capabilities: GatewayCapabilities;
  checks: GatewayCapabilityCheck[];
  readOnly: boolean;
  capturedAt: string;
};

export type GatewaySetting = {
  id: string;
  groupName: string;
  label: string;
  value: string;
  unit: string;
  minValue: number;
  maxValue: number;
};

export type ProbeRequest = {
  id: string;
  name: string;
  networkHost: string;
  focasPort: number;
};

export type ProbeResult = {
  gatewayMachineId: string;
  controller: string;
  controllerType?: string;
  machineType?: string;
  additionalInfo?: number;
  series: string;
  version: string;
  axes: string[];
  latencyMs: number;
  capabilities: GatewayCapabilities;
  writableSettings: GatewaySetting[];
};

export type MachineSnapshot = {
  status: "running" | "ready" | "alarm" | "offline" | "paused" | "unknown";
  mode: string;
  program: string | null;
  sequence: number | null;
  progress: number | null;
  spindle: number | null;
  feed: number | null;
  positions: Record<string, number | null>;
  parts: number | null;
  alarm: string | null;
  capturedAt: string;
  latencyMs: number | null;
  connectionError?: string;
};

export type MachineAlarm = {
  number: number;
  type: number;
  typeLabel: string;
  axis: number;
  message: string;
};

export type MachineProgramEntry = {
  oNumber: string;
  size: number;
  comment: string;
  modifiedAt: string | null;
};

export type MachineMacro = {
  number: number;
  value: number | null;
  decimals: number | null;
  available: boolean;
  returnCode?: number;
};

type GatewayEnv = Cloudflare.Env & {
  GATEWAY_BASE_URL?: string;
  GATEWAY_TOKEN?: string;
  GATEWAY_TIMEOUT_MS?: string;
};

const currentEnv = env as GatewayEnv;

export class GatewayError extends Error {
  constructor(message: string, public readonly status = 502) {
    super(message);
    this.name = "GatewayError";
  }
}

export function gatewayState() {
  const baseUrl = currentEnv.GATEWAY_BASE_URL?.trim().replace(/\/+$/, "") ?? "";
  const secureUrl = /^https:\/\//.test(baseUrl) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(baseUrl);
  return {
    configured: secureUrl && Boolean(currentEnv.GATEWAY_TOKEN?.trim()),
    baseUrl,
  };
}

async function gatewayFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { configured, baseUrl } = gatewayState();
  if (!configured) {
    throw new GatewayError("尚未配置安全的 GATEWAY_BASE_URL 与 GATEWAY_TOKEN，无法访问现场边缘网关", 503);
  }

  const configuredTimeout = Number(currentEnv.GATEWAY_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 1000 && configuredTimeout <= 30000
    ? configuredTimeout
    : 8000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = new Headers(init?.headers);
    headers.set("accept", "application/json");
    if (init?.body) headers.set("content-type", "application/json");
    if (currentEnv.GATEWAY_TOKEN) headers.set("authorization", `Bearer ${currentEnv.GATEWAY_TOKEN}`);
    headers.set("x-nexus-request-id", crypto.randomUUID());

    const response = await fetch(`${baseUrl}${path}`, { ...init, headers, signal: controller.signal });
    const body = await response.json().catch(() => null) as { error?: string; message?: string } | T | null;
    if (!response.ok) {
      const remoteMessage = body && typeof body === "object" && ("error" in body || "message" in body)
        ? String(body.error ?? body.message ?? "")
        : "";
      throw new GatewayError(remoteMessage || `边缘网关返回 HTTP ${response.status}`, response.status);
    }
    if (!body) throw new GatewayError("边缘网关返回了空响应");
    return body as T;
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new GatewayError(`边缘网关在 ${timeoutMs}ms 内未响应`, 504);
    }
    throw new GatewayError(error instanceof Error ? `边缘网关连接失败：${error.message}` : "边缘网关连接失败");
  } finally {
    clearTimeout(timeout);
  }
}

export async function probeMachine(input: ProbeRequest): Promise<ProbeResult> {
  const result = await gatewayFetch<ProbeResult>("/v1/machines:probe", {
    method: "POST",
    body: JSON.stringify({
      id: input.id,
      name: input.name,
      host: input.networkHost,
      port: input.focasPort,
    }),
  });
  if (!result.gatewayMachineId || !result.controller) {
    throw new GatewayError("边缘网关探测结果缺少设备标识或控制器信息");
  }
  return {
    ...result,
    controller: resolveControllerName(result.controller, result),
    axes: Array.isArray(result.axes) ? result.axes.map(String) : [],
    capabilities: {
      programTextProfile: parseProgramTextProfile(result.capabilities?.programTextProfile),
      snapshots: Boolean(result.capabilities?.snapshots),
      alarms: Boolean(result.capabilities?.alarms),
      programDirectory: Boolean(result.capabilities?.programDirectory),
      programRead: Boolean(result.capabilities?.programRead),
      programWrite: Boolean(result.capabilities?.programWrite),
      macroRead: Boolean(result.capabilities?.macroRead),
      macroWrite: Boolean(result.capabilities?.macroWrite),
      settingWrite: Boolean(result.capabilities?.settingWrite),
      offsetRead: Boolean(result.capabilities?.offsetRead),
      parameterRead: Boolean(result.capabilities?.parameterRead),
      diagnosticRead: Boolean(result.capabilities?.diagnosticRead),
      historyRead: Boolean(result.capabilities?.historyRead),
      pmcRead: Boolean(result.capabilities?.pmcRead),
      dataServer: Boolean(result.capabilities?.dataServer),
      machineControl: false,
      allowedProgramNumbers: Array.isArray(result.capabilities?.allowedProgramNumbers)
        ? result.capabilities.allowedProgramNumbers.map(Number).filter((value) => Number.isInteger(value) && value > 0)
        : [],
    },
    writableSettings: Array.isArray(result.writableSettings) ? result.writableSettings : [],
  };
}

export async function readMachineSnapshot(gatewayMachineId: string): Promise<MachineSnapshot> {
  const snapshot = await gatewayFetch<MachineSnapshot>(`/v1/machines/${encodeURIComponent(gatewayMachineId)}/snapshot`);
  const allowedStatuses = new Set<MachineSnapshot["status"]>(["running", "ready", "alarm", "offline", "paused", "unknown"]);
  const status = allowedStatuses.has(snapshot.status) ? snapshot.status : "unknown";
  const positions = snapshot.positions && typeof snapshot.positions === "object"
    ? Object.fromEntries(Object.entries(snapshot.positions).map(([axis, value]) => [axis.toUpperCase(), finiteNumber(value)]))
    : {};
  return {
    status,
    mode: typeof snapshot.mode === "string" ? snapshot.mode : "—",
    program: typeof snapshot.program === "string" ? snapshot.program : null,
    sequence: finiteNumber(snapshot.sequence),
    progress: finiteNumber(snapshot.progress),
    spindle: finiteNumber(snapshot.spindle),
    feed: finiteNumber(snapshot.feed),
    positions,
    parts: finiteNumber(snapshot.parts),
    alarm: typeof snapshot.alarm === "string" ? snapshot.alarm : null,
    capturedAt: typeof snapshot.capturedAt === "string" ? snapshot.capturedAt : new Date().toISOString(),
    latencyMs: finiteNumber(snapshot.latencyMs),
  };
}

export async function readMachineProgram(gatewayMachineId: string, oNumber: string) {
  return gatewayFetch<{ oNumber: string; name?: string; content: string }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/programs/${encodeURIComponent(oNumber)}`,
  );
}

export async function listMachinePrograms(gatewayMachineId: string) {
  return gatewayFetch<{ programs: MachineProgramEntry[]; count: number }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/programs`,
  );
}

export async function readMachineAlarms(gatewayMachineId: string) {
  return gatewayFetch<{ alarms: MachineAlarm[]; count: number; capturedAt: string }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/alarms`,
  );
}

export async function readMachineMacros(gatewayMachineId: string, from: number, count: number) {
  return gatewayFetch<{ macros: MachineMacro[]; from: number; count: number; capturedAt: string }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/macros?from=${encodeURIComponent(from)}&count=${encodeURIComponent(count)}`,
  );
}

export async function readMachineCapabilityValidation(gatewayMachineId: string) {
  const result = await gatewayFetch<GatewayCapabilityValidation>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/capabilities`,
  );
  return {
    ...result,
    capabilities: normalizeCapabilities(result.capabilities),
    checks: Array.isArray(result.checks) ? result.checks.map((check) => ({
      module: String(check.module ?? ""),
      function: String(check.function ?? ""),
      returnCode: Number(check.returnCode),
      returnLabel: String(check.returnLabel ?? ""),
      status: check.status,
      detail: check.detail ? String(check.detail) : undefined,
      error: check.error ? String(check.error) : undefined,
    })) : [],
    readOnly: result.readOnly === true,
    capturedAt: typeof result.capturedAt === "string" ? result.capturedAt : new Date().toISOString(),
  } satisfies GatewayCapabilityValidation;
}

export async function validateMachineProgramText(gatewayMachineId: string, input: { oNumber: string; content: string }): Promise<ProgramTextValidation> {
  const result = await gatewayFetch<ProgramTextValidation>(`/v1/machines/${encodeURIComponent(gatewayMachineId)}/programs:validate-text`, { method: "POST", body: JSON.stringify(input) });
  const profile = parseProgramTextProfile(result.textProfile);
  if (result.ok !== true || !profile || !Number.isInteger(result.encodedBytes) || result.encodedBytes < 1 || result.encodedBytes > 1048576) throw new GatewayError("网关未返回有效的程序字符检查结果，请更新网关");
  return { ok: true, encodedBytes: result.encodedBytes, textProfile: profile };
}

export async function deployMachineProgram(gatewayMachineId: string, input: { oNumber: string; content: string; sha256: string; textProfileId?: string }) {
  return gatewayFetch<{ accepted: boolean; operationId?: string }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/programs:deploy`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function inspectMachineProgram(gatewayMachineId: string, oNumber: string) {
  return gatewayFetch<{ exists: boolean; sha256?: string; safeDeploySupported: boolean }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/programs:inspect?oNumber=${encodeURIComponent(oNumber)}`,
  );
}
export async function deployMachineProgramSafely(gatewayMachineId: string, input: { oNumber: string; content: string; sha256: string; expiresAt: string; textProfileId?: string }) {
  return gatewayFetch<{ accepted: boolean; written: boolean; error?: string; operationId?: string }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/programs:deploy-safe`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function writeMachineSetting(gatewayMachineId: string, input: { id: string; value: number; reason: string }) {
  return gatewayFetch<{ value: number; verified: boolean }>(
    `/v1/machines/${encodeURIComponent(gatewayMachineId)}/settings:write`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeCapabilities(value: Partial<GatewayCapabilities> | null | undefined): GatewayCapabilities {
  return {
    programTextProfile: parseProgramTextProfile(value?.programTextProfile),
    snapshots: Boolean(value?.snapshots),
    alarms: Boolean(value?.alarms),
    programDirectory: Boolean(value?.programDirectory),
    programRead: Boolean(value?.programRead),
    programWrite: Boolean(value?.programWrite),
    macroRead: Boolean(value?.macroRead),
    macroWrite: Boolean(value?.macroWrite),
    settingWrite: Boolean(value?.settingWrite),
    offsetRead: Boolean(value?.offsetRead),
    parameterRead: Boolean(value?.parameterRead),
    diagnosticRead: Boolean(value?.diagnosticRead),
    historyRead: Boolean(value?.historyRead),
    pmcRead: Boolean(value?.pmcRead),
    dataServer: Boolean(value?.dataServer),
    machineControl: false,
    allowedProgramNumbers: Array.isArray(value?.allowedProgramNumbers)
      ? value.allowedProgramNumbers.map(Number).filter((item) => Number.isInteger(item) && item > 0)
      : [],
  };
}
