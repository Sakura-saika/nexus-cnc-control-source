import { DispatchError, materialText, type MaterialDispatch } from "./material-dispatch";
import type { FleetMode } from "./fleet";
import type { OperationContext } from "./operation-context";

export type IntegrationClient = { id: string; name: string; enabled: boolean; mode: FleetMode; tokenSha256: string; machineAliases: Record<string, string>; materialAliases: Record<string, string> };
export function integrationClients(raw: string | undefined): IntegrationClient[] {
  if (!raw) return [];
  try {
    const items: unknown = JSON.parse(raw);
    if (!Array.isArray(items) || items.length > 50) throw new Error();
    const ids = new Set<string>(); const hashes = new Set<string>();
    for (const item of items) {
      if (!item || typeof item !== "object" || !/^[a-zA-Z0-9-]{1,80}$/.test(item.id) || typeof item.name !== "string" || !item.name.trim() || item.name.length > 100 || typeof item.enabled !== "boolean" || !["demo", "live"].includes(item.mode) || !/^[a-f0-9]{64}$/.test(item.tokenSha256)) throw new Error();
      if (ids.has(item.id) || hashes.has(item.tokenSha256)) throw new Error();
      ids.add(item.id); hashes.add(item.tokenSha256);
      for (const map of [item.machineAliases, item.materialAliases]) {
        if (!map || typeof map !== "object" || Array.isArray(map) || Object.keys(map).length > 500) throw new Error();
        for (const [key, value] of Object.entries(map)) { materialText(key, "外部编号"); materialText(value, "内部编号"); }
      }
    }
    return items as IntegrationClient[];
  } catch { throw new DispatchError("INTEGRATION_CONFIG_INVALID", "集成配置无效，请联系本地管理员", 503); }
}
export async function authenticateIntegration(authorization: string | null, raw: string | undefined) {
  const clients = integrationClients(raw);
  const token = authorization?.match(/^Bearer ([\x21-\x7e]{32,256})$/)?.[1];
  if (!token) throw new DispatchError("UNAUTHORIZED", "需要有效的集成凭据", 401);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const client = clients.find(item => item.enabled && item.tokenSha256 === hash);
  if (!client) throw new DispatchError("UNAUTHORIZED", "集成凭据无效或已停用", 401);
  const context: OperationContext = { actor: "集成：" + client.name, source: "integration", clientId: client.id };
  return { client, context };
}
export function resolveIntegrationInput(client: IntegrationClient, input: Record<string, unknown>) {
  const machineNo = materialText(input.machineNo, "外部机床号");
  const materialNo = materialText(input.materialCode, "外部物料编码");
  const machineId = Object.hasOwn(client.machineAliases, machineNo) ? client.machineAliases[machineNo] : undefined;
  const materialCode = Object.hasOwn(client.materialAliases, materialNo) ? client.materialAliases[materialNo] : undefined;
  if (!machineId || !materialCode) throw new DispatchError("SCOPE_DENIED", "机床号或物料编码未配置到此集成白名单", 403);
  const { machineNo: _machineNo, ...rest } = input;
  void _machineNo;
  return { ...rest, machineId, materialCode };
}
export function assertIntegrationDispatchAllowed(dispatch: MaterialDispatch, mode: FleetMode, raw: string | undefined) {
  if (dispatch.source !== "integration") return;
  const client = integrationClients(raw).find(item => item.id === dispatch.clientId && item.enabled && item.mode === mode);
  if (!client || !Object.values(client.machineAliases).includes(dispatch.machineId) || !Object.values(client.materialAliases).includes(dispatch.materialCode))
    throw new DispatchError("SCOPE_REVOKED", "集成权限已撤销，未开始新的保存", 403);
}
