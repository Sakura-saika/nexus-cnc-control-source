import { checkProgramText } from "@/lib/program-text-service";
import { materialBody, materialError, materialHeaders } from "@/lib/material-http";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "不接受跨站请求" }, { status: 403 });
    return Response.json(await checkProgramText(await materialBody(request)), { headers: materialHeaders });
  } catch (error) { return materialError(error); }
}
