import { mutateFleet } from "@/db/fleet";
import type { FleetMode } from "./fleet";
import { operationFingerprint, operationInput, operationSubject, resolveOperationRequest, trustedOperationContext, type OperationContext } from "./operation-context";

// A retained request receipt binds a trusted principal's key to one set of
// arguments. Interrupted/failed writes are never blindly invoked a second time.
export async function runOperation<T extends Record<string, unknown>>(
  mode: FleetMode,
  rawInput: Record<string, unknown>,
  suppliedContext: OperationContext,
  execute: (input: Record<string, unknown>, context: OperationContext) => Promise<T>,
  options: { taskCreation?: boolean; readOnly?: boolean; replay?: (result?: Record<string, unknown>) => Promise<T>; receiptResult?: (result: T) => Record<string, unknown> } = {},
): Promise<T> {
  const context = resolveOperationRequest(rawInput, trustedOperationContext(suppliedContext), suppliedContext.source !== "ui" && !options.readOnly);
  const input = operationInput(rawInput, context);
  if (!context.requestId || options.readOnly) return execute(input, context);
  const subject = operationSubject(context);
  const requestId = context.requestId;
  const fingerprint = await operationFingerprint(input);
  const existing = await mutateFleet(mode, (state) => {
    const found = state.operationRequests.find((item) => item.subject === subject && item.requestId === requestId);
    if (found) {
      if (found.fingerprint !== fingerprint) throw new Error("同一主体的 requestId 已用于不同操作参数，请使用新的请求标识");
      if (found.status === "failed") throw new Error(`此请求已失败，未自动重试：${found.error ?? "请查看操作记录"}`);
      if (found.status === "running" && !options.taskCreation) throw new Error("此请求正在执行或结果尚未记录，请查看任务与操作记录；不会重复执行");
      return found.status === "succeeded" ? { done: true, result: found.result } : { done: false };
    }
    state.operationRequests.push({ subject, requestId, fingerprint, action: String(input.action ?? ""), status: "running", startedAt: new Date().toISOString() });
    return { done: false };
  });
  if (existing.done) return options.replay ? options.replay(existing.result) : (existing.result ?? {}) as T;
  try {
    const result = await execute(input, context);
    await mutateFleet(mode, (state) => {
      const receipt = state.operationRequests.find((item) => item.subject === subject && item.requestId === requestId)!;
      receipt.status = "succeeded";
      receipt.finishedAt = new Date().toISOString();
      if (options.receiptResult) receipt.result = options.receiptResult(result);
      else if (!options.replay) receipt.result = result;
    });
    return result;
  } catch (error) {
    await mutateFleet(mode, (state) => {
      const receipt = state.operationRequests.find((item) => item.subject === subject && item.requestId === requestId);
      if (receipt?.status === "running") {
        receipt.status = "failed";
        receipt.finishedAt = new Date().toISOString();
        receipt.error = error instanceof Error ? error.message : "操作失败";
      }
    }).catch(() => undefined);
    throw error;
  }
}
