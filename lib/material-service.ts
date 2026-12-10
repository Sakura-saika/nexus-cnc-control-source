import { env } from "cloudflare:workers";
import { mutateFleet, readFleetState } from "@/db/fleet";
import { readLiveFleet } from "./fleet-server";
import { wakeFleetRunner } from "./fleet-runner-client";
import type { FleetMode, FleetState } from "./fleet";
import { programSha256, normalizeProgram } from "./gcode";
import { operationFingerprint, type OperationContext } from "./operation-context";
import { approveMaterialDispatch, cancelMaterialDispatch, createMaterialDispatch, disableMaterialRecipe, DispatchError, findDispatchRequest, materialState, materialText, publishMaterialRecipe, requireLocal } from "./material-dispatch";
import { assertIntegrationDispatchAllowed } from "./integration-auth";

export function materialMode(value: unknown): FleetMode {
  if (value !== "demo" && value !== "live") throw new DispatchError("INVALID_INPUT", "必须明确指定 demo 或 live 工作区", 400);
  return value;
}
export function assertFields(input: Record<string, unknown>, keys: string[]) {
  if (Object.keys(input).some(key => !keys.includes(key))) throw new DispatchError("INVALID_INPUT", "请求含有不允许的字段", 400);
}
export const dispatchFields = ["requestId", "machineId", "materialCode", "materialRevision", "operationCode", "workOrderNo", "issuedAt", "expiresAt", "dispatchSequence"];
export async function materialMutation(mode: FleetMode, input: Record<string, unknown>, context: OperationContext, requestFingerprint?: string) {
  const action = input.action;
  if (action === "createDispatch") assertFields(input, ["action", "mode", ...dispatchFields]);
  else if (action === "publishRecipe") { requireLocal(context); assertFields(input, ["action", "mode", "name", "machineId", "materialCode", "materialRevision", "operationCode", "programId", "expectedVersion"]); }
  else if (action === "approveDispatch" || action === "disableRecipe") { requireLocal(context); assertFields(input, ["action", "mode", "id"]); }
  else if (action === "cancelDispatch") assertFields(input, ["action", "mode", "id"]);
  else throw new DispatchError("INVALID_INPUT", "不支持的物料操作", 400);
  const fingerprint = requestFingerprint ?? await operationFingerprint(input);
  const initial = (await readFleetState(mode)).state;
  if (action === "approveDispatch") {
    const confirmed = initial.material?.dispatches.find(item => item.id === input.id && item.jobId);
    if (confirmed) { await wakeFleetRunner(mode).catch(() => undefined); return confirmed; }
  }
  if (action === "createDispatch") {
    const previous = findDispatchRequest(initial, context, materialText(input.requestId, "请求编号"), fingerprint);
    if (previous) return previous;
  }
  // Matching uses registered models only; a disconnected CNC must not stall
  // receipt creation. Fresh snapshots are required when the operator confirms.
  const live = mode === "live" && ["publishRecipe", "createDispatch", "approveDispatch"].includes(String(action)) ? await readLiveFleet(action === "approveDispatch") : null;
  const programId = action === "approveDispatch" ? initial.material?.dispatches.find(item => item.id === input.id)?.recipe?.programId : input.programId;
  const program = (live?.programs ?? initial.programs).find(item => item.id === programId);
  const hash = program ? await programSha256(program.content) : "";
  if (action === "approveDispatch") await wakeFleetRunner(mode); // Establish durable scheduling before committing a job.
  const result = await mutateFleet(mode, (state: FleetState) => {
    if (live) { state.machines = live.machines; state.programs = live.programs; }
    const now = new Date().toISOString();
    // Async hashes were calculated before CAS; validate the exact content again
    // on every retry, so a concurrent edit cannot publish a stale hash.
    if (["approveDispatch", "publishRecipe"].includes(String(action))) {
      const current = state.programs.find(item => item.id === programId);
      if (!program || !current || current.version !== program.version || normalizeProgram(current.content) !== normalizeProgram(program.content))
        throw new DispatchError("PROGRAM_VERSION_CHANGED", "程序已变化，请刷新后重新确认");
    }
    let value;
    if (action === "publishRecipe") value = publishMaterialRecipe(state, input, hash, context, now);
    else if (action === "disableRecipe") { disableMaterialRecipe(state, materialText(input.id, "方案编号"), context, now); value = { ok: true }; }
    else if (action === "createDispatch") value = createMaterialDispatch(state, input, fingerprint, context, now);
    else if (action === "approveDispatch") {
      const dispatch = materialState(state).dispatches.find(item => item.id === input.id);
      if (dispatch) assertIntegrationDispatchAllowed(dispatch, mode, env.INTEGRATION_CLIENTS);
      value = approveMaterialDispatch(state, materialText(input.id, "派发编号"), mode, hash, context, now);
    } else value = cancelMaterialDispatch(state, materialText(input.id, "派发编号"), context, now);
    if (live) { state.machines = []; state.programs = []; }
    return value;
  }, context);
  if (action === "approveDispatch") await wakeFleetRunner(mode).catch(() => undefined); // The receipt remains authoritative if response/wakeup is lost.
  return result;
}
