// Shared, side-effect-free fleet rules. Demo execution never calls a gateway.
import { LOCAL_UI_CONTEXT, operationContextForRecord, operationIdentity, operationSubject, type OperationContext, type OperationIdentity, type OperationReceipt } from "./operation-context";
import type { MaterialWorkspace, MaterialDispatch } from "./material-dispatch";
import type { ProgramTextValidation } from "./gateway";
export type FleetMode = "demo" | "live";
export type MachineStatus = "running" | "ready" | "paused" | "alarm" | "offline" | "unknown";
export type Command = "deploy" | "start" | "pause" | "reset";
export type TaskStatus = "queued" | "running" | "succeeded" | "blocked" | "failed" | "cancelled" | "uncertain";
export type FleetMachine = {
  id: string; name: string; group: string; controller: string; host: string; port: number;
  gatewayId: string; status: MachineStatus; mode: string; program: string | null;
  spindle: number | null; feed: number | null; positions: Record<string, number | null>;
  parts: number | null; progress: number | null; alarm: string | null; latency: number | null;
  capturedAt: string; programWrite: boolean; allowedPrograms: number[]; control: boolean;
};
export type FleetProgram = {
  id: string; oNumber: string; name: string; category: string; content: string;
  machineId?: string; // Optional explicit device scope; legacy unscoped programs remain unchanged.
  version: number; status: "draft" | "review" | "approved" | "deployed"; updatedAt: string;
};
export type FleetTask = { machineId: string; machineName: string; status: TaskStatus; message: string; startedAt?: string; finishedAt?: string; resultKind?: MaterialDispatch["resultKind"]; programTextValidation?: ProgramTextValidation };
export type FleetJob = Partial<OperationIdentity> & {
  id: string; requestId: string; command: Command | "maintenance"; createdAt: string; reason: string;
  program?: FleetProgram; tasks: FleetTask[];
  requestFingerprint?: string;
  materialDispatchId?: string;
};
export type FleetEvent = Partial<OperationIdentity> & { id: string; at: string; action: string; target: string; detail: string; level: "info" | "success" | "warning" | "danger"; requestId?: string };
export type FleetDeployment = { machineId: string; programId: string; oNumber: string; version: number; verifiedAt: string; jobId: string; source: "verified" | "legacy" };
export type FleetMachineProgram = { machineId: string; oNumber: string; name: string; content: string; version: number; programId: string; modifiedAt: string };
export type FleetState = { machines: FleetMachine[]; programs: FleetProgram[]; groups: string[]; jobs: FleetJob[]; events: FleetEvent[]; deployments: FleetDeployment[]; machinePrograms: FleetMachineProgram[]; demoSettings: Record<string, string>; operationRequests: OperationReceipt[]; material?: MaterialWorkspace };
export type FleetData = FleetState & { mode: FleetMode; gatewayConfigured: boolean; capturedAt: string; createdProgramId?: string };
export const commandLabels: Record<FleetJob["command"], string> = { deploy: "程序下发", start: "启动", pause: "暂停", reset: "复位", maintenance: "设备维护" };
export const statusLabels: Record<MachineStatus, string> = { running: "运行中", ready: "待机", paused: "已暂停", alarm: "报警", offline: "离线", unknown: "未知" };
export const taskLabels: Record<TaskStatus, string> = { queued: "等待执行", running: "执行中", succeeded: "已完成", blocked: "条件不符", failed: "失败", cancelled: "已取消", uncertain: "结果待核对" };
export const emptyFleet = (): FleetState => ({ machines: [], programs: [], groups: [], jobs: [], events: [], deployments: [], machinePrograms: [], demoSettings: {}, operationRequests: [] });
const sameONumber = (a: string, b: string) => Number(a.slice(1)) === Number(b.slice(1));

// Old workspaces did not distinguish approval from an installation on one CNC.
// Migrate only recorded successful jobs; never infer installation from a name.
export function upgradeFleetState(state: FleetState, demoSeed?: FleetState): FleetState {
  state.deployments ??= [];
  state.demoSettings ??= {};
  state.operationRequests ??= [];
  state.material ??= { recipes: [], dispatches: [] };
  const needsMachineMemory = !state.machinePrograms;
  state.machinePrograms ??= demoSeed?.machinePrograms.filter((program) => state.machines.some((machine) => machine.id === program.machineId)) ?? [];
  for (const program of state.programs) if (program.status === "deployed") program.status = "approved";
  for (const job of [...state.jobs].reverse()) {
    if (job.command !== "deploy" || !job.program) continue;
    for (const task of job.tasks) {
      if (task.status !== "succeeded") continue;
      const existing = state.deployments.find((item) => item.machineId === task.machineId && sameONumber(item.oNumber, job.program!.oNumber));
      const at = task.finishedAt ?? job.createdAt;
      if (!existing || Date.parse(at) > Date.parse(existing.verifiedAt)) recordDeployment(state, job, task.machineId, at);
      if (needsMachineMemory && demoSeed) installDemoProgram(state, job.program, task.machineId, at);
    }
  }
  syncMaterialDispatches(state);
  return state;
}

// Receipts and jobs share one CAS document: confirming, claiming and cancelling
// cannot lose the linkage or create a second physical operation.
export function syncMaterialDispatches(state: FleetState, now = new Date().toISOString()) {
  for (const dispatch of state.material?.dispatches ?? []) {
    const job = state.jobs.find(item => item.id === dispatch.jobId);
    const task = job?.tasks[0];
    if (["awaiting_approval", "queued"].includes(dispatch.status)) {
      const expired = Date.parse(dispatch.expiresAt) <= Date.parse(now);
      const disabled = !state.material?.recipes.some(item => item.id === dispatch.recipe?.id && item.enabled);
      if ((!task || task.status === "queued") && (expired || disabled)) {
        dispatch.status = expired ? "expired" : "blocked";
        dispatch.message = expired ? "派发已过期，未开始保存" : "方案已停用，未开始保存";
        dispatch.finishedAt = now;
        if (task) { task.status = "blocked"; task.message = dispatch.message; task.finishedAt = now; }
      }
    }
    if (task && dispatch.status !== "expired") {
      dispatch.status = task.status;
      dispatch.message = task.message;
      dispatch.finishedAt = task.finishedAt;
      dispatch.resultKind = task.resultKind;
    }
  }
}

export function materialReservation(state: FleetState, machineId: string, ownId?: string) {
  return state.material?.dispatches.some(item => item.id !== ownId && item.machineId === machineId && ["awaiting_approval", "queued", "running", "uncertain"].includes(item.status)) ?? false;
}

export function recordDeployment(state: FleetState, job: FleetJob, machineId: string, now: string) {
  if (!job.program) return;
  state.deployments = state.deployments.filter((item) => item.machineId !== machineId || !sameONumber(item.oNumber, job.program!.oNumber));
  state.deployments.push({ machineId, programId: job.program.id, oNumber: job.program.oNumber, version: job.program.version, verifiedAt: now, jobId: job.id, source: "verified" });
}

function installDemoProgram(state: FleetState, program: FleetProgram, machineId: string, now: string) {
  state.machinePrograms = state.machinePrograms.filter((item) => item.machineId !== machineId || !sameONumber(item.oNumber, program.oNumber));
  state.machinePrograms.push({ machineId, oNumber: program.oNumber, name: program.name, content: program.content, version: program.version, programId: program.id, modifiedAt: now });
}

export function selectDemoProgram(state: FleetState, machineId: string, oNumber: string) {
  const machine = state.machines.find((item) => item.id === machineId);
  if (!machine) throw new Error("设备不存在");
  if (!["ready", "paused"].includes(machine.status) || machine.alarm) throw new Error("选择加工程序需要设备待机或暂停，且无报警");
  if (!state.machinePrograms.some((item) => item.machineId === machineId && sameONumber(item.oNumber, oNumber))) throw new Error("程序尚未装载到这台设备，请先下发");
  machine.program = oNumber;
  machine.capturedAt = new Date().toISOString();
  addFleetEvent(state, "选择加工程序", machine.id, `演示：选择 ${oNumber}；未启动加工`);
}

export function commandBlocker(machine: FleetMachine, command: Command, program?: FleetProgram, mode: FleetMode = "demo"): string | null {
  if (["offline", "unknown"].includes(machine.status)) return "设备离线或状态未知";
  if (command !== "deploy" && (mode === "live" || !machine.control)) return "现场网关未开放执行控制";
  if (command === "deploy") {
    if (!program || !["approved", "deployed"].includes(program.status)) return "请选择已批准的程序版本";
    if (program.machineId && program.machineId !== machine.id) return `此程序仅适用于 ${program.machineId}，不能下发到 ${machine.id}`;
    if (!machine.programWrite || !machine.allowedPrograms.includes(Number(program.oNumber.slice(1)))) return `${program.oNumber} 不在程序写入白名单`;
    if (machine.status !== "ready" && machine.status !== "paused") return "设备需要停止或暂停";
    if (machine.alarm) return "设备存在活动报警";
    if (machine.mode !== "EDIT") return "请先将设备切换到 EDIT 模式";
  } else if (command === "start") {
    if (!["ready", "paused"].includes(machine.status) || machine.alarm) return "设备需要待机或暂停，且无报警";
    if (!["AUTO", "MEM"].includes(machine.mode)) return "启动需要 AUTO / MEM 模式";
    if (!machine.program) return "尚未选择加工程序";
  } else if (command === "pause" && machine.status !== "running") return "只有运行中的设备可以暂停";
  else if (command === "reset" && machine.status === "running") return "请先暂停运行中的设备";
  return null;
}

export function jobStatus(job: FleetJob): string {
  const statuses = job.tasks.map((task) => task.status);
  if (statuses.includes("running")) return "执行中";
  if (statuses.includes("queued")) return "待执行";
  if (statuses.includes("uncertain")) return "待核对";
  if (statuses.every((status) => status === "succeeded")) return "全部完成";
  if (statuses.every((status) => status === "cancelled")) return "已取消";
  if (statuses.some((status) => status === "succeeded")) return "部分完成";
  return "未完成";
}

export function createFleetJob(state: FleetState, input: { requestId: string; command: Command; machineIds: string[]; programId?: string; expectedProgramVersion?: number; reason: string; materialDispatchId?: string }, mode: FleetMode, now = new Date().toISOString(), context: OperationContext = LOCAL_UI_CONTEXT): FleetJob {
  syncMaterialDispatches(state, now);
  const fingerprint = JSON.stringify({ command: input.command, machineIds: [...new Set(input.machineIds)].sort(), programId: input.command === "deploy" ? input.programId ?? null : null, expectedProgramVersion: input.command === "deploy" ? input.expectedProgramVersion ?? null : null, reason: input.reason.trim() });
  const previous = state.jobs.find((job) => job.requestId === input.requestId && operationSubject(operationContextForRecord(job)) === operationSubject(context));
  if (previous) {
    const legacyFingerprint = JSON.stringify({ command: previous.command, machineIds: previous.tasks.map((task) => task.machineId).sort(), programId: previous.program?.id ?? null, expectedProgramVersion: input.expectedProgramVersion === undefined ? null : previous.program?.version ?? null, reason: previous.reason.trim() });
    if ((previous.requestFingerprint ?? legacyFingerprint) !== fingerprint) throw new Error("同一主体的 requestId 已用于不同操作参数，请使用新的请求标识");
    return previous;
  }
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(input.requestId)) throw new Error("请求标识无效");
  if (!["deploy", "start", "pause", "reset"].includes(input.command)) throw new Error("不支持的批量操作");
  const ids = [...new Set(input.machineIds)];
  if (!ids.length || ids.length > 50) throw new Error("每个任务请选择 1–50 台设备");
  if (input.reason.trim().length < 4 || input.reason.length > 200) throw new Error("请填写 4–200 字的操作说明");
  if (state.jobs.filter((job) => job.tasks.some((task) => ["queued", "running"].includes(task.status))).length >= 20) throw new Error("待执行任务过多，请先处理当前队列");
  const program = input.command === "deploy" ? state.programs.find((item) => item.id === input.programId) : undefined;
  if (input.command === "deploy" && (!program || !["approved", "deployed"].includes(program.status))) throw new Error("程序必须先批准才能下发");
  if (program && input.expectedProgramVersion !== undefined && program.version !== input.expectedProgramVersion) throw new Error("程序版本已变化，请重新确认下发版本");
  const tasks = ids.map((id): FleetTask => {
    const machine = state.machines.find((item) => item.id === id);
    if (!machine) throw new Error(`设备 ${id} 不存在`);
    const maintenance = state.jobs.some((job) => job.command === "maintenance" && job.tasks.some((task) => task.machineId === id && ["queued", "running", "uncertain"].includes(task.status)));
    const reason = materialReservation(state, id, input.materialDispatchId) ? "设备已有物料派发，请先处理物料任务" : maintenance ? "设备维护正在执行或结果待核对，请先处理维护任务" : commandBlocker(machine, input.command, program, mode);
    return { machineId: id, machineName: machine.name, status: reason ? "blocked" : "queued", message: reason || "等待执行；执行前将再次检查设备状态" };
  });
  const job: FleetJob = { id: crypto.randomUUID(), requestId: input.requestId, requestFingerprint: fingerprint, ...operationIdentity(context), command: input.command, createdAt: now, reason: input.reason.trim(), program: program ? { ...program } : undefined, tasks };
  state.jobs.unshift(job);
  addFleetEvent(state, "创建执行任务", `${commandLabels[input.command]} · ${ids.length} 台`, input.reason, "info", now, { ...context, requestId: input.requestId });
  return job;
}

export function addFleetEvent(state: FleetState, action: string, target: string, detail: string, level: FleetEvent["level"] = "info", at = new Date().toISOString(), context?: OperationContext) {
  state.events.unshift({ id: crypto.randomUUID(), at, action, target, detail, level, ...(context ? { ...operationIdentity(context), ...(context.requestId ? { requestId: context.requestId } : {}) } : {}) });
  state.events = state.events.slice(0, 1000);
}

export function expireClaims(state: FleetState, now = new Date().toISOString()) {
  // An interrupted physical write is never automatically replayed.
  for (const job of state.jobs) for (const task of job.tasks) {
    if (task.status === "running" && task.startedAt && Date.parse(now) - Date.parse(task.startedAt) > 120_000) {
      task.status = "uncertain"; task.message = "执行超时或服务中断，请核对设备；不会自动重试"; task.finishedAt = now;
      addFleetEvent(state, "执行结果待核对", task.machineId, task.message, "danger", now, operationContextForRecord(job));
    }
  }
  syncMaterialDispatches(state, now);
}

export function claimTask(state: FleetState, jobId: string, now = new Date().toISOString()): FleetTask | null {
  expireClaims(state, now);
  const job = state.jobs.find((item) => item.id === jobId);
  if (!job) throw new Error("任务不存在");
  const uncertain = new Set(state.jobs.flatMap((item) => item.tasks.filter((task) => task.status === "uncertain").map((task) => task.machineId)));
  for (const task of job.tasks) if (task.status === "queued" && uncertain.has(task.machineId)) {
    task.status = "blocked"; task.message = "该设备有结果待核对的任务，请现场核对后重新创建任务"; task.finishedAt = now;
  }
  const occupied = new Set(state.jobs.flatMap((item) => item.tasks.filter((task) => task.status === "running").map((task) => task.machineId)));
  const task = job.tasks.find((item) => item.status === "queued" && !occupied.has(item.machineId));
  if (!task) return null;
  task.status = "running"; task.startedAt = now; task.message = "正在检查设备并执行";
  return task;
}

// Maintenance uses the exact same persisted claims as queued commands. The
// public createJob API cannot manufacture this internal task type.
export function claimMaintenance(state: FleetState, machineId: string, machineName: string, description: string, now = new Date().toISOString(), context: OperationContext = LOCAL_UI_CONTEXT): FleetJob {
  expireClaims(state, now);
  if (materialReservation(state, machineId)) throw new Error("设备已有物料派发，请先处理物料任务");
  if (state.jobs.some((job) => job.tasks.some((task) => task.machineId === machineId && ["queued", "running", "uncertain"].includes(task.status)))) throw new Error("设备有待执行、执行中或结果待核对的任务，请先在任务中心处理");
  const job: FleetJob = { id: crypto.randomUUID(), requestId: context.requestId ?? crypto.randomUUID(), ...operationIdentity(context), command: "maintenance", createdAt: now, reason: description, tasks: [{ machineId, machineName, status: "running", startedAt: now, message: description }] };
  state.jobs.unshift(job);
  addFleetEvent(state, "开始设备维护", machineId, description, "info", now, operationContextForRecord(job));
  return job;
}

export function finishMaintenance(state: FleetState, jobId: string, status: "succeeded" | "failed" | "uncertain", message: string, now = new Date().toISOString()) {
  const job = state.jobs.find((item) => item.id === jobId);
  if (!job || job.command !== "maintenance" || job.tasks[0]?.status !== "running") return;
  const task = job.tasks[0];
  task.status = status; task.message = message; task.finishedAt = now;
  addFleetEvent(state, "设备维护结果", task.machineId, message, status === "succeeded" ? "success" : "danger", now, operationContextForRecord(job));
}

export function executeDemoTask(state: FleetState, jobId: string, now = new Date().toISOString()) {
  if (state.jobs.find((item) => item.id === jobId)?.command === "maintenance") return;
  const task = claimTask(state, jobId, now);
  if (!task) return;
  const job = state.jobs.find((item) => item.id === jobId)!;
  const machine = state.machines.find((item) => item.id === task.machineId);
  if (job.command === "maintenance") return;
  let blocker = machine ? commandBlocker(machine, job.command, job.program, "demo") : "设备已移除";
  if (job.materialDispatchId && job.program) {
    const current = state.programs.find(item => item.id === job.program!.id);
    const normalize = (content: string) => content.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
    if (!current || current.version !== job.program.version || !["approved", "deployed"].includes(current.status) || normalize(current.content) !== normalize(job.program.content)) blocker = "程序版本或批准状态已变化";
    const existing = state.machinePrograms.find(item => item.machineId === task.machineId && sameONumber(item.oNumber, job.program!.oNumber));
    if (existing && normalize(existing.content) !== normalize(job.program.content)) blocker = "PROGRAM_CONFLICT：机床已有同号不同内容的程序，禁止覆盖";
    task.resultKind = existing ? "already_present_verified" : "written_and_verified";
  }
  task.finishedAt = now;
  if (blocker || !machine) { task.status = "blocked"; task.message = blocker || "设备不存在"; }
  else {
    if (job.command === "start") { machine.status = "running"; machine.spindle = 4500; machine.feed = 1200; }
    if (job.command === "pause") { machine.status = "paused"; machine.spindle = 0; machine.feed = 0; }
    if (job.command === "reset") { machine.status = "ready"; machine.alarm = null; machine.progress = 0; machine.spindle = 0; machine.feed = 0; }
    if (job.command === "deploy") { if (task.resultKind !== "already_present_verified") installDemoProgram(state, job.program!, machine.id, now); recordDeployment(state, job, machine.id, now); }
    // Downloading a program never selects it or starts a machine.
    machine.capturedAt = now;
    task.status = "succeeded";
    task.message = job.command === "deploy" ? `演示：${job.program!.oNumber} v${job.program!.version} ${task.resultKind === "already_present_verified" ? "已存在相同内容，未重复写入" : "已下发"}；未选择或启动程序` : `演示：${commandLabels[job.command]}完成`;
  }
  addFleetEvent(state, `演示${commandLabels[job.command]}`, task.machineId, task.message, task.status === "succeeded" ? "success" : "warning", now, operationContextForRecord(job));
  if (task.status !== "succeeded") delete task.resultKind;
  syncMaterialDispatches(state, now);
}

export function cancelFleetJob(state: FleetState, jobId: string) {
  const job = state.jobs.find((item) => item.id === jobId);
  if (!job) throw new Error("任务不存在");
  let count = 0;
  for (const task of job.tasks) if (task.status === "queued") { task.status = "cancelled"; task.message = "操作员取消待执行项"; task.finishedAt = new Date().toISOString(); count++; }
  addFleetEvent(state, "取消待执行项", job.id.slice(0, 8), `已取消 ${count} 项；执行中的任务不受影响`, "warning");
}

export function acknowledgeTask(state: FleetState, jobId: string, machineId: string, note: string) {
  if (note.trim().length < 4 || note.length > 200) throw new Error("请填写 4–200 字的现场核对结果");
  const task = state.jobs.find((job) => job.id === jobId)?.tasks.find((item) => item.machineId === machineId);
  if (!task || task.status !== "uncertain") throw new Error("没有待核对任务");
  task.status = "failed"; task.message += `；人工核对：${note.trim()}（本次任务关闭，未重试）`;
  addFleetEvent(state, "人工核对结果", machineId, note.trim(), "warning");
}
