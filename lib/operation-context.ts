// Only trusted server adapters construct this object. Principal fields never
// come from action payloads, model output, query parameters, or arbitrary headers.
// An authenticated adapter may accept a validated session ID for traceability;
// session IDs never establish identity or an idempotency scope.
export type OperationContext = Readonly<{
  actor: string;
  source: "ui" | "agent" | "mcp" | "integration";
  clientId: string;
  sessionId?: string;
  requestId?: string;
  approvalId?: string;
}>;

export const LOCAL_UI_CONTEXT: OperationContext = Object.freeze({ actor: "本地操作员", source: "ui", clientId: "local-ui" });
export type OperationIdentity = Pick<OperationContext, "actor" | "source" | "clientId" | "sessionId" | "approvalId">;
export type OperationReceipt = {
  subject: string; requestId: string; fingerprint: string; action: string;
  status: "running" | "succeeded" | "failed"; startedAt: string; finishedAt?: string;
  error?: string; result?: Record<string, unknown>;
};

function validText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n\u0000]/.test(value)) throw new Error(`可信操作身份的 ${name} 无效`);
  return value.trim();
}

export function trustedOperationContext(context: OperationContext): OperationContext {
  if (!context || !["ui", "agent", "mcp", "integration"].includes(context.source)) throw new Error("缺少可信操作身份");
  return Object.freeze({
    actor: validText(context.actor, "actor", 120), source: context.source,
    clientId: validText(context.clientId, "clientId", 120),
    ...(context.sessionId === undefined ? {} : { sessionId: validText(context.sessionId, "sessionId", 160) }),
    ...(context.requestId === undefined ? {} : { requestId: validRequestId(context.requestId) }),
    ...(context.approvalId === undefined ? {} : { approvalId: validText(context.approvalId, "approvalId", 80) }),
  });
}

export function operationIdentity(context: OperationContext): OperationIdentity {
  const { actor, source, clientId, sessionId, approvalId } = trustedOperationContext(context);
  return { actor, source, clientId, ...(sessionId ? { sessionId } : {}), ...(approvalId ? { approvalId } : {}) };
}

export function operationSubject(context: OperationContext): string {
  return JSON.stringify([context.source, context.clientId]);
}

export function validRequestId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(value)) throw new Error("请求标识需为 8–80 位字母、数字或连字符");
  return value;
}

export function resolveOperationRequest(input: Record<string, unknown>, context: OperationContext, required: boolean): OperationContext {
  const requestId = context.requestId ?? input.requestId;
  if (context.requestId && input.requestId !== undefined && input.requestId !== context.requestId) throw new Error("请求标识与可信调用上下文不一致");
  if (requestId === undefined) {
    if (required) throw new Error("此操作必须携带 requestId");
    return context;
  }
  return Object.freeze({ ...context, requestId: validRequestId(requestId) });
}

export function operationContextForRecord(record: Partial<OperationContext>): OperationContext {
  return trustedOperationContext({ actor: record.actor ?? LOCAL_UI_CONTEXT.actor, source: record.source ?? LOCAL_UI_CONTEXT.source, clientId: record.clientId ?? LOCAL_UI_CONTEXT.clientId, ...(record.sessionId ? { sessionId: record.sessionId } : {}), ...(record.requestId ? { requestId: record.requestId } : {}), ...(record.approvalId ? { approvalId: record.approvalId } : {}) });
}

const untrustedIdentityFields = new Set(["actor", "source", "clientId", "sessionId", "approvalId", "context", "operationContext"]);
export function operationInput(input: Record<string, unknown>, context: OperationContext): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !untrustedIdentityFields.has(key)).concat(context.requestId ? [["requestId", context.requestId]] : []));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

export async function operationFingerprint(input: Record<string, unknown>): Promise<string> {
  const payload = Object.fromEntries(Object.entries(input).filter(([key]) => key !== "requestId" && !untrustedIdentityFields.has(key)));
  if (Array.isArray(payload.machineIds)) payload.machineIds = [...new Set(payload.machineIds)].sort();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(payload))));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
