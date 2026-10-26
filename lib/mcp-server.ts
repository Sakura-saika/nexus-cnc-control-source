import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { platformTools, platformToolMetadata, type PlatformToolServices, type ToolAccess } from "./mcp-tools";
import { canonicalArguments, verifyApproval } from "../agent/approval-proof.mjs";

export type McpEnvironment = { PLATFORM_MCP_TOKEN?: string; PLATFORM_MCP_AGENT_TOKEN?: string; AGENT_SERVICE_TOKEN?: string };
const noStore = { "cache-control": "no-store" };
const maximumBodySize = 1_200_000;

function approvalConfigured(environment: McpEnvironment): boolean {
  const secret = environment.AGENT_SERVICE_TOKEN?.trim() ?? "";
  return secret.length >= 32 && secret !== environment.PLATFORM_MCP_TOKEN?.trim() && secret !== environment.PLATFORM_MCP_AGENT_TOKEN?.trim();
}

export function rejectCrossOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "不允许跨源浏览器访问平台 MCP" }, { status: 403, headers: noStore });
  }
  return null;
}

function tokensEqual(left: string, right: string): boolean {
  if (!right || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

export function authenticateMcp(request: Request, environment: McpEnvironment): ToolAccess | Response {
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin) return crossOrigin;
  const external = environment.PLATFORM_MCP_TOKEN?.trim() ?? "";
  const internal = environment.PLATFORM_MCP_AGENT_TOKEN?.trim() ?? "";
  if (!external && !internal) return Response.json({ error: "MCP 尚未配置访问令牌" }, { status: 503, headers: noStore });
  if (external && internal && external === internal) return Response.json({ error: "内置 Agent 与外部 MCP 必须使用不同令牌" }, { status: 503, headers: noStore });
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") && authorization.length < 4096 ? authorization.slice(7) : "";
  const isAgent = tokensEqual(token, internal);
  if (!isAgent && !tokensEqual(token, external)) {
    return Response.json({ error: "MCP 需要有效的 Bearer 令牌" }, { status: 401, headers: { ...noStore, "www-authenticate": 'Bearer realm="nexus-cnc-mcp"' } });
  }
  const sessionId = request.headers.get("x-nexus-session-id") ?? undefined;
  if (sessionId && !/^[a-zA-Z0-9_-]{1,80}$/.test(sessionId)) return Response.json({ error: "会话标识格式无效" }, { status: 400, headers: noStore });
  return { liveWrite: false, context: { actor: isAgent ? "内置 CNC Agent" : "外部 MCP 客户端", source: isAgent ? "agent" : "mcp", clientId: isAgent ? "nexus-agent" : "external-mcp", sessionId } };
}

export function publicMcpMetadata(environment: McpEnvironment) {
  return {
    endpoint: "/api/mcp", transport: "streamable-http", authentication: "bearer",
    configured: Boolean(environment.PLATFORM_MCP_TOKEN?.trim() || environment.PLATFORM_MCP_AGENT_TOKEN?.trim()),
    externalConfigured: Boolean(environment.PLATFORM_MCP_TOKEN?.trim()), agentConfigured: Boolean(environment.PLATFORM_MCP_AGENT_TOKEN?.trim()),
    approvalConfigured: approvalConfigured(environment),
    policy: { demoRead: true, demoWrite: true, liveRead: true, liveWrite: true, liveWriteRequiresConfirmation: true, externalLiveWrite: false, agentOperationRequiresConfirmation: true, reconciliation: "local-human-only", realMachineControl: false },
    tools: platformToolMetadata(),
  };
}

export function createPlatformMcpServer(services: PlatformToolServices, access: ToolAccess) {
  const server = new McpServer({ name: "nexus-cnc-platform", version: "1.0.0" }, { maxToolInputElements: 10_000 });
  for (const tool of platformTools) {
    server.registerTool(tool.name, {
      title: tool.title, description: tool.description, inputSchema: tool.schema,
      annotations: { readOnlyHint: !tool.write, destructiveHint: tool.write, idempotentHint: true, openWorldHint: false },
    }, async (input) => {
      try {
        const result = await tool.invoke(input, services, access);
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : "平台工具执行失败" }] };
      }
    });
  }
  return server;
}

export async function handlePlatformMcp(request: Request, environment: McpEnvironment, services: PlatformToolServices): Promise<Response> {
  const access = authenticateMcp(request, environment);
  if (access instanceof Response) return access;
  // Stateless HTTP has no server push channel or session to terminate.
  if (request.method !== "POST") return Response.json({ error: "此无状态 MCP 端点仅接受 POST" }, { status: 405, headers: { ...noStore, allow: "POST" } });
  // Bind the proof to the exact raw call sent by the host. Zod may trim strings
  // or insert defaults, so also compare its parsed value with the actual callback
  // input. A digest keeps large CNC program bodies out of approval headers.
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let body = ""; let size = 0;
  try {
    if (reader) for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBodySize) {
        await reader.cancel();
        return Response.json({ error: "MCP 请求过大" }, { status: 413, headers: noStore });
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } catch { return Response.json({ error: "无法读取 MCP 请求" }, { status: 400, headers: noStore }); }
  let rawCall: { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } } = {};
  try { rawCall = JSON.parse(body) ?? {}; } catch { /* The MCP transport returns the protocol parse error. */ }
  if (access.context.source === "agent") {
    access.authorizeMutation = async (name, input, schema) => {
      if (!approvalConfigured(environment)) throw new Error("人工确认服务尚未配置独立密钥");
      if (rawCall.method !== "tools/call" || rawCall.params?.name !== name || !rawCall.params.arguments
        || canonicalArguments(schema.parse(rawCall.params.arguments)) !== canonicalArguments(input)) throw new Error("确认调用与实际工具参数不一致");
      return verifyApproval({ secret: environment.AGENT_SERVICE_TOKEN!.trim(), proof: request.headers.get("x-nexus-approval"), sessionId: access.context.sessionId, toolName: name, arguments: rawCall.params.arguments });
    };
  }
  const forwardedRequest = new Request(request.url, { method: request.method, headers: request.headers, body });
  const server = createPlatformMcpServer(services, access);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: maximumBodySize });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(forwardedRequest);
    response.headers.set("cache-control", "no-store");
    return response;
  } finally {
    // JSON-only transport has completed tool execution when handleRequest resolves.
    await server.close();
  }
}
