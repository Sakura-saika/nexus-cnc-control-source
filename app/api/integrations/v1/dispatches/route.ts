import { env } from "cloudflare:workers";
import { readFleetState } from "@/db/fleet";
import { authenticateIntegration, assertIntegrationDispatchAllowed, resolveIntegrationInput } from "@/lib/integration-auth";
import { assertFields, dispatchFields, materialMutation } from "@/lib/material-service";
import { DispatchError, findDispatchRequest } from "@/lib/material-dispatch";
import { materialBody, materialError, materialHeaders } from "@/lib/material-http";
import { operationFingerprint, validRequestId } from "@/lib/operation-context";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const { client, context } = await authenticateIntegration(request.headers.get("authorization"), env.INTEGRATION_CLIENTS);
    const requestId = validRequestId(new URL(request.url).searchParams.get("requestId"));
    const state = (await readFleetState(client.mode)).state;
    const dispatch = state.material?.dispatches.find(item => item.source === "integration" && item.clientId === context.clientId && item.requestId === requestId);
    if (!dispatch) throw new DispatchError("NOT_FOUND", "派发不存在", 404);
    return Response.json({ mode: client.mode, dispatch }, { headers: materialHeaders });
  } catch (error) { return materialError(error); }
}
export async function POST(request: Request) {
  try {
    const { client, context } = await authenticateIntegration(request.headers.get("authorization"), env.INTEGRATION_CLIENTS);
    const input = await materialBody(request);
    if (input.action === "cancel") {
      assertFields(input, ["action", "requestId"]);
      const state = (await readFleetState(client.mode)).state;
      const dispatch = state.material?.dispatches.find(item => item.source === "integration" && item.clientId === client.id && item.requestId === validRequestId(input.requestId));
      if (!dispatch) throw new DispatchError("NOT_FOUND", "派发不存在", 404);
      return Response.json({ mode: client.mode, dispatch: await materialMutation(client.mode, { action: "cancelDispatch", id: dispatch.id }, context) }, { headers: materialHeaders });
    }
    assertFields(input, [...dispatchFields.filter(key => key !== "machineId"), "machineNo"]);
    const fingerprint = await operationFingerprint(input);
    const state = (await readFleetState(client.mode)).state;
    const existing = findDispatchRequest(state, context, validRequestId(input.requestId), fingerprint);
    // A mapping change must never redirect a retry to another physical CNC.
    if (existing) {
      assertIntegrationDispatchAllowed(existing, client.mode, env.INTEGRATION_CLIENTS);
      return Response.json({ mode: client.mode, dispatch: existing }, { headers: materialHeaders });
    }
    const mapped = resolveIntegrationInput(client, input);
    const dispatch = await materialMutation(client.mode, { ...mapped, action: "createDispatch" }, context, fingerprint);
    return Response.json({ mode: client.mode, dispatch }, { status: 202, headers: materialHeaders });
  } catch (error) { return materialError(error); }
}
