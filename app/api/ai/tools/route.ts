import { env } from "cloudflare:workers";
import { publicMcpMetadata, rejectCrossOrigin, type McpEnvironment } from "@/lib/mcp-server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return rejectCrossOrigin(request) ?? Response.json(publicMcpMetadata(env as McpEnvironment), { headers: { "cache-control": "no-store" } });
}
