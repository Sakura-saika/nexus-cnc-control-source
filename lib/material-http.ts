import { DispatchError } from "./material-dispatch";
export const materialHeaders = { "cache-control": "no-store" };
export async function materialBody(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  if (reader) {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 16_384) { await reader.cancel(); throw new DispatchError("BODY_TOO_LARGE", "请求超过 16 KiB", 413); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const raw = new TextDecoder().decode(bytes);
  try {
    const input = JSON.parse(raw);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
    return input;
  } catch { throw new DispatchError("INVALID_INPUT", "需要 JSON 对象", 400); }
}
export function materialError(error: unknown) {
  return Response.json({ code: error instanceof DispatchError ? error.code : "OPERATION_FAILED", error: error instanceof Error ? error.message : "操作失败" }, { status: error instanceof DispatchError ? error.status : 400, headers: materialHeaders });
}
