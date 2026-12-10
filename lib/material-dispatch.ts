import { addFleetEvent, cancelFleetJob, commandBlocker, createFleetJob, syncMaterialDispatches, type FleetMode, type FleetState } from "./fleet";
import { operationIdentity, validRequestId, type OperationContext } from "./operation-context";

export type MaterialRecipe = {
  id: string; name: string; machineId: string; materialCode: string; materialRevision: string;
  operationCode: string; programId: string; programVersion: number; oNumber: string; sha256: string;
  enabled: boolean; publishedAt: string;
};
export type DispatchStatus = "awaiting_approval" | "queued" | "running" | "succeeded" | "rejected" | "blocked" | "failed" | "uncertain" | "cancelled" | "expired";
export type MaterialDispatch = {
  id: string; requestId: string; fingerprint: string; actor: string; source: "ui" | "integration"; clientId: string;
  machineId: string; materialCode: string; materialRevision?: string; operationCode?: string;
  workOrderNo?: string; dispatchSequence?: number; createdAt: string; expiresAt: string;
  recipe?: MaterialRecipe; status: DispatchStatus; message: string; jobId?: string;
  approvedAt?: string; approvedBy?: string; finishedAt?: string; resultKind?: "written_and_verified" | "already_present_verified";
};
export type MaterialWorkspace = { recipes: MaterialRecipe[]; dispatches: MaterialDispatch[] };
export class DispatchError extends Error {
  constructor(public code: string, message: string, public status = 409) { super(message); this.name = "DispatchError"; }
}
export const dispatchStatusLabels: Record<DispatchStatus, string> = {
  awaiting_approval: "等待本地确认", queued: "等待执行", running: "执行中", succeeded: "保存验证成功",
  rejected: "匹配被拒绝", blocked: "条件不符", failed: "失败 / 已核对关闭", uncertain: "结果待核对", cancelled: "已取消", expired: "已过期",
};
export function materialState(state: FleetState): MaterialWorkspace {
  return state.material ??= { recipes: [], dispatches: [] };
}
export function materialText(value: unknown, label: string, max = 80): string {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > max || /[\r\n\0]/.test(value))
    throw new DispatchError("INVALID_INPUT", label + "必须为无首尾空白的字符串，最长 " + max + " 字符", 400);
  return value;
}
export function requireLocal(context: OperationContext) {
  if (context.source !== "ui") throw new DispatchError("LOCAL_OPERATOR_REQUIRED", "此操作必须由本地操作员完成", 403);
}
export function publishMaterialRecipe(state: FleetState, input: Record<string, unknown>, hash: string, context: OperationContext, now: string) {
  requireLocal(context);
  const workspace = materialState(state);
  if (workspace.recipes.length >= 500) throw new DispatchError("CAPACITY", "方案记录已达上限，请先归档", 409);
  const machineId = materialText(input.machineId, "设备编号");
  const machine = state.machines.find(item => item.id === machineId);
  const program = state.programs.find(item => item.id === input.programId);
  if (!machine || !program) throw new DispatchError("NOT_FOUND", "设备或平台程序不存在", 404);
  if (!["approved", "deployed"].includes(program.status) || program.version !== input.expectedVersion)
    throw new DispatchError("PROGRAM_VERSION_CHANGED", "必须选择当前已批准的程序版本");
  if (program.machineId && program.machineId !== machineId)
    throw new DispatchError("PROGRAM_MACHINE_MISMATCH", "程序仅适用于 " + program.machineId + "，不能绑定到 " + machineId);
  if (!machine.programWrite || !machine.allowedPrograms.includes(Number(program.oNumber.slice(1))))
    throw new DispatchError("PROGRAM_NUMBER_NOT_ALLOWED", "程序号不在目标设备写入白名单");
  const recipe: MaterialRecipe = {
    id: crypto.randomUUID(), name: materialText(input.name, "方案名称"), machineId,
    materialCode: materialText(input.materialCode, "物料编码"), materialRevision: materialText(input.materialRevision, "物料版本", 40),
    operationCode: materialText(input.operationCode, "工序", 40), programId: program.id,
    programVersion: program.version, oNumber: program.oNumber, sha256: hash, enabled: true, publishedAt: now,
  };
  const sameBinding = (item: MaterialRecipe) => item.machineId === machineId && item.materialCode === recipe.materialCode && item.materialRevision === recipe.materialRevision && item.operationCode === recipe.operationCode;
  if (workspace.recipes.some(item => item.enabled && sameBinding(item)))
    throw new DispatchError("AMBIGUOUS_RECIPE", "该设备、物料版本和工序已有有效方案，请先停用旧方案");
  workspace.recipes.unshift(recipe);
  addFleetEvent(state, "发布物料方案", recipe.name, recipe.materialCode + " · " + program.oNumber + " v" + program.version, "success", now, context);
  return recipe;
}
export function disableMaterialRecipe(state: FleetState, id: string, context: OperationContext, now: string) {
  requireLocal(context);
  const recipe = materialState(state).recipes.find(item => item.id === id);
  if (!recipe) throw new DispatchError("NOT_FOUND", "方案不存在", 404);
  recipe.enabled = false;
  addFleetEvent(state, "停用物料方案", recipe.name, "尚未开始的派发将被阻断", "warning", now, context);
}
export function findDispatchRequest(state: FleetState, context: OperationContext, requestId: string, fingerprint: string) {
  const found = materialState(state).dispatches.find(item => item.requestId === requestId && item.clientId === context.clientId && item.source === context.source);
  if (found && found.fingerprint !== fingerprint) throw new DispatchError("IDEMPOTENCY_CONFLICT", "同一 requestId 已用于不同派发参数");
  return found;
}
export function createMaterialDispatch(state: FleetState, input: Record<string, unknown>, fingerprint: string, context: OperationContext, now: string) {
  syncMaterialDispatches(state, now);
  if (!["ui", "integration"].includes(context.source)) throw new DispatchError("FORBIDDEN", "当前入口不能创建物料派发", 403);
  const requestId = validRequestId(input.requestId);
  const previous = findDispatchRequest(state, context, requestId, fingerprint);
  if (previous) return previous;
  const operationCode = materialText(input.operationCode, "工序（必填）", 40);
  const workspace = materialState(state);
  if (workspace.dispatches.length >= 2000) throw new DispatchError("CAPACITY", "派发收据已达上限，请归档后维护，不能清空收据重试", 409);
  const machineId = materialText(input.machineId, "设备编号");
  if (!state.machines.some(item => item.id === machineId)) throw new DispatchError("NOT_FOUND", "设备不存在", 404);
  const expiresAt = input.expiresAt === undefined ? new Date(Date.parse(now) + 30 * 60_000).toISOString() : materialText(input.expiresAt, "有效期");
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || expiry <= Date.parse(now) || expiry > Date.parse(now) + 30 * 60_000)
    throw new DispatchError("REQUEST_EXPIRED", "有效期必须在未来 30 分钟内", 400);
  if (input.issuedAt !== undefined) {
    const issued = Date.parse(materialText(input.issuedAt, "发送时间"));
    if (!Number.isFinite(issued) || issued > Date.parse(now) + 5 * 60_000 || issued < Date.parse(now) - 30 * 60_000 || issued >= expiry)
      throw new DispatchError("INVALID_INPUT", "发送时间无效或已过期", 400);
  }
  const sequence = input.dispatchSequence;
  if (sequence !== undefined && (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1))
    throw new DispatchError("INVALID_INPUT", "派发序号必须为正整数", 400);
  if (sequence !== undefined && workspace.dispatches.some(item => item.machineId === machineId && item.clientId === context.clientId && item.source === context.source && (item.dispatchSequence ?? 0) >= sequence))
    throw new DispatchError("STALE_SEQUENCE", "派发序号已使用或落后于已接收记录");
  if (workspace.dispatches.some(item => item.machineId === machineId && ["awaiting_approval", "queued", "running", "uncertain"].includes(item.status)) ||
      state.jobs.some(job => job.tasks.some(task => task.machineId === machineId && ["queued", "running", "uncertain"].includes(task.status))))
    throw new DispatchError("MACHINE_BUSY", "设备有待确认、执行中或待核对任务，请先处理");
  const dispatch: MaterialDispatch = {
    id: crypto.randomUUID(), requestId, fingerprint, actor: context.actor, source: context.source as "ui" | "integration", clientId: context.clientId,
    machineId, materialCode: materialText(input.materialCode, "物料编码"),
    ...(input.materialRevision === undefined ? {} : { materialRevision: materialText(input.materialRevision, "物料版本", 40) }),
    operationCode,
    ...(input.workOrderNo === undefined ? {} : { workOrderNo: materialText(input.workOrderNo, "工单号") }),
    ...(sequence === undefined ? {} : { dispatchSequence: sequence as number }), createdAt: now, expiresAt,
    status: "awaiting_approval", message: "已固定方案，请本地操作员核对后确认；未保存到机床",
  };
  const matches = workspace.recipes.filter(recipe => recipe.enabled && recipe.machineId === machineId && recipe.materialCode === dispatch.materialCode &&
    (dispatch.materialRevision === undefined || recipe.materialRevision === dispatch.materialRevision) &&
    recipe.operationCode === dispatch.operationCode);
  if (matches.length !== 1) {
    dispatch.status = "rejected";
    dispatch.message = matches.length ? "AMBIGUOUS_RECIPE：多份方案匹配，请明确物料版本" : "NO_MATCHING_RECIPE：没有已发布的适用方案";
    dispatch.finishedAt = now;
  } else {
    dispatch.recipe = { ...matches[0] };
    dispatch.materialRevision = matches[0].materialRevision;
    dispatch.operationCode = matches[0].operationCode;
    const program = state.programs.find(item => item.id === matches[0].programId);
    if (!program || program.version !== matches[0].programVersion || !["approved", "deployed"].includes(program.status)) {
      dispatch.status = "blocked"; dispatch.message = "PROGRAM_VERSION_CHANGED：方案的程序版本已变化，请重新发布"; dispatch.finishedAt = now;
    }
  }
  workspace.dispatches.unshift(dispatch);
  addFleetEvent(state, "接收物料派发", machineId, dispatch.materialCode + " · " + dispatch.message, dispatch.status === "awaiting_approval" ? "info" : "warning", now, context);
  return dispatch;
}
export function approveMaterialDispatch(state: FleetState, id: string, mode: FleetMode, expectedHash: string, context: OperationContext, now: string) {
  syncMaterialDispatches(state, now);
  requireLocal(context);
  const workspace = materialState(state);
  const dispatch = workspace.dispatches.find(item => item.id === id);
  if (!dispatch) throw new DispatchError("NOT_FOUND", "派发不存在", 404);
  if (dispatch.jobId) return dispatch; // Confirmation response can be retried; never create another job.
  if (dispatch.status !== "awaiting_approval") throw new DispatchError("INVALID_STATE", "派发已处理，请刷新");
  if (Date.parse(dispatch.expiresAt) <= Date.parse(now)) throw new DispatchError("REQUEST_EXPIRED", "派发已过期");
  const recipe = workspace.recipes.find(item => item.id === dispatch.recipe?.id && item.enabled);
  const program = state.programs.find(item => item.id === recipe?.programId);
  if (!recipe || !program || program.version !== recipe.programVersion || expectedHash !== recipe.sha256 || !["approved", "deployed"].includes(program.status))
    throw new DispatchError("PROGRAM_VERSION_CHANGED", "方案已停用或程序已变化，请重新发布和派发");
  const machine = state.machines.find(item => item.id === dispatch.machineId);
  if (!machine) throw new DispatchError("NOT_FOUND", "设备已停用", 404);
  const blocker = commandBlocker(machine, "deploy", program, mode);
  if (blocker) throw new DispatchError("MACHINE_NOT_READY", blocker);
  const identity: OperationContext = { ...operationIdentity(dispatch), requestId: "material-" + dispatch.id, approvalId: "local-" + crypto.randomUUID() };
  const job = createFleetJob(state, { requestId: identity.requestId!, command: "deploy", machineIds: [dispatch.machineId], programId: program.id,
    expectedProgramVersion: recipe.programVersion, reason: "物料派发 " + dispatch.materialCode + (dispatch.workOrderNo ? " · " + dispatch.workOrderNo : ""), materialDispatchId: dispatch.id }, mode, now, identity);
  job.materialDispatchId = dispatch.id;
  dispatch.jobId = job.id; dispatch.approvedAt = now; dispatch.approvedBy = context.actor;
  dispatch.status = job.tasks[0].status === "queued" ? "queued" : "blocked";
  dispatch.message = job.tasks[0].message;
  addFleetEvent(state, "确认物料派发", dispatch.machineId, recipe.name + " · " + recipe.oNumber + "；仅保存，禁止运行", "info", now, context);
  return dispatch;
}
export function cancelMaterialDispatch(state: FleetState, id: string, context: OperationContext, now: string) {
  const dispatch = materialState(state).dispatches.find(item => item.id === id);
  if (!dispatch) throw new DispatchError("NOT_FOUND", "派发不存在", 404);
  if (context.source !== "ui" && (dispatch.source !== context.source || dispatch.clientId !== context.clientId))
    throw new DispatchError("FORBIDDEN", "无权取消此派发", 403);
  if (dispatch.status === "cancelled") return dispatch;
  const job = state.jobs.find(item => item.id === dispatch.jobId);
  if (!["awaiting_approval", "queued"].includes(dispatch.status) || (job && job.tasks.some(task => task.status !== "queued")))
    throw new DispatchError("CANCEL_TOO_LATE", "任务已开始或已经结束，不能取消或中止机床");
  if (job) cancelFleetJob(state, job.id);
  dispatch.status = "cancelled"; dispatch.message = "派发已取消，未开始新的保存"; dispatch.finishedAt = now;
  addFleetEvent(state, "取消物料派发", dispatch.machineId, dispatch.materialCode, "warning", now, context);
  return dispatch;
}
