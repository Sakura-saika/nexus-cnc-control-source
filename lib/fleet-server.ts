import { getStoredControlData } from "@/db";
import { mutateFleet, readFleetState } from "@/db/fleet";
import { expireClaims, type FleetData, type FleetMachine, type FleetMode, type FleetState } from "./fleet";
import { gatewayState, readMachineSnapshot, type GatewayCapabilities } from "./gateway";

export async function readLiveFleet(includeSnapshots = true): Promise<Pick<FleetState, "machines" | "programs" | "events" | "deployments">> {
  const stored = await getStoredControlData();
  const machines: FleetMachine[] = [];
  for (let offset = 0; offset < stored.machines.length; offset += 4) {
    machines.push(...await Promise.all(stored.machines.slice(offset, offset + 4).map(async (machine): Promise<FleetMachine> => {
      let capabilities: Partial<GatewayCapabilities> = {};
      try { capabilities = JSON.parse(machine.capabilities_json); } catch { /* Fail closed. */ }
      let snapshot;
      try { snapshot = includeSnapshots ? await readMachineSnapshot(machine.gateway_machine_id) : { status: "unknown" as const, mode: "—", program: null, spindle: null, feed: null, positions: {}, parts: null, progress: null, alarm: null, latencyMs: null, capturedAt: new Date().toISOString() }; }
      catch (error) { snapshot = { status: "offline" as const, mode: "—", program: null, spindle: null, feed: null, positions: {}, parts: null, progress: null, alarm: error instanceof Error ? error.message : "读取失败", latencyMs: null, capturedAt: new Date().toISOString() }; }
      return { id: machine.id, name: machine.name, group: machine.workshop, controller: machine.controller, host: machine.network_host, port: machine.focas_port, gatewayId: machine.gateway_machine_id, status: snapshot.status, mode: snapshot.mode, program: snapshot.program, spindle: snapshot.spindle, feed: snapshot.feed, positions: snapshot.positions, parts: snapshot.parts, progress: snapshot.progress, alarm: snapshot.alarm, latency: snapshot.latencyMs, capturedAt: snapshot.capturedAt, programWrite: capabilities.programWrite === true, allowedPrograms: capabilities.allowedProgramNumbers ?? [], control: false };
    })));
  }
  return {
    machines,
    programs: stored.programs.map((program) => ({ id: program.id, name: program.name, oNumber: program.o_number, category: program.category, content: program.content, version: program.version, status: program.status === "deployed" ? "approved" : program.status, updatedAt: program.updated_at, ...(program.machine_id ? { machineId: program.machine_id } : {}) })),
    events: stored.audit.map((event) => ({ id: `legacy-${event.id}`, at: event.created_at, action: event.action, target: event.target, detail: event.detail, level: event.severity, actor: event.actor })),
    // Older records identify one device but lack a per-device version/hash ledger.
    deployments: [
      ...stored.deployments.map((deployment) => ({ machineId: deployment.machine_id, programId: deployment.program_id, oNumber: deployment.o_number, version: deployment.version, verifiedAt: deployment.verified_at, jobId: "", source: "verified" as const })),
      ...stored.programs.filter((program) => program.status === "deployed" && program.deployed_machine && !stored.deployments.some((item) => item.machine_id === program.deployed_machine && item.o_number === program.o_number)).map((program) => ({ machineId: program.deployed_machine!, programId: program.id, oNumber: program.o_number, version: program.version, verifiedAt: program.updated_at, jobId: "", source: "legacy" as const })),
    ],
  };
}

export async function readFleetData(mode: FleetMode): Promise<FleetData> {
  let { state } = await readFleetState(mode);
  if (state.jobs.some((job) => job.tasks.some((task) => task.status === "running" && task.startedAt && Date.now() - Date.parse(task.startedAt) > 120_000))) {
    await mutateFleet(mode, (stored) => expireClaims(stored));
    state = (await readFleetState(mode)).state;
  }
  if (mode === "live") {
    const live = await readLiveFleet();
    state.machines = live.machines;
    state.programs = live.programs;
    state.events = [...state.events, ...live.events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 1000);
    for (const deployment of live.deployments) {
      const existing = state.deployments.find((item) => item.machineId === deployment.machineId && item.oNumber === deployment.oNumber);
      if (!existing) state.deployments.push(deployment);
      else if (Date.parse(deployment.verifiedAt) > Date.parse(existing.verifiedAt)) Object.assign(existing, deployment);
    }
  }
  state.groups = [...new Set([...state.groups, ...state.machines.map((machine) => machine.group)])];
  return { ...state, mode, gatewayConfigured: gatewayState().configured, capturedAt: new Date().toISOString() };
}
