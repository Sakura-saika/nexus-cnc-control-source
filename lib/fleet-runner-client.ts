import { env } from "cloudflare:workers";
import type { FleetMode } from "./fleet";

export async function wakeFleetRunner(mode: FleetMode) {
  if (!env.FLEET_RUNNER) throw new Error("后台执行服务未配置，请检查 FLEET_RUNNER 绑定");
  const runner = env.FLEET_RUNNER.get(env.FLEET_RUNNER.idFromName(mode));
  const response = await runner.fetch(`https://fleet-runner/${mode}`, { method: "POST" });
  if (!response.ok) throw new Error("后台执行服务暂不可用；任务已保留，请刷新后核对");
}
