import { executeMachineOperation, readMachineEngineering } from "@/lib/platform-service";
import { LOCAL_UI_CONTEXT } from "@/lib/operation-context";
import type { FleetMode } from "@/lib/fleet";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    return Response.json(await readMachineEngineering({ mode: params.get("mode") as FleetMode, machineId: params.get("machineId") ?? "", ...(params.has("macroFrom") ? { macroFrom: Number(params.get("macroFrom")) } : {}), ...(params.has("macroCount") ? { macroCount: Number(params.get("macroCount")) } : {}) }), { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "读取设备数据失败" }, { status: 400, headers }); }
}

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 10_000) throw new Error("请求内容过大");
    return Response.json(await executeMachineOperation(JSON.parse(raw) as Record<string, unknown>, LOCAL_UI_CONTEXT), { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "设备操作失败" }, { status: 400, headers }); }
}
