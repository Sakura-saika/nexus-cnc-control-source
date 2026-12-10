import { materialMutation, materialMode } from "@/lib/material-service";
import { LOCAL_UI_CONTEXT } from "@/lib/operation-context";
import { materialBody, materialError, materialHeaders } from "@/lib/material-http";
import { DispatchError } from "@/lib/material-dispatch";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) throw new DispatchError("FORBIDDEN", "不允许跨站控制台操作", 403);
    const input = await materialBody(request);
    return Response.json(await materialMutation(materialMode(input.mode), input, LOCAL_UI_CONTEXT), { headers: materialHeaders });
  } catch (error) { return materialError(error); }
}
