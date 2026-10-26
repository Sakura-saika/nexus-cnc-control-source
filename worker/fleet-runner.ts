import { DurableObject } from "cloudflare:workers";
import { advanceFleetQueue } from "../lib/fleet-executor";
import type { FleetMode } from "../lib/fleet";

export class FleetRunner extends DurableObject<Cloudflare.Env> {
  async fetch(request: Request) {
    const mode = new URL(request.url).pathname.slice(1);
    if (request.method !== "POST" || (mode !== "demo" && mode !== "live")) return new Response("Invalid runner request", { status: 400 });
    await this.ctx.storage.put("mode", mode);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > Date.now() + 1000) await this.ctx.storage.setAlarm(Date.now() + 600);
    return Response.json({ scheduled: true });
  }

  async alarm() {
    const mode = await this.ctx.storage.get<FleetMode>("mode");
    if (!mode) return;
    // Arm recovery before I/O, so interruption cannot strand a durable claim.
    // The quiet heartbeat also recovers a job committed just before a failed wake.
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    try {
      const pending = await advanceFleetQueue(mode);
      if (pending) await this.ctx.storage.setAlarm(Date.now() + 800);
    } catch {
      // The persisted recovery alarm retries scanning, never replays a running write.
      console.error("Fleet runner scan failed; durable recovery is scheduled", { mode });
    }
  }
}
