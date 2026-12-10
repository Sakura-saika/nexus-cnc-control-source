import { env } from "cloudflare:workers";
import { createDemoFleet } from "@/lib/fleet-demo";
import { emptyFleet, upgradeFleetState, syncMaterialDispatches, type FleetMode, type FleetState } from "@/lib/fleet";
import { operationIdentity, type OperationContext } from "@/lib/operation-context";

function database() {
  if (!env.DB) throw new Error("本地数据库不可用");
  return env.DB as D1Database;
}
async function initialize(mode: FleetMode) {
  const db = database();
  await db.prepare("CREATE TABLE IF NOT EXISTS fleet_workspaces (mode TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL)").run();
  const seed = mode === "demo" ? createDemoFleet() : emptyFleet();
  await db.prepare("INSERT OR IGNORE INTO fleet_workspaces (mode, version, data) VALUES (?, 1, ?)").bind(mode, JSON.stringify(seed)).run();
}
export async function readFleetState(mode: FleetMode) {
  await initialize(mode);
  const row = await database().prepare("SELECT version, data FROM fleet_workspaces WHERE mode = ?").bind(mode).first<{ version: number; data: string }>();
  if (!row) throw new Error("工作区不存在");
  return { version: row.version, state: upgradeFleetState(JSON.parse(row.data) as FleetState, mode === "demo" ? createDemoFleet() : undefined) };
}
// Only pure mutations belong here: a CAS retry must never repeat a CNC call.
export async function mutateFleet<T>(mode: FleetMode, change: (state: FleetState) => T, context?: OperationContext): Promise<T> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { state, version } = await readFleetState(mode);
    const eventIds = context ? new Set(state.events.map((event) => event.id)) : null;
    const result = change(state);
    syncMaterialDispatches(state);
    if (context) for (const event of state.events) if (!eventIds!.has(event.id) && !event.actor) Object.assign(event, operationIdentity(context), context.requestId ? { requestId: context.requestId } : {});
    const update = await database().prepare("UPDATE fleet_workspaces SET data = ?, version = version + 1 WHERE mode = ? AND version = ?")
      .bind(JSON.stringify(state), mode, version).run();
    if (update.meta.changes === 1) return result;
  }
  throw new Error("工作区正在被其他操作更新，请重试");
}
