import type { FleetMode } from "@/lib/fleet";

export type AiPolicy = "read-only" | "demo-control" | "confirm-control";
export type AiSettingsData = {
  configured: boolean; available: boolean; model: string; provider: string; baseUrl: string;
  hasApiKey: boolean; policy: AiPolicy; mcpEndpoint: string; error?: string;
};
export type AiSession = { id: string; title: string; mode: FleetMode; updatedAt: string };
export type AiApproval = {
  id: string; toolName: string; toolTitle: string; arguments: Record<string, unknown>;
  preview?: Record<string, unknown>; expiresAt: string;
  status: "pending" | "approved" | "rejected" | "expired" | "cancelled"; decidedAt?: string;
};
export type AiMessage = {
  id: string; role: "user" | "assistant" | "tool" | "error" | "approval"; text: string; createdAt: string;
  toolName?: string; toolTitle?: string; status?: "running" | "succeeded" | "failed"; jobId?: string; context?: AiContext;
  approval?: AiApproval;
};
export type AiTool = { name: string; title?: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> };
export type AiContext = { machineIds: string[]; viewedMachineId?: string; page: string };
export type AiSessionData = { session: AiSession; messages: AiMessage[]; running: boolean };

export async function aiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/ai${path}`, { cache: "no-store", ...options, headers: { "content-type": "application/json", ...options.headers } });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("无法连接 AI 服务，请确认本地 Agent 服务已启动。");
  }
  const result = await response.json().catch(() => null) as (T & { error?: string; message?: string }) | null;
  if (!response.ok) throw new Error(result?.error || result?.message || (response.status === 404 ? "AI 接口尚未就绪，请启动本地 Agent 服务。" : `AI 服务请求失败（${response.status}）`));
  if (!result) throw new Error("AI 服务返回了无法读取的响应。");
  return result;
}
