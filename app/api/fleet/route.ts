import { executePlatform, readPlatform } from "@/lib/platform-service";
import { LOCAL_UI_CONTEXT } from "@/lib/operation-context";
import type { FleetMode } from "@/lib/fleet";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const mode = new URL(request.url).searchParams.get("mode") ?? "demo";
    return Response.json(await readPlatform(mode as FleetMode), { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "读取失败" }, { status: 500, headers }); }
}

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 1_200_000) throw new Error("请求内容过大");
    return Response.json(await executePlatform(JSON.parse(raw) as Record<string, unknown>, LOCAL_UI_CONTEXT), { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "操作失败" }, { status: 400, headers }); }
}
