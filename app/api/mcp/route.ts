import { env } from "cloudflare:workers";
import { handlePlatformMcp, type McpEnvironment } from "@/lib/mcp-server";
import { mcpPlatformServices } from "@/lib/mcp-platform-services";

export const dynamic = "force-dynamic";

export function POST(request: Request) { return handlePlatformMcp(request, env as McpEnvironment, mcpPlatformServices); }
export function GET(request: Request) { return handlePlatformMcp(request, env as McpEnvironment, mcpPlatformServices); }
export function DELETE(request: Request) { return handlePlatformMcp(request, env as McpEnvironment, mcpPlatformServices); }
export function OPTIONS(request: Request) { return handlePlatformMcp(request, env as McpEnvironment, mcpPlatformServices); }
